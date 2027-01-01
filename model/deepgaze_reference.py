from collections import OrderedDict
from unittest.mock import patch

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


class NormalizeRGB(nn.Module):
    def __init__(self):
        super().__init__()
        self.register_buffer("mean", torch.tensor([.485, .456, .406]).view(1, 3, 1, 1), persistent=False)
        self.register_buffer("std", torch.tensor([.229, .224, .225]).view(1, 3, 1, 1), persistent=False)

    def forward(self, rgb):
        return (rgb / 255 - self.mean) / self.std


class DeepGazeReference:
    def __init__(self, weights, centerbias, device):
        from deepgaze_pytorch import deepgaze2e
        from deepgaze_pytorch.features.efficientnet_pytorch import EfficientNet
        from torchvision.models import densenet201, resnet50, resnext50_32x4d

        state = torch.load(weights, weights_only=True, map_location="cpu")
        builders = {
            "RGBShapeNetC": lambda: nn.Sequential(OrderedDict(module=resnet50(weights=None))),
            "RGBEfficientNetB5": lambda: EfficientNet.from_name("efficientnet-b5"),
            "RGBDenseNet201": lambda: densenet201(weights=None),
            "RGBResNext50": lambda: resnext50_32x4d(weights=None),
        }

        def offline_feature_factory(name):
            builder = builders[name.rsplit(".", 1)[-1]]
            return lambda: nn.Sequential(NormalizeRGB(), builder())

        # The release already contains the backbones; avoid four legacy downloads during construction.
        with patch.object(deepgaze2e, "import_class", side_effect=offline_feature_factory):
            self.model = deepgaze2e.DeepGazeIIE(pretrained=False)
        self.model.load_state_dict(state, strict=True)
        self.model.requires_grad_(False).to(device).eval()
        self.prior = None
        if centerbias is not None:
            prior = np.load(centerbias, allow_pickle=False)
            if prior.ndim != 2 or not prior.size or not np.isfinite(prior).all():
                raise ValueError("Expected a finite 2D array of center prior log densities")
            self.prior = torch.as_tensor(prior, device=device, dtype=torch.float32)[None, None]

    @torch.inference_mode()
    def __call__(self, image, boxes, valid):
        return self.log_density(image, boxes, valid)

    def log_density(self, image, boxes, valid, prior_gain=1.0):
        output = torch.full_like(valid, -torch.inf, dtype=torch.float32)
        for i, (left, top, w, h) in enumerate(boxes.tolist()):
            crop = image[i:i + 1, :, top:top + h, left:left + w].float()
            size = (max(32, round(512 * h / max(w, h))), max(32, round(512 * w / max(w, h))))
            rgb = F.interpolate(crop, size, mode="bilinear", align_corners=False)
            prior = rgb.new_zeros((1, *size)) if self.prior is None else F.interpolate(self.prior, size, mode="nearest")[:, 0]
            prior = prior - prior.logsumexp(dim=(1, 2), keepdim=True)
            # A shared gain on this input scales every finalizer's center-bias weight.
            probability = self.model(rgb, prior * prior_gain).reshape(1, 1, *size).exp()
            p = F.interpolate(probability, (h, w), mode="area")[0, 0].clamp_min(1e-30)
            if not torch.isfinite(p).all():
                raise RuntimeError("DeepGaze returned a non-finite density")
            output[i, top:top + h, left:left + w] = (p / p.sum()).log()
        return output
