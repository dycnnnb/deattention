"""Build v4.3 release weights, full-training medians and parity checks offline."""
import json
import math
import sys
from collections import deque
from pathlib import Path

import numpy as np
import pandas as pd
import xgboost as xgb


def read_json(path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)


def exposure_frame(dataset, *, session_only=False):
    # Same definitions as train_v43.py; omit the seven non-deployment features.
    df = pd.read_csv(dataset / "清华ShortVideo-tiny版" / "interaction.csv.gz",
                     usecols=["user_id", "pid", "exposed_time", "watch_time", "duration"],
                     dtype={"user_id": "int64", "pid": "int64", "exposed_time": "int64",
                            "watch_time": "float64", "duration": "float64"})
    df["file_order"] = np.arange(len(df))
    df = df.drop_duplicates(subset=["user_id", "pid", "exposed_time"], keep="first")
    df = df.sort_values(["user_id", "exposed_time", "file_order"], kind="mergesort").reset_index(drop=True)
    items = read_json(dataset / "清华ShortVideo-SCOPE修复" / "items_final_fixed.json")
    for key, col in [("first_level_category", "cat1"), ("second_level_category", "cat2raw")]:
        m = {int(x["source_pid"]): x.get(key) for x in items if x.get("source_pid")}
        df[col] = df["pid"].map(m)
    del items, m
    df["cat_missing"] = df["cat2raw"].isna().astype(float)
    df["cat_main"] = df["cat2raw"].fillna(df["cat1"])
    if session_only:
        df["cat_missing"] = 1.0
        df["cat_main"] = df["cat1"]
    df["gt3"] = (df.watch_time > 3).astype(float)
    df["quick"] = (df.watch_time <= 3).astype(float)
    hour = ((df.exposed_time // 3600 + 8) % 24).astype(int)
    df["hour_sin"] = np.sin(2 * np.pi * hour / 24); df["hour_cos"] = np.cos(2 * np.pi * hour / 24)
    df["log_wt"] = np.log1p(df.watch_time.clip(lower=0))
    df["log_duration"] = np.log1p(df.duration.clip(lower=0))
    df["completion"] = (df.watch_time / df.duration.replace(0, np.nan)).clip(0, 3).fillna(0)

    g = df.groupby("user_id", sort=False)
    df["gap"] = df.exposed_time - g.exposed_time.shift(1)
    df["net_gap"] = df.gap - g.watch_time.shift(1)
    df["new_session"] = (df.net_gap.isna() | (df.net_gap > 300)).astype(int)
    df["session_id"] = g.new_session.cumsum()
    df["sess_key"] = df.user_id.astype(str) + "_" + df.session_id.astype(str)
    sg = df.groupby("sess_key", sort=False)
    df["pos"] = sg.cumcount()
    df["sess_len"] = sg.pos.transform("max") + 1
    df["future_n"] = df.sess_len - 1 - df.pos
    for lag in range(1, 6):
        df[f"lag{lag}_gt3"] = sg.gt3.shift(lag)
        df[f"lag{lag}_log_wt"] = sg.log_wt.shift(lag)
        df[f"lag{lag}_completion"] = sg.completion.shift(lag)
        df[f"lag{lag}_cat"] = sg.cat_main.shift(lag)

    def streak(s):
        out = np.zeros(len(s), dtype=int); cur = 0
        for i, v in enumerate(s):
            cur = cur + 1 if v == 1 else 0; out[i] = cur
        return out

    df["quick_streak"] = df.groupby("sess_key", sort=False).quick.transform(lambda s: streak(s.values))
    df["watch_streak"] = df.groupby("sess_key", sort=False).gt3.transform(lambda s: streak(s.values))
    df["log1p_quick_streak"] = np.log1p(sg.quick_streak.shift(1).clip(lower=0))
    df["log1p_watch_streak"] = np.log1p(sg.watch_streak.shift(1).clip(lower=0))
    df["prev_cat"] = sg.cat_main.shift(1)
    df["same_cat_prev"] = ((df.cat_main == df.prev_cat) & df.cat_main.notna()).astype(float)
    df["cat_run"] = df.groupby("sess_key", sort=False).same_cat_prev.transform(lambda s: streak(s.values)) + 1
    df["log1p_cat_run"] = np.log1p(sg.cat_run.shift(1).clip(lower=0))
    df["prev_log_wt"] = df.lag1_log_wt

    df["log_pos"] = np.log1p(df.pos)
    wt = df[[f"lag{i}_log_wt" for i in range(1, 6)]].values
    df["wt_mean5"] = np.nanmean(wt, axis=1); df["wt_var5"] = np.nanvar(wt, axis=1)
    df["wt_trend5"] = wt[:, 0] - wt[:, 4]
    df["wt_recent_minus_old"] = np.nanmean(wt[:, :3], axis=1) - np.nanmean(wt[:, 3:], axis=1)
    comp = df[[f"lag{i}_completion" for i in range(1, 6)]].values
    df["prev_completion"] = comp[:, 0]; df["completion_mean5"] = np.nanmean(comp, axis=1)
    df["curr_log_duration"] = df.log_duration
    df["prev_log_duration"] = sg.log_duration.shift(1)
    lag_cats = df[[f"lag{i}_cat" for i in range(1, 6)]]
    df["same_cat_share5"] = lag_cats.eq(df.cat_main, axis=0).mean(axis=1)
    df["distinct_cat5"] = lag_cats.nunique(axis=1).astype(float)
    df["log_net_gap"] = np.log1p(df.net_gap.clip(lower=0))
    df["net_gap_gt60"] = (df.net_gap > 60).astype(float)
    net_lags = pd.concat([sg.net_gap.shift(i) for i in (1, 2)], axis=1)
    df["log_net_gap_mean3"] = np.log1p(pd.concat([df.net_gap, net_lags], axis=1).clip(lower=0).mean(axis=1))
    df["log_sess_elapsed"] = np.log1p(df.exposed_time - sg.exposed_time.transform("first"))
    scope = "sess_key" if session_only else "user_id"
    ug = df.groupby(scope, sort=False)
    prior_n = ug.cumcount().astype(float); prior_sum = ug.gt3.cumsum() - df.gt3
    df["user_hist_rate"] = (prior_sum + 7.26) / (prior_n + 10.0)
    df["log_user_hist_n"] = np.log1p(prior_n)
    df["sess_prior_rate"] = (sg.gt3.cumsum() - df.gt3 + 7.26) / (df.pos + 10.0)
    df["user_hist_minus_sess"] = df.user_hist_rate - df.sess_prior_rate
    for col in ["cat1", "cat_main"]:
        gg = df.groupby([scope, col], sort=False)
        n_ = gg.cumcount().astype(float); s_ = gg.gt3.cumsum() - df.gt3
        df[f"ux_{col}_rate"] = (s_ + 7.26) / (n_ + 10.0)
        df[f"log_ux_{col}_n"] = np.log1p(n_)
    df["uxcat_main_minus_user"] = df.ux_cat_main_rate - df.user_hist_rate
    df["log1p_same_cat_cum_sess"] = np.log1p(
        df.groupby(["sess_key", "cat_main"], sort=False).cumcount().astype(float))
    cat = df.cat_main.values; uid = df[scope].values; n = len(df)
    dist15 = np.zeros(n); i = 0
    while i < n:
        j = i
        while j < n and uid[j] == uid[i]: j += 1
        hist = deque(maxlen=15)
        for k in range(i, j):
            if hist: dist15[k] = len(set(hist))
            hist.append(cat[k])
        i = j
    df["distinct_cat15"] = dist15
    return df


def anchors(dataset, features):
    df = exposure_frame(dataset)
    return df.loc[df.pos >= 5, features].dropna().to_numpy(dtype=float)


def export_head(source, name, x, checks):
    path = source / f"xgb_{name}.json"
    learner = read_json(path)["learner"]
    assert learner["objective"]["name"] == "binary:logistic"
    base = float(learner["learner_model_param"]["base_score"].strip("[]"))
    head = {"base": math.log(base / (1 - base)), "trees": []}
    for tree in learner["gradient_booster"]["model"]["trees"]:
        assert not any(tree["split_type"])
        head["trees"].append([tree[k] for k in (
            "left_children", "right_children", "split_indices", "split_conditions")])
    assert len(head["trees"]) == 300

    with np.load(source / f"mlp_{name}_weights.npz", allow_pickle=False) as weights:
        mu, sd = weights["mu"], weights["sd"]
        np.testing.assert_allclose(x.mean(0), mu, atol=1e-9)
        np.testing.assert_allclose(x.std(0), sd, atol=1e-9)
        hidden = (x - mu) / sd
        for layer in (1, 2, 3):
            hidden = hidden @ weights[f"W{layer}"] + weights[f"b{layer}"]
            if layer < 3:
                hidden = np.maximum(hidden, 0)
        mlp = 1 / (1 + np.exp(-hidden.ravel()))
        for key in ("mu", "sd", "W1", "W2", "W3", "b1", "b2", "b3"):
            head[key] = weights[key].tolist()

    booster = xgb.Booster()
    booster.load_model(path)
    assert booster.num_features() == 44
    tree = booster.predict(xgb.DMatrix(x))
    head["median"] = float(np.median((tree + mlp) / 2))
    print(name, "median", head["median"], flush=True)
    # Synthetic probes, never export training rows.
    probes = np.vstack([np.zeros(44), np.ones(44), mu, mu + sd, mu - sd])
    if not checks:
        checks["inputs"] = probes.tolist()
    np.testing.assert_array_equal(checks["inputs"], probes)
    z = (probes - mu) / sd
    for layer in (1, 2, 3):
        z = z @ head[f"W{layer}"] + head[f"b{layer}"]
        if layer < 3:
            z = np.maximum(z, 0)
    checks[name] = {"gbdt": booster.predict(xgb.DMatrix(probes)).tolist(),
                    "mlp": (1 / (1 + np.exp(-z.ravel()))).tolist()}
    return head


if __name__ == "__main__":
    root = Path(sys.argv[1])
    source = root / "model" / "deattention-v4-3"
    features = read_json(source / "features.json")["deploy44"]
    audit = read_json(source / "metrics.json")["audit"]
    x = anchors(root / "dataset", features)
    assert x.shape == (audit["anchors"], 44) == (267771, 44)
    checks = {}
    model = {"features": features, "anchors": len(x)}
    for name in ("watch44", "cont44"):
        model[name] = export_head(source, name, x, checks)
    for file, data in (("dual-v43.json", model), ("dual-checks.json", checks)):
        Path(__file__).with_name(file).write_text(
            json.dumps(data, allow_nan=False, separators=(",", ":")), encoding="utf-8")
