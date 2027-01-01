import tempfile
import unittest
from collections import Counter
from pathlib import Path

import numpy as np

from portrait_gaze_lab import (ANCHORS, EVAL, GRID, MODELS, PARTICIPANTS, PRACTICE, RULES,
                              fixation_on_image, point_scores, read_csv, schedule, table)


class PortraitGazeLabTests(unittest.TestCase):
    def test_schedule_balances_anchors_within_stimulus(self):
        records = [dict(stimulus_id=f"s{i:03d}", image=f"stimuli/{i}.png", sha256="unchanged",
                        subset="practice" if i < PRACTICE else "evaluation")
                   for i in range(PRACTICE + EVAL)]
        rows = schedule(records)
        self.assertEqual(rows, schedule(records))
        self.assertEqual(len(rows), len({r["trial_id"] for r in rows}))
        person_counts = Counter((r["participant_id"], r["stimulus_id"]) for r in rows)
        self.assertTrue(all(v == 1 for v in person_counts.values()))
        anchors = Counter((r["stimulus_id"], r["anchor"]) for r in rows)
        self.assertTrue(all(v == PARTICIPANTS // len(ANCHORS) for v in anchors.values()))
        self.assertTrue(all((r["order"] <= PRACTICE) == (r["subset"] == "practice") for r in rows))

    def test_fixation_uses_viewport_and_post_onset_window(self):
        t = dict(trial_id="p001-01", onset_ms=1000, offset_ms=2200, screen_width_px=1440,
                 screen_height_px=1200, left_px=400, top_px=80, width_px=540, height_px=960,
                 validation_error_deg=.5, pre_x_px=670, pre_y_px=560)
        p = dict(anchor_u=.5, anchor_v=.5)
        s = dict(width="720", height="1280")
        def f(start, x, y, dur=100):
            return dict(start_ms=start, duration_ms=dur, x_px=x, y_px=y)

        events = [f(999, 432, 140), f(1119, 800, 180), f(1120, 940, 100),
                  f(1150, 600, 460, dur=70), f(1200, 670, 560), f(1800, 600, 300)]
        self.assertEqual(fixation_on_image(t, events, p, s, RULES), ((.5, .5, 200.), "valid"))
        self.assertEqual(fixation_on_image(t, events[-1:], p, s, RULES), (None, "no_eligible_fixation"))
        self.assertEqual(fixation_on_image({**t, "pre_x_px": 990}, events, p, s, RULES), (None, "start_position"))
        with self.assertRaisesRegex(ValueError, "aspect"):
            fixation_on_image({**t, "width_px": 490}, events, p, s, RULES)

    def test_scoring_looks_up_top_left_and_last_pixel_in_correct_order(self):
        class Archive(dict):
            @property
            def files(self):
                return list(self)

        base = np.full((1, *GRID), 1 / np.prod(GRID))
        maps = Archive((name, base.copy()) for name in MODELS)
        maps["osie_adapted"][0, -1, -1] *= 10.
        maps["osie_adapted"] /= maps["osie_adapted"].sum()
        stimuli = {"sample": dict(stimulus_id="sample", subset="evaluation")}
        obs = {"sample": [("p001", 0, .999, .999, 200)]}
        result = point_scores(maps, stimuli, obs)
        self.assertEqual(result["sample"]["v2_center_only"], 0.)
        self.assertGreater(result["sample"]["osie_adapted"], 3.)

    def test_csv_requires_declared_fields_even_if_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "empty.csv"
            table(path, ["trial_id"], [])
            self.assertEqual(read_csv(path, ("trial_id",)), [])
            with self.assertRaisesRegex(ValueError, "Missing required"):
                read_csv(path, ("onset_ms",))


if __name__ == "__main__":
    unittest.main()
