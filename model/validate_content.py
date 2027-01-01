import argparse
import csv
import json
from itertools import combinations
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import numpy as np
import torch
from scipy.stats import spearmanr
from torch.nn import functional as F
from torch.utils.data import DataLoader

from content_attention import VARIANTS, shift_audit
from deepgaze_reference import DeepGazeReference
from distillation import file_digest
from finetune_student import check_holdout
from firstframe import Frames, device_for, evaluate_candidates, geometry, load_model, spatial_log_probs


VIEWPORT = (256, 144)
SIGMAS = (4, 2, 8)


def source_id(url):
    uri = urlsplit(url)
    parts = uri.path.strip("/").split("/")
    if uri.hostname in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}:
        return ("youtube", parse_qs(uri.query).get("v", [parts[-1]])[0])
    if uri.hostname in {"vimeo.com", "www.vimeo.com", "player.vimeo.com"}:
        return ("vimeo", next((p for p in reversed(parts) if p.isdecimal()), uri.path))
    return (uri.hostname, uri.path, uri.query)


def check_sources(root, frames, excluded_manifests):
    sources = {}
    for split in ("Train", "Test"):
        with (root / split / "metadata.jsonl").open(encoding="utf-8") as file:
            for line in file:
                row = json.loads(line)
                sources[Path(row["Video_file_name"]).stem] = source_id(row["URL"])
    excluded = {sources[r["id"]] for path in excluded_manifests
                for r in json.loads(path.read_text(encoding="utf-8"))["records"]}
    holdout = [sources[r["id"]] for r in frames.records]
    if len(set(holdout)) != len(holdout) or excluded.intersection(holdout):
        raise ValueError("The audit repeats an earlier or another held-out source video")


def project_tensor(mass, box):
    x, y, w, h = box
    crop = mass[y:y + h, x:x + w]
    resized = F.interpolate(crop[None, None], size=VIEWPORT, mode="area")[0, 0]
    return resized / resized.sum()


def project(mass, box):
    return project_tensor(mass, box).cpu().numpy()


def observed_density(counts, sigma):
    radius = torch.arange(-3 * sigma, 3 * sigma + 1, device=counts.device, dtype=counts.dtype)
    kernel = (-0.5 * (radius / sigma).square()).softmax(dim=0)
    return F.conv2d(counts[:, None], (kernel[:, None] * kernel)[None, None], padding=3 * sigma)[:, 0]


def pair_rows(ids, maps):
    rows = []
    for i, j in combinations(range(len(ids)), 2):
        row = {"video_a": ids[i], "video_b": ids[j]}
        row.update({key: float(np.minimum(values[i], values[j]).sum(dtype=np.float64)) for key, values in maps.items()})
        rows.append(row)
    return rows


def rank_correlations(rows, target, keys=("content_map", "total_map", "deepgaze_iie")):
    a = [r[target] for r in rows]
    return {key: float(spearmanr(a, [r[key] for r in rows]).statistic)
            for key in keys}


def overlap_statistics(rows, ids):
    by_sigma = {str(sigma): rank_correlations(rows, f"mouse_sigma_{sigma}") for sigma in SIGMAS}
    delete_one = []
    for video in ids:
        kept = [r for r in rows if video not in (r["video_a"], r["video_b"])]
        rho = rank_correlations(kept, f"mouse_sigma_{SIGMAS[0]}")
        delete_one.append(rho["content_map"] - rho["total_map"])
    main = by_sigma[str(SIGMAS[0])]
    return {"primary_sigma_px": SIGMAS[0], "spearman_by_sigma": by_sigma,
            "content_minus_total": main["content_map"] - main["total_map"],
            "delete_one_video_delta_range": [min(delete_one), max(delete_one)]}


@torch.inference_mode()
def gather_maps(model, baseline, loader, device):
    names = ["content_map", "total_map", "deepgaze_iie", *(f"mouse_sigma_{s}" for s in SIGMAS)]
    maps = {name: [] for name in names}
    for image, counts, boxes, _ in loader:
        coords = boxes.tolist()
        image, counts, boxes = image.to(device), counts.to(device), boxes.to(device)
        valid, prior = geometry(boxes, loader.dataset.side)
        logits = model.content_logits(image)
        predictions = [spatial_log_probs(logits, valid).exp(),
                       spatial_log_probs(logits + model.center_weight * prior, valid).exp(),
                       baseline(image, boxes, valid).exp(), *(observed_density(counts, s) for s in SIGMAS)]
        for key, prediction in zip(names, predictions):
            maps[key].extend(project(p, box) for p, box in zip(prediction, coords))
    return maps


def audit(args):
    data = Frames(args.manifest, "test", "portrait")
    if len(data) < 6 or any(abs(r["box"][2] / r["box"][3] - 9 / 16) > 0.035 for r in data.records):
        raise ValueError("Use at least six unseen portrait videos with 9:16 display geometry")
    for path in args.exclude:
        check_holdout(path, data)
    check_sources(args.sources, data, args.exclude)
    device = device_for(args.device)
    loader = DataLoader(data, batch_size=2)
    models, hashes = {}, {}
    teacher_hash, prior_hash = file_digest(args.weights), file_digest(args.centerbias)
    excluded_hashes = {file_digest(path) for path in args.exclude}
    for name in VARIANTS:
        path = args.checkpoints / f"{name}.pt"
        checkpoint = torch.load(path, map_location="cpu", weights_only=True)
        provenance = checkpoint["provenance"]
        if (checkpoint["variant"] != name or checkpoint["side"] != data.side
                or provenance["train_manifest_sha256"] not in excluded_hashes
                or provenance["holdout_sha256"] not in excluded_hashes
                or provenance["teacher_sha256"] != teacher_hash or provenance["prior_sha256"] != prior_hash):
            raise ValueError(f"Checkpoint, comparator or audit exclusions mismatch: {path}")
        models[name], _ = load_model(path, device)
        hashes[name] = file_digest(path)
    baseline = DeepGazeReference(args.weights, args.centerbias, device)

    def predict(image, boxes, valid, prior):
        return {"deepgaze_iie": baseline(image, boxes, valid),
                **{name: model(image, valid, prior) for name, model in models.items()}}

    ids = [r["id"] for r in data.records]
    paired = pair_rows(ids, gather_maps(models["content_shift"], baseline, loader, device))
    stats = {"scope": "unseen CrowdSAL clips, frame-0 mouse proxy; no observed swipe or gaze sequence",
             "videos": len(ids), "video_ids": ids, "pairs": len(paired),
             "manifest_sha256": file_digest(args.manifest), "checkpoint_sha256": hashes,
             "fixation_metrics": evaluate_candidates(predict, loader, device),
             "content_shift_tv": {name: shift_audit(model, loader, device) for name, model in models.items()},
             "pair_overlap": overlap_statistics(paired, ids)}
    args.out.mkdir(parents=True, exist_ok=False)
    with (args.out / "pair-overlaps.csv").open("x", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(paired[0]))
        writer.writeheader()
        writer.writerows(paired)
    (args.out / "report.json").write_text(json.dumps(stats, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps(stats, indent=2))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="Audit frozen content and total maps on unseen CrowdSAL portraits.")
    cli.add_argument("--manifest", type=Path, required=True)
    cli.add_argument("--exclude", type=Path, nargs="+", required=True)
    cli.add_argument("--out", type=Path, required=True)
    cli.add_argument("--checkpoints", type=Path, default=Path("runs/crowdsal-content"))
    cli.add_argument("--sources", type=Path, default=Path("raw-data/crowdsal-metadata"))
    cli.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    cli.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    cli.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    audit(cli.parse_args())
