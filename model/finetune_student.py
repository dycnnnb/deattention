import argparse
import json
from pathlib import Path

import torch
from torch.utils.data import DataLoader

from deepgaze_reference import DeepGazeReference
from distillation import TeacherCache, file_digest, teacher_kl
from firstframe import (FirstFrameNet, Frames, device_for, evaluate, evaluate_candidates,
                        geometry, load_model, nll)


def check_holdout(original_manifest, *groups):
    original = json.loads(original_manifest.read_text(encoding="utf-8"))["records"]
    heldout = [(group.root, r) for group in groups for r in group.records]
    ids = {r["id"] for _, r in heldout}
    if len(ids) != len(heldout) or ids.intersection(r["id"] for r in original):
        raise ValueError("The new holdout must use unseen IDs, with no validation/test overlap")
    known = {file_digest(original_manifest.parent / r["image"]) for r in original}
    new = {file_digest(root / r["image"]) for root, r in heldout}
    if len(new) != len(heldout) or known.intersection(new):
        raise ValueError("Exact first-frame duplicates found in the new holdout")


def set_trainable(model, last_block):
    model.train()
    model.freeze_encoder()
    model.center_weight.requires_grad_(False)
    backbone = []
    if last_block:
        # BatchNorm and its statistics stay frozen, even in the unfrozen block.
        block = model.context[-1]
        for layer in (block.conv1, block.conv2):
            backbone.extend(layer.requires_grad_(True).parameters())
    return backbone


def fit_variant(name, args, train, val_loader, device, teacher, parent, provenance):
    model = FirstFrameNet().to(device)
    model.load_state_dict(parent["model"])
    backbone = set_trainable(model, last_block=(name == "last_block"))
    groups = [{"params": model.readout.parameters(), "lr": args.head_lr}]
    if backbone:
        groups.append({"params": backbone, "lr": args.backbone_lr})
    optimizer = torch.optim.AdamW(groups)
    keep_teacher = parent["distillation"]["teacher_weight"]
    loader = DataLoader(train, batch_size=4, shuffle=True, generator=torch.Generator().manual_seed(parent["seed"]))

    target = args.out / f"{name}.pt"
    best, history = float("inf"), []
    for epoch in range(1, args.epochs + 1):
        set_trainable(model, last_block=(name == "last_block"))
        totals = [0.0, 0.0]
        for image, counts, boxes, indexes in loader:
            image, counts, boxes = (t.to(device) for t in (image, counts, boxes))
            valid, prior = geometry(boxes, train.side)
            logp = model(image, valid, prior)
            hard = nll(logp, counts, valid).mean()
            soft = teacher_kl(logp, teacher.batch(indexes).to(device), valid).mean()
            loss = (1 - keep_teacher) * hard + keep_teacher * soft
            if not torch.isfinite(loss):
                raise RuntimeError(f"Non-finite {name} fine-tuning loss")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            totals[0] += hard.item() * len(image)
            totals[1] += soft.item() * len(image)
        val = evaluate(model, val_loader, device)["firstframe"]["all"]
        row = {"epoch": epoch, "train_nll": totals[0] / len(train), "train_kl": totals[1] / len(train), "val": val}
        history.append(row)
        print(json.dumps({"variant": name, **row}), flush=True)
        if val["nll"] < best:
            best = val["nll"]
            torch.save(parent | {"model": model.state_dict(), "fine_tune": {
                **provenance, "variant": name, "epoch": epoch, "head_lr": args.head_lr,
                "backbone_lr": args.backbone_lr if backbone else None,
            }}, target)
    return min(history, key=lambda row: row["val"]["nll"]), history, target


def save_json(path, value):
    with path.open("x", encoding="utf-8") as file:
        json.dump(value, file, indent=2, allow_nan=False)


def run(args):
    device = device_for(args.device)
    train = Frames(args.manifest, "train")
    validation = Frames(args.portrait_manifest, "val", "portrait")
    test = Frames(args.portrait_manifest, "test", "portrait")
    check_holdout(args.manifest, validation, test)
    manifest_hash = file_digest(args.manifest)
    parent = torch.load(args.parent, weights_only=True, map_location="cpu")
    if (parent["side"] != train.side or train.side != validation.side or train.side != test.side
            or parent["manifest_sha256"] != manifest_hash or not parent.get("distillation")):
        raise ValueError("Expected a distilled parent trained on this manifest and frame grid")
    teacher = TeacherCache(args.teacher_cache, manifest_hash, train)
    prior_info = parent["distillation"]
    weights_hash, centerbias_hash = file_digest(args.weights), file_digest(args.centerbias)
    if (prior_info["teacher_weights_sha256"] != teacher.metadata["weights_sha256"]
            or prior_info["centerbias_sha256"] != teacher.metadata["centerbias_sha256"]
            or weights_hash != prior_info["teacher_weights_sha256"]
            or centerbias_hash != prior_info["centerbias_sha256"]):
        raise ValueError("Teacher cache, parent, and baseline must use the same teacher and center prior")
    provenance = {"parent_sha256": file_digest(args.parent), "portrait_manifest_sha256": file_digest(args.portrait_manifest)}
    args.out.mkdir(parents=True, exist_ok=False)

    val_loader = DataLoader(validation, batch_size=4)
    original, _ = load_model(args.parent, device)
    baseline = evaluate(original, val_loader, device)["firstframe"]["all"]
    scores, histories = {"original": {"epoch": 0, "val": baseline}}, {}
    destinations = {"original": args.parent}
    for name in ("head_only", "last_block"):
        scores[name], histories[name], destinations[name] = fit_variant(
            name, args, train, val_loader, device, teacher, parent, provenance
        )
    winner = min(scores, key=lambda name: scores[name]["val"]["nll"])
    selected, _ = load_model(destinations[winner], device)
    save_json(args.out / "validation.json", {**provenance, "selected": winner, "best": scores, "history": histories})

    reference = DeepGazeReference(args.weights, args.centerbias, device)

    def predict_batch(image, boxes, valid, prior):
        old = original(image, valid, prior)
        chosen = old if winner == "original" else selected(image, valid, prior)
        return {"original": old, "selected": chosen, "deepgaze_iie": reference(image, boxes, valid)}

    report = evaluate_candidates(predict_batch, DataLoader(test, batch_size=2), device)
    summary = {"selected": winner, "checkpoint": str(destinations[winner]), "metrics": report}
    save_json(args.out / "test.json", summary)
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="Compare head-only vs partial-backbone fine-tuning on a fresh portrait holdout.")
    for flag in ("manifest", "portrait-manifest", "parent", "teacher-cache", "out"):
        cli.add_argument(f"--{flag}", type=Path, required=True)
    cli.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    cli.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    cli.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    cli.add_argument("--epochs", type=int, default=8)
    cli.add_argument("--head-lr", type=float, default=2e-4)
    cli.add_argument("--backbone-lr", type=float, default=2e-5)
    args = cli.parse_args()
    if args.epochs < 1 or not 0 < args.backbone_lr < args.head_lr < 1:
        cli.error("Use positive epochs and 0 < backbone-lr < head-lr < 1")
    run(args)
