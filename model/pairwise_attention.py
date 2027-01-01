import argparse
import csv
import json
from pathlib import Path

import torch
from torch.nn import functional as F
from torch.utils.data import DataLoader

from content_attention import (SHIFT_WEIGHT, TEACHER_WEIGHT, shift_js, shift_step,
                               translated_content)
from deepgaze_reference import DeepGazeReference
from distillation import TeacherCache, file_digest, teacher_kl
from finetune_student import check_holdout
from firstframe import Frames, device_for, evaluate_candidates, geometry, load_model, nll, spatial_log_probs
from validate_content import (SIGMAS, check_sources, observed_density, pair_rows, project,
                              project_tensor, rank_correlations)


MIN_LABEL_GAP = 0.04
RANK_WEIGHT = 2.0
TEMPERATURE = 0.025
NLL_TOLERANCE = 0.05
TRAIN_SEED = 42


def overlaps(maps):
    flat = maps.flatten(1)
    return 1 - 0.5 * torch.cdist(flat, flat, p=1)


def ranking_loss(content, label):
    target = overlaps(label)
    prediction = overlaps(content)
    gap = prediction[:, :, None] - prediction[:, None, :]
    delta = target[:, :, None] - target[:, None, :]
    nonself = ~torch.eye(delta.shape[0], device=delta.device, dtype=torch.bool)
    valid = (delta >= MIN_LABEL_GAP) & nonself[:, :, None] & nonself[:, None, :]
    # Both candidate pairs share the same anchor; ignore close and self comparisons.
    costs = TEMPERATURE * F.softplus(-gap / TEMPERATURE)
    return costs.masked_fill(~valid, 0).sum() / valid.sum().clamp_min(1), valid.sum().item()


def batch_inputs(row, side, device):
    image, counts, boxes, indexes = row
    coords = boxes.tolist()
    image, counts, boxes = (value.to(device) for value in (image, counts, boxes))
    valid, prior = geometry(boxes, side)
    return image, counts, boxes, coords, indexes, valid, prior


@torch.inference_mode()
def validation_scores(model, loader, device):
    model.eval()
    maps = {"content": [], "mouse": []}
    nll_sum = 0.0
    for row in loader:
        image, counts, _, coords, _, valid, prior = batch_inputs(row, loader.dataset.side, device)
        logits = model.content_logits(image)
        p = spatial_log_probs(logits, valid).exp()
        full = spatial_log_probs(logits + model.center_weight * prior, valid)
        nll_sum += nll(full, counts, valid).sum().item()
        maps["content"].extend(project(m, box) for m, box in zip(p, coords))
        maps["mouse"].extend(project(m, box) for m, box in zip(observed_density(counts, SIGMAS[0]), coords))
    rows = pair_rows([r["id"] for r in loader.dataset.records], maps)
    return {"nll": nll_sum / len(loader.dataset), "rho": rank_correlations(rows, "mouse", ("content",))["content"]}


def fit(name, args, train, val_loader, teacher, device, baseline):
    model, _ = load_model(args.parent, device)
    model.freeze_encoder()
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=3e-4)
    loader = DataLoader(train, batch_size=6, shuffle=True, generator=torch.Generator().manual_seed(TRAIN_SEED))
    weight = RANK_WEIGHT if name == "ranked" else 0.0
    path = args.out / f"{name}.pt"
    best, history, selected, comparisons = -float("inf"), [], 0, 0
    for epoch in range(1, args.epochs + 1):
        model.train()
        model.freeze_encoder()
        comparisons = 0
        for step, row in enumerate(loader):
            image, counts, boxes, coords, indexes, valid, prior = batch_inputs(row, train.side, device)
            logits = model.content_logits(image)
            content = spatial_log_probs(logits, valid)
            full = spatial_log_probs(logits + model.center_weight * prior, valid)
            hard = nll(full, counts, valid).mean()
            soft = teacher_kl(content, teacher.batch(indexes).to(device), valid).mean()
            dx = shift_step(boxes) * (-1 if (step + epoch) % 2 else 1)
            shift = shift_js(*translated_content(model, image, logits, valid, dx)).mean()
            loss = (1 - TEACHER_WEIGHT) * hard + TEACHER_WEIGHT * soft + SHIFT_WEIGHT * shift
            if weight and len(image) >= 3:
                predicted = torch.stack([project_tensor(p, box) for p, box in zip(content.exp(), coords)])
                observed = torch.stack([project_tensor(p, box) for p, box in zip(observed_density(counts, SIGMAS[0]), coords)])
                pair_loss, count = ranking_loss(predicted, observed)
                comparisons += count
                loss = loss + weight * pair_loss
            if not torch.isfinite(loss):
                raise RuntimeError(f"Non-finite loss in {name}")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
        if weight and not comparisons:
            raise RuntimeError("Ranked epoch has no eligible anchor comparisons")
        score = {"epoch": epoch, "training_comparisons": comparisons, **validation_scores(model, val_loader, device)}
        history.append(score)
        print(name, json.dumps(score), flush=True)
        if score["nll"] <= baseline["nll"] + NLL_TOLERANCE and score["rho"] > best:
            best, selected = score["rho"], epoch
            torch.save({"model": model.state_dict(), "side": train.side, "variant": name, "epoch": epoch,
                        "parent_sha256": file_digest(args.parent), "rank_weight": weight}, path)
    return {"history": history, "selected_epoch": selected, "checkpoint": str(path if selected else args.parent)}


@torch.inference_mode()
def test_pairs(models, standard, teacher, uniform_teacher, loader, device):
    maps = {key: [] for key in (*models, "standard_no_prior", "deepgaze_mit", "deepgaze_uniform",
                                *(f"mouse_{sigma}" for sigma in SIGMAS))}
    for row in loader:
        image, counts, boxes, coords, _, valid, _ = batch_inputs(row, loader.dataset.side, device)
        candidates = {name: spatial_log_probs(m.content_logits(image), valid).exp() for name, m in models.items()}
        candidates.update({"standard_no_prior": spatial_log_probs(standard.content_logits(image), valid).exp(),
                           "deepgaze_mit": teacher(image, boxes, valid).exp(),
                           "deepgaze_uniform": uniform_teacher(image, boxes, valid).exp()})
        candidates.update({f"mouse_{sigma}": observed_density(counts, sigma) for sigma in SIGMAS})
        for key, predictions in candidates.items():
            maps[key].extend(project(m, box) for m, box in zip(predictions, coords))
    ids = [record["id"] for record in loader.dataset.records]
    return pair_rows(ids, maps), ids


def run(args):
    device = device_for(args.device)
    train = Frames(args.manifest, "train", "portrait")
    validation = Frames(args.validation, "val", "portrait")
    test = Frames(args.test, "test", "portrait")
    exclusions = [args.manifest, args.validation, args.old_audit]
    for path in exclusions:
        check_holdout(path, test)
    check_holdout(args.manifest, validation)
    check_sources(args.sources, test, exclusions)
    if min(len(train), len(validation), len(test)) < 6 or any(
            abs(r["box"][2] / r["box"][3] - 9 / 16) > 0.035 for r in test.records):
        raise ValueError("Expected at least six videos per split and matched geometry on the test set")
    teacher_cache = TeacherCache(args.uniform_cache, file_digest(args.manifest), train)
    parent_data = torch.load(args.parent, map_location="cpu", weights_only=True)
    hashes = parent_data["provenance"]
    if (parent_data["variant"] != "content_shift" or parent_data["side"] != train.side
            or train.side != validation.side or train.side != test.side
            or hashes["train_manifest_sha256"] != file_digest(args.manifest)
            or hashes["holdout_sha256"] != file_digest(args.validation)
            or hashes["teacher_sha256"] != teacher_cache.metadata["weights_sha256"]
            or teacher_cache.metadata["centerbias_sha256"] is not None
            or hashes["teacher_sha256"] != file_digest(args.weights)
            or hashes["prior_sha256"] != file_digest(args.centerbias)):
        raise ValueError("Parent, splits, cache or teacher weights do not match the experiment")
    args.out.mkdir(parents=True, exist_ok=False)
    parent, _ = load_model(args.parent, device)
    val_loader, test_loader = (DataLoader(split, batch_size=2) for split in (validation, test))
    val_parent = validation_scores(parent, val_loader, device)
    fits = {name: fit(name, args, train, val_loader, teacher_cache, device, val_parent)
            for name in ("continuation", "ranked")}
    models = {"parent": parent, **{name: load_model(Path(rec["checkpoint"]), device)[0] for name, rec in fits.items()}}
    standard, _ = load_model(args.standard, device)
    teacher = DeepGazeReference(args.weights, args.centerbias, device)
    uniform_teacher = DeepGazeReference(args.weights, None, device)
    rows, ids = test_pairs(models, standard, teacher, uniform_teacher, test_loader, device)
    names = (*models, "standard_no_prior", "deepgaze_mit", "deepgaze_uniform")
    rho = {str(sigma): rank_correlations(rows, f"mouse_{sigma}", names) for sigma in SIGMAS}
    primary = str(SIGMAS[0])
    deletion = []
    for video in ids:
        kept = [row for row in rows if video not in (row["video_a"], row["video_b"])]
        values = rank_correlations(kept, f"mouse_{primary}", ("ranked", "continuation"))
        deletion.append(values["ranked"] - values["continuation"])

    def predict(image, boxes, valid, prior):
        return {**{name: m(image, valid, prior) for name, m in models.items()},
                "deepgaze_mit": teacher(image, boxes, valid)}

    report = {"scope": "unseen CrowdSAL frame-0 mouse proxy; not real swipes",
              "train_portraits": len(train), "validation_videos": len(validation), "test_videos": len(test),
              "test_ids": ids, "test_pairs": len(rows), "parent_sha256": file_digest(args.parent),
              "test_manifest_sha256": file_digest(args.test), "validation_parent": val_parent,
              "fits": fits, "test_overlap_rho": rho,
              "ranked_minus_continuation_rho": rho[primary]["ranked"] - rho[primary]["continuation"],
              "delete_one_video_delta_range": [min(deletion), max(deletion)],
              "fixation_metrics": evaluate_candidates(predict, test_loader, device)}
    with (args.out / "pair-overlaps.csv").open("x", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (args.out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({key: report[key] for key in ("test_overlap_rho", "ranked_minus_continuation_rho",
                                                   "delete_one_video_delta_range")}, indent=2))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="Learn short-video pair ordering from matched-anchor overlap comparisons.")
    for flag in ("manifest", "validation", "test", "old-audit", "uniform-cache", "out"):
        cli.add_argument(f"--{flag}", type=Path, required=True)
    cli.add_argument("--parent", type=Path, default=Path("runs/crowdsal-content/content_shift.pt"))
    cli.add_argument("--standard", type=Path, default=Path("runs/crowdsal-content/standard.pt"))
    cli.add_argument("--sources", type=Path, default=Path("raw-data/crowdsal-metadata"))
    cli.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    cli.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    cli.add_argument("--device", choices=("auto", "cpu", "cuda"), default="auto")
    cli.add_argument("--epochs", type=int, default=8)
    args = cli.parse_args()
    if args.epochs < 1:
        cli.error("--epochs must be positive")
    run(args)
