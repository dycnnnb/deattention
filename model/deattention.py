"""DeAttention v1. A single RGB image in, three time-window densities out."""
import argparse
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


ARCH = "deattention-release-v1"
OUTPUTS = ("onset", "transition", "exploration")
SCALES = (0.014, 0.03, 0.06, 0.13, 0.26, 0.50)
ANCHOR_SCALES = 3


def spatial_basis(h, w, device):
    y = (torch.arange(h, device=device) + 0.5 - h / 2) / min(w, h)
    x = (torch.arange(w, device=device) + 0.5 - w / 2) / min(w, h)
    r2 = y[:, None].square() + x.square()
    scale = torch.tensor(SCALES, device=device)[:, None, None]
    gaussian = (-0.5 * r2 / scale.square()).flatten(1).softmax(1)
    return torch.cat([gaussian, gaussian.new_full((1, h * w), 1 / (h * w))])


def block(inputs, outputs, stride=1):
    return nn.Sequential(nn.Conv2d(inputs, outputs, 3, stride, 1, bias=False),
                         nn.GroupNorm(4, outputs), nn.SiLU())


class VisualEvidence(nn.Module):
    def __init__(self):
        super().__init__()
        self.detail = nn.Sequential(block(3, 16, 2), block(16, 24, 2), block(24, 24))
        self.scene = nn.Sequential(block(24, 40, 2), block(40, 40), block(40, 64, 2), block(64, 64))
        self.projection = nn.Conv2d(64, 24, 1)
        self.evidence = nn.Sequential(block(72, 24), nn.Conv2d(24, 1, 1, bias=False))
        nn.init.zeros_(self.evidence[-1].weight)

    def visual_scores(self, rgb):
        local = self.detail(rgb.float() / 127.5 - 1)
        context = self.scene(local)
        coarse = F.interpolate(self.projection(context), local.shape[-2:], mode="bilinear", align_corners=False)
        scores = self.evidence(torch.cat([local, coarse, local - coarse], dim=1))
        return F.interpolate(scores, rgb.shape[-2:], mode="bilinear", align_corners=False)[:, 0], context


class DeAttention(VisualEvidence):
    def __init__(self):
        super().__init__()
        self.release = nn.Sequential(nn.AdaptiveAvgPool2d(1), nn.Conv2d(64, 1, 1))
        self.register_buffer("mixture", torch.ones(len(OUTPUTS), len(SCALES) + 1) / (len(SCALES) + 1))
        self.register_buffer("strength", torch.ones(len(OUTPUTS)))
        nn.init.zeros_(self.release[-1].weight)
        nn.init.zeros_(self.release[-1].bias)

    @torch.no_grad()
    def fit_prior(self, labels):
        """Fit the image-independent null model by EM, weighting clips equally."""
        if labels.ndim != 4 or labels.shape[1] != len(OUTPUTS) or not len(labels):
            raise ValueError("Expected nonempty N x 3 x H x W labels")
        flat = labels.float().flatten(2)
        mass = flat.sum(2, keepdim=True)
        if not torch.isfinite(flat).all() or (flat < 0).any() or (mass <= 0).any():
            raise ValueError("Every window must contain valid fixation pixels")
        target = (flat / mass).sum(0)
        basis = spatial_basis(*labels.shape[-2:], labels.device)
        weights = torch.full_like(self.mixture, 1 / len(basis))
        for _ in range(60):
            # A small pseudocount keeps a nonzero uniform component for unseen tails.
            expected = weights * ((target / (weights @ basis)) @ basis.T) + 0.1
            weights = expected / expected.sum(1, keepdim=True)
        self.mixture.copy_(weights)

    def components(self, h, w):
        basis = spatial_basis(h, w, self.mixture.device)
        k = ANCHOR_SCALES
        anchor = self.mixture[:, :k] @ basis[:k]
        search = self.mixture[:, k:] @ basis[k:]
        return anchor.view(-1, h, w), search.view(-1, h, w)

    def prior(self, h, w):
        anchor, search = self.components(h, w)
        return (anchor + search).log()

    def forward(self, rgb):
        """B x 3 x H x W RGB in [0,255] -> B x 3 x H x W log-probabilities."""
        h, w = rgb.shape[-2:]
        scores, context = self.visual_scores(rgb)
        anchor, search = self.components(h, w)
        # Image evidence redistributes only the search component. A separate scalar
        # shifts the odds of leaving the anchor, shared across all three windows.
        conditional = (search.log() + scores[:, None]).flatten(2).softmax(2).view(-1, len(OUTPUTS), h, w)
        search_mass = search.sum((-2, -1), keepdim=True) * (2 * self.release(context).tanh()).exp()
        density = anchor + search_mass * conditional
        raw = (density / density.sum((-2, -1), keepdim=True)).clamp_min(1e-30).log()
        if self.training:
            return raw
        baseline = (anchor + search).log()
        logits = torch.lerp(baseline, raw, self.strength[:, None, None])
        return logits.flatten(2).log_softmax(2).view_as(raw)


def load_checkpoint(path, device):
    ckpt = torch.load(path, map_location="cpu", weights_only=True)
    if ckpt["architecture"] != ARCH or tuple(ckpt["outputs"]) != OUTPUTS:
        raise ValueError("Incompatible DeAttention checkpoint")
    model = DeAttention()
    # The original, uncalibrated v1 checkpoint predates the strength buffer.
    if not ckpt.get("calibration_folds", 0):
        ckpt["model"].setdefault("strength", torch.ones(len(OUTPUTS)))
    model.load_state_dict(ckpt["model"], strict=True)
    return model.to(device).eval(), ckpt["long_edge"]


def frame_tensor(image, ratio, long_edge):
    import numpy as np
    from PIL import Image

    scale = long_edge / max(image.width * ratio, image.height)
    size = (max(1, round(image.width * ratio * scale)), max(1, round(image.height * scale)))
    resized = image.convert("RGB").resize(size, Image.Resampling.BILINEAR)
    return torch.from_numpy(np.array(resized)).permute(2, 0, 1)


@torch.inference_mode()
def predict(checkpoint, path, output, device, grid=None):
    import numpy as np
    from prepare import first_frame

    model, edge = load_checkpoint(checkpoint, device)
    image, _, ratio = first_frame(path)
    rgb = frame_tensor(image, ratio, edge)[None].to(device)
    w, h = grid or (max(1, round(image.width * ratio)), image.height)
    mass = F.interpolate(model(rgb).exp(), (h, w), mode="bilinear", align_corners=False)[0]
    mass = mass / mass.sum((-2, -1), keepdim=True)
    with output.open("xb") as stream:
        np.savez_compressed(stream, **dict(zip(OUTPUTS, mass.cpu().numpy())))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--device", choices=["cpu", "cuda"], default="cpu")
    parser.add_argument("--grid", type=int, nargs=2, metavar=("WIDTH", "HEIGHT"))
    args = parser.parse_args()
    if args.grid and min(args.grid) <= 0:
        parser.error("Grid dimensions must be positive")
    predict(args.checkpoint, args.input, args.out, args.device, args.grid)
