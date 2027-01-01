import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader


def teacher_kl(logp, teacher_p, valid):
    p = teacher_p.masked_fill(~valid, 0)
    logp = logp.masked_fill(~valid, 0)
    return (p * (p.clamp_min(1e-30).log() - logp)).sum((1, 2))


def file_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


class TeacherCache:
    def __init__(self, root, manifest_hash, frames):
        self.root = root
        self.metadata = json.loads((root / "metadata.json").read_text(encoding="utf-8"))
        if (self.metadata.get("kind"), self.metadata.get("split"), self.metadata.get("manifest_sha256"),
                self.metadata.get("side")) != ("deepgaze_iie_v1", "train", manifest_hash, frames.side):
            raise ValueError("Expected a DeepGaze teacher cache for this manifest's training split and grid")
        self.side = frames.side
        ids = self.metadata["ids"]
        positions = {video_id: i for i, video_id in enumerate(ids)}
        if len(positions) != len(ids) or any(r["id"] not in positions for r in frames.records):
            raise ValueError("Teacher cache is missing training video IDs or contains duplicates")
        self.positions = [positions[r["id"]] for r in frames.records]
        self.boxes = [r["box"] for r in frames.records]

    def batch(self, indexes):
        maps = []
        for index in indexes.tolist():
            path = self.root / f"{self.positions[index]}.npy"
            p = np.load(path, allow_pickle=False)
            x, y, w, h = self.boxes[index]
            if (p.shape != (self.side, self.side) or p.dtype != np.float32 or not np.isfinite(p).all()
                    or (p < 0).any() or not np.isclose(p.sum(), 1.0)
                    or not np.isclose(p[y:y + h, x:x + w].sum(), 1.0)):
                raise ValueError(f"Invalid teacher probability map: {path}")
            maps.append(p)
        return torch.from_numpy(np.stack(maps))


@torch.inference_mode()
def cache_teacher(args):
    from deepgaze_reference import DeepGazeReference
    from firstframe import Frames, device_for, geometry

    device = device_for(args.device)
    training = Frames(args.manifest, "train")
    prior = None if args.uniform_prior else args.centerbias
    weights_hash = file_digest(args.weights)
    prior_hash = file_digest(prior) if prior is not None else None
    existing, reuse, teacher = None, {}, None
    if args.reuse_cache:
        previous = Frames(args.reuse_manifest, "train")
        existing = TeacherCache(args.reuse_cache, file_digest(args.reuse_manifest), previous)
        if existing.metadata["weights_sha256"] != weights_hash or existing.metadata["centerbias_sha256"] != prior_hash:
            raise ValueError("Reusable cache has different weights or center prior")
        previous_ids = {r["id"]: i for i, r in enumerate(previous.records)}
        if previous.side == training.side:
            for index, record in enumerate(training.records):
                if record["id"] not in previous_ids:
                    continue
                old_index = previous_ids[record["id"]]
                old = previous.records[old_index]
                if record["box"] == old["box"] and file_digest(training.root / record["image"]) == file_digest(previous.root / old["image"]):
                    reuse[index] = old_index
    args.out.mkdir(parents=True, exist_ok=False)
    for image, _, boxes, indexes in DataLoader(training, batch_size=1):
        index = indexes[0].item()
        if index in reuse:
            prediction = existing.batch(torch.tensor([reuse[index]]))[0].numpy()
        else:
            if teacher is None:
                teacher = DeepGazeReference(args.weights, prior, device)
            boxes = boxes.to(device)
            valid, _ = geometry(boxes, training.side)
            prediction = teacher(image.to(device), boxes, valid).exp()[0].cpu().numpy()
        np.save(args.out / f"{index}.npy", prediction, allow_pickle=False)
    metadata = {"kind": "deepgaze_iie_v1", "split": "train", "side": training.side,
                "manifest_sha256": file_digest(args.manifest), "weights_sha256": weights_hash,
                "centerbias_sha256": prior_hash, "reused_maps": len(reuse), "ids": [r["id"] for r in training.records]}
    (args.out / "metadata.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    print(f"Cached {len(training)} DeepGaze IIE maps (training only; reused {len(reuse)}): {args.out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Cache frozen DeepGaze IIE maps for the training split only.")
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    prior = parser.add_mutually_exclusive_group()
    prior.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    prior.add_argument("--uniform-prior", action="store_true")
    parser.add_argument("--reuse-cache", type=Path)
    parser.add_argument("--reuse-manifest", type=Path)
    parser.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if bool(args.reuse_cache) != bool(args.reuse_manifest):
        parser.error("--reuse-cache and --reuse-manifest must be supplied together")
    cache_teacher(args)
