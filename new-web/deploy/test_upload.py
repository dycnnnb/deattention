from hashlib import sha256
from http.client import HTTPConnection
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch
from types import SimpleNamespace

spec = importlib.util.spec_from_file_location("upload", Path(__file__).with_name("upload-server.py"))
api = importlib.util.module_from_spec(spec)
spec.loader.exec_module(api)


class UploadTest(unittest.TestCase):
    def test_upload_reserves_two_gib_plus_the_incoming_file(self):
        floor = 2 * 1024**3
        size = 80 * 1024**2
        with TemporaryDirectory() as folder:
            store = api.Store(Path(folder))
            self.assertEqual(store.min_free, floor)
            with patch.object(api.shutil, "disk_usage", return_value=SimpleNamespace(free=floor + size - 1)):
                self.assertIsNone(store.reserve("video/mp4", size))
            with patch.object(api.shutil, "disk_usage", return_value=SimpleNamespace(free=floor + size)):
                self.assertIsNotNone(store.reserve("video/mp4", size))

    def test_identifies_formats_without_browser_mime(self):
        ftyp = lambda brand: b"\0\0\0\x10ftyp" + brand + b"\0" * 4
        self.assertEqual(api.media_mime("", b"GIF89a"), "image/gif")
        self.assertEqual(api.media_mime("application/octet-stream", ftyp(b"isom")), "video/mp4")
        self.assertEqual(api.media_mime("video/mp4", ftyp(b"qt  ")), "video/quicktime")
        self.assertEqual(api.media_mime("image/x-ms-bmp", b"BM"), "image/bmp")
        self.assertEqual(api.media_mime("image/avif", ftyp(b"avif")), "image/avif")
        self.assertIsNone(api.media_mime("video/mp4", ftyp(b"heic")))
        self.assertIsNone(api.media_mime("image/png", b"GIF89a"))
        m2ts = bytearray(512)
        for offset in (4, 196, 388):
            m2ts[offset] = 0x47
        self.assertEqual(api.media_mime("video/mp2t", bytes(m2ts)), "video/mp2t")
        self.assertEqual(api.media_mime("video/flv", b"FLV\x01"), "video/x-flv")
        self.assertEqual(api.media_mime("video/x-ms-asf", bytes.fromhex("3026b2758e66cf11a6d900aa0062ce6c")), "video/x-ms-wmv")
        self.assertEqual(api.media_mime("application/ogg", b"OggS"), "video/ogg")

    def test_original_permissions_queue_and_delete(self):
        with TemporaryDirectory() as folder:
            store = api.Store(Path(folder), min_free=0)
            with api.Server(("127.0.0.1", 0), api.Handler) as server:
                server.store = store
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    def request(method, url, body=None, headers=None):
                        connection = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
                        try:
                            connection.request(method, url, body, headers=headers or {})
                            response = connection.getresponse()
                            return response.status, response.read()
                        finally:
                            connection.close()

                    origin = "https://deattention.dycproject.dpdns.org"
                    body = b"\x89PNG\r\n\x1a\n" + b"unaltered test bytes" * 8192
                    headers = {"Origin": origin, "Content-Type": "image/png"}
                    self.assertEqual(request("POST", api.BASE, body[:32], headers)[0], 403)
                    headers["X-Upload-Consent"] = "original-v1"
                    self.assertEqual(request("POST", api.BASE, b"incorrect signature", headers)[0], 415)
                    status, payload = request("POST", api.BASE, body, {**headers, "Content-Type": "application/octet-stream"})
                    row = json.loads(payload)
                    self.assertEqual(status, 202)
                    self.assertEqual(row["sha256"], sha256(body).hexdigest())
                    endpoint = f"{api.BASE}/{row['id']}"
                    auth = {"Origin": origin, "Authorization": f"Bearer {row['token']}"}
                    self.assertEqual(request("GET", endpoint + "/original")[0], 404)
                    self.assertEqual(request("GET", endpoint + "/original", headers=auth), (200, body))
                    self.assertEqual(json.loads(request("GET", endpoint, headers=auth)[1])["state"], "queued")
                    self.assertEqual(request("DELETE", endpoint, headers=auth)[0], 200)
                    self.assertEqual(request("GET", endpoint, headers=auth)[0], 404)
                    self.assertFalse(store.folder(row["id"]).exists())
                    status, payload = request("POST", api.BASE + "/uploads",
                                              json.dumps({"mime": "image/png", "size": len(body)}).encode(), headers)
                    self.assertEqual(status, 201)
                    row = json.loads(payload)
                    endpoint = f"{api.BASE}/{row['id']}"
                    auth = {"Origin": origin, "Authorization": f"Bearer {row['token']}"}
                    midpoint = len(body) // 2
                    self.assertEqual(request("PUT", endpoint + "/chunks/0", body[:midpoint], auth)[0], 200)
                    status, payload = request("PUT", endpoint + "/chunks/0", body[:midpoint], auth)
                    self.assertEqual((status, json.loads(payload)["offset"]), (409, midpoint))
                    self.assertEqual(request("GET", endpoint + "/original", headers=auth)[0], 404)
                    self.assertEqual(request("POST", endpoint + "/complete", headers=auth)[0], 409)
                    self.assertEqual(request("PUT", endpoint + f"/chunks/{midpoint}", body[midpoint:], auth)[0], 200)
                    status, payload = request("POST", endpoint + "/complete", headers=auth)
                    self.assertEqual(status, 202)
                    self.assertEqual(json.loads(payload)["sha256"], sha256(body).hexdigest())
                    self.assertEqual(request("GET", endpoint + "/original", headers=auth), (200, body))
                    self.assertEqual(request("DELETE", endpoint, headers=auth)[0], 200)
                finally:
                    server.shutdown()
                    thread.join()


if __name__ == "__main__":
    unittest.main()
