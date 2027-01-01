import argparse
import json
import math
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F
from torch.utils.data import DataLoader, Dataset

from distillation import TeacherCache, file_digest, teacher_kl
from prepare import first_frame, fixation_grid, letterbox


def device_for(requested):
    if requested == "auto":
        requested = "cuda" if torch.cuda.is_available() else "cpu"
    return torch.device(requested)


def rgb_tensor(image):
    return torch.from_numpy(np.array(image, dtype=np.uint8)).permute(2, 0, 1)


def geometry(boxes, side):
    xs = torch.arange(side, device=boxes.device)[None, None, :]
    ys = xs.transpose(1, 2)
    left, top, width, height = (col[:, None, None] for col in boxes.unbind(dim=1))
    valid = (xs >= left) & (xs < left + width) & (ys >= top) & (ys < top + height)
    x = (xs - left + 0.5) / width - 0.5
    y = (ys - top + 0.5) / height - 0.5
    prior = -0.5 * (x.square() + y.square()) / 0.27**2
    return valid, prior


def spatial_log_probs(scores, valid):
    scores = scores.float().masked_fill(~valid, -torch.inf)
    return scores.flatten(1).log_softmax(dim=1).reshape_as(scores)


def nll(logp, counts, valid):
    return -(logp.masked_fill(~valid, 0) * counts).sum((1, 2)) / counts.sum((1, 2))


class FirstFrameNet(nn.Module):
    def __init__(self, *, pretrained=False):
        super().__init__()
        from torchvision.models import ResNet18_Weights, resnet18

        backbone = resnet18(weights=ResNet18_Weights.DEFAULT if pretrained else None)
        self.stem = nn.Sequential(backbone.conv1, backbone.bn1, backbone.relu, backbone.maxpool,
                                  backbone.layer1, backbone.layer2)
        self.context = backbone.layer3
        self.readout = nn.Sequential(nn.Conv2d(384, 64, 1), nn.GroupNorm(8, 64), nn.SiLU(),
                                     nn.Conv2d(64, 32, 3, padding=1), nn.SiLU(), nn.Conv2d(32, 1, 1))
        self.center_weight = nn.Parameter(torch.ones(()))
        self.register_buffer("mean", torch.tensor([.485, .456, .406]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("std", torch.tensor([.229, .224, .225]).view(1, 3, 1, 1), persistent=False)

    def freeze_encoder(self):
        for stage in (self.stem, self.context):
            stage.requires_grad_(False).eval()

    def content_logits(self, image):
        features = self.stem((image.float() / 255 - self.mean) / self.std)
        context = F.interpolate(self.context(features), features.shape[-2:], mode="bilinear", align_corners=False)
        logits = self.readout(torch.cat((features, context), dim=1))
        return F.interpolate(logits, image.shape[-2:], mode="bilinear", align_corners=False)[:, 0]

    def forward(self, image, valid, prior):
        return spatial_log_probs(self.content_logits(image) + self.center_weight * prior, valid)


class Frames(Dataset):
    def __init__(self, manifest, split, layout="all"):
        self.root = manifest.parent
        data = json.loads(manifest.read_text(encoding="utf-8"))
        if data.get("source") != "CrowdSAL":
            raise ValueError("Expected a prepared CrowdSAL manifest")
        self.side = data["side"]
        self.records = [r for r in data["records"] if r["split"] == split and
                        (layout == "all" or r["layout"] == layout)]
        if not self.records:
            raise ValueError(f"No usable {split}/{layout} samples in {manifest}")

    def __len__(self):
        return len(self.records)

    def __getitem__(self, index):
        r = self.records[index]
        with Image.open(self.root / r["image"]) as image:
            rgb = rgb_tensor(image.convert("RGB"))
        return rgb, torch.from_numpy(fixation_grid(r, self.side)), torch.tensor(r["box"]), index


def metrics(logp, counts, valid, center_logp):
    p, points = logp[valid].exp(), counts[valid]
    sd = p.std(unbiased=False).clamp_min(1e-12)
    loss = -(logp[valid] * points).sum() / points.sum()
    ig = ((logp[valid] - center_logp[valid]) * points).sum() / points.sum() / math.log(2)
    nss = (((p - p.mean()) / sd) * points).sum() / points.sum()
    # Smooth the sparse fixation histogram in the model grid for CC, not for NLL/NSS.
    sigma = counts.shape[-1] / 64
    extent = math.ceil(3 * sigma)
    radius = torch.arange(-extent, extent + 1, device=p.device, dtype=p.dtype)
    kernel = (-0.5 * (radius / sigma).square()).softmax(dim=0)
    smooth = F.conv2d(counts[None, None], (kernel[:, None] * kernel)[None, None], padding=extent)[0, 0][valid]
    a, b = p - p.mean(), smooth - smooth.mean()
    cc = a.dot(b) / (a.norm() * b.norm()).clamp_min(1e-15)
    return dict(zip(("nll", "ig_bits_vs_center", "nss", "cc"), (loss.item(), ig.item(), nss.item(), cc.item())))


@torch.inference_mode()
def evaluate(model, loader, device, reference=None):
    model.eval()

    def predict_batch(image, boxes, valid, prior):
        predictions = {"firstframe": model(image, valid, prior)}
        if reference is not None:
            predictions["deepgaze_iie"] = reference(image, boxes, valid)
        return predictions

    return evaluate_candidates(predict_batch, loader, device)


@torch.inference_mode()
def evaluate_candidates(predict_batch, loader, device):
    totals = {}
    for image, counts, boxes, indexes in loader:
        image, counts, boxes = (t.to(device) for t in (image, counts, boxes))
        valid, prior = geometry(boxes, loader.dataset.side)
        center = spatial_log_probs(prior, valid)
        candidates = {"center": center, **predict_batch(image, boxes, valid, prior)}
        for name, predictions in candidates.items():
            for j, index in enumerate(indexes.tolist()):
                r = loader.dataset.records[index]
                result = metrics(predictions[j], counts[j], valid[j], center[j])
                for layout in ("all", r["layout"]):
                    group = totals.setdefault(name, {}).setdefault(layout, {"videos": 0})
                    group["videos"] += 1
                    for key, value in result.items():
                        group[key] = group.get(key, 0.0) + value
    return {model_name: {layout: {k: v if k == "videos" else v / sums["videos"]
                                  for k, v in sums.items()} for layout, sums in groups.items()}
            for model_name, groups in totals.items()}


def train(args):
    torch.manual_seed(args.seed)
    device = device_for(args.device)
    training = Frames(args.manifest, "train", args.layout)
    validation = Frames(args.manifest, "val", args.layout)
    train_loader = DataLoader(training, batch_size=args.batch_size, shuffle=True)
    val_loader = DataLoader(validation, batch_size=args.batch_size)
    manifest_hash = file_digest(args.manifest)
    teacher = TeacherCache(args.teacher_cache, manifest_hash, training) if args.teacher_cache else None
    teacher_weight = args.teacher_weight if args.teacher_weight is not None else 0.75
    torch.hub.set_dir(str(Path(__file__).resolve().parent / "weights" / "torch" / "hub"))
    args.out.mkdir(parents=True, exist_ok=False)
    model = FirstFrameNet(pretrained=not args.from_scratch).to(device)
    if not args.from_scratch:
        model.freeze_encoder()
    optimizer = torch.optim.AdamW((p for p in model.parameters() if p.requires_grad), lr=args.lr)
    distillation = None if teacher is None else {
        "teacher_weight": teacher_weight, "teacher_weights_sha256": teacher.metadata["weights_sha256"],
        "centerbias_sha256": teacher.metadata["centerbias_sha256"],
    }
    best, history = float("inf"), []
    for epoch in range(1, args.epochs + 1):
        model.train()
        if not args.from_scratch:
            model.freeze_encoder()
        train_loss, train_kl = 0.0, 0.0
        for image, counts, boxes, indexes in train_loader:
            image, counts, boxes = (t.to(device) for t in (image, counts, boxes))
            valid, prior = geometry(boxes, training.side)
            logp = model(image, valid, prior)
            hard_loss = nll(logp, counts, valid).mean()
            loss = hard_loss
            if teacher is not None:
                kl = teacher_kl(logp, teacher.batch(indexes).to(device), valid).mean()
                loss = (1 - teacher_weight) * hard_loss + teacher_weight * kl
                train_kl += kl.item() * len(image)
            if not torch.isfinite(loss):
                raise RuntimeError("Non-finite training loss")
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            optimizer.step()
            train_loss += hard_loss.item() * len(image)
        score = evaluate(model, val_loader, device)
        row = {"epoch": epoch, "train_nll": train_loss / len(training), "val": score}
        if teacher is not None:
            row["train_teacher_kl"] = train_kl / len(training)
        history.append(row)
        print(json.dumps(row), flush=True)
        val_nll = score["firstframe"]["all"]["nll"]
        if val_nll < best:
            best = val_nll
            torch.save({"model": model.state_dict(), "side": training.side, "seed": args.seed,
                        "layout": args.layout, "epoch": epoch, "manifest_sha256": manifest_hash,
                        "pretrained_encoder": not args.from_scratch, "distillation": distillation},
                       args.out / "best.pt")
    (args.out / "training.json").write_text(json.dumps(history, indent=2), encoding="utf-8")


def load_model(path, device):
    checkpoint = torch.load(path, weights_only=True, map_location="cpu")
    model = FirstFrameNet().to(device).eval()
    model.load_state_dict(checkpoint["model"])
    return model, checkpoint["side"]


def evaluate_cli(args):
    device = device_for(args.device)
    model, side = load_model(args.checkpoint, device)
    data = Frames(args.manifest, args.split, args.layout)
    if data.side != side:
        raise ValueError(f"Checkpoint requires side={side}, manifest has side={data.side}")
    reference = None
    if args.deepgaze_weights:
        from deepgaze_reference import DeepGazeReference
        reference = DeepGazeReference(args.deepgaze_weights, args.centerbias, device)
    report = evaluate(model, DataLoader(data, batch_size=args.batch_size), device, reference)
    summary = {"split": args.split, "side": side, "metrics": report}
    if reference is not None:
        summary["deepgaze_centerbias"] = str(args.centerbias) if args.centerbias else "uniform"
    result = json.dumps(summary, indent=2)
    if args.out:
        with args.out.open("x", encoding="utf-8") as file:
            file.write(result + "\n")
    print(result)


@torch.inference_mode()
def predict(args):
    device = device_for(args.device)
    model, side = load_model(args.checkpoint, device)
    image, _, ratio = first_frame(args.input)
    canvas, box = letterbox(image, ratio, side)
    valid, prior = geometry(torch.tensor([box], device=device), side)
    logp = model(rgb_tensor(canvas)[None].to(device), valid, prior)
    save_probability(logp, box, image, ratio, args.grid, args.out)


def save_probability(logp, box, image, ratio, grid, output):
    left, top, w, h = box
    probability = logp[:, None, top:top + h, left:left + w].exp()
    width, height = grid or (max(1, round(image.width * ratio)), image.height)
    probability = F.interpolate(probability, (height, width), mode="bilinear", align_corners=False)[0, 0]
    probability /= probability.sum()
    with output.open("xb") as file:
        np.save(file, probability.cpu().numpy(), allow_pickle=False)
    print(f"Saved probability grid (width={width}, height={height}): {output}")


def grid_size(value):
    try:
        w, h = map(int, value.lower().split("x"))
        if min(w, h) > 0:
            return w, h
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("Expected a positive WIDTHxHEIGHT")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Train, evaluate, or apply DeAttention's first-frame baseline.")
    commands = parser.add_subparsers(dest="command", required=True)
    training, scoring, inference = (commands.add_parser(name) for name in ("train", "eval", "predict"))
    for cli in (training, scoring, inference):
        cli.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    for cli in (training, scoring):
        cli.add_argument("--manifest", type=Path, required=True)
        cli.add_argument("--batch-size", type=int, default=4)
        cli.add_argument("--layout", choices=("all", "portrait", "landscape"), default="all")
    for cli in (scoring, inference):
        cli.add_argument("--checkpoint", type=Path, required=True)
    training.add_argument("--epochs", type=int, default=10)
    training.add_argument("--lr", type=float, default=0.001)
    training.add_argument("--seed", type=int, default=42)
    training.add_argument("--from-scratch", action="store_true")
    training.add_argument("--teacher-cache", type=Path)
    training.add_argument("--teacher-weight", type=float)
    training.add_argument("--out", type=Path, required=True)
    scoring.add_argument("--split", choices=("val", "test"), default="test")
    scoring.add_argument("--out", type=Path)
    scoring.add_argument("--deepgaze-weights", type=Path)
    scoring.add_argument("--centerbias", type=Path)
    inference.add_argument("--input", type=Path, required=True)
    inference.add_argument("--out", type=Path, required=True)
    inference.add_argument("--grid", type=grid_size)
    args = parser.parse_args()
    if getattr(args, "batch_size", 1) < 1 or getattr(args, "epochs", 1) < 1 or getattr(args, "lr", 1) <= 0:
        parser.error("--batch-size, --epochs and --lr must be positive")
    if args.command == "eval" and args.centerbias and not args.deepgaze_weights:
        parser.error("--centerbias requires --deepgaze-weights")
    if args.command == "train" and args.teacher_weight is not None:
        if not args.teacher_cache or not 0 < args.teacher_weight <= 1:
            parser.error("--teacher-weight requires --teacher-cache and must be in (0, 1]")
    {"train": train, "eval": evaluate_cli, "predict": predict}[args.command](args)
