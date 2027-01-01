"""Lock a portrait first-frame panel, export lab schedules, and score tracker fixations."""
import argparse
from collections import Counter, defaultdict
import csv
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
import random
from zipfile import ZipFile

import numpy as np
from PIL import Image, ImageOps
import torch
from torch.nn import functional as F

from deepgaze_reference import DeepGazeReference
from distillation import file_digest
from firstframe import geometry, rgb_tensor, spatial_log_probs
from prepare import letterbox
from static_deattention import load_static


SCHEMA = "deattention-portrait-static-v1"
SOURCE = Path("raw-data/hf-deattention/d83cfd7a56e6/tsinghua-corrected/top1000-first-frames-corrected.zip")
CATALOG = Path("runs/hf-inspection/d83cfd7a56e6/tsinghua-first-frames.csv")
SOURCE_SHA = "039762456e54f3ba6cd05cf997edb37c251591fea639866aba432b9e6f857cde"
STATIC_RUN = Path("runs/deattention-static-v2")
IIE = Path("weights/deepgaze2e.pth")
IIE_PRIOR = Path("weights/centerbias_mit1003.npy")
GRID = (256, 144)
ANCHORS = ((.5, .5), (.25, .5), (.75, .5), (.5, .3), (.5, .7))
PRACTICE, EVAL, PARTICIPANTS, SEED = 8, 40, 20, 2718
RULES = dict(exposure_ms=1200, exposure_tolerance_ms=50, earliest_ms=120, latest_ms=800,
             min_fixation_ms=80, max_validation_error_deg=1., anchor_tolerance_width=.12,
             min_observers=8, min_anchors=3, min_stimuli=24)
TRIAL_NUMBERS = (
    "onset_ms", "offset_ms", "screen_width_px", "screen_height_px", "left_px", "top_px",
    "width_px", "height_px", "validation_error_deg", "pre_x_px", "pre_y_px",
)
TRIAL_FIELDS = ("trial_id", "participant_id", "stimulus_id", "stimulus_sha256", *TRIAL_NUMBERS)
FIXATION_FIELDS = ("trial_id", "start_ms", "duration_ms", "x_px", "y_px")
MODELS = ("fixed_center", "v2_center_only", "osie_pretrained", "osie_adapted", "deepgaze_iie")


def read_csv(path, required=()):
    with path.open(encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        if not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames):
            raise ValueError(f"Missing or duplicate fields: {path}")
        if not set(required) <= set(reader.fieldnames):
            raise ValueError(f"Missing required fields: {path}")
        rows = list(reader)
    if any(None in r or None in r.values() for r in rows):
        raise ValueError(f"Ragged CSV rows: {path}")
    return rows


def table(path, fields, rows):
    with path.open("x", encoding="utf-8", newline="") as out:
        writer = csv.DictWriter(out, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)


def json_file(path, obj):
    with path.open("x", encoding="utf-8") as out:
        json.dump(obj, out, ensure_ascii=True, indent=2, allow_nan=False)
        out.write("\n")


def difference_hash(rgb):
    pixels = np.asarray(rgb.convert("L").resize((9, 8), Image.Resampling.LANCZOS))
    return int.from_bytes(np.packbits(pixels[:, :-1] > pixels[:, 1:]).tobytes(), "big")


def eligible(row):
    w, h = int(row["width"]), int(row["height"])
    return w < h and abs(w / h - 9/16) <= .03 and float(row["gray_mean"]) >= 5 and float(row["gray_std"]) >= 5


def select(bundle, source, catalog):
    if file_digest(source) != SOURCE_SHA:
        raise ValueError("Unexpected corrected Tsinghua first-frame archive")
    rows = sorted((r for r in read_csv(catalog) if eligible(r)), key=lambda r: int(r["scope_video_id"]))
    if len({r["scope_video_id"] for r in rows}) != len(rows):
        raise ValueError("Duplicate source IDs")
    random.Random(SEED).shuffle(rows)
    images, records, skipped, selected_hashes = [], [], [], []
    (bundle / "stimuli").mkdir()
    with ZipFile(source) as archive:
        for row in rows:
            data = archive.read(row["filename"])
            with Image.open(BytesIO(data)) as src:
                image = ImageOps.exif_transpose(src).convert("RGB")
            w, h = image.size
            digest = sha256(f"{w}:{h}:".encode() + image.tobytes()).hexdigest()
            if (w, h) != (int(row["width"]), int(row["height"])) or digest != row["pixel_sha256"]:
                raise ValueError("Image does not match audited catalog: " + row["scope_video_id"])
            parity = difference_hash(image)
            if any((parity ^ prev).bit_count() < 5 for prev in selected_hashes):
                skipped.append(row["scope_video_id"])
                continue
            i = len(records)
            ident = f"s{i+1:03d}"
            path = "stimuli/" + ident + ".png"
            image.save(bundle / path)
            records.append(dict(stimulus_id=ident, scope_video_id=row["scope_video_id"], image=path,
                                sha256=file_digest(bundle / path), width=w, height=h,
                                subset="practice" if i < PRACTICE else "evaluation"))
            selected_hashes.append(parity)
            images.append(image)
            if len(records) == PRACTICE + EVAL:
                break
    if len(records) != PRACTICE + EVAL:
        raise ValueError("Not enough distinct portrait first frames")
    return records, images, dict(eligible_count=len(rows), skipped_similar=skipped, source_zip_sha256=SOURCE_SHA)


def schedule(records):
    result = []
    for person in range(PARTICIPANTS):
        rng = random.Random(SEED + person + 1)
        pid = f"p{person+1:03d}"
        order = 0
        for subset in ("practice", "evaluation"):
            block = [(r, (i + person) % len(ANCHORS))
                     for i, r in enumerate(r for r in records if r["subset"] == subset)]
            rng.shuffle(block)
            for record, anchor in block:
                order += 1
                u, v = ANCHORS[anchor]
                result.append(dict(trial_id=f"{pid}-{order:02d}", participant_id=pid, order=order,
                                   stimulus_id=record["stimulus_id"], image=record["image"], sha256=record["sha256"],
                                   subset=subset, anchor=anchor, anchor_u=u, anchor_v=v,
                                   exposure_ms=RULES["exposure_ms"]))
    return result


@torch.inference_mode()
def freeze_predictions(images, records, device):
    paths = {k: STATIC_RUN / (k + ".pt") for k in ("osie_pretrained", "osie_adapted")}
    osie, side = load_static(paths["osie_pretrained"], device)
    adapted, adapted_side = load_static(paths["osie_adapted"], device)
    if side != adapted_side:
        raise ValueError("Candidates require different model grids")
    iie = DeepGazeReference(IIE, IIE_PRIOR, device)
    weights = {k: file_digest(v) for k, v in {**paths, "deepgaze_iie": IIE, "deepgaze_iie_prior": IIE_PRIOR}.items()}
    out = defaultdict(list)
    eval_images = [image for image, r in zip(images, records) if r["subset"] == "evaluation"]
    for start in range(0, len(eval_images), 4):
        prepared = [letterbox(im, 1., side) for im in eval_images[start:start+4]]
        rgb = torch.stack([rgb_tensor(im) for im, _ in prepared]).to(device)
        boxes = torch.tensor([box for _, box in prepared], device=device)
        valid, prior = geometry(boxes, side)
        predictions = dict(fixed_center=spatial_log_probs(prior, valid),
                           v2_center_only=spatial_log_probs(prior * adapted.center_gain, valid),
                           osie_pretrained=osie(rgb, valid, prior), osie_adapted=adapted(rgb, valid, prior),
                           deepgaze_iie=iie(rgb, boxes, valid))
        for name in MODELS:
            for i, (x, y, w, h) in enumerate(boxes.tolist()):
                crop = predictions[name][i, y:y+h, x:x+w].exp()
                resampled = F.interpolate(crop[None, None], GRID, mode="bilinear", align_corners=False)[0, 0]
                out[name].append((resampled / resampled.sum()).cpu().numpy())
    return {k: np.stack(out[k]) for k in MODELS}, weights


def prepare(args):
    args.out.mkdir(parents=True, exist_ok=False)
    records, images, source = select(args.out, args.source, args.catalog)
    trials = schedule(records)
    table(args.out / "stimuli.csv", records[0], records)
    table(args.out / "schedule.csv", trials[0], trials)
    table(args.out / "trials-template.csv", TRIAL_FIELDS, [])
    table(args.out / "fixations-template.csv", FIXATION_FIELDS, [])
    json_file(args.out / "instrument-template.json",
              dict(device="", timing_alignment="", validation_method="", fixation_method=""))
    grids, weights = freeze_predictions(images, records, args.device)
    with (args.out / "predictions.npz").open("xb") as stream:
        np.savez_compressed(stream, **grids)
    files = {name: file_digest(args.out / name) for name in ("stimuli.csv", "schedule.csv", "predictions.npz")}
    json_file(args.out / "panel-lock.json", dict(schema=SCHEMA, seed=SEED, rules=RULES, grid_hw=GRID,
                                               source=source, weight_sha256=weights, files=files))
    print(f"{len(records)} stimuli, {len(trials)} planned presentations; panel {file_digest(args.out / 'panel-lock.json')}")


def index(rows, key):
    result = {r[key]: r for r in rows}
    if "" in result or len(rows) != len(result):
        raise ValueError(f"Blank or duplicate {key}")
    return result


def as_numbers(record, keys):
    values = {k: float(record[k]) for k in keys}
    if not all(math.isfinite(value) for value in values.values()):
        raise ValueError("Non-finite measurement")
    return values


def fixation_on_image(trial, events, planned, stimulus, rules):
    """Return one pre-registered post-onset fixation, or a QC exclusion reason."""
    t = as_numbers(trial, TRIAL_NUMBERS)
    x, y, w, h = (t[f"{k}_px"] for k in ("left", "top", "width", "height"))
    if not (x >= 0 and y >= 0 and w > 0 and h > 0 and x+w <= t["screen_width_px"] and y+h <= t["screen_height_px"]):
        raise ValueError(f"Viewport outside screen: {trial['trial_id']}")
    if abs((w/h) / (int(stimulus["width"])/int(stimulus["height"])) - 1) > .01:
        raise ValueError(f"Stimulus aspect ratio changed: {trial['trial_id']}")
    duration = t["offset_ms"] - t["onset_ms"]
    if abs(duration - rules["exposure_ms"]) > rules["exposure_tolerance_ms"]:
        return None, "exposure_duration"
    if not 0 <= t["validation_error_deg"] <= rules["max_validation_error_deg"]:
        return None, "calibration"
    anchor = (x + float(planned["anchor_u"])*w, y + float(planned["anchor_v"])*h)
    if math.hypot(t["pre_x_px"] - anchor[0], t["pre_y_px"] - anchor[1]) > rules["anchor_tolerance_width"]*w:
        return None, "start_position"
    for event in events:
        latency = event["start_ms"] - t["onset_ms"]
        if not rules["earliest_ms"] <= latency < rules["latest_ms"]:
            continue
        if event["duration_ms"] < rules["min_fixation_ms"] or event["start_ms"] + event["duration_ms"] > t["offset_ms"]:
            continue
        px, py = event["x_px"], event["y_px"]
        if x <= px < x+w and y <= py < y+h:
            return ((px-x)/w, (py-y)/h, latency), "valid"
    return None, "no_eligible_fixation"


def check_bundle(bundle):
    lock_file = bundle / "panel-lock.json"
    lock = json.loads(lock_file.read_text(encoding="utf-8"))
    if lock["schema"] != SCHEMA or lock["grid_hw"] != list(GRID) or lock["rules"] != RULES:
        raise ValueError("Unrecognized panel or scoring rules")
    for name in ("stimuli.csv", "schedule.csv", "predictions.npz"):
        if file_digest(bundle / name) != lock["files"][name]:
            raise ValueError(f"Locked file changed: {name}")
    stimuli = index(read_csv(bundle / "stimuli.csv"), "stimulus_id")
    for name, r in stimuli.items():
        if r["image"] != f"stimuli/{name}.png" or file_digest(bundle / r["image"]) != r["sha256"]:
            raise ValueError(f"Stimulus changed: {name}")
    return file_digest(lock_file), stimuli, index(read_csv(bundle / "schedule.csv"), "trial_id")


def ingest(bundle, trials_path, fixations_path):
    panel, stimuli, plan = check_bundle(bundle)
    trials = index(read_csv(trials_path, TRIAL_FIELDS), "trial_id")
    if not trials:
        raise ValueError("No tracker trials. The CSV templates do not contain observations.")
    grouped = defaultdict(dict)
    for event in read_csv(fixations_path, FIXATION_FIELDS):
        key = event["trial_id"]
        if key not in trials:
            raise ValueError(f"Fixation for an unknown recorded trial: {key}")
        f = as_numbers(event, FIXATION_FIELDS[1:])
        if f["duration_ms"] < 0 or f["start_ms"] in grouped[key]:
            raise ValueError(f"Duplicate fixation timestamp or negative duration: {key}")
        grouped[key][f["start_ms"]] = f
    observations, qc, intervals = defaultdict(list), Counter(), defaultdict(list)
    for key, trial in trials.items():
        p = plan.get(key)
        if p is None or any(trial[k] != p[k] for k in ("participant_id", "stimulus_id")):
            raise ValueError(f"Recorded trial does not match the schedule: {key}")
        r = stimuli[p["stimulus_id"]]
        if trial["stimulus_sha256"] != r["sha256"]:
            raise ValueError(f"Displayed stimulus digest differs: {key}")
        t = as_numbers(trial, ("onset_ms", "offset_ms"))
        if t["offset_ms"] <= t["onset_ms"]:
            raise ValueError(f"Invalid recorded exposure interval: {key}")
        intervals[p["participant_id"]].append((int(p["order"]), t["onset_ms"], t["offset_ms"]))
        if p["subset"] == "practice":
            qc["practice"] += 1
            continue
        events = [event for _, event in sorted(grouped[key].items())]
        fix, reason = fixation_on_image(trial, events, p, r, RULES)
        qc[reason] += 1
        if fix is not None:
            observations[p["stimulus_id"]].append((p["participant_id"], int(p["anchor"]), *fix))
    for person, timing in intervals.items():
        ordered = sorted(timing)
        if any(a[2] > b[1] for a, b in zip(ordered, ordered[1:])):
            raise ValueError(f"Overlapping or misordered exposures for {person}")
    eligible = {i: obs for i, obs in observations.items() if len(obs) >= RULES["min_observers"] and
                len({r[1] for r in obs}) >= RULES["min_anchors"]}
    coverage = {r["stimulus_id"]: dict(observers=len(observations[r["stimulus_id"]]),
                                      anchors=len({v[1] for v in observations[r["stimulus_id"]]}))
                for r in stimuli.values() if r["subset"] == "evaluation"}
    return panel, stimuli, qc, eligible, coverage


def point_scores(maps, stimuli, observations):
    ids = [r["stimulus_id"] for r in stimuli.values() if r["subset"] == "evaluation"]
    expected = (len(ids), *GRID)
    if tuple(maps.files) != MODELS:
        raise ValueError("Prediction archive has unexpected model columns")
    array = {name: maps[name] for name in MODELS}
    for name, values in array.items():
        if (values.shape != expected or not np.isfinite(values).all() or (values < 0).any() or
                not np.allclose(values.sum((1, 2)), 1, atol=1e-5)):
            raise ValueError(f"Invalid locked density: {name}")
    values = {}
    for index, ident in enumerate(ids):
        if ident not in observations:
            continue
        xy = np.asarray([r[2:4] for r in observations[ident]])
        cols = np.minimum(np.floor(xy[:, 0]*GRID[1]).astype(int), GRID[1]-1)
        rows = np.minimum(np.floor(xy[:, 1]*GRID[0]).astype(int), GRID[0]-1)
        logs = {name: float(np.log2(np.maximum(matrix[index, rows, cols], 1e-30)).mean())
                for name, matrix in array.items()}
        values[ident] = {name: value - logs["fixed_center"] for name, value in logs.items()}
    return values


def score(args):
    panel, stimuli, qc, observations, coverage = ingest(args.bundle, args.trials, args.fixations)
    if args.kind == "eye_tracker":
        raw = json.loads(args.instrument.read_text(encoding="utf-8-sig"))
        fields = ("device", "timing_alignment", "validation_method", "fixation_method")
        if any(not isinstance(raw.get(k), str) or not raw[k].strip() for k in fields):
            raise ValueError("Instrument metadata is incomplete")
        meta = {key: raw[key] for key in fields}
    else:
        meta = None
    count = len(observations)
    result = dict(schema=SCHEMA, panel_sha256=panel, data_kind=args.kind, qc=dict(qc), coverage=coverage,
                  trials_sha256=file_digest(args.trials), fixations_sha256=file_digest(args.fixations),
                  scored_stimuli=count, observed_stimuli=sum(r["observers"] > 0 for r in coverage.values()),
                  observer_ids_count=len({r[0] for rows in observations.values() for r in rows}),
                  instrument=meta, metrics=None)
    measured = None
    if count >= RULES["min_stimuli"]:
        with np.load(args.bundle / "predictions.npz", allow_pickle=False) as maps:
            values = point_scores(maps, stimuli, observations)
        if args.kind == "eye_tracker":
            mean = {k: float(np.mean([row[k] for row in values.values()])) for k in MODELS}
            comparisons = {}
            rng = np.random.default_rng(SEED)
            indexes = rng.integers(count, size=(10000, count))
            for k in ("v2_center_only", "osie_pretrained", "deepgaze_iie"):
                delta = np.array([r["osie_adapted"]-r[k] for r in values.values()])
                comparisons[k] = dict(mean=float(delta.mean()), wins=int((delta > 0).sum()),
                                      stimulus_bootstrap_ci=np.quantile(delta[indexes].mean(1), [.025, .975]).tolist())
            result["metrics"] = dict(macro_bits_vs_fixed_center=mean, adapted_minus=comparisons)
            measured = [dict(stimulus_id=i, **coverage[i], **values[i]) for i in values]
        result["status"] = "measured" if args.kind == "eye_tracker" else "synthetic_pipeline_pass_no_accuracy"
    else:
        result["status"] = "insufficient_coverage"
    args.out.mkdir(parents=True, exist_ok=False)
    json_file(args.out / "report.json", result)
    if measured:
        table(args.out / "per-stimulus.csv", measured[0], measured)
    print(json.dumps(result, ensure_ascii=True), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("prepare")
    make.add_argument("--source", type=Path, default=SOURCE)
    make.add_argument("--catalog", type=Path, default=CATALOG)
    make.add_argument("--device", choices=("cpu", "cuda"), default="cuda")
    make.add_argument("--out", type=Path, required=True)
    evaluate = commands.add_parser("score")
    for name in ("bundle", "trials", "fixations", "out"):
        evaluate.add_argument("--"+name, type=Path, required=True)
    evaluate.add_argument("--kind", choices=("eye_tracker", "synthetic"), required=True)
    evaluate.add_argument("--instrument", type=Path)
    args = parser.parse_args()
    if args.command == "score" and args.kind == "eye_tracker" and not args.instrument:
        evaluate.error("--instrument is required for device recordings")
    {"prepare": prepare, "score": score}[args.command](args)
