import unittest

import numpy as np
import pandas as pd
import torch

from train_session_state import CTX, SEQ, STEPS, StateNet, build_features, clean_log, earlier_popularity, split_users, trusted_history


T0 = 1663256880


def exposure(user, t, watch=4., pid=30, category=15):
    return dict(user_id=user, pid=pid, exposed_time=T0+t, watch_time=watch, duration=12.,
                category_id=category, category_level=3)


class SessionStateTests(unittest.TestCase):
    def test_ties_conflicts_and_overlap_break_the_history(self):
        raw = [exposure(1, 0), exposure(1, 10), exposure(1, 10, pid=31),
               exposure(1, 30, watch=15), exposure(1, 40), exposure(1, 50),
               exposure(1, 70, watch=9), exposure(1, 70, watch=2), exposure(1, 90)]
        log = clean_log(pd.DataFrame(raw))
        self.assertEqual(log.ambiguous.sum(), 3)
        self.assertEqual(log.key_conflict.sum(), 1)
        _, pos = trusted_history(log, 300)
        self.assertEqual(pos.tolist(), [0, 0, 0, 0, 0, 1, 0, 0])

    def test_popularity_excludes_test_same_time_and_future(self):
        raw = [exposure(1, 10), exposure(1, 20), exposure(1, 30),
               exposure(2, 5), exposure(2, 20)]
        log = clean_log(pd.DataFrame(raw))
        split = np.where(log.user_id == 1, 0, 2)
        result = earlier_popularity(log, [3, 4], split)
        np.testing.assert_array_equal(result, [0, 1])

    def test_target_watch_and_future_mutations_leave_current_inputs_unchanged(self):
        raw = [exposure(1, i * 20, watch=1. if i >= 3 else 4.) for i in range(8)]
        raw[5]["watch_time"] = 1.
        def get(sample):
            log = clean_log(pd.DataFrame(sample))
            return build_features(log, np.zeros(len(log), dtype=np.int8), 300, minimum=5)

        a, targets = get(raw)
        raw[5]["watch_time"] = 200.
        raw[6]["watch_time"] = 0.
        raw[7]["category_id"] = 803
        b, changed_targets = get(raw)
        self.assertEqual(targets[0], 5)
        self.assertEqual(changed_targets[0], 5)
        np.testing.assert_array_equal(a.sequence[0], b.sequence[0])
        np.testing.assert_array_equal(a.context[0], b.context[0])
        self.assertNotEqual(a.label[0], b.label[0])
        self.assertEqual(a.context[0, CTX.index("quick_streak_5")], np.float32(.4))

    def test_user_splits_and_network_outputs(self):
        splits = split_users(np.repeat(np.arange(100), 8))
        self.assertEqual(splits.value_counts().to_dict(), {0: 70, 1: 15, 2: 15})
        self.assertTrue(splits.index.is_unique)
        sequence = torch.ones(4, STEPS, len(SEQ))
        elapsed = torch.full((4, STEPS), 80.)
        context = torch.zeros(4, len(CTX))
        for decay in (False, True):
            model = StateNet(time_decay=decay)
            out = model(sequence, elapsed, context)
            self.assertEqual(out.shape, (4,))
            out.square().mean().backward()
            if decay:
                self.assertGreater(model.log_decay.grad.abs().sum().item(), 0)


if __name__ == "__main__":
    unittest.main()
