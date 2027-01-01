import argparse
import hashlib
import json
from pathlib import Path

import av
import numpy as np
from PIL import Image, ImageOps


VIDEO_EXTENSIONS = {".mp4", ".mov", ".m4v", ".webm", ".mkv"}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}


def first_frame(path, *, labeled=False):
    if path.suffix.lower() in IMAGE_EXTENSIONS:
        with Image.open(path) as image:
            return ImageOps.exif_transpose(image).convert("RGB"), None, 1.0
    if path.suffix.lower() not in VIDEO_EXTENSIONS:
        raise ValueError(f"Unsupported media type: {path}")
    with av.open(path) as container:
        if not container.streams.video:
            raise ValueError(f"No video stream: {path}")
        stream = container.streams.video[0]
        frame = next(container.decode(stream), None)
        if frame is None:
            raise ValueError(f"No decodable video frame: {path}")
        rotation = frame.rotation % 360
        ratio = float(stream.sample_aspect_ratio or 1)
        if rotation not in (0, 90, 180, 270) or (rotation and labeled):
            raise ValueError(f"Unsupported rotation for this input: {path} ({rotation} degrees)")
        image = frame.to_image().convert("RGB")
        if rotation:
            image = image.rotate(rotation, expand=True)
            if rotation != 180:
                ratio = 1 / ratio
        return image, frame.time, ratio


def fit_box(width, height, ratio, side):
    scale = side / max(width * ratio, height)
    w, h = max(1, round(width * ratio * scale)), max(1, round(height * scale))
    return (side - w) // 2, (side - h) // 2, w, h


def letterbox(image, ratio, side):
    left, top, w, h = fit_box(*image.size, ratio, side)
    canvas = Image.new("RGB", (side, side), (124, 116, 104))
    canvas.paste(image.resize((w, h), Image.Resampling.BILINEAR), (left, top))
    return canvas, (left, top, w, h)


def first_fixations(path, width, height):
    frames = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(frames, list) or not frames:
        raise ValueError(f"Missing per-frame fixation list: {path}")
    points = np.asarray(frames[0])
    if points.size == 0:
        return []
    if points.ndim != 2 or points.shape[1] != 2 or points.dtype.kind not in "iuf":
        raise ValueError(f"Expected numeric [y, x] fixation pairs: {path}")
    # CrowdSAL coordinates index the decoded image as row, column.
    y, x = points.T
    if not ((0 <= y) & (y < height) & (0 <= x) & (x < width)).all():
        raise ValueError(f"Fixations outside the {width}x{height} frame: {path}")
    return np.stack((x, y), axis=1).tolist()


def fixation_grid(record, side):
    width, height = record["source_size"]
    left, top, w, h = record["box"]
    x, y = np.asarray(record["fixations_xy"], dtype=np.float64).T
    col = left + ((x + 0.5) * w / width).astype(np.int64).clip(0, w - 1)
    row = top + ((y + 0.5) * h / height).astype(np.int64).clip(0, h - 1)
    counts = np.zeros((side, side), dtype=np.float32)
    np.add.at(counts, (row, col), 1)
    return counts


def paired_files(root):
    for split in ("Train", "Test"):
        videos = {p.stem: p for p in (root / split / "Videos").glob("*.mp4")}
        labels = {p.stem: p for p in (root / split / "Fixations").glob("*.json")}
        if videos.keys() != labels.keys():
            raise ValueError(f"Unpaired {split} IDs: {sorted(videos.keys() ^ labels.keys())[:20]}")
        for video_id, video in sorted(videos.items()):
            if not video_id.isdecimal():
                raise ValueError(f"Expected a numeric CrowdSAL ID: {video}")
            yield split, video_id, video, labels[video_id]


def prepare(root, output, side, extra_roots=()):
    pairs = [pair for folder in (root, *extra_roots) for pair in paired_files(folder)]
    if not pairs:
        raise ValueError(f"No CrowdSAL video/annotation pairs under {root}")
    output.mkdir(parents=True, exist_ok=True)
    if (output / "manifest.json").exists():
        raise FileExistsError(f"Use a new output directory: {output}")
    (output / "frames").mkdir(exist_ok=True)
    records, missing_fixations = [], []
    seen_ids, seen_frames = set(), {}
    for original_split, video_id, video, label in pairs:
        if video_id in seen_ids:
            raise ValueError(f"CrowdSAL ID appears more than once: {video_id}")
        seen_ids.add(video_id)
        image, timestamp, ratio = first_frame(video, labeled=True)
        points = first_fixations(label, *image.size)
        if not points:
            missing_fixations.append(video_id)
            continue
        split = "test" if original_split == "Test" else "val" if int(video_id) % 5 == 0 else "train"
        frame, box = letterbox(image, ratio, side)
        fingerprint = hashlib.sha256(frame.tobytes()).hexdigest()
        if fingerprint in seen_frames:
            previous = seen_frames[fingerprint]
            raise ValueError(f"Duplicate prepared first frame: {previous} and {video_id}; review before splitting")
        seen_frames[fingerprint] = video_id
        path = f"frames/{video_id}.png"
        frame.save(output / path)
        records.append({
            "id": video_id, "split": split, "image": path, "source_size": image.size,
            "layout": "portrait" if image.height > image.width * ratio else "landscape",
            "box": box, "first_frame_time_s": timestamp, "fixations_xy": points,
        })
    counts = {s: sum(r["split"] == s for r in records) for s in ("train", "val", "test")}
    inventory = {"source": "CrowdSAL", "side": side, "empty_first_frame_ids": missing_fixations,
                 "records": records}
    (output / "manifest.json").write_text(json.dumps(inventory, separators=(",", ":")), encoding="utf-8")
    print(json.dumps({"usable": counts, "skipped_empty": missing_fixations}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Extract CrowdSAL's first decoded frame and frame-0 labels.")
    parser.add_argument("--root", type=Path, default=Path("raw-data/crowdsal"))
    parser.add_argument("--extra-root", type=Path, action="append", default=[])
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--side", type=int, default=256)
    args = parser.parse_args()
    if args.side < 64 or args.side % 32:
        parser.error("--side must be a multiple of 32 and at least 64")
    prepare(args.root, args.out, args.side, args.extra_root)
