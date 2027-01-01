import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch
from PIL import Image

from deattention import ARCH, OUTPUTS, DeAttention, predict
from train_deattention import calibrate, evaluate, fixation_target, split_ids


class DeAttentionTests(unittest.TestCase):
    def test_cross_fitted_strength_can_reject_or_temper_image_evidence(self):
        baseline = torch.full((1, 3, 1, 2), 0.5).log()
        raw = torch.tensor([0.9, 0.1]).log().expand_as(baseline)
        target = torch.tensor([[0., 1.], [0.75, 0.25], [1., 0.]]).view_as(raw)
        torch.testing.assert_close(calibrate(baseline, raw, target), torch.tensor([0., 0.5, 1.]))
        model = DeAttention().eval()
        model.strength.zero_()
        with torch.no_grad():
            model.evidence[-1].weight.fill_(1.0)
            pred = model(torch.ones(1, 3, 32, 24))
        torch.testing.assert_close(pred[0], model.prior(32, 24))

    def test_prior_recovered_at_initialization_and_gradients_reach_both_heads(self):
        model = DeAttention()
        y = torch.zeros(2, 3, 48, 80)
        y[:, 0, 24, 40] = 1
        y[:, 1, 27, 30] = 1
        y[:, 2, 35, 18] = 1
        model.fit_prior(y)
        x = torch.randint(256, (2, 3, 48, 80), dtype=torch.uint8)
        pred = model(x)
        torch.testing.assert_close(pred, model.prior(48, 80).expand_as(pred))
        torch.testing.assert_close(pred.exp().sum((-2, -1)), torch.ones(2, 3))
        (-(pred * y).sum()).backward()
        for head in [model.evidence, model.release]:
            grad = head[-1].weight.grad
            self.assertTrue(torch.isfinite(grad).all() and grad.abs().sum() > 0)
        with self.assertRaises(ValueError):
            model.fit_prior(y * 0)

    def test_paired_control_excludes_self(self):
        class ExactPixels:
            def __call__(self, x):
                return (x.float() * 0.8 + 0.1).log()

            def prior(self, h, w):
                return torch.full((3, h, w), 0.5).log()

        y = torch.eye(2).reshape(2, 1, 1, 2).expand(-1, 3, -1, -1)
        rows = evaluate(ExactPixels(), y, y, ["a", "b"], 1)
        self.assertAlmostEqual(rows["a"]["onset"]["bits_vs_wrong_image"], np.log2(9), places=5)

    def test_mask_geometry_and_collisions(self):
        mask = np.zeros((360, 640), dtype=np.uint8)
        mask[0, :2] = 255
        mask[-1, -1] = 255
        target = fixation_target(mask, (144, 256))
        self.assertAlmostEqual(float(target[0, 0]), 2 / 3)
        self.assertAlmostEqual(float(target[-1, -1]), 1 / 3)
        with self.assertRaises(ValueError):
            fixation_target(mask.T, (144, 256))
        with self.assertRaises(ValueError):
            fixation_target(mask * 0, (144, 256))

    def test_split_rejects_leakage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            ids = [f"video_{i:04d}" for i in range(214)]
            ids[0] = "video_0217"
            (root / "train_videos.txt").write_text("\n".join(ids[:204]))
            (root / "val_videos.txt").write_text("\n".join(ids[204:]))
            train, val = split_ids(root)
            self.assertEqual((len(train), len(val)), (201, 10))
            (root / "val_videos.txt").write_text("\n".join(ids[203:-1]))
            with self.assertRaises(ValueError):
                split_ids(root)

    def test_standalone_portrait_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            image = root / "first.png"
            Image.new("RGB", (45, 80)).save(image)
            weights, output = root / "v1.pt", root / "maps.npz"
            torch.save(dict(architecture=ARCH, model=DeAttention().state_dict(),
                            long_edge=64, outputs=OUTPUTS), weights)
            predict(weights, image, output, "cpu", (90, 160))
            with np.load(output, allow_pickle=False) as maps:
                self.assertEqual(tuple(maps.files), OUTPUTS)
                for grid in maps.values():
                    self.assertEqual(grid.shape, (160, 90))
                    self.assertTrue(np.isfinite(grid).all() and (grid >= 0).all())
                    self.assertAlmostEqual(float(grid.sum()), 1, places=5)


if __name__ == "__main__":
    unittest.main()
