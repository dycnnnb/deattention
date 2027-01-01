"""Predict a single spatial fixation probability map from a short video's first RGB frame."""
import argparse
from pathlib import Path

import torch

from deattention import VisualEvidence
from firstframe import geometry, rgb_tensor, save_probability, spatial_log_probs, grid_size
from prepare import first_frame, letterbox


ARCH = "deattention-static-v2"


class StaticDeAttention(VisualEvidence):
    def __init__(self):
        super().__init__()
        self.register_buffer("center_gain", torch.ones(()))
        self.register_buffer("content_gain", torch.ones(()))

    def forward(self, rgb, valid, prior):
        evidence, _ = self.visual_scores(rgb)
        return spatial_log_probs(self.center_gain * prior + self.content_gain * evidence, valid)


def load_static(path, device):
    checkpoint = torch.load(path, weights_only=True, map_location="cpu")
    if checkpoint["architecture"] != ARCH or checkpoint["target"] != "single_frame_fixation":
        raise ValueError("Expected a static DeAttention checkpoint")
    model = StaticDeAttention()
    model.load_state_dict(checkpoint["model"], strict=True)
    return model.to(device).eval(), checkpoint["side"]


@torch.inference_mode()
def predict_static(checkpoint, input_path, output, grid, device):
    model, side = load_static(checkpoint, device)
    image, _, ratio = first_frame(input_path)
    canvas, box = letterbox(image, ratio, side)
    valid, prior = geometry(torch.tensor([box], device=device), side)
    prediction = model(rgb_tensor(canvas)[None].to(device), valid, prior)
    save_probability(prediction, box, image, ratio, grid, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--grid", type=grid_size)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    args = parser.parse_args()
    predict_static(args.checkpoint, args.input, args.out, args.grid, args.device)
