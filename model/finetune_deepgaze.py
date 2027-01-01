import argparse
import hashlib
import json
import math
from pathlib import Path

import torch
from torch.utils.data import DataLoader

from deepgaze_reference import DeepGazeReference
from firstframe import (Frames, device_for, evaluate_candidates, geometry, grid_size, nll,
                        rgb_tensor, save_probability)
from prepare import first_frame, letterbox


GAIN_LIMITS = (0.5, 2.0)
REGULARIZATION = 0.05


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def write_json(path, data):
    with path.open("x", encoding="utf-8") as file:
        json.dump(data, file, indent=2, allow_nan=False)
        file.write("\n")


def write_tuned_candidate(output, adapter, history):
    candidate = min(history[1:], key=lambda row: row["val_nll"])
    write_json(output / "candidate.json", adapter | {"epoch": candidate["epoch"],
                                                     "prior_gain": candidate["prior_gain"]})


def iter_samples(loader, device):
    for image, counts, boxes, _ in loader:
        image, counts, boxes = (value.to(device) for value in (image, counts, boxes))
        valid, _ = geometry(boxes, loader.dataset.side)
        yield image, counts, boxes, valid


@torch.inference_mode()
def validation_nll(reference, loader, device, gain):
    total = 0.0
    for image, counts, boxes, valid in iter_samples(loader, device):
        total += nll(reference.log_density(image, boxes, valid, gain), counts, valid).sum().item()
    return total / len(loader.dataset)


def finetune(args):
    device = device_for(args.device)
    train, val, test = (Frames(args.manifest, split) for split in ("train", "val", "test"))
    train_loader, val_loader = (DataLoader(data, batch_size=1) for data in (train, val))
    reference = DeepGazeReference(args.weights, args.centerbias, device)
    args.out.mkdir(parents=True, exist_ok=False)

    initial_nll = validation_nll(reference, val_loader, device, 1.0)
    best_val, best_epoch, best_gain = initial_nll, 0, 1.0
    history = [{"epoch": 0, "prior_gain": 1.0, "val_nll": initial_nll}]
    print(json.dumps(history[0]), flush=True)
    log_gain = torch.nn.Parameter(torch.zeros((), device=device))
    optimizer = torch.optim.Adam([log_gain], lr=args.lr)

    for epoch in range(1, args.epochs + 1):
        optimizer.zero_grad(set_to_none=True)
        train_nll = 0.0
        for image, counts, boxes, valid in iter_samples(train_loader, device):
            prediction = reference.log_density(image, boxes, valid, log_gain.exp())
            loss = nll(prediction, counts, valid).sum() / len(train)
            loss.backward()
            train_nll += loss.item()
        (REGULARIZATION * log_gain.square()).backward()
        if not torch.isfinite(log_gain.grad):
            raise RuntimeError("Non-finite DeepGaze gain gradient")
        optimizer.step()
        with torch.no_grad():
            log_gain.clamp_(*map(math.log, GAIN_LIMITS))
            gain = log_gain.exp().item()
        val_nll = validation_nll(reference, val_loader, device, gain)
        row = {"epoch": epoch, "prior_gain": gain, "train_nll_before_step": train_nll, "val_nll": val_nll}
        history.append(row)
        print(json.dumps(row), flush=True)
        if val_nll < best_val:
            best_val, best_epoch, best_gain = val_nll, epoch, gain

    adapter = {"kind": "deepgaze_iie_prior_gain_v1", "prior_gain": best_gain, "epoch": best_epoch,
               "side": train.side, "weights_sha256": sha256(args.weights),
               "centerbias_sha256": sha256(args.centerbias), "manifest_sha256": sha256(args.manifest)}
    write_json(args.out / "adapter.json", adapter)
    write_tuned_candidate(args.out, adapter, history)
    write_json(args.out / "training.json", {"epochs": history, "selected_epoch": best_epoch,
                                           "learning_rate": args.lr, "regularization": REGULARIZATION})

    def predict_batch(image, boxes, valid, _):
        original = reference(image, boxes, valid)
        adapted = reference.log_density(image, boxes, valid, best_gain) if best_epoch else original
        return {"deepgaze_iie": original, "deepgaze_iie_tuned": adapted}

    report = evaluate_candidates(predict_batch, DataLoader(test, batch_size=1), device)
    write_json(args.out / "test.json", {"split": "test", "selected_epoch": best_epoch,
                                       "prior_gain": best_gain, "metrics": report})
    print(json.dumps(report, indent=2))


@torch.inference_mode()
def infer(args):
    adapter = json.loads(args.adapter.read_text(encoding="utf-8"))
    if adapter.get("kind") != "deepgaze_iie_prior_gain_v1":
        raise ValueError("Not a DeepGaze IIE prior-gain adapter")
    if sha256(args.weights) != adapter["weights_sha256"] or sha256(args.centerbias) != adapter["centerbias_sha256"]:
        raise ValueError("Weights or prior do not match the adapter")
    gain = float(adapter["prior_gain"])
    if not GAIN_LIMITS[0] <= gain <= GAIN_LIMITS[1]:
        raise ValueError("Invalid DeepGaze prior gain")
    device = device_for(args.device)
    reference = DeepGazeReference(args.weights, args.centerbias, device)
    image, _, ratio = first_frame(args.input)
    side = adapter["side"]
    canvas, box = letterbox(image, ratio, side)
    boxes = torch.tensor([box], device=device)
    valid, _ = geometry(boxes, side)
    logp = reference.log_density(rgb_tensor(canvas)[None].to(device), boxes, valid, gain)
    save_probability(logp, box, image, ratio, args.grid, args.out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Fine-tune the shared center-bias gain of DeepGaze IIE.")
    commands = parser.add_subparsers(dest="command", required=True)
    fit, predict = (commands.add_parser(name) for name in ("train", "predict"))
    for command in (fit, predict):
        command.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
        command.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
        command.add_argument("--device", default="auto", choices=("auto", "cpu", "cuda"))
        command.add_argument("--out", type=Path, required=True)
    fit.add_argument("--manifest", type=Path, required=True)
    fit.add_argument("--epochs", type=int, default=8)
    fit.add_argument("--lr", type=float, default=0.065)
    predict.add_argument("--adapter", type=Path, required=True)
    predict.add_argument("--input", type=Path, required=True)
    predict.add_argument("--grid", type=grid_size)
    args = parser.parse_args()
    if args.command == "train":
        if args.epochs < 1 or not math.isfinite(args.lr) or args.lr <= 0:
            parser.error("--epochs and --lr must be positive and finite")
        finetune(args)
    else:
        infer(args)
