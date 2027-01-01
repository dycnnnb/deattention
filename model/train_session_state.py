"""Train offline next-exposure state models using only strictly earlier observations."""
import argparse
from dataclasses import dataclass
from hashlib import file_digest
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, log_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler
import torch
from torch import nn
from torch.nn import functional as F


KEY = ["user_id", "pid", "exposed_time"]
INPUT = [*KEY, "watch_time", "duration"]
OPTIONAL = ["category_id", "category_level"]
STEPS = 5
SEED = 42
SEQ = ("log_watch", "log_duration", "fraction_capped_at_one", "gt3", "same_known_category")
CTX = ("log_earlier_train_popularity", "log_candidate_duration", "log_gap_s", "log_history_position",
       "utc8_hour_sin", "utc8_hour_cos", "quick_streak_5", "watch_streak_5", "category_run_5", "category_known")


@dataclass
class Features:
    sequence: np.ndarray
    elapsed: np.ndarray
    context: np.ndarray
    label: np.ndarray
    split: np.ndarray

    def __len__(self):
        return len(self.label)


def load_log(path):
    columns = set(INPUT + OPTIONAL)
    frame = pd.read_csv(path, usecols=lambda name: name in columns, low_memory=True)
    missing = set(INPUT) - set(frame)
    if missing:
        raise ValueError(f"Missing exposure columns: {sorted(missing)}")
    return frame


def clean_log(frame):
    essential = frame[INPUT].to_numpy(dtype=np.float64)
    if not np.isfinite(essential).all() or np.any(essential < 0) or not (frame.duration > 0).all():
        raise ValueError("Expected valid, nonnegative exposure fields and positive durations")
    if (frame[KEY].to_numpy(dtype=np.int64) != essential[:, :3]).any():
        raise ValueError("IDs and Unix exposure seconds must be integral")
    if not frame.exposed_time.between(946684800, 4102444800).all():
        raise ValueError("Expected Unix seconds, not milliseconds")
    essential = None
    distinct_values = frame[INPUT].drop_duplicates(ignore_index=True)
    # Conflicting records for one key are retained as ambiguous barriers, not averaged.
    conflict = distinct_values.duplicated(KEY, keep=False)
    clean = distinct_values.loc[~distinct_values.duplicated(KEY)].copy()
    clean["key_conflict"] = conflict.loc[clean.index]
    if set(OPTIONAL) <= set(frame):
        # Multi-level category rows are one exposure, not extra interactions.
        leaves = frame.loc[frame.category_level.eq(3), [*KEY, "category_id"]].dropna().drop_duplicates()
        leaves = leaves.loc[~leaves.duplicated(KEY, keep=False)]
        clean = clean.merge(leaves, on=KEY, how="left", validate="one_to_one")
    clean = clean.sort_values(["user_id", "exposed_time", "pid"], ignore_index=True)
    clean["ambiguous"] = clean.key_conflict | clean.duplicated(["user_id", "exposed_time"], keep=False)
    return clean


def split_users(users):
    users = np.unique(users)
    if len(users) < 10:
        raise ValueError("Need at least 10 distinct users for a held-user experiment")
    rng = np.random.default_rng(SEED)
    rng.shuffle(users)
    a, b = int(len(users)*.7), int(len(users)*.85)
    return pd.Series(np.repeat([0, 1, 2], [a, b-a, len(users)-b]), index=users, dtype=np.int8)


def trusted_history(log, max_gap):
    user = log.user_id.to_numpy()
    timestamp = log.exposed_time.to_numpy()
    watch = log.watch_time.to_numpy()
    ambiguous = log.ambiguous.to_numpy()
    gaps = np.diff(timestamp, prepend=timestamp[0])
    same = np.r_[False, user[1:] == user[:-1]]
    unambiguous = ~ambiguous & ~np.r_[True, ambiguous[:-1]]
    can_follow = same & unambiguous & (gaps > 0) & (gaps <= max_gap) & (gaps >= np.r_[0, watch[:-1]])
    start = np.maximum.accumulate(np.where(can_follow, 0, np.arange(len(log))))
    return gaps, np.arange(len(log)) - start


def earlier_popularity(log, positions, split):
    candidates = log.iloc[positions][["pid", "exposed_time"]].copy()
    candidates["idx"] = np.arange(len(candidates))
    known = log.loc[(split == 0) & ~log.key_conflict, ["pid", "exposed_time"]]
    counts = known.value_counts(sort=False).rename("count").reset_index().sort_values("exposed_time")
    counts["pop"] = counts.groupby("pid", sort=False)["count"].cumsum()
    joined = pd.merge_asof(candidates.sort_values("exposed_time"), counts[["pid", "exposed_time", "pop"]],
                           by="pid", on="exposed_time", allow_exact_matches=False, direction="backward")
    return joined.sort_values("idx")["pop"].fillna(0).to_numpy()


def build_features(log, split, max_gap, minimum=1):
    gaps, position = trusted_history(log, max_gap)
    current = np.flatnonzero(position >= minimum)
    if not len(current):
        raise ValueError("No targets with unambiguous, completed preceding exposures")
    lags = np.arange(STEPS, 0, -1)[None, :]
    observed = position[current, None] >= lags
    prev = np.where(observed, current[:, None] - lags, 0)
    watch, duration = (log[col].to_numpy(dtype=np.float64) for col in ("watch_time", "duration"))
    target_gt3 = watch > 3.
    if "category_id" in log:
        category = pd.to_numeric(log.category_id, errors="coerce").fillna(-1).to_numpy()
    else:
        category = np.full(len(log), -1)
    category_known = category[current] >= 0
    match = (category[prev] == category[current, None]) & category_known[:, None] & observed
    def suffix(mask):
        return np.cumprod(mask[:, ::-1], axis=1).sum(axis=1)

    hours = ((log.exposed_time.to_numpy()[current] + 8*3600) % 86400) * (2*np.pi/86400)
    elapsed = gaps[prev].astype(np.float32)
    elapsed = np.where(~observed, -1., np.where(lags == position[current, None], 0., elapsed)).astype("float32")
    elapsed[:, 0] = np.where(observed[:, 0], 0., -1.)
    context = np.column_stack([np.log1p(earlier_popularity(log, current, split)),
                               np.log1p(duration[current]), np.log1p(gaps[current]), np.log1p(position[current]),
                               np.sin(hours), np.cos(hours), suffix(~target_gt3[prev] & observed)/STEPS,
                               suffix(target_gt3[prev] & observed)/STEPS, suffix(match)/STEPS, category_known]).astype("float32")
    seq = np.stack([np.log1p(watch[prev]), np.log1p(duration[prev]),
                    np.minimum(watch[prev]/duration[prev], 1), target_gt3[prev], match], axis=2).astype("float32")
    seq[~observed] = 0.
    return Features(seq, elapsed, context, target_gt3[current].astype("float32"), split[current]), current


class StateNet(nn.Module):
    def __init__(self, *, time_decay):
        super().__init__()
        self.time_decay = time_decay
        self.cell = nn.GRUCell(len(SEQ), 32)
        if time_decay:
            self.log_decay = nn.Parameter(torch.full((32,), -2.))
        self.head = nn.Sequential(nn.Linear(32 + len(CTX), 32), nn.SiLU(), nn.Linear(32, 1))

    def forward(self, sequence, elapsed, context):
        state = sequence.new_zeros((len(sequence), 32))
        for i in range(sequence.shape[1]):
            prior = state
            if self.time_decay:
                prior = state * (-F.softplus(self.log_decay) * elapsed[:, i, None].clamp_min(0) / 60.).exp()
            state = torch.where(elapsed[:, i, None] >= 0, self.cell(sequence[:, i], prior), state)
        return self.head(torch.cat((state, context), dim=1)).squeeze(1)


def scores(y, predicted):
    return dict(auc=float(roc_auc_score(y, predicted)), average_precision=float(average_precision_score(y, predicted)),
                brier=float(brier_score_loss(y, predicted)), log_loss=float(log_loss(y, predicted, labels=[0, 1])))


@torch.inference_mode()
def infer(model, data, subset, batch):
    model.eval()
    return torch.cat([model(*(x[i] for x in data[:3])).sigmoid().cpu() for i in subset.split(batch)]).numpy()


def train_network(data, ids, y, epochs, batch, time_decay, device):
    torch.manual_seed(SEED)
    model = StateNet(time_decay=time_decay).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=.002, weight_decay=.01)
    best, history, out = -1., [], None
    for epoch in range(1, epochs + 1):
        model.train()
        order = ids[0][torch.randperm(len(ids[0]), device=device)]
        for i in order.split(batch):
            optimizer.zero_grad(set_to_none=True)
            loss = F.binary_cross_entropy_with_logits(model(*(x[i] for x in data[:3])), data[3][i])
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 2., error_if_nonfinite=True)
            optimizer.step()
        p = infer(model, data, ids[1], batch)
        validation = scores(y[1], p)
        history.append(dict(epoch=epoch, **validation))
        if validation["auc"] > best:
            best = validation["auc"]
            out = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    model.load_state_dict(out)
    return model, history


def run(args):
    torch.set_num_threads(4)
    device = torch.device(args.device)
    raw = load_log(args.input)
    n_raw = len(raw)
    log = clean_log(raw)
    del raw
    users = split_users(log.user_id)
    split = log.user_id.map(users).to_numpy()
    retrieved, current = build_features(log, split, args.gap)
    indexes = [np.flatnonzero(retrieved.split == s) for s in range(3)]
    ys = [retrieved.label[i] for i in indexes]
    if any(len(np.unique(y)) != 2 for y in ys):
        raise ValueError("Each split must have positive and negative targets")
    membership = [int(log.iloc[current[i]].user_id.nunique()) for i in indexes]
    print(f"{len(log):,} dedup exposures; {len(retrieved):,} eligible targets; {list(map(len, indexes))}", flush=True)
    args.out.mkdir(parents=True, exist_ok=False)
    with args.input.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    protocol = dict(input_sha256=digest, seed=SEED,
                    label="current_exposure_watch_time_gt_3", scope="predict_at_candidate_exposure",
                    max_history_gap_seconds=args.gap, max_history_length=STEPS, min_history_length=1,
                    history_padding_elapsed_seconds=-1, ambiguous_time_excluded=True,
                    requires_previous_watch_end_by_next_timestamp=True, seed_user_split_counts=users.value_counts().to_dict(),
                    data_kind=args.kind, sequence_features=SEQ, context_features=CTX)
    report = dict(protocol=protocol, counts=dict(raw=n_raw, deduplicated=len(log),
                  ambiguous=int(log.ambiguous.sum()), conflicting_keys=int(log.key_conflict.sum()),
                  split_examples=list(map(len, indexes)), split_users=membership,
                  five_history_examples=[int((retrieved.elapsed[i, 0] >= 0).sum()) for i in indexes],
                  positive_rate=[float(y.mean()) for y in ys]))
    del log

    train, dev, test = indexes
    reports = {}
    joined = np.column_stack([retrieved.context, retrieved.sequence.reshape(len(retrieved), -1), retrieved.elapsed/60.])
    for name, x in (("train_only_popularity_logit", retrieved.context[:, :1]),
                    ("candidate_context_logit", retrieved.context[:, :6]),
                    ("state_logit", joined)):
        standard = StandardScaler().fit(x[train])
        estimator = LogisticRegression(max_iter=300).fit(standard.transform(x[train]), ys[0])
        reports[name] = dict(dev=scores(ys[1], estimator.predict_proba(standard.transform(x[dev]))[:, 1]),
                             test=scores(ys[2], estimator.predict_proba(standard.transform(x[test]))[:, 1]))
        if name == "state_logit":
            np.savez(args.out / "state-logit.npz", mean=standard.mean_, scale=standard.scale_,
                     weight=estimator.coef_, intercept=estimator.intercept_)
        print(name, reports[name], flush=True)

    data = [torch.as_tensor(x, device=device) for x in
            [retrieved.sequence, retrieved.elapsed, retrieved.context, retrieved.label]]
    ids = [torch.as_tensor(v, device=device) for v in indexes]
    for name, decay in (("gru", False), ("time_decay_gru", True)):
        model, history = train_network(data, ids, ys, args.epochs, args.batch, decay, device)
        reports[name] = dict(training=history, selected=max(history, key=lambda h: h["auc"]),
                             test=scores(ys[2], infer(model, data, ids[2], args.batch)))
        torch.save(dict(architecture=name, state_dict=model.state_dict(), protocol=protocol), args.out / (name+".pt"))
        print(name, reports[name]["selected"], reports[name]["test"], flush=True)
    report["models"] = reports
    with (args.out / "report.json").open("x", encoding="utf-8") as out:
        json.dump(report, out, indent=2, allow_nan=False)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--kind", choices=("tsinghua", "synthetic"), required=True)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cuda" if torch.cuda.is_available() else "cpu")
    parser.add_argument("--epochs", type=int, default=12)
    parser.add_argument("--batch", type=int, default=768)
    parser.add_argument("--gap", type=int, default=300)
    args = parser.parse_args()
    if min(args.epochs, args.batch, args.gap) < 1:
        parser.error("Use positive epochs, batch and gap")
    run(args)
