"""Exploratory continuation audit: does the history gain extend to the first observed session?"""

import argparse
import json
from pathlib import Path

from train_dual_v44 import ROOT, metrics, predict_split, prepare
import numpy as np


def audit(root, out):
    users, uid, data, labels, _, pace_dim = prepare(root)
    seed = 0
    test = np.isin(uid, np.random.default_rng(seed).permutation(users)[:2000])
    first = data.loc[test, "log_previous_sessions"].to_numpy() == 0
    target = labels["cont44"]
    report = {"seed": seed, "target": "cont44"}
    for name, x in [("pace", data.iloc[:, :pace_dim]), ("history", data)]:
        p = predict_split(x, target, test, seed)[""]
        for group, mask in [("first", first), ("later", ~first), ("all", np.ones_like(first))]:
            stats = report.setdefault(
                group, {"anchors": int(mask.sum()), "users": int(np.unique(uid[test][mask]).size)}
            )
            stats[name] = metrics(target[test][mask], p[mask])
    out.mkdir(parents=True, exist_ok=True)
    result = json.dumps(report, indent=2)
    (out / "history_audit.json").write_text(result, encoding="utf8")
    print(result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "model" / "runs" / "dual-v44-verified")
    args = parser.parse_args()
    audit(args.root, args.out)
