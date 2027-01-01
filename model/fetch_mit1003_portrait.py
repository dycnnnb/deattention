"""Retrieve the MIT1003 portrait subset without downloading all landscape stimuli."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re
import struct
from tempfile import TemporaryDirectory
import time
from zipfile import ZipFile, ZIP_STORED
import zlib

from huggingface_hub import HfApi, hf_hub_url
from huggingface_hub.utils import build_hf_headers, get_session
from PIL import Image


REPO = "dycnnnb/deattention"
REV = "abb8e648f75cda6b5eec15bd5f9134f87c8bea27"
ROOT = Path("raw-data/hf-results") / REV[:12] / "dataset/mit1003"


class RangeZip:
    def __init__(self, info):
        self.info = info
        self.url = hf_hub_url(REPO, info.path, repo_type="dataset", revision=REV)

    def get(self, start, count):
        if not 0 <= start < start + count <= self.info.size or count > 4 * 1024**2:
            raise ValueError("Invalid bounded ZIP range")
        finish = start + count - 1
        for i in range(4):
            try:
                with get_session().stream(
                        "GET", self.url,
                        headers={**build_hf_headers(), "Range": f"bytes={start}-{finish}",
                                 "Accept-Encoding": "identity"}, follow_redirects=True, timeout=30) as r:
                    if (r.status_code != 206 or
                            r.headers.get("content-range") != f"bytes {start}-{finish}/{self.info.size}"):
                        raise ValueError("Hub did not return the requested byte range")
                    result = bytearray()
                    for chunk in r.iter_bytes():
                        result.extend(chunk)
                        if len(result) > count:
                            raise ValueError("Range returned unexpected length")
                    if len(result) != count:
                        raise ValueError("Truncated range")
                    return bytes(result)
            except Exception as exc:
                if i == 3:
                    raise RuntimeError(f"{self.info.path}, byte {start}: {type(exc).__name__}") from None
                time.sleep(2**i)

    def directory(self):
        tail = self.get(self.info.size - 65557, 65557)
        eocd = tail.rfind(b"PK\x05\x06")
        if eocd < 0:
            raise ValueError("Missing ZIP directory")
        size, offset = struct.unpack_from("<II", tail, eocd + 12)
        if size > 2 * 1024**2 or not 0 < offset < self.info.size:
            raise ValueError("Unexpected MIT1003 ZIP directory")
        with ZipFile(BytesIO(self.get(offset, self.info.size - offset))) as archive:
            for member in archive.infolist():
                member.header_offset += offset
                yield member

    def read(self, member):
        if member.file_size > 2_000_000 or not 0 <= member.compress_size < 2_000_000:
            raise ValueError("Unexpected MIT1003 stimulus size")
        offset = member.header_offset
        header = self.get(offset, min(member.compress_size + 4096, self.info.size - offset))
        if header[:4] != b"PK\x03\x04":
            raise ValueError("Invalid ZIP member header")
        size_name, size_extra = struct.unpack_from("<HH", header, 26)
        if header[30:30 + size_name].decode("utf-8") != member.filename:
            raise ValueError("ZIP directory does not match the member name")
        start = 30 + size_name + size_extra
        compressed = header[start:start + member.compress_size]
        if len(compressed) != member.compress_size:
            compressed = self.get(offset + start, member.compress_size)
        if member.compress_type == 0:
            data = compressed
        elif member.compress_type == 8:
            inflater = zlib.decompressobj(-15)
            data = inflater.decompress(compressed, member.file_size + 1)
            if not inflater.eof:
                raise ValueError("Invalid deflate length")
        else:
            raise ValueError("Unsupported ZIP compression")
        if len(data) != member.file_size or zlib.crc32(data) != member.CRC:
            raise ValueError("ZIP member CRC or length mismatch")
        return data


def main():
    expected = ["dataset/mit1003/" + name for name in ("ALLFIXATIONMAPS.zip", "ALLSTIMULI.zip")]
    entries = HfApi().get_paths_info(REPO, expected, repo_type="dataset", revision=REV)
    archives = {e.path: RangeZip(e) for e in entries}
    fix, stimuli = [archives[k] for k in expected]
    ROOT.mkdir(parents=True, exist_ok=True)
    target = ROOT / "ALLFIXATIONMAPS.zip"
    saved = ROOT / "PORTRAIT_STIMULI.zip"
    with ThreadPoolExecutor(max_workers=8) as workers:
        if not target.exists():
            step = 2 * 1024**2
            offsets = range(0, fix.info.size, step)
            blob = b"".join(workers.map(lambda i: fix.get(i, min(step, fix.info.size - i)), offsets))
            if sha256(blob).hexdigest() != fix.info.lfs.sha256:
                raise ValueError("Fixation ZIP digest mismatch")
            with target.open("xb") as f:
                f.write(blob)
        if sha256(target.read_bytes()).hexdigest() != fix.info.lfs.sha256:
            raise ValueError("Local fixation ZIP does not match the pinned archive")

        selected, all_ids = set(), set()
        with ZipFile(target) as masks:
            for name in masks.namelist():
                stem = Path(name).name.removesuffix("_fixPts.jpg")
                if stem == Path(name).name:
                    continue
                if not re.fullmatch(r"[a-zA-Z0-9_.-]+", stem) or stem in all_ids:
                    raise ValueError(f"Unexpected fixation ID: {stem}")
                all_ids.add(stem)
                with Image.open(BytesIO(masks.read(name))) as mask:
                    if mask.height > mask.width:
                        selected.add(stem)
        if len(all_ids) != 1003 or not selected:
            raise ValueError("Expected 1003 MIT1003 fixation maps")
        print(f"Found {len(selected)} portrait fixation maps out of {len(all_ids)}", flush=True)
        if saved.exists():
            with ZipFile(saved) as archive:
                if set(archive.namelist()) != {f"{s}.jpeg" for s in selected} or archive.testzip():
                    raise ValueError("Invalid saved portrait archive")
            return
        members = [m for m in stimuli.directory() if Path(m.filename).suffix.lower() == ".jpeg" and
                   Path(m.filename).stem in selected and ".svn" not in Path(m.filename).parts]
        if len(members) != len(selected) or {Path(m.filename).stem for m in members} != selected:
            raise ValueError("Could not pair all portrait stimuli")
        with TemporaryDirectory(dir=ROOT, prefix="portrait-") as temp:
            partial = Path(temp) / saved.name
            with ZipFile(partial, "x", compression=ZIP_STORED) as output:
                for i, (member, data) in enumerate(zip(members, workers.map(stimuli.read, members)), 1):
                    with Image.open(BytesIO(data)) as image:
                        if image.height <= image.width:
                            raise ValueError(f"Stimulus/mask orientation mismatch: {member.filename}")
                    output.writestr(Path(member.filename).name, data)
                    if i % 25 == 0:
                        print(f"Verified {i}/{len(members)} stimuli", flush=True)
            partial.rename(saved)
        print(f"Saved {saved}: {len(members)} images", flush=True)


if __name__ == "__main__":
    main()
