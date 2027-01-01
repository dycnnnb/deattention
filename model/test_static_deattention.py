import tempfile
import unittest
from pathlib import Path

import av
import numpy as np
import torch

from firstframe import geometry
from static_deattention import ARCH, StaticDeAttention, predict_static
from study_static import osie_points


class StaticDeAttentionTests(unittest.TestCase):
    def test_one_map_with_no_padding_mass(self):
        model = StaticDeAttention().eval()
        model.content_gain.zero_()
        valid, prior = geometry(torch.tensor([[11, 0, 42, 64], [0, 14, 64, 36]]), 64)
        with torch.inference_mode():
            p = model(torch.zeros(2, 3, 64, 64, dtype=torch.uint8), valid, prior).exp()
        self.assertEqual(p.shape, (2, 64, 64))
        self.assertTrue((p[~valid] == 0).all())
        torch.testing.assert_close(p.sum((1, 2)), torch.ones(2))
        self.assertTrue(torch.isfinite(p).all())

    def test_future_frames_do_not_change_prediction(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            model = StaticDeAttention()
            model.evidence[-1].weight.data.normal_()
            weights = root / "model.pt"
            torch.save(dict(architecture=ARCH, target="single_frame_fixation", side=64,
                            model=model.state_dict()), weights)
            start = np.random.default_rng(42).integers(0, 256, (48, 32, 3), dtype=np.uint8)
            grids = []
            for fill in (0, 255):
                input_file = root / f"{fill}.mkv"
                with av.open(input_file, "w") as container:
                    stream = container.add_stream("ffv1", rate=24)
                    stream.width, stream.height, stream.pix_fmt = 32, 48, "bgr0"
                    for pixels in (start, np.full_like(start, fill), np.full_like(start, 255-fill)):
                        for packet in stream.encode(av.VideoFrame.from_ndarray(pixels, format="rgb24")):
                            container.mux(packet)
                    for packet in stream.encode():
                        container.mux(packet)
                output = root / f"{fill}.npy"
                predict_static(weights, input_file, output, (36, 64), "cpu")
                grids.append(np.load(output, allow_pickle=False))
            np.testing.assert_array_equal(*grids)
            self.assertEqual(grids[0].shape, (64, 36))
            self.assertAlmostEqual(float(grids[0].sum()), 1., places=6)

    def test_osie_fixations_preserve_axis_order_and_repeats(self):
        s = {"img": "1001.jpg", "subjects": [{"fix_x": [350.4], "fix_y": [133.2]}] * 15}
        self.assertEqual(osie_points(s, (800, 600)), [[350.4, 133.2]] * 15)
        with self.assertRaises(ValueError):
            osie_points(s, (128, 800))


if __name__ == "__main__":
    unittest.main()
