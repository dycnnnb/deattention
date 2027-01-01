"""Compare direct first-frame training and real-eye static-image initialization."""
import argparse
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tarfile import open as tar_open
from types import SimpleNamespace

import numpy as np
from PIL import Image
from scipy.io import loadmat
import torch
from torch.utils.data import DataLoader, Dataset

from distillation import file_digest
from finetune_student import check_holdout
from firstframe import Frames, evaluate_candidates, geometry, nll, rgb_tensor, spatial_log_probs
from prepare import fixation_grid, letterbox
from static_deattention import ARCH, StaticDeAttention, load_static
from validate_content import check_sources


DATA = Path("prepared")
REV = "abb8e648f75cda6b5eec15bd5f9134f87c8bea27"
OSIE = Path("raw-data/hf-results") / REV[:12] / "dataset/gaze-data/osie"
TRAIN = DATA / "crowdsal-expanded/manifest.json"
DEV = DATA / "crowdsal-portrait-holdout/manifest.json"
TESTS = [DATA / f"crowdsal-{name}/manifest.json" for name in ("blind-audit", "pairwise-audit", "expansion-test")]
SOURCES = Path("raw-data/crowdsal-metadata")
SEED = 42


class CachedFrames(Dataset):
    def __init__(self, rows, side):
        if not rows:
            raise ValueError("Empty split")
        self.records = [row[0] for row in rows]
        self.images, self.labels, self.boxes = (torch.stack(parts) for parts in zip(*(row[1:] for row in rows)))
        self.side = side

    def __len__(self):
        return len(self.records)

    def __getitem__(self, i):
        return self.images[i], self.labels[i], self.boxes[i], i


def cache_frames(groups):
    side = groups[0].side
    if any(g.side != side for g in groups):
        raise ValueError("Incompatible scoring grids")
    return CachedFrames([(r, *g[i][:3]) for g in groups for i, r in enumerate(g.records)], side)


def osie_points(scene, size):
    points = []
    if len(scene["subjects"]) != 15:
        raise ValueError("Expected OSIE data from 15 subjects")
    for subject in scene["subjects"]:
        x, y = (np.atleast_1d(subject[key]) for key in ("fix_x", "fix_y"))
        points.append(np.stack([x, y], axis=1))
    xy = np.concatenate(points)
    if not len(xy) or not np.isfinite(xy).all() or not ((xy >= 0) & (xy < size)).all():
        raise ValueError(f"Out-of-range or empty OSIE label: {scene['img']}")
    return xy.tolist()


def load_osie(root, side):
    splits = {s: [] for s in ("train", "val", "test")}
    labels = loadmat(root / "fixations.mat", simplify_cells=True)["fixations"]
    seen = set()
    expected = {f"{i}.jpg" for i in range(1001, 1701)}
    with tar_open(root / "osie-stimuli.tar", "r:*") as archive:
        members = [m for m in archive.getmembers() if m.isfile() and Path(m.name).name in expected]
        images = {Path(m.name).name: m for m in members}
        if len(images) != len(members) or len({r["img"] for r in labels}) != 700 or set(images) != {r["img"] for r in labels}:
            raise ValueError("Expected 700 unique OSIE image/label pairs")
        for scene in sorted(labels, key=lambda r: r["img"]):
            name = scene["img"]
            i = int(Path(name).stem)
            with archive.extractfile(images[name]) as file, Image.open(BytesIO(file.read())) as image:
                if image.size != (800, 600):
                    raise ValueError(f"Unexpected OSIE image dimensions: {name}")
                points = osie_points(scene, image.size)
                canvas, box = letterbox(image.convert("RGB"), 1, side)
            fingerprint = sha256(canvas.tobytes()).digest()
            if fingerprint in seen:
                raise ValueError(f"Exact duplicate OSIE stimulus: {name}")
            seen.add(fingerprint)
            record = dict(id=Path(name).stem, box=box, source_size=(800, 600),
                          layout="landscape", fixations_xy=points)
            split = "test" if i % 10 == 1 else "val" if i % 10 == 0 else "train"
            splits[split].append((record, rgb_tensor(canvas), torch.from_numpy(fixation_grid(record, side)), torch.tensor(box)))
    return {k: CachedFrames(rows, side) for k, rows in splits.items()}


@torch.no_grad()
def fit_center(data, device):
    # Aggregate whole-image macro weights by box, without reading held-out labels.
    boxes, ids, frequencies = torch.unique(data.boxes, dim=0, return_inverse=True, return_counts=True)
    valid, prior = geometry(boxes.to(device), data.side)
    observations = torch.zeros_like(prior)
    labels = data.labels.to(device)
    observations.index_add_(0, ids.to(device), labels / labels.sum((1, 2), keepdim=True))
    target = (observations * prior).sum()
    weight = frequencies[:, None, None].to(device)
    lo, hi = 0., 50.
    for _ in range(18):
        mid = (lo + hi) / 2
        expected = (spatial_log_probs(mid * prior, valid).exp() * prior * weight).sum()
        if expected < target:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


def fit(model, data, device, epochs, lr, batch):
    torch.manual_seed(SEED)
    model.train()
    model.center_gain.fill_(fit_center(data, device))
    model.content_gain.fill_(1.)
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=0.02)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, epochs, eta_min=lr * 0.1)
    losses = []
    for _ in range(epochs):
        total = torch.zeros((), device=device)
        for rgb, labels, boxes, _ in DataLoader(data, batch_size=batch, shuffle=True):
            rgb, labels, boxes = (v.to(device) for v in (rgb, labels, boxes))
            flip = torch.rand(len(rgb), device=device) < 0.5
            rgb = torch.where(flip[:, None, None, None], rgb.flip(-1), rgb)
            labels = torch.where(flip[:, None, None], labels.flip(-1), labels)
            boxes[:, 0] = torch.where(flip, data.side - boxes[:, 0] - boxes[:, 2], boxes[:, 0])
            valid, prior = geometry(boxes, data.side)
            loss = nll(model(rgb, valid, prior), labels, valid).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2., error_if_nonfinite=True)
            optimizer.step()
            total += loss.detach() * len(rgb)
        schedule.step()
        losses.append(total.item() / len(data))
    return losses


@torch.inference_mode()
def calibrate(model, development, device, batch):
    model.eval()
    losses = torch.zeros(11, device=device)
    for rgb, labels, boxes, _ in DataLoader(development, batch_size=batch):
        rgb, labels, boxes = (v.to(device) for v in (rgb, labels, boxes))
        valid, prior = geometry(boxes, development.side)
        evidence, _ = model.visual_scores(rgb)
        for i in range(len(losses)):
            pred = spatial_log_probs(prior * model.center_gain + (i / 10) * evidence, valid)
            losses[i] += nll(pred, labels, valid).sum()
    model.content_gain.fill_(int(losses.argmin()) / 10)
    return (losses / len(development)).tolist()


def evaluate(models, data, device, batch, reference=None):
    def candidates(rgb, boxes, valid, prior):
        results = {}
        for name, model in models.items():
            results[name] = model(rgb, valid, prior)
            results[name + "_center_only"] = spatial_log_probs(model.center_gain * prior, valid)
        if reference:
            results["deepgaze_iie"] = reference(rgb, boxes, valid)
        return results

    return evaluate_candidates(candidates, DataLoader(data, batch_size=batch), device)


def save(out, name, model, side, provenance, device):
    path = out / (name + ".pt")
    torch.save(dict(architecture=ARCH, target="single_frame_fixation", side=side,
                    model=model.state_dict(), provenance=provenance), path)
    return load_static(path, device)[0]


def run(args):
    device = torch.device(args.device)
    train = Frames(TRAIN, "train")
    dev = Frames(DEV, "val", "portrait")
    tests = [Frames(path, "test", "portrait") for path in TESTS]
    check_holdout(TRAIN, dev, *tests)
    check_sources(SOURCES, SimpleNamespace(records=dev.records + [r for ds in tests for r in ds.records]), [TRAIN])
    train, dev, test = cache_frames([train]), cache_frames([dev]), cache_frames(tests)
    args.out.mkdir(parents=True, exist_ok=False)
    torch.manual_seed(SEED)
    models, histories = {}, {}
    protocol = dict(seed=SEED, epochs=args.epochs, pretrain_epochs=args.pretrain_epochs, batch_size=args.batch,
                    crowd_manifests={str(p): file_digest(p) for p in [TRAIN, DEV, *TESTS]},
                    osie_revision=REV if args.osie else None, teacher=None)
    print(f"CrowdSAL: {len(train)} train, {len(dev)} dev, {len(test)} seen-in-prior-studies held-out", flush=True)
    if args.osie:
        osie = load_osie(args.osie, train.side)
        protocol["osie_sha256"] = {p: file_digest(args.osie / p) for p in ("fixations.mat", "osie-stimuli.tar")}
        model = StaticDeAttention().to(device)
        pretrain = fit(model, osie["train"], device, args.pretrain_epochs, 0.001, args.batch)
        histories["osie_pretrained"] = dict(train_nll=pretrain, dev_nll_grid=calibrate(model, osie["val"], device, args.batch))
        models["osie_pretrained"] = save(args.out, "osie_pretrained", model, train.side, protocol, device)
        osie_test = evaluate(models, osie["test"], device, args.batch)
        counts = {s: len(ds) for s, ds in osie.items()}
        print(f"OSIE {counts}: {osie_test['osie_pretrained']['all']}", flush=True)
        del osie
    else:
        counts, osie_test = None, None

    torch.manual_seed(SEED)
    scratch = StaticDeAttention().to(device)
    adapted = deepcopy(models["osie_pretrained"]) if args.osie else None
    branches = [("scratch", scratch)]
    if adapted is not None:
        branches.append(("osie_adapted", adapted))
    for name, model in branches:
        losses = fit(model, train, device, args.epochs, 0.0007, args.batch)
        calibration = calibrate(model, dev, device, args.batch)
        histories[name] = dict(train_nll=losses, dev_nll_grid=calibration)
        models[name] = save(args.out, name, model, train.side, protocol, device)
        print(f"{name}: dev={min(calibration):.4f}, evidence gain={model.content_gain.item():.1f}", flush=True)

    reference = None
    if args.iie:
        from deepgaze_reference import DeepGazeReference
        reference = DeepGazeReference(Path("weights/deepgaze2e.pth"), Path("weights/centerbias_mit1003.npy"), device)
    heldout = evaluate(models, test, device, args.batch, reference)
    report = dict(protocol=protocol, train_videos=len(train), development_videos=len(dev),
                  heldout_ids=[r["id"] for r in test.records], osie_splits=counts, osie_test=osie_test,
                  history=histories, heldout=heldout,
                  estimated_gains={k: dict(center=m.center_gain.item(), image=m.content_gain.item()) for k, m in models.items()})
    (args.out / "report.json").write_text(json.dumps(report, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({k: v["all"] for k, v in heldout.items()}, indent=2), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--osie", type=Path, nargs="?", const=OSIE)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--epochs", type=int, default=16)
    parser.add_argument("--pretrain-epochs", type=int, default=16)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cuda")
    parser.add_argument("--iie", action="store_true")
    args = parser.parse_args()
    if min(args.batch, args.epochs, args.pretrain_epochs) < 1:
        parser.error("Expected positive batch size and epoch counts")
    run(args)
