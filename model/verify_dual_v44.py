"""Verify the local dual-head artifacts without using full-fit predictions to score AUC."""

import argparse
import json
from pathlib import Path

from train_dual_v44 import ROOT, TARGETS, learner, prepare
import numpy as np


def verify(root, out):
    users, uid, data, _, ref, pace_dim = prepare(root)
    report = json.loads((out / "metrics.json").read_text(encoding="utf8"))
    assert report["rows"] == len(data) and report["columns"] == list(data)
    assert report["pace_dim"] == pace_dim == 66 and data.shape[1] == 78
    assert [f["seed"] for f in report["splits"]] == list(range(5))
    for fold in report["splits"]:
        seed = fold["seed"]
        held_out = np.random.default_rng(seed).permutation(users)[:2000]
        assert np.isin(uid, held_out).sum() == fold["test_rows"]
        for target in TARGETS:
            scores = fold[target]
            for metric in ("auc", "brier"):
                assert scores["v43_" + metric] == ref[target][metric]["per_seed"][seed]
            for variant in ("control", "pace", "history"):
                assert all(0 <= scores[variant][m] <= 1 for m in ("auc", "ap", "brier"))

    for name, x in [("pace", data.iloc[:, :pace_dim]), ("history", data)]:
        spec = json.loads((out / f"{name}_features.json").read_text(encoding="utf8"))
        assert spec["features"] == list(x) and spec["candidate"] == name
        for target in TARGETS:
            models = []
            for kind, ext in (("xgb", "json"), ("cat", "cbm")):
                model = learner(kind, 0)
                model.load_model(str(out / f"{name}_{target}_{kind}.{ext}"))
                names = model.get_booster().feature_names if kind == "xgb" else model.feature_names_
                assert names == list(x)
                p = model.predict_proba(x)[:, 1]
                assert np.isfinite(p).all() and p.min() >= 0 and p.max() <= 1
                models.append(p)
            median = np.median(np.mean(models, axis=0))
            np.testing.assert_allclose(median, spec["medians"][target], atol=1e-7)
            print(name, target, len(x), "reload OK; training median", round(median, 6))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "model" / "runs" / "dual-v44-verified")
    args = parser.parse_args()
    verify(args.root, args.out)
