import argparse
import json
import math
from pathlib import Path

import torch
from torch.utils.data import DataLoader

from deepgaze_reference import DeepGazeReference
from distillation import TeacherCache, file_digest, teacher_kl
from finetune_student import check_holdout
from firstframe import (FirstFrameNet, Frames, device_for, evaluate, evaluate_candidates, geometry,
                        grid_size, load_model, nll, rgb_tensor, save_probability, spatial_log_probs)
from prepare import first_frame, letterbox


VARIANTS = ("standard", "content", "content_shift")
TEACHER_WEIGHT = 0.75
SHIFT_WEIGHT = 0.5


def shift_x(value, dx):
    shifted = value.roll(dx, dims=-1)
    if dx > 0:
        shifted[..., :dx] = 0
    elif dx < 0:
        shifted[..., dx:] = 0
    return shifted


def translated_content(model, image, content, valid, dx):
    # Compare only real pixels shared by the original and shifted view, never the revealed border.
    common = valid & shift_x(valid, dx)
    neutral = image.new_tensor([124, 116, 104])[None, :, None, None]
    view = torch.where(common[:, None], shift_x(image, dx), neutral)
    target = spatial_log_probs(shift_x(content, dx), common)
    prediction = spatial_log_probs(model.content_logits(view), common)
    return target, prediction, common


def shift_js(target, prediction, valid):
    a, b = (tensor.masked_fill(~valid, 0) for tensor in (target, prediction))
    mixture = torch.logaddexp(a, b) - math.log(2)
    return (teacher_kl(mixture, a.exp(), valid) + teacher_kl(mixture, b.exp(), valid)) / 2


def shift_step(boxes):
    return int(boxes[:, 2].min().item()) // 8


@torch.inference_mode()
def shift_audit(model, loader, device):
    total = 0.0
    for image, _, boxes, _ in loader:
        image, boxes = image.to(device), boxes.to(device)
        valid, _ = geometry(boxes, loader.dataset.side)
        content = model.content_logits(image)
        dx = shift_step(boxes)
        for offset in (-dx, dx):
            a, b, _ = translated_content(model, image, content, valid, offset)
            total += (a.exp() - b.exp()).abs().sum().item() / 2
    return total / (2 * len(loader.dataset))


def train_variant(name, args, train, val, cache, device, provenance):
    torch.manual_seed(42)
    model = FirstFrameNet(pretrained=True).to(device)
    model.freeze_encoder()
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=1e-3)
    loader = DataLoader(train, batch_size=4, shuffle=True, generator=torch.Generator().manual_seed(42))
    history, best = [], float("inf")
    dest = args.out / f"{name}.pt"
    for epoch in range(1, args.epochs + 1):
        model.train()
        model.freeze_encoder()
        sums = [0.0, 0.0, 0.0]
        for step, (image, counts, boxes, indexes) in enumerate(loader):
            image, counts, boxes = (tensor.to(device) for tensor in (image, counts, boxes))
            valid, prior = geometry(boxes, train.side)
            content = model.content_logits(image)
            full_logp = spatial_log_probs(content + model.center_weight * prior, valid)
            hard = nll(full_logp, counts, valid).mean()
            soft_logp = full_logp if name == "standard" else spatial_log_probs(content, valid)
            soft = teacher_kl(soft_logp, cache.batch(indexes).to(device), valid).mean()
            shift = hard.new_zeros(())
            dx = shift_step(boxes)
            if name == "content_shift" and dx:
                aligned = translated_content(model, image, content, valid, dx if (step + epoch) % 2 else -dx)
                shift = shift_js(*aligned).mean()
            loss = (1 - TEACHER_WEIGHT) * hard + TEACHER_WEIGHT * soft + SHIFT_WEIGHT * shift
            if not torch.isfinite(loss):
                raise RuntimeError(f"Non-finite training loss for {name}")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            for i, term in enumerate((hard, soft, shift)):
                sums[i] += term.item() * len(image)
        val_scores = evaluate(model, val, device)["firstframe"]["all"]
        row = {"epoch": epoch, "val": val_scores, **dict(zip(
            ("train_nll", "train_teacher_kl", "train_shift_js"), (s / len(train) for s in sums)
        ))}
        history.append(row)
        print(f"{name} epoch={epoch} val_nll={val_scores['nll']:.4f}", flush=True)
        if val_scores["nll"] < best:
            best = val_scores["nll"]
            torch.save({"model": model.state_dict(), "side": train.side, "variant": name, "epoch": epoch,
                        "provenance": provenance}, dest)
    return dest, history


def run(args):
    train = Frames(args.manifest, "train")
    validation = Frames(args.holdout, "val", "portrait")
    test_path = args.test_manifest or args.holdout
    test = Frames(test_path, "test", "portrait")
    check_holdout(args.manifest, validation, test)
    if test_path != args.holdout:
        check_holdout(args.holdout, test)
    if train.side != validation.side or train.side != test.side:
        raise ValueError("Training and holdout grids must match")
    digest = file_digest(args.manifest)
    standard = TeacherCache(args.standard_teacher, digest, train)
    uniform = TeacherCache(args.uniform_teacher, digest, train)
    weights_hash, prior_hash = file_digest(args.weights), file_digest(args.centerbias)
    if (standard.metadata["weights_sha256"] != weights_hash or uniform.metadata["weights_sha256"] != weights_hash
            or standard.metadata["centerbias_sha256"] != prior_hash or uniform.metadata["centerbias_sha256"] is not None):
        raise ValueError("Expected matching DeepGaze weights and one MIT1003 plus one uniform-prior cache")
    device = device_for(args.device)
    val_loader, test_loader = (DataLoader(frames, batch_size=2) for frames in (validation, test))
    args.out.mkdir(parents=True, exist_ok=False)
    torch.hub.set_dir(str(Path(__file__).resolve().parent / "weights" / "torch" / "hub"))
    provenance = {"train_manifest_sha256": digest, "holdout_sha256": file_digest(args.holdout),
                  "teacher_sha256": weights_hash, "prior_sha256": prior_hash, "seed": 42,
                  "teacher_weight": TEACHER_WEIGHT, "shift_weight": SHIFT_WEIGHT}
    checkpoints, histories, models = {}, {}, {}
    for name in VARIANTS:
        path, histories[name] = train_variant(name, args, train, val_loader,
                                               standard if name == "standard" else uniform, device, provenance)
        checkpoints[name] = str(path)
        models[name], _ = load_model(path, device)
    val_min = {name: min(rows, key=lambda row: row["val"]["nll"]) for name, rows in histories.items()}
    teacher = DeepGazeReference(args.weights, args.centerbias, device)

    def predict_batch(image, boxes, valid, prior):
        return {"deepgaze_iie": teacher(image, boxes, valid),
                **{name: model(image, valid, prior) for name, model in models.items()}}

    report = {"training_videos": len(train), "portrait_training_videos": sum(r["layout"] == "portrait" for r in train.records),
              "validation_videos": len(validation), "test_videos": len(test), "checkpoints": checkpoints,
              "test_manifest_sha256": file_digest(test_path),
              "validation_selected_rounds": val_min, "test": evaluate_candidates(predict_batch, test_loader, device),
              "test_content_shift_tv": {name: shift_audit(model, test_loader, device) for name, model in models.items()}}
    (args.out / "training.json").write_text(json.dumps(histories, indent=2, allow_nan=False), encoding="utf-8")
    (args.out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps(report, indent=2))


@torch.inference_mode()
def predict(args):
    device = device_for(args.device)
    model, side = load_model(args.checkpoint, device)
    image, _, ratio = first_frame(args.input)
    canvas, box = letterbox(image, ratio, side)
    valid, prior = geometry(torch.tensor([box], device=device), side)
    logits = model.content_logits(rgb_tensor(canvas)[None].to(device))
    save_probability(spatial_log_probs(logits, valid), box, image, ratio, args.grid, args.content_out)
    save_probability(spatial_log_probs(logits + model.center_weight * prior, valid),
                     box, image, ratio, args.grid, args.total_out)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="Train and apply a DeAttention content-translation saliency model.")
    commands = cli.add_subparsers(dest="command", required=True)
    training, inference = (commands.add_parser(name) for name in ("train", "predict"))
    for cmd in (training, inference):
        cmd.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    for flag in ("manifest", "holdout", "standard-teacher", "uniform-teacher", "out"):
        training.add_argument(f"--{flag}", type=Path, required=True)
    training.add_argument("--test-manifest", type=Path, help="Use a separate final test set; holdout still selects epochs")
    training.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    training.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    training.add_argument("--epochs", type=int, default=8)
    for flag in ("checkpoint", "input", "content-out", "total-out"):
        inference.add_argument(f"--{flag}", type=Path, required=True)
    inference.add_argument("--grid", type=grid_size)
    args = cli.parse_args()
    if args.command == "train" and args.epochs < 1:
        cli.error("--epochs must be positive")
    {"train": run, "predict": predict}[args.command](args)
