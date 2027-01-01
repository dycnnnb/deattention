import argparse
import csv
import json
from pathlib import Path
from types import SimpleNamespace

import torch
from torch.utils.data import DataLoader

from content_attention import shift_audit
from deepgaze_reference import DeepGazeReference
from distillation import file_digest
from finetune_student import check_holdout
from firstframe import Frames, device_for, evaluate_candidates, load_model
from pairwise_attention import test_pairs
from validate_content import SIGMAS, check_sources, rank_correlations


def check_experiment(args):
    old = Frames(args.old_manifest, "train")
    expanded = Frames(args.manifest, "train")
    validation = Frames(args.validation, "val", "portrait")
    test = Frames(args.test, "test", "portrait")
    old_by_id = {r["id"]: r for r in old.records}
    new_by_id = {r["id"]: r for r in expanded.records}
    if not old_by_id.keys() < new_by_id.keys():
        raise ValueError("The expanded training set must retain all original samples and add new ones")
    for key, record in old_by_id.items():
        if (new_by_id[key] != record or file_digest(old.root / record["image"])
                != file_digest(expanded.root / record["image"])):
            raise ValueError(f"Existing training sample changed: {key}")
    added = [r for key, r in new_by_id.items() if key not in old_by_id]
    if (len(test) < 6 or any(r["layout"] != "portrait" or abs(r["box"][2] / r["box"][3] - 9 / 16) > 0.035
                             for r in [*added, *test.records])):
        raise ValueError("Expected new 9:16 portrait training clips and at least six matching fresh test clips")
    if len({old.side, expanded.side, validation.side, test.side}) != 1:
        raise ValueError("Frame grids must match")
    previous = [args.old_manifest, args.validation, *args.exclude]
    check_sources(args.sources, SimpleNamespace(records=added), previous)
    check_holdout(args.manifest, validation, test)
    for path in previous:
        check_holdout(path, test)
    check_sources(args.sources, test, [args.manifest, *previous])
    counts = {"old_train": len(old), "expanded_train": len(expanded), "new_portraits": len(added),
              "old_portraits": sum(r["layout"] == "portrait" for r in old.records),
              "validation": len(validation), "fresh_test": len(test)}
    print(json.dumps(counts), flush=True)
    return test, counts


def compare(args, test, counts):
    device = device_for(args.device)
    hashes = {"teacher_sha256": file_digest(args.weights), "prior_sha256": file_digest(args.centerbias),
              "holdout_sha256": file_digest(args.validation)}
    models, checkpoint_hashes = {}, {}
    for label, folder, manifest in (("old", args.old_run, args.old_manifest), ("expanded", args.run, args.manifest)):
        expected = {**hashes, "train_manifest_sha256": file_digest(manifest)}
        for variant in ("standard", "content", "content_shift"):
            path = folder / f"{variant}.pt"
            checkpoint = torch.load(path, map_location="cpu", weights_only=True)
            if (checkpoint["side"] != test.side or checkpoint["variant"] != variant
                    or any(checkpoint["provenance"].get(k) != v for k, v in expected.items())):
                raise ValueError(f"Incompatible comparison checkpoint: {path}")
            name = f"{label}_{variant}"
            models[name], _ = load_model(path, device)
            checkpoint_hashes[name] = file_digest(path)
    mit = DeepGazeReference(args.weights, args.centerbias, device)
    uniform = DeepGazeReference(args.weights, None, device)
    loader = DataLoader(test, batch_size=2)
    content_models = {name: model for name, model in models.items() if name != "expanded_standard"}
    rows, ids = test_pairs(content_models, models["expanded_standard"], mit, uniform, loader, device)
    for row in rows:
        row["expanded_standard"] = row.pop("standard_no_prior")
    keys = (*models, "deepgaze_mit", "deepgaze_uniform")
    rho = {str(sigma): rank_correlations(rows, f"mouse_{sigma}", keys) for sigma in SIGMAS}

    def predict(image, boxes, valid, prior):
        return {"deepgaze_iie": mit(image, boxes, valid),
                **{name: model(image, valid, prior) for name, model in models.items()}}

    stats = {"scope": "new CrowdSAL 9:16 Shorts; frame-0 mouse proxy, not real swipes",
             "samples": counts, "test_ids": ids, "pairs": len(rows),
             "test_sha256": file_digest(args.test), "checkpoint_sha256": checkpoint_hashes,
             "overlap_from_student_content_maps": rho,
             "fixation_from_student_total_maps": evaluate_candidates(predict, loader, device),
             "shift_tv": {name: shift_audit(models[name], loader, device)
                          for name in ("old_content_shift", "expanded_content_shift")}}
    args.out.mkdir(parents=True, exist_ok=False)
    with (args.out / "pair-overlaps.csv").open("x", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    (args.out / "report.json").write_text(json.dumps(stats, indent=2, allow_nan=False), encoding="utf-8")
    print(json.dumps({"overlap": rho, "shift_tv": stats["shift_tv"]}, indent=2))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description="Compare original and expanded portrait training on a new holdout.")
    for flag in ("manifest", "old-manifest", "validation", "test"):
        cli.add_argument(f"--{flag}", type=Path, required=True)
    cli.add_argument("--exclude", nargs="+", type=Path, required=True)
    cli.add_argument("--check-only", action="store_true")
    cli.add_argument("--run", type=Path)
    cli.add_argument("--old-run", type=Path, default=Path("runs/crowdsal-content"))
    cli.add_argument("--sources", type=Path, default=Path("raw-data/crowdsal-metadata"))
    cli.add_argument("--weights", type=Path, default=Path("weights/deepgaze2e.pth"))
    cli.add_argument("--centerbias", type=Path, default=Path("weights/centerbias_mit1003.npy"))
    cli.add_argument("--out", type=Path)
    cli.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    args = cli.parse_args()
    if not args.check_only and (not args.run or not args.out):
        cli.error("Pass --run and --out unless using --check-only")
    data, counts = check_experiment(args)
    if not args.check_only:
        compare(args, data, counts)
