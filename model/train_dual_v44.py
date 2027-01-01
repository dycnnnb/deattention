"""Offline v4.4 comparison against the published v4.3 user splits, not a deploy script."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import runpy

os.environ.setdefault("OPENBLAS_NUM_THREADS", "4")
import numpy as np
import pandas as pd
from catboost import CatBoostClassifier
from sklearn.metrics import average_precision_score, roc_auc_score
from xgboost import XGBClassifier

ROOT = Path(__file__).resolve().parents[1]
V43 = ROOT / "new-web" / "deploy" / "import-dual.py"
TARGETS = ("cont44", "watch44")


def extra_features(df):
    """No present watch time or future session length is used as input."""
    log = np.log1p
    k = df.sess_key
    pos = df.pos.clip(lower=1)
    previous = df.groupby("sess_key", sort=False)[["watch_time", "completion", "gt3"]].shift(1)
    wt = previous.watch_time.fillna(0).clip(lower=0)
    comp = previous.completion.fillna(0)
    gap = df.net_gap.where(df.pos > 0, 0).clip(lower=0)

    def total(x):
        return x.groupby(k, sort=False).cumsum()

    def last5(x):
        c = total(x)
        return c - c.groupby(k, sort=False).shift(5, fill_value=0)

    def share(x):
        return total(x.astype(float)) / pos

    pace = pd.DataFrame(
        {
            "sess_mean_watch": log(total(wt) / pos),
            "sess_max_watch": log(wt.groupby(k, sort=False).cummax()),
            "sess_completion": share(comp),
            "sess_watch_fraction": share(previous.gt3.fillna(0)),
            "sess_very_quick": share(previous.watch_time <= 1),
            "sess_complete": share(comp >= 0.95),
            "sess_mean_gap": log(total(gap) / pos),
            "sess_max_gap": log(gap.groupby(k, sort=False).cummax()),
            "sess_gap_over_10": share(gap > 10),
            "sess_mean_interval": log(total(wt + gap) / pos),
            "recent_mean_interval": log(last5(wt + gap) / 5),
            "recent_mean_watch": log(last5(wt) / 5),
            "recent_mean_gap": log(last5(gap) / 5),
            "recent_gap_over_10": last5((gap > 10).astype(float)),
            "recent_complete": last5((comp >= 0.95).astype(float)),
            "recent_very_quick": last5((previous.watch_time <= 1).astype(float)),
            "last_interval": log(wt + gap),
            "prev_gap": log(gap.groupby(k, sort=False).shift(1, fill_value=0)),
            "prev2_gap": log(gap.groupby(k, sort=False).shift(2, fill_value=0)),
            "relative_duration": df.log_duration - df.prev_log_duration,
            "recent_duration": sum(
                df.groupby(k, sort=False).log_duration.shift(i, fill_value=0) for i in range(1, 6)
            )
            / 5,
            "same_cat_fraction": share(df.same_cat_prev),
        }
    )
    # On each first exposure only, read the *previous* session's final position.
    starts = df.pos.eq(0)
    lengths = df.pos.groupby(df.user_id, sort=False).shift(1).add(1).loc[starts]
    users = df.user_id.loc[starts]
    n = df.session_id.loc[starts].sub(1)

    def accumulated(x):
        return x.fillna(0).groupby(users, sort=False).cumsum()

    def past_rate(mask):
        return accumulated(mask.astype(float)) / n.clip(lower=1)

    past = pd.DataFrame(
        {
            "log_previous_sessions": log(n),
            "log_last_session_length": log(lengths.fillna(0)),
            "mean_log_length": accumulated(log(lengths)) / n.clip(lower=1),
            "log_mean_length": log(accumulated(lengths) / n.clip(lower=1)),
            "past_over5": past_rate(lengths > 5),
            "past_over10": past_rate(lengths > 10),
            "past_over20": past_rate(lengths > 20),
            "past_over50": past_rate(lengths > 50),
            "log_last_break": log(df.net_gap.loc[starts].fillna(0).clip(lower=0)),
            "prior_longest": log(lengths.fillna(0).groupby(users, sort=False).cummax()),
        }
    ).reindex(df.index, method="ffill")
    past["relative_depth"] = df.log_pos - past.log_mean_length
    prev_user_wt = df.groupby("user_id", sort=False).watch_time.shift(1, fill_value=0).clip(lower=0)
    past["prior_watch_mean"] = log(
        prev_user_wt.groupby(df.user_id, sort=False).cumsum()
        / df.groupby("user_id", sort=False).cumcount().clip(lower=1)
    )
    return pace, past


def prepare(root):
    base = root / "model" / "deattention-v4-3"
    reference = json.loads((base / "metrics.json").read_text(encoding="utf8"))
    cols = json.loads((base / "features.json").read_text(encoding="utf8"))["deploy44"]
    df = runpy.run_path(str(V43))["exposure_frame"](root / "dataset")
    users = np.sort(df.user_id.unique())
    pace, past = extra_features(df)
    ids = df.loc[df.pos >= 5, cols].dropna().index
    labels = {
        "watch44": df.gt3.loc[ids].to_numpy(),
        "cont44": (df.future_n.loc[ids] >= 5).astype(float).to_numpy(),
    }
    uid = df.user_id.loc[ids].to_numpy()
    assert len(ids) == reference["audit"]["anchors"] == 267771
    matrices = pd.concat([df.loc[ids, cols], pace.loc[ids], past.loc[ids]], axis=1)
    assert np.isfinite(matrices.to_numpy()).all()
    with np.load(base / "mlp_cont44_weights.npz", allow_pickle=False) as checkpoint:
        np.testing.assert_allclose(matrices[cols].mean(), checkpoint["mu"], atol=1e-9)
        np.testing.assert_allclose(matrices[cols].std(ddof=0), checkpoint["sd"], atol=1e-9)
    for head, key in [("watch44", "eff_watch_rate"), ("cont44", "cont5_rate")]:
        np.testing.assert_allclose(labels[head].mean(), reference["audit"][key])
    return users, uid, matrices.astype("float32"), labels, reference, len(cols) + len(pace.columns)


def learner(kind, seed):
    if kind == "xgb":
        return XGBClassifier(
            n_estimators=360,
            max_depth=4,
            learning_rate=0.055,
            subsample=0.8,
            min_child_weight=25,
            colsample_bytree=0.9,
            reg_lambda=4,
            tree_method="hist",
            n_jobs=6,
            random_state=seed,
        )
    return CatBoostClassifier(
        iterations=440,
        depth=6,
        learning_rate=0.065,
        l2_leaf_reg=5,
        random_seed=seed,
        thread_count=6,
        verbose=False,
        allow_writing_files=False,
    )


def metrics(y, p):
    return {
        "auc": float(roc_auc_score(y, p)),
        "ap": float(average_precision_score(y, p)),
        "brier": float(np.mean((p - y) ** 2)),
    }


def fit_release(data, labels, name, out):
    meta = {
        "candidate": name,
        "features": data.columns.tolist(),
        "medians": {},
        "reference_targets": {"watch44": "watch_time > 3", "cont44": "future_n >= 5"},
        "ensemble": "equal probability average of XGBoost and CatBoost",
    }
    for target in TARGETS:
        probs = []
        for kind in ("xgb", "cat"):
            model = learner(kind, 0)
            model.fit(data, labels[target])
            ext = "json" if kind == "xgb" else "cbm"
            model.save_model(str(out / f"{name}_{target}_{kind}.{ext}"))
            probs.append(model.predict_proba(data)[:, 1])
        meta["medians"][target] = float(np.median(np.mean(probs, axis=0)))
    (out / f"{name}_features.json").write_text(json.dumps(meta, indent=2), encoding="utf8")


def predict_split(data, y, test, seed):
    guesses = {}
    for kind in ("xgb", "cat"):
        model = learner(kind, seed)
        model.fit(data.loc[~test], y[~test])
        opts = {"thread_count": 6} if kind == "cat" else {}
        guesses["_" + kind] = model.predict_proba(data.loc[test], **opts)[:, 1]
    guesses[""] = np.mean(list(guesses.values()), axis=0)
    return guesses


def evaluate(data, y, test, seed):
    return {kind: metrics(y[test], p) for kind, p in predict_split(data, y, test, seed).items()}


def run(root, out, seeds, fit, jobs):
    users, uid, features, labels, ref, pace_size = prepare(root)
    print("Anchors", len(uid), "features", features.shape[1], flush=True)
    out.mkdir(parents=True, exist_ok=True)
    results = {
        "columns": features.columns.tolist(),
        "pace_dim": pace_size,
        "rows": len(uid),
        "splits": [],
    }
    for seed in range(seeds):
        shuffled = users.copy()
        np.random.default_rng(seed).shuffle(shuffled)
        test = np.isin(uid, shuffled[:2000])
        fold = {"seed": seed, "test_rows": int(test.sum())}
        results["splits"].append(fold)
        for target in TARGETS:
            y = labels[target]
            baseline = ref[target]["auc"]["per_seed"][seed]
            scores = fold[target] = {
                "v43_auc": baseline,
                "v43_brier": ref[target]["brier"]["per_seed"][seed],
            }
            print(seed, target, "v43", round(baseline, 5), flush=True)
            variants = {
                "control": features.iloc[:, :44],
                "pace": features.iloc[:, :pace_size],
                "history": features,
            }
            with ThreadPoolExecutor(max_workers=jobs) as pool:
                tasks = {
                    name: pool.submit(evaluate, data, y, test, seed) for name, data in variants.items()
                }
                for name, task in tasks.items():
                    scores.update({name + suffix: stats for suffix, stats in task.result().items()})
                    auc = scores[name]["auc"]
                    print(name, "auc", round(auc, 5), "delta", round(auc - baseline, 5), flush=True)
            (out / "metrics.json").write_text(json.dumps(results, indent=2), encoding="utf8")
    for name in fit:
        data = features.iloc[:, :pace_size] if name == "pace" else features
        fit_release(data, labels, name, out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--out", type=Path, default=ROOT / "model" / "runs" / "dual-v44-verified")
    parser.add_argument("--seeds", type=int, choices=range(1, 6), default=5)
    parser.add_argument(
        "--jobs", type=int, choices=(1, 2, 3), default=1, help="Concurrent variants (6 threads each)"
    )
    parser.add_argument("--fit", nargs="+", choices=["pace", "history"], default=[])
    parser.add_argument(
        "--fit-only", action="store_true", help="Skip evaluation; keep saved split results"
    )
    args = parser.parse_args()
    if args.fit_only and not args.fit:
        parser.error("--fit-only requires --fit")
    run(args.root, args.out, 0 if args.fit_only else args.seeds, args.fit, args.jobs)
