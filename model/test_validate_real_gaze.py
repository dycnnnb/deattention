import unittest

import numpy as np
from PIL import Image

from validate_real_gaze import analyze, row, unique_index


class RealGazeAuditTests(unittest.TestCase):
    def test_portrait_point_mask_preserves_axis_and_letterboxing(self):
        mask = np.zeros((80, 40), dtype=np.uint8)
        mask[0, 0] = 255
        mask[-1, -1] = 240
        mask[20, 20] = 12
        record, _, target, _ = row("test", Image.new("RGB", (40, 80)), Image.fromarray(mask), 80, 128, True)
        self.assertEqual(record["fixations_xy"], [[0, 0], [39, 79]])
        self.assertEqual(record["box"], (20, 0, 40, 80))
        self.assertEqual(float(target.sum()), 2)
        self.assertEqual(float(target[0, 20]), 1.)
        self.assertEqual(float(target[-1, 59]), 1.)

    def test_incompatible_image_or_bright_background_is_rejected(self):
        base = Image.new("RGB", (40, 80))
        with self.assertRaisesRegex(ValueError, "Different"):
            row("bad", base, Image.new("L", (80, 40)), 80, 128, True)
        with self.assertRaisesRegex(ValueError, "sparse"):
            row("bad", base, Image.new("L", base.size, 255), 80, 128, True)
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            unique_index(["foo/test_fixPts.jpg", "bar/test_fixPts.jpg"], "_fixPts.jpg")

    def test_pair_effect_joins_by_stimulus_not_row_order(self):
        def one(i, model, ig):
            return dict(id=i, model=model, nll=1., ig_bits_vs_center=ig, nss=1., cc=1.)

        rows = [one("a", "osie_adapted", .5), one("b", "osie_adapted", 1.),
                one("b", "scratch", .25), one("a", "scratch", .75)]
        report = analyze(rows, ["scratch"])
        self.assertEqual(report["adapted_minus"]["scratch"]["improved"], 1)
        self.assertAlmostEqual(report["adapted_minus"]["scratch"]["mean_bits"], .25)
        with self.assertRaisesRegex(ValueError, "identical"):
            analyze(rows[:-1], ["scratch"])


if __name__ == "__main__":
    unittest.main()
