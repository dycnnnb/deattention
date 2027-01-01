"""Score frozen single-frame checkpoints on two separate real-eye diagnostics."""
import argparse
import csv
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from PIL import Image
import torch
from torch.utils.data import DataLoader

from deattention import load_checkpoint
from distillation import file_digest
from fetch_saltempto import REV as SALTEMPTO_REV, ROOT as SALTEMPTO
from firstframe import Frames, geometry, metrics, rgb_tensor, spatial_log_probs
from prepare import fixation_grid, letterbox
from static_deattention import load_static
from study_static import CachedFrames, DEV, OSIE, TRAIN
from train_deattention import split_ids


MIT1003 = Path("raw-data/hf-results/abb8e648f75c/dataset/mit1003")
STATIC_RUN = Path("runs/deattention-static-v2")
SAL_TEMPTO_PRIOR = Path("runs/deattention-v1-calibrated/deattention.pt")
CANDIDATES = ("osie_pretrained", "osie_adapted", "scratch")


def row(ident, rgb, data, side, threshold, portrait):
    if rgb.size != data.size:
        raise ValueError(f"Different stimulus and fixation-map dimensions: {ident}")
    w, h = rgb.size
    if (h > w) != portrait:
        raise ValueError(f"Unexpected layout: {ident}")
    values = np.asarray(data.convert("L"))
    y, x = np.nonzero(values >= threshold)
    if not 0 < len(x) <= values.size * 0.005:
        raise ValueError(f"Expected sparse bright fixation pixels: {ident}")
    image, box = letterbox(rgb.convert("RGB"), 1, side)
    record = dict(id=ident, box=box, source_size=rgb.size, fixations_xy=np.stack([x, y], axis=1).tolist(),
                  layout="portrait" if portrait else "landscape")
    return record, rgb_tensor(image), torch.from_numpy(fixation_grid(record, side)), torch.tensor(box)


def unique_index(paths, suffix):
    index = {}
    for path in paths:
        name = Path(path).name
        if not name.endswith(suffix):
            continue
        key = name.removesuffix(suffix)
        if key in index:
            raise ValueError(f"Duplicate archive member ID: {key}")
        index[key] = path
    return index


def load_mit(root, side):
    rows = []
    with ZipFile(root / "PORTRAIT_STIMULI.zip") as images, ZipFile(root / "ALLFIXATIONMAPS.zip") as labels:
        im = unique_index(images.namelist(), ".jpeg")
        pts = unique_index(labels.namelist(), "_fixPts.jpg")
        if len(pts) != 1003:
            raise ValueError("Expected full set of MIT1003 label files")
        portrait = set()
        for key, path in pts.items():
            with Image.open(BytesIO(labels.read(path))) as mask:
                if mask.height > mask.width:
                    portrait.add(key)
        if set(im) != portrait or not im:
            raise ValueError("Stimulus ZIP must include all and only portrait labels")
        for key, path in sorted(im.items()):
            with (Image.open(BytesIO(images.read(path))) as rgb,
                  Image.open(BytesIO(labels.read(pts[key]))) as point_map):
                rows.append(row(key, rgb, point_map, side, 128, portrait=True))
    return CachedFrames(rows, side)


def load_saltempto(root, side):
    _, val = split_ids(root)
    rows = []
    for ident in val:
        base = root / "annotation" / ident
        with Image.open(base / "images/0001.png") as rgb, Image.open(base / "fixation/0001.png") as points:
            if not np.isin(np.asarray(points), [0, 255]).all() or rgb.size != (640, 360):
                raise ValueError(f"Unexpected SalTempto conversion: {ident}")
            rows.append(row(ident, rgb, points, side, 255, portrait=False))
    return CachedFrames(rows, side)


def image_hash(rgb):
    return sha256(np.ascontiguousarray(rgb).tobytes()).hexdigest()


def check_external(data, osie_hashes):
    fingerprints = [image_hash(rgb.numpy()) for rgb in data.images]
    if len(set(fingerprints)) != len(fingerprints):
        raise ValueError("Exact duplicate images in validation set")
    held = set(fingerprints)
    for manifest, split, layout in [(TRAIN, "train", "all"), (DEV, "val", "portrait")]:
        seq = Frames(manifest, split, layout)
        if seq.side != data.side:
            raise ValueError("Cannot compare image hashes from different input grids")
        for i in range(len(seq)):
            if image_hash(seq[i][0].numpy()) in held:
                raise ValueError("External image duplicates a CrowdSAL training/development frame")
    if held.intersection(osie_hashes):
        raise ValueError("External image duplicates an OSIE training/development stimulus")


def osie_training_hashes(side):
    from tarfile import open as tar_open

    ids = {f"{i}.jpg" for i in range(1001, 1701) if i % 10 != 1}
    with tar_open(OSIE / "osie-stimuli.tar", "r:*") as archive:
        members = [m for m in archive.getmembers() if m.isfile() and Path(m.name).name in ids]
        if len(members) != len(ids) or {Path(m.name).name for m in members} != ids:
            raise ValueError("OSIE training/development inventory changed")
        for member in members:
            with archive.extractfile(member) as file, Image.open(BytesIO(file.read())) as src:
                canvas, _ = letterbox(src.convert("RGB"), 1, side)
            yield image_hash(rgb_tensor(canvas).numpy())


@torch.inference_mode()
def score(candidates, data, device, prior_model=None, reference=None):
    rows = []
    for image, counts, boxes, indexes in DataLoader(data, batch_size=8):
        image, counts, boxes = (v.to(device) for v in (image, counts, boxes))
        valid, prior = geometry(boxes, data.side)
        center = spatial_log_probs(prior, valid)
        predictions = {"fixed_center": center}
        for name, model in candidates.items():
            predictions[name] = model(image, valid, prior)
            predictions[name + "_center_only"] = spatial_log_probs(model.center_gain * prior, valid)
        if prior_model is not None:
            empty = torch.full_like(prior, -torch.inf)
            for k, (x, y, w, h) in enumerate(boxes.tolist()):
                empty[k, y:y+h, x:x+w] = prior_model.prior(h, w)[0]
            predictions["saltempto_train_center"] = empty
        if reference is not None:
            predictions["deepgaze_iie"] = reference(image, boxes, valid)
        for j, index in enumerate(indexes.tolist()):
            ident = data.records[index]["id"]
            for name, logp in predictions.items():
                result = metrics(logp[j], counts[j], valid[j], center[j])
                rows.append(dict(id=ident, model=name, fixation_pixels=int(counts[j].sum()), **result))
    return rows


def analyze(rows, against):
    by_model = {}
    for row in rows:
        group = by_model.setdefault(row["model"], {})
        if row["id"] in group:
            raise ValueError("Duplicate score")
        group[row["id"]] = row
    metrics_keys = ("nll", "ig_bits_vs_center", "nss", "cc")
    summary = {name: {k: float(np.mean([r[k] for r in group.values()])) for k in metrics_keys}
               for name, group in by_model.items()}
    pairs = {}
    ids = sorted(by_model["osie_adapted"])
    if any(set(group) != set(ids) for group in by_model.values()):
        raise ValueError("Candidates were not scored on identical stimuli")
    resample = np.random.default_rng(42).integers(len(ids), size=(10000, len(ids)))
    for name in against:
        diffs = np.array([(by_model["osie_adapted"][i]["ig_bits_vs_center"] - by_model[name][i]["ig_bits_vs_center"])
                          for i in ids])
        pairs[name] = dict(mean_bits=float(diffs.mean()), improved=int((diffs > 0).sum()),
                           bootstrap_95pct=np.quantile(diffs[resample].mean(1), [.025, .975]).tolist())
    return dict(samples=len(ids), summary=summary, adapted_minus=pairs)


def run(args):
    device = torch.device(args.device)
    weights = {name: STATIC_RUN / (name + ".pt") for name in CANDIDATES}
    models = {name: load_static(path, device) for name, path in weights.items()}
    sizes = {item[1] for item in models.values()}
    if len(sizes) != 1:
        raise ValueError("Checkpoints require different grids")
    side = sizes.pop()
    candidates = {name: item[0] for name, item in models.items()}
    args.out.mkdir(parents=True, exist_ok=False)
    all_rows, report = [], dict(model_sha256={name: file_digest(p) for name, p in weights.items()},
                                side=side, fitted_on_evaluation_data=False)
    expected_hashes = set(osie_training_hashes(side))

    def evaluate(data, name, groups, **kwargs):
        check_external(data, expected_hashes)
        rows = score(candidates, data, device, **kwargs)
        all_rows.extend(dict(dataset=name, **r) for r in rows)
        report[name] = analyze(rows, groups)
        print(name, json.dumps(report[name]), flush=True)

    if args.mode in ("saltempto", "both"):
        from deepgaze_reference import DeepGazeReference

        prior_model, _ = load_checkpoint(SAL_TEMPTO_PRIOR, device)
        reference = DeepGazeReference(Path("weights/deepgaze2e.pth"), Path("weights/centerbias_mit1003.npy"), device)
        evaluate(load_saltempto(args.saltempto, side), "saltempto_landscape_onset",
                 ("osie_pretrained", "osie_adapted_center_only", "saltempto_train_center"),
                 prior_model=prior_model, reference=reference)
        report["saltempto_revision"] = SALTEMPTO_REV
        report["saltempto_prior_sha256"] = file_digest(SAL_TEMPTO_PRIOR)
        del reference
    if args.mode in ("mit", "both"):
        evaluate(load_mit(args.mit, side), "mit1003_portrait_static",
                 ("osie_pretrained", "scratch", "osie_adapted_center_only"))
        report["mit_archives_sha256"] = {name: file_digest(args.mit / name)
                                         for name in ("PORTRAIT_STIMULI.zip", "ALLFIXATIONMAPS.zip")}
    with (args.out / "per-stimulus.csv").open("x", encoding="utf-8", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(all_rows[0]))
        writer.writeheader()
        writer.writerows(all_rows)
    (args.out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--mode", choices=("saltempto", "mit", "both"), default="both")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cuda")
    parser.add_argument("--saltempto", type=Path, default=SALTEMPTO)
    parser.add_argument("--mit", type=Path, default=MIT1003)
    run(parser.parse_args())
