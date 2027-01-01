"""Offline session-only replay, never imports participant uploads."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import runpy

from train_dual_v44 import ROOT, V43, TARGETS, evaluate, extra_features, fit_release
import numpy as np
import pandas as pd


def session_inputs(df, columns):
    pace, _ = extra_features(df)
    ids = df.loc[df.pos >= 5, columns].dropna().index
    x = pd.concat([df.loc[ids, columns], pace.loc[ids]], axis=1).astype("float32")
    assert x.shape[1] == 66 and np.isfinite(x.to_numpy()).all()
    np.testing.assert_allclose(x.user_hist_rate, x.sess_prior_rate)
    np.testing.assert_allclose(x.ux_cat_main_rate, x.ux_cat1_rate)
    assert x.cat_missing.eq(1).all()
    return x


def run(root, out):
    columns = json.loads((root / "model/deattention-v4-3/features.json").read_text(encoding="utf8"))[
        "deploy44"
    ]
    df = runpy.run_path(str(V43))["exposure_frame"](root / "dataset", session_only=True)
    users = np.sort(df.user_id.unique())
    x = session_inputs(df, columns)
    uid = df.user_id.loc[x.index].to_numpy()
    labels = {
        "watch44": df.gt3.loc[x.index].to_numpy(),
        "cont44": (df.future_n.loc[x.index] >= 5).astype(float).to_numpy(),
    }
    del df
    print("Eligible rows", len(x), flush=True)
    variants = {"base44": x[columns], "pace66": x}
    out.mkdir(exist_ok=True, parents=True)
    report = {"scope": "session_only_cat1", "rows": len(x), "splits": []}
    with ThreadPoolExecutor(max_workers=2) as pool:
        for seed in range(5):
            test = np.isin(uid, np.random.default_rng(seed).permutation(users)[:2000])
            fold = {"seed": seed, "test_rows": int(test.sum())}
            for head in TARGETS:
                tasks = {
                    k: pool.submit(evaluate, data, labels[head], test, seed)
                    for k, data in variants.items()
                }
                fold[head] = {k: task.result()[""] for k, task in tasks.items()}
                print(seed, head, {k: round(v["auc"], 6) for k, v in fold[head].items()}, flush=True)
            report["splits"].append(fold)
            (out / "metrics.json").write_text(json.dumps(report, indent=2), encoding="utf8")
    fit_release(x, labels, "session66", out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "model/runs/session-only")
    args = parser.parse_args()
    run(args.root, args.out)
