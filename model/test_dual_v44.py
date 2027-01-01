import unittest

import numpy as np
import pandas as pd

from train_dual_v44 import extra_features


def fixture():
    df = pd.DataFrame(
        {
            "user_id": [1] * 14 + [2] * 7,
            "session_id": [1] * 6 + [2] * 8 + [1] * 7,
            "watch_time": [2, 4, 8, 10, 6, 8] + [1, 2, 3, 4, 5, 6, 7, 8] + [0] * 7,
            "net_gap": [0] * 6 + [500] + [2] * 7 + [0] * 7,
            "duration": [12] * 21,
            "same_cat_prev": [0] * 21,
        }
    )
    df["sess_key"] = df.user_id * 10 + df.session_id
    df["pos"] = df.groupby("sess_key").cumcount()
    df["log_pos"] = np.log1p(df.pos)
    df["gt3"] = (df.watch_time > 3).astype(float)
    df["completion"] = df.watch_time / df.duration
    df["log_duration"] = np.log1p(df.duration)
    df["prev_log_duration"] = df.groupby("sess_key").log_duration.shift(1)
    return df


class CausalFeatures(unittest.TestCase):
    def test_prefix(self):
        df = fixture()
        before = extra_features(df)
        # The label for this anchor changes, and its future disappears.
        prefix = df.iloc[:12].copy()
        prefix.loc[11, ["watch_time", "gt3", "completion"]] = [0, 0, 0]
        for left, right in zip(before, extra_features(prefix)):
            pd.testing.assert_series_equal(left.loc[11], right.loc[11])

    def test_session_and_user_boundary(self):
        pace, past = extra_features(fixture())
        self.assertEqual(len(pace.columns), 22)
        self.assertEqual(len(past.columns), 12)
        self.assertAlmostEqual(pace.loc[11, "recent_mean_watch"], np.log1p(3))
        self.assertAlmostEqual(pace.loc[11, "recent_mean_interval"], np.log1p(5))
        self.assertAlmostEqual(pace.loc[11, "sess_watch_fraction"], 2 / 5)
        self.assertAlmostEqual(pace.loc[11, "sess_very_quick"], 1 / 5)
        self.assertEqual(pace.loc[19, "sess_very_quick"], 1)
        self.assertEqual(past.loc[11, "past_over5"], 1)
        self.assertAlmostEqual(past.loc[11, "prior_watch_mean"], np.log1p(53 / 11))
        self.assertAlmostEqual(past.loc[11, "log_last_session_length"], np.log1p(6))
        self.assertEqual(past.loc[19, "log_last_session_length"], 0)
        self.assertEqual(pace.loc[19, "sess_mean_watch"], 0)
        self.assertEqual(past.loc[19, "prior_watch_mean"], 0)


if __name__ == "__main__":
    unittest.main()
