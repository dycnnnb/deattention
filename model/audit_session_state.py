"""Reload the trained session models and compare them on the same held-out users."""
import argparse
from hashlib import file_digest
import json
from pathlib import Path

import numpy as np
from sklearn.metrics import roc_auc_score
import torch

from train_session_state import SEED, StateNet, build_features, clean_log, infer, load_log, scores, split_users


def auc_deltas_by_user(labels, predictions, user, replicates):
    unique, inverse = np.unique(user, return_inverse=True)
    rng = np.random.default_rng(SEED)
    diffs = {k: [] for k in ("gru", "state_logit", "candidate_context_logit") if k in predictions}
    for _ in range(replicates):
        weights = rng.multinomial(len(unique), np.full(len(unique), 1/len(unique)))[inverse]
        if not weights[labels == 1].any() or not weights[labels == 0].any():
            continue
        base = roc_auc_score(labels, predictions["time_decay_gru"], sample_weight=weights)
        for k in diffs:
            diffs[k].append(base-roc_auc_score(labels, predictions[k], sample_weight=weights))
    return {k: dict(mean=float(np.mean(delta)), interval_95pct=np.quantile(delta, [.025, .975]).tolist(),
                    replicates=len(delta)) for k, delta in diffs.items() if delta}


def run(args):
    report = json.loads((args.run / "report.json").read_text(encoding="utf-8"))
    with args.input.open("rb") as stream:
        if file_digest(stream, "sha256").hexdigest() != report["protocol"]["input_sha256"]:
            raise ValueError("Audit must match the original training log")
    log = clean_log(load_log(args.input))
    split = log.user_id.map(split_users(log.user_id)).to_numpy()
    retrieved, current = build_features(log, split, report["protocol"]["max_history_gap_seconds"])
    test = np.flatnonzero(retrieved.split == 2)
    y = retrieved.label[test]
    user = log.user_id.to_numpy()[current[test]]
    x = np.column_stack((retrieved.context[test], retrieved.sequence[test].reshape(len(test), -1),
                         retrieved.elapsed[test] / 60))
    predictions = {}
    with np.load(args.run / "state-logit.npz", allow_pickle=False) as model:
        z = (x - model["mean"]) / model["scale"] @ model["weight"].T + model["intercept"]
        predictions["state_logit"] = 1 / (1+np.exp(-z.ravel()))
    device = torch.device(args.device)
    data = [torch.as_tensor(t[test], device=device) for t in
            (retrieved.sequence, retrieved.elapsed, retrieved.context)]
    for name, decay in (("gru", False), ("time_decay_gru", True)):
        ckpt = torch.load(args.run / (name+".pt"), weights_only=True, map_location="cpu")
        if ckpt["architecture"] != name or ckpt["protocol"]["input_sha256"] != report["protocol"]["input_sha256"]:
            raise ValueError("Unexpected checkpoint")
        model = StateNet(time_decay=decay).to(device)
        model.load_state_dict(ckpt["state_dict"])
        predictions[name] = infer(model, data, torch.arange(len(test), device=device), 768)
    scored = {name: scores(y, pred) for name, pred in predictions.items()}
    if any(abs(report["models"][name]["test"]["auc"] - values["auc"]) > 1e-5 for name, values in scored.items()):
        raise RuntimeError("Reloaded model does not reproduce its documented test AUC")

    slices = {}
    length = (retrieved.elapsed[test] >= 0).sum(1)
    for k in sorted(np.unique(length)):
        selected = length == k
        if len(np.unique(y[selected])) == 2:
            slices[int(k)] = dict(n=int(selected.sum()), auc={name: float(roc_auc_score(y[selected], p[selected]))
                                                           for name, p in predictions.items()})
    final = dict(test_samples=len(test), test_users=len(np.unique(user)), scores=scored,
                 history_length_slices=slices, bootstrapped_auc_deltas=auc_deltas_by_user(y, predictions, user, args.draws))
    with (args.run / "paired-audit.json").open("x", encoding="utf-8") as out:
        json.dump(final, out, indent=2, allow_nan=False)
    print(json.dumps(final), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--draws", type=int, default=1000)
    args = parser.parse_args()
    if args.draws < 1:
        parser.error("--draws must be positive")
    torch.set_num_threads(4)
    run(args)
