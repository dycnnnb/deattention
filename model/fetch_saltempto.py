"""Fetch only frame 1 and three label windows from the audited private HF revision."""
import hashlib
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

REPO = "dycnnnb/deattention"
REV = "d83cfd7a56e6780f155ae44a6df8002ace90ff2a"
ROOT = Path("raw-data/hf-deattention") / REV[:12]
INCOMPLETE = {"video_0049", "video_0176", "video_0217"}
WINDOWS = (1, 2, 4)


def download(info):
    from huggingface_hub import hf_hub_url
    from huggingface_hub.utils import build_hf_headers, get_session

    dest = ROOT / info.path
    if not 0 < info.size <= 2_000_000:
        raise ValueError(f"Unexpected sample size: {info.path}")

    def matches(data):
        if len(data) != info.size:
            return False
        if info.lfs:
            return hashlib.sha256(data).hexdigest() == info.lfs.sha256
        header = f"blob {len(data)}\0".encode()
        return hashlib.sha1(header + data).hexdigest() == info.blob_id

    if dest.exists():
        if not matches(dest.read_bytes()):
            raise ValueError(f"Existing file does not match pinned revision: {dest}")
        return
    url = hf_hub_url(REPO, info.path, repo_type="dataset", revision=REV)
    for attempt in range(4):
        try:
            response = get_session().get(url, headers=build_hf_headers(), follow_redirects=True, timeout=45)
            response.raise_for_status()
            if not matches(response.content):
                raise ValueError("Digest mismatch")
            break
        except Exception as exc:
            if attempt == 3:
                raise RuntimeError(f"{info.path}: {type(exc).__name__}") from None
            time.sleep(2 ** (attempt + 1))
    dest.parent.mkdir(parents=True, exist_ok=True)
    with dest.open("xb") as stream:
        stream.write(response.content)


def main():
    from huggingface_hub import HfApi

    api = HfApi()

    def metadata(paths):
        for attempt in range(5):
            try:
                items = api.get_paths_info(REPO, paths, repo_type="dataset", revision=REV)
                break
            except Exception:
                if attempt == 4:
                    raise
                time.sleep(2 ** (attempt + 1))
        by_path = {item.path: item for item in items}
        return [by_path[path] for path in paths]

    videos = []
    for item in metadata(["train_videos.txt", "val_videos.txt"]):
        download(item)
        videos.extend((ROOT / item.path).read_text(encoding="utf-8").split())
    if len(set(videos)) != 214 or not all(re.fullmatch(r"video_\d{4}", v) for v in videos):
        raise ValueError("Unexpected video IDs")
    paths = [f"annotation/{v}/{name}" for v in videos if v not in INCOMPLETE
             for name in ["images/0001.png", *(f"fixation/{i:04d}.png" for i in WINDOWS)]]
    with ThreadPoolExecutor(max_workers=8) as pool:
        groups = [paths[i:i + 48] for i in range(0, len(paths), 48)]
        files = [item for group in pool.map(metadata, groups) for item in group]
        print(f"{len(files)} files, {sum(f.size for f in files)} bytes including cache", flush=True)
        for i, _ in enumerate(pool.map(download, files), 1):
            if i % 80 == 0 or i == len(files):
                print(f"Verified {i}/{len(files)}", flush=True)


if __name__ == "__main__":
    main()
