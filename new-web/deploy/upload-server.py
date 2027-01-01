"""Consent-based original uploads, private SQLite queue, and token-scoped results."""
from contextlib import contextmanager, closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
import hmac
import json
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time

BASE = "/api/predictions"
ROUTE = re.compile(r"/api/predictions/([0-9a-f]{32})(?:/(original|preview|complete|frames/([0-9]{1,5})|chunks/([0-9]{1,10})))?$")
ORIGINS = {"https://deattention.dycproject.dpdns.org", "https://deattention-showcase.pages.dev"}
ORIGINS.update(filter(None, os.environ.get("UPLOAD_EXTRA_ORIGINS", "").split(",")))
MAX_UPLOAD = 80 * 1024**2
CHUNK_LIMIT = 2 * 1024**2
UPLOAD_TTL = 3600
RETENTION = 7 * 86400
DISK_FLOOR = 2 * 1024**3
MAX_JOBS = 4
ISO_BRANDS = {"image/avif": {b"avif", b"avis"}, "video/quicktime": {b"qt  "}}


def box_brands(data):
    if data[4:8] != b"ftyp":
        return set()
    end = min(len(data), int.from_bytes(data[:4], "big"))
    return {data[8:12]} | {data[i:i + 4] for i in range(16, end - 3, 4)} if end >= 16 else set()


def transport_stream(data):
    return any(len(data) > start + 2 * step and all(data[start + n * step] == 0x47 for n in range(3))
               for start, step in ((0, 188), (4, 192), (0, 204)))


MEDIA = {
    "image/jpeg": ("image.jpg", lambda d: d.startswith(b"\xff\xd8\xff")),
    "image/png": ("image.png", lambda d: d.startswith(b"\x89PNG\r\n\x1a\n")),
    "image/webp": ("image.webp", lambda d: d.startswith(b"RIFF") and d[8:12] == b"WEBP"),
    "image/avif": ("image.avif", lambda d: bool(box_brands(d) & ISO_BRANDS["image/avif"])),
    "image/gif": ("image.gif", lambda d: d.startswith((b"GIF87a", b"GIF89a"))),
    "image/bmp": ("image.bmp", lambda d: d.startswith(b"BM")),
    "video/quicktime": ("video.mov", lambda d: d[4:8] in (b"moov", b"mdat", b"wide") or
                        bool(box_brands(d) & ISO_BRANDS["video/quicktime"])),
    "video/mp4": ("video.mp4", lambda d: bool(box_brands(d)) and not
                  box_brands(d) & {b"avif", b"avis", b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1", b"qt  "}),
    "video/webm": ("video.webm", lambda d: d.startswith(b"\x1a\x45\xdf\xa3")),
    "video/x-matroska": ("video.mkv", lambda d: d.startswith(b"\x1a\x45\xdf\xa3")),
    "video/x-msvideo": ("video.avi", lambda d: d.startswith(b"RIFF") and d[8:12] == b"AVI "),
    "video/mpeg": ("video.mpg", lambda d: d.startswith((b"\x00\x00\x01\xba", b"\x00\x00\x01\xb3"))),
    "video/mp2t": ("video.ts", transport_stream),
    "video/x-flv": ("video.flv", lambda d: d.startswith(b"FLV\x01")),
    "video/x-ms-wmv": ("video.wmv", lambda d: d.startswith(bytes.fromhex("3026b2758e66cf11a6d900aa0062ce6c"))),
    "video/ogg": ("video.ogv", lambda d: d.startswith(b"OggS")),
}

MIME_ALIASES = {
    "image/jpg": "image/jpeg", "image/pjpeg": "image/jpeg", "image/x-ms-bmp": "image/bmp",
    "video/x-m4v": "video/mp4", "video/mov": "video/quicktime",
    "video/avi": "video/x-msvideo", "video/msvideo": "video/x-msvideo",
    "video/mkv": "video/x-matroska", "video/3gpp": "video/mp4",
    "application/x-matroska": "video/x-matroska", "video/flv": "video/x-flv",
    "video/x-ms-asf": "video/x-ms-wmv", "application/vnd.ms-asf": "video/x-ms-wmv",
    "application/ogg": "video/ogg",
}


def media_mime(declared, prefix):
    parsed = declared.partition(";")[0].strip().lower()
    parsed = MIME_ALIASES.get(parsed, parsed)
    detected = next((mime for mime, (_, matches) in MEDIA.items() if matches(prefix)), None)
    if parsed in ("", "application/octet-stream") or parsed == detected:
        return detected
    if parsed in ("video/mp4", "video/quicktime") and detected in ("video/mp4", "video/quicktime"):
        return detected
    if parsed in ("video/webm", "video/x-matroska") and detected == "video/webm":
        return parsed
    return None


class Store:
    def __init__(self, root, min_free=DISK_FLOOR):
        self.root = root
        self.min_free = min_free
        root.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.event = threading.Event()
        self.upload_lock = threading.BoundedSemaphore(2)
        self.chunk_lock = threading.Lock()
        with self.db() as db:
            db.executescript("""
                PRAGMA journal_mode = WAL;
                CREATE TABLE IF NOT EXISTS jobs (
                  id TEXT PRIMARY KEY, token TEXT NOT NULL, mime TEXT NOT NULL,
                  size INTEGER NOT NULL, checksum TEXT, created INTEGER NOT NULL,
                  expires INTEGER NOT NULL, state TEXT NOT NULL, frames INTEGER NOT NULL DEFAULT 0,
                  width INTEGER, height INTEGER, times TEXT, error TEXT
                );
                UPDATE jobs SET state='queued', frames=0 WHERE state='running';
            """)
        self.remove_expired()

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.root / "uploads.sqlite3", timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def folder(self, key):
        return self.root / key

    def reserve(self, mime, size, ttl=RETENTION):
        now = int(time.time())
        identifier, token = secrets.token_hex(16), secrets.token_urlsafe(32)
        with self.db() as db:
            db.execute("BEGIN IMMEDIATE")
            active = db.execute("SELECT count(*) FROM jobs WHERE state IN ('uploading','queued','running')").fetchone()[0]
            if active >= MAX_JOBS or shutil.disk_usage(self.root).free < self.min_free + size:
                return None
            db.execute("INSERT INTO jobs(id,token,mime,size,created,expires,state) VALUES(?,?,?,?,?,?,?)",
                       (identifier, sha256(token.encode()).hexdigest(), mime, size, now, now + ttl, "uploading"))
        return identifier, token, now + ttl

    def lookup(self, key, token=None):
        with self.db() as db:
            row = db.execute("SELECT * FROM jobs WHERE id=? AND expires>?", (key, int(time.time()))).fetchone()
        if row and (token is None or hmac.compare_digest(row["token"], sha256(token.encode()).hexdigest())):
            return row
        return None

    def delete(self, key):
        with self.db() as db:
            db.execute("DELETE FROM jobs WHERE id=?", (key,))
        shutil.rmtree(self.folder(key), ignore_errors=True)

    def remove_expired(self):
        with self.db() as db:
            expired = db.execute("SELECT id FROM jobs WHERE expires<=?", (int(time.time()),)).fetchall()
        for row in expired:
            self.delete(row["id"])
        with self.db() as db:
            known = {row[0] for row in db.execute("SELECT id FROM jobs")}
        for folder in self.root.iterdir():
            if folder.is_dir() and re.fullmatch("[0-9a-f]{32}", folder.name) and folder.name not in known:
                if time.time() - folder.stat().st_mtime > 60:
                    shutil.rmtree(folder, ignore_errors=True)

    def worker(self, model, decode, limit_error, max_result, compact=None, make_preview=None):
        while True:
            with self.db() as db:
                job = db.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created LIMIT 1").fetchone()
                if job:
                    db.execute("UPDATE jobs SET state='running' WHERE id=?", (job["id"],))
            if job is None:
                self.remove_expired()
                self.event.wait(15)
                self.event.clear()
                continue
            key = job["id"]
            folder = self.folder(key)
            pending = folder / "maps.part"
            preview = None
            try:
                times, geometry = [], None
                is_video = job["mime"].startswith("video/")
                if is_video and make_preview:
                    preview = make_preview(folder / "preview.part")
                with pending.open("wb") as out:
                    for timestamp, pixels in decode(folder / "original", job["mime"]):
                        if not self.lookup(key):
                            break
                        if preview:
                            preview.append(timestamp, pixels)
                        density = model.frame(pixels)
                        if is_video and compact:
                            density = compact(density)
                        height, width = density.shape
                        if geometry and geometry != (width, height):
                            raise limit_error("variable_resolution")
                        geometry = width, height
                        expected = height * width * 4
                        if out.tell() + expected > max_result or shutil.disk_usage(self.root).free < self.min_free + expected:
                            raise limit_error("storage_limit")
                        density.tofile(out)
                        times.append(timestamp)
                        with self.db() as db:
                            db.execute("UPDATE jobs SET frames=? WHERE id=?", (len(times), key))
                if not self.lookup(key):
                    continue
                if not times:
                    raise limit_error("invalid_media")
                if preview:
                    preview.close()
                    preview = None
                    (folder / "preview.part").replace(folder / "preview.mp4")
                pending.replace(folder / "maps.f32")
                with self.db() as db:
                    db.execute("UPDATE jobs SET state='ready', width=?, height=?, times=? WHERE id=?",
                               (*geometry, json.dumps(times), key))
            except limit_error as err:
                self.fail(key, str(err))
            except Exception:
                self.fail(key, "prediction_failed")
            finally:
                if preview:
                    preview.abort()
                pending.unlink(missing_ok=True)
                (folder / "preview.part").unlink(missing_ok=True)

    def fail(self, key, error):
        with self.db() as db:
            db.execute("UPDATE jobs SET state='failed', error=? WHERE id=?", (error, key))


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(25)

    def log_message(self, *_):
        pass  # Never log request identifiers, input names, or access tokens.

    def headers_for(self, status, mime="application/json; charset=utf-8", length=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Origin")
        if self.headers.get("Origin") in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", self.headers["Origin"])
        if length is not None:
            self.send_header("Content-Length", str(length))

    def json(self, status, data):
        body = json.dumps(data).encode()
        self.headers_for(status, length=len(body))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if self.headers.get("Origin") not in ORIGINS:
            return self.json(403, {"error": "origin_not_allowed"})
        self.headers_for(204, length=0)
        self.send_header("Access-Control-Allow-Methods", "POST, PUT, GET, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Upload-Consent")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()

    def do_POST(self):
        path = urlsplit(self.path).path
        if path == BASE + "/uploads":
            return self.begin_upload()
        if path.endswith("/complete"):
            return self.complete_upload()
        if urlsplit(self.path).path != BASE:
            return self.json(404, {"error": "not_found"})
        if self.headers.get("Origin") not in ORIGINS or self.headers.get("X-Upload-Consent") != "original-v1":
            return self.json(403, {"error": "consent_required"})
        declared = self.headers.get("Content-Type", "")
        size = self.headers.get("Content-Length", "")
        if not size.isascii() or not size.isdecimal() or len(size) > 10:
            return self.json(411, {"error": "length_required"})
        size = int(size)
        if not 16 <= size <= MAX_UPLOAD:
            return self.json(413, {"error": "upload_limit"})
        store = self.server.store
        if not store.upload_lock.acquire(blocking=False):
            return self.json(429, {"error": "busy"})
        try:
            try:
                first = self.rfile.read(min(size, 512))
            except OSError:
                return self.json(400, {"error": "incomplete_upload"})
            if len(first) != min(size, 512):
                return self.json(400, {"error": "incomplete_upload"})
            mime = media_mime(declared, first)
            if not mime:
                return self.json(415, {"error": "invalid_media"})
            reserved = store.reserve(mime, size)
            if not reserved:
                return self.json(429, {"error": "busy"})
            key, token, expires = reserved
            try:
                folder = store.folder(key)
                folder.mkdir(mode=0o700)
                digest = sha256(first)
                with (folder / "original").open("xb") as dest:
                    dest.write(first)
                    remaining = size - len(first)
                    deadline = time.monotonic() + 95
                    while remaining:
                        if time.monotonic() > deadline:
                            raise TimeoutError()
                        chunk = self.rfile.read(min(remaining, 128 * 1024))
                        if not chunk:
                            raise EOFError()
                        dest.write(chunk)
                        digest.update(chunk)
                        remaining -= len(chunk)
                with store.db() as db:
                    db.execute("UPDATE jobs SET state='queued', checksum=? WHERE id=?", (digest.hexdigest(), key))
            except (OSError, EOFError):
                store.delete(key)
                return self.json(400, {"error": "incomplete_upload"})
            store.event.set()
            return self.json(202, {"id": key, "token": token, "expires": expires, "sha256": digest.hexdigest()})
        finally:
            store.upload_lock.release()

    def begin_upload(self):
        if self.headers.get("Origin") not in ORIGINS or self.headers.get("X-Upload-Consent") != "original-v1":
            return self.json(403, {"error": "consent_required"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 2 <= length <= 1024:
                raise ValueError()
            details = json.loads(self.rfile.read(length))
            size, mime = details["size"], details["mime"]
            if type(size) is not int or not 16 <= size <= MAX_UPLOAD or mime not in (*MEDIA, "application/octet-stream"):
                raise ValueError()
        except (ValueError, KeyError, TypeError, OSError):
            return self.json(400, {"error": "invalid_media"})
        store = self.server.store
        reserved = store.reserve(mime, size, UPLOAD_TTL)
        if not reserved:
            return self.json(429, {"error": "busy"})
        key, token, expires = reserved
        try:
            store.folder(key).mkdir(mode=0o700)
            (store.folder(key) / "original").touch(mode=0o600, exist_ok=False)
        except OSError:
            store.delete(key)
            return self.json(507, {"error": "storage_limit"})
        return self.json(201, {"id": key, "token": token, "expires": expires, "offset": 0})

    def do_PUT(self):
        match, row = self.authorized()
        if not row or not match[4] or self.headers.get("Origin") not in ORIGINS:
            return self.json(404, {"error": "not_found"})
        try:
            size = int(self.headers.get("Content-Length", "0"))
            offset = int(match[4])
            if not 1 <= size <= CHUNK_LIMIT or offset + size > row["size"]:
                raise ValueError()
            data = self.rfile.read(size)
            if len(data) != size:
                raise ValueError()
        except (ValueError, OSError):
            return self.json(400, {"error": "incomplete_upload"})
        store = self.server.store
        with store.chunk_lock:
            row = store.lookup(row["id"])
            if not row or row["state"] != "uploading":
                return self.json(409, {"error": "upload_state"})
            path = store.folder(row["id"]) / "original"
            current = path.stat().st_size
            if current != offset:
                return self.json(409, {"offset": current})
            if shutil.disk_usage(store.root).free < store.min_free + size:
                return self.json(507, {"error": "storage_limit"})
            with path.open("ab") as target:
                target.write(data)
            with store.db() as db:
                db.execute("UPDATE jobs SET expires=? WHERE id=?", (int(time.time()) + UPLOAD_TTL, row["id"]))
            return self.json(200, {"offset": current + size})

    def complete_upload(self):
        match, row = self.authorized()
        if not row or match[2] != "complete" or self.headers.get("Origin") not in ORIGINS:
            return self.json(404, {"error": "not_found"})
        store = self.server.store
        with store.chunk_lock:
            row = store.lookup(row["id"])
            if not row:
                return self.json(404, {"error": "not_found"})
            if row["state"] != "uploading":
                return self.json(200, {"sha256": row["checksum"]})
            path = store.folder(row["id"]) / "original"
            if path.stat().st_size != row["size"]:
                return self.json(409, {"error": "incomplete_upload"})
            with path.open("rb") as source:
                first = source.read(512)
                mime = media_mime(row["mime"], first)
                if not mime:
                    store.delete(row["id"])
                    return self.json(415, {"error": "invalid_media"})
                digest = sha256(first)
                while chunk := source.read(128 * 1024):
                    digest.update(chunk)
            checksum = digest.hexdigest()
            with store.db() as db:
                db.execute("UPDATE jobs SET state='queued', mime=?, checksum=?, expires=? WHERE id=?",
                           (mime, checksum, int(time.time()) + RETENTION, row["id"]))
            store.event.set()
            return self.json(202, {"sha256": checksum})

    def authorized(self):
        match = ROUTE.fullmatch(urlsplit(self.path).path)
        scheme, _, token = self.headers.get("Authorization", "").partition(" ")
        if not match or scheme != "Bearer" or not re.fullmatch("[A-Za-z0-9_-]{43}", token):
            return None, None
        return match, self.server.store.lookup(match[1], token)

    def do_DELETE(self):
        match, row = self.authorized()
        if not row or match[2] or self.headers.get("Origin") not in ORIGINS:
            return self.json(404, {"error": "not_found"})
        with self.server.store.chunk_lock:
            self.server.store.delete(row["id"])
        return self.json(200, {"deleted": True})

    def do_GET(self):
        if urlsplit(self.path).path == BASE + "/health":
            return self.json(200, {"ok": True, "model": "DeepGaze IIE", "allFrames": True})
        match, row = self.authorized()
        if not row:
            return self.json(404, {"error": "not_found"})
        if not match[2]:
            fields = {k: row[k] for k in ["state", "expires", "frames", "width", "height", "error"]}
            fields["times"] = json.loads(row["times"]) if row["times"] else None
            fields["preview"] = row["state"] == "ready" and (self.server.store.folder(row["id"]) / "preview.mp4").is_file()
            if row["state"] == "uploading":
                fields["offset"] = (self.server.store.folder(row["id"]) / "original").stat().st_size
                fields["size"] = row["size"]
            return self.json(200, fields)
        folder = self.server.store.folder(row["id"])
        if row["state"] == "uploading" or match[2] == "complete" or match[4]:
            return self.json(404, {"error": "not_found"})
        if match[2] == "preview":
            path = folder / "preview.mp4"
            if row["state"] != "ready" or not path.is_file():
                return self.json(404, {"error": "not_found"})
            return self.stream(path, 0, path.stat().st_size, "video/mp4")
        if match[2] == "original":
            name = MEDIA[row["mime"]][0]
            return self.stream(folder / "original", 0, row["size"], row["mime"], name)
        index = int(match[3])
        if row["state"] != "ready" or not 0 <= index < row["frames"]:
            return self.json(404, {"error": "not_found"})
        length = row["width"] * row["height"] * 4
        return self.stream(folder / "maps.f32", index * length, length, "application/octet-stream")

    def stream(self, path, offset, length, mime, attachment=None):
        try:
            source = path.open("rb")
        except FileNotFoundError:
            return self.json(404, {"error": "not_found"})
        with source:
            source.seek(offset)
            self.headers_for(200, mime, length)
            if attachment:
                self.send_header("Content-Disposition", f'attachment; filename="{attachment}"')
            self.end_headers()
            while length:
                data = source.read(min(128 * 1024, length))
                if not data:
                    break
                self.wfile.write(data)
                length -= len(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 24
    slots = threading.BoundedSemaphore(16)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            return self.shutdown_request(request)
        super().process_request(request, address)

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()

    def handle_error(self, *_):
        pass


if __name__ == "__main__":
    from predict_iie import FullPrediction, MediaLimit, decoded_frames, MAX_RESULT_BYTES, compact_density, PreviewWriter

    root = Path(os.environ.get("IIE_STORAGE", "/var/lib/deattention-iie"))
    store = Store(root)
    model = FullPrediction()
    with Server(("127.0.0.1", int(os.environ.get("IIE_PORT", "8787"))), Handler) as server:
        server.store = store
        threading.Thread(target=store.worker, args=(model, decoded_frames, MediaLimit, MAX_RESULT_BYTES, compact_density, PreviewWriter), daemon=True).start()
        server.serve_forever()
