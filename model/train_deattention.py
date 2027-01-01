"""Train DeAttention from random initialization on the private SalTempto conversion."""
import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from deattention import ARCH, OUTPUTS, DeAttention, frame_tensor, load_checkpoint
from fetch_saltempto import INCOMPLETE, REPO, REV, ROOT, WINDOWS


LONG_EDGE = 256
LOSS_WEIGHTS = (0.15, 0.25, 0.60)


def split_ids(root):
    train, val = [(root / f"{s}_videos.txt").read_text(encoding="utf-8").split() for s in ("train", "val")]
    if len(train) != 204 or len(val) != 10 or len(set(train + val)) != 214 or not INCOMPLETE <= set(train):
        raise ValueError("Unexpected or overlapping SalTempto split")
    return [v for v in train if v not in INCOMPLETE], val


def fixation_target(mask, shape):
    if mask.shape != (360, 640) or not np.isin(mask, [0, 255]).all():
        raise ValueError("Expected a 640x360 binary fixation map")
    y, x = np.nonzero(mask)
    if not len(y):
        raise ValueError("Empty fixation map")
    h, w = shape
    rows = ((y + 0.5) * h / mask.shape[0]).astype(int)
    cols = ((x + 0.5) * w / mask.shape[1]).astype(int)
    counts = np.bincount(rows * w + cols, minlength=h * w).reshape(h, w)
    return torch.from_numpy(counts).float() / len(x)


def load_data(root, ids):
    frames, targets, seen = [], [], {}
    digest = hashlib.sha256()
    for video in ids:
        folder = root / "annotation" / video
        with Image.open(folder / "images/0001.png") as image:
            if image.size != (640, 360):
                raise ValueError(f"Unexpected dimensions: {video}")
            rgb = frame_tensor(image, 1, LONG_EDGE)
        key = hashlib.sha256(rgb.numpy().tobytes()).digest()
        if key in seen:
            raise ValueError(f"Duplicate input: {video} and {seen[key]}")
        seen[key] = video
        masks = []
        for i in WINDOWS:
            path = folder / "fixation" / f"{i:04d}.png"
            with Image.open(path) as mask:
                try:
                    masks.append(fixation_target(np.asarray(mask), rgb.shape[-2:]))
                except ValueError as exc:
                    raise ValueError(f"{path}: {exc}") from exc
        frames.append(rgb)
        targets.append(torch.stack(masks))
        digest.update(video.encode() + key + targets[-1].numpy().tobytes())
    return torch.stack(frames), torch.stack(targets), digest.hexdigest()


def fit(images, labels, args):
    torch.manual_seed(args.seed)
    model = DeAttention().to(images.device)
    model.fit_prior(labels)
    weights = labels.new_tensor(LOSS_WEIGHTS)
    optimizer = torch.optim.AdamW(model.parameters(), lr=0.001, weight_decay=0.01)
    schedule = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, args.epochs, eta_min=0.00005)
    history = []
    for _ in range(args.epochs):
        total = labels.new_zeros(())
        for index in torch.randperm(len(images), device=images.device).split(args.batch_size):
            x, y = images[index], labels[index]
            flip = torch.rand((len(x), 1, 1, 1), device=x.device) < 0.5
            x = torch.where(flip, x.flip(-1), x)
            y = torch.where(flip, y.flip(-1), y)
            logp = model(x)
            loss = -(weights * (y * logp).sum((-2, -1))).sum(1).mean()
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0, error_if_nonfinite=True)
            optimizer.step()
            total += loss.detach() * len(x)
        schedule.step()
        history.append(total.item() / len(images))
    return model.eval(), history


@torch.no_grad()
def calibrate(base, raw, labels):
    """Minimize log loss on [0,1] for each window by bisecting its monotone derivative."""
    residual = raw - base
    observed = (labels * residual).sum((-2, -1)).mean(0)
    lo, hi = torch.zeros_like(observed), torch.ones_like(observed)
    for _ in range(18):
        mid = (lo + hi) / 2
        logits = base + residual * mid[:, None, None]
        prob = logits.flatten(2).softmax(2).view_as(raw)
        derivative = (prob * residual).sum((-2, -1)).mean(0) - observed
        lo, hi = torch.where(derivative < 0, mid, lo), torch.where(derivative < 0, hi, mid)
    return torch.where(lo == 0, lo, torch.where(hi == 1, hi, (lo + hi) / 2))


def fit_calibrated(images, labels, args):
    model, history = fit(images, labels, args)
    if args.calibrate:
        # All inner folds come only from the current outer training partition.
        base, raw = torch.empty_like(labels), torch.empty_like(labels)
        indices = np.arange(len(images))
        folds = np.array_split(np.random.default_rng(args.seed + 1).permutation(indices), 3)
        for held in folds:
            used = np.setdiff1d(indices, held)
            inner, _ = fit(images[used], labels[used], args)
            with torch.no_grad():
                base[held] = inner.prior(*images.shape[-2:])
                raw[held] = torch.cat([inner(b) for b in images[held].split(args.batch_size)])
        model.strength.copy_(calibrate(base, raw, labels))
    return model, history


@torch.inference_mode()
def evaluate(model, images, labels, ids, batch_size):
    if len(ids) < 2:
        raise ValueError("At least two videos are needed for the mismatched-image control")
    logp = torch.cat([model(chunk) for chunk in images.split(batch_size)])
    prior = model.prior(*images.shape[-2:])
    # All wrong pairings in this fold, excluding the diagonal; no permutation seed.
    score = torch.einsum("nthw,mthw->tnm", labels, logp)
    correct = score.diagonal(dim1=1, dim2=2)
    wrong = (score.sum(2) - correct) / (len(ids) - 1)
    center = (labels * prior).sum((-2, -1)).T
    density = logp.exp()
    std, mean = torch.std_mean(density, dim=(-2, -1), correction=0, keepdim=True)
    nss = (labels * ((density - mean) / std.clamp_min(1e-12))).sum((-2, -1)).T
    values = {"nll": -correct, "center_nll": -center, "nss": nss,
              "bits_vs_fitted_center": (correct - center) / math.log(2),
              "bits_vs_wrong_image": (correct - wrong) / math.log(2)}
    arrays = {k: v.cpu().tolist() for k, v in values.items()}
    return {vid: {name: {k: v[t][i] for k, v in arrays.items()} for t, name in enumerate(OUTPUTS)}
            for i, vid in enumerate(ids)}


def summarize(rows):
    return {phase: {k: float(np.mean([row[phase][k] for row in rows.values()]))
                    for k in next(iter(rows.values()))[phase]} for phase in OUTPUTS}


def run(args):
    train, val = split_ids(args.root)
    x, y, digest = load_data(args.root, train + val)
    device = torch.device(args.device)
    x, y = x.to(device), y.to(device)
    args.out.mkdir(parents=True, exist_ok=False)
    n = len(train)
    protocol = dict(architecture=ARCH, outputs=OUTPUTS, long_edge=LONG_EDGE, dataset=REPO, revision=REV,
                    input_and_target_sha256=digest, windows=WINDOWS, loss_weights=LOSS_WEIGHTS,
                    seed=args.seed, epochs=args.epochs, batch_size=args.batch_size,
                    initial_weights="random", teacher=None, train=train, validation=val,
                    excluded=sorted(INCOMPLETE), calibration_folds=3 if args.calibrate else 0)
    print(f"Train {n}, validation {len(val)}, device {device}", flush=True)
    # Fixed duration, no checkpoint selection. Refit the null model inside every fold.
    folds = np.array_split(np.random.default_rng(args.seed).permutation(n), 5)
    oof, fold_reports = {}, []
    for j, held in enumerate(folds):
        fit_idx = np.setdiff1d(np.arange(n), held)
        model, history = fit_calibrated(x[fit_idx], y[fit_idx], args)
        ids = [train[i] for i in held]
        rows = evaluate(model, x[held], y[held], ids, args.batch_size)
        oof.update(rows)
        fold_reports.append(dict(held_out=ids, train_loss=history, strength=model.strength.tolist(),
                                 metrics=summarize(rows)))
        print(f"Fold {j + 1}/5: {summarize(rows)['exploration']}", flush=True)
    if set(oof) != set(train) or sum(map(len, folds)) != n:
        raise RuntimeError("Invalid fold coverage")
    model, history = fit_calibrated(x[:n], y[:n], args)
    checkpoint = args.out / "deattention.pt"
    torch.save({**protocol, "model": model.state_dict()}, checkpoint)
    reloaded, _ = load_checkpoint(checkpoint, device)
    validation = evaluate(reloaded, x[n:], y[n:], val, args.batch_size)
    report = dict(protocol=protocol, parameters=sum(p.numel() for p in model.parameters()),
                  train_loss=history, center_mixture=model.mixture.tolist(), strength=model.strength.tolist(),
                  folds=fold_reports, oof=summarize(oof), validation=summarize(validation))
    for name, data in [("report", report), ("per-video", {"oof": oof, "validation": validation})]:
        (args.out / f"{name}.json").write_text(json.dumps(data, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({k: report[k] for k in ["parameters", "oof", "validation"]}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=ROOT)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--epochs", type=int, default=20)
    parser.add_argument("--batch-size", type=int, default=12)
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--calibrate", action="store_true", help="Fit evidence strength by inner 3-fold CV")
    parser.add_argument("--device", choices=["cuda", "cpu"], default="cuda" if torch.cuda.is_available() else "cpu")
    args = parser.parse_args()
    if min(args.epochs, args.batch_size) < 1:
        parser.error("Use positive epochs and batch size")
    run(args)
