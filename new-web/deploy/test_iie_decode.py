from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import av
from PIL import Image

from predict_iie import (
    LARGE_MEDIA_INFERENCE_PIXELS, MAX_SOURCE_SIDE, MediaLimit, decoded_frames, inference_geometry, PreviewWriter, compact_density,
)
import numpy as np


class DecodeTest(unittest.TestCase):
    def test_phone_image_orientation_and_original_bytes(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "original"
            exif = Image.Exif()
            exif[274] = 6
            Image.new("RGB", (4032, 3024), (40, 80, 100)).save(source, format="JPEG", exif=exif)
            before = source.read_bytes()
            [(timestamp, pixels)] = decoded_frames(source, "image/jpeg")
            height, width, _ = pixels.shape
            self.assertEqual(timestamp, 0)
            self.assertAlmostEqual(height / width, 4032 / 3024, places=2)
            self.assertLessEqual(height * width, LARGE_MEDIA_INFERENCE_PIXELS)
            self.assertEqual(source.read_bytes(), before)

    def test_large_video_preserves_each_frame_and_timestamp(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "original"
            with av.open(str(source), "w", format="mp4") as target:
                stream = target.add_stream("mpeg4", rate=10)
                stream.width, stream.height, stream.pix_fmt = 3840, 2160, "yuv420p"
                for color in ("red", "green", "blue"):
                    for packet in stream.encode(av.VideoFrame.from_image(Image.new("RGB", (3840, 2160), color))):
                        target.mux(packet)
                for packet in stream.encode():
                    target.mux(packet)
            frames = list(decoded_frames(source, "video/mp4"))
            self.assertEqual([timestamp for timestamp, _ in frames], [0.0, 0.1, 0.2])
            self.assertTrue(all(frame.shape == (750, 1333, 3) for _, frame in frames))
            self.assertEqual([int(frame[0, 0].argmax()) for _, frame in frames], [0, 1, 2])

    def test_still_gif_and_bmp_and_invalid_data(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / "original"
            for fmt in ("GIF", "BMP"):
                Image.new("RGB", (112, 80), "red").save(source, format=fmt)
                [(timestamp, pixels)] = decoded_frames(source, "image/" + fmt.lower())
                self.assertEqual((timestamp, pixels.shape), (0, (80, 112, 3)))
            source.write_bytes(b"not a video")
            with self.assertRaisesRegex(MediaLimit, "invalid_media"):
                list(decoded_frames(source, "video/mp4"))
        with self.assertRaisesRegex(MediaLimit, "image_size"):
            inference_geometry(MAX_SOURCE_SIDE + 1, 128)

    def test_preview_preserves_frames_and_compact_map_mass(self):
        with TemporaryDirectory() as folder:
            output = Path(folder) / "preview.mp4"
            preview = PreviewWriter(output)
            for timestamp in (0, .045, .12):
                preview.append(timestamp, np.zeros((96, 128, 3), dtype=np.uint8))
            preview.close()
            self.assertEqual(len(list(decoded_frames(output, "video/mp4"))), 3)
            density = np.full((1080, 720), 1 / (1080 * 720), dtype=np.float32)
            result = compact_density(density)
            self.assertLessEqual(result.size, 65536)
            self.assertAlmostEqual(float(result.sum()), 1, places=5)

    def test_legacy_video_containers_are_decoded_without_browser_support(self):
        with TemporaryDirectory() as folder:
            for container, codec, mime in (("flv", "flv1", "video/x-flv"), ("asf", "wmv2", "video/x-ms-wmv")):
                with self.subTest(container=container):
                    source = Path(folder) / ("original-" + container)
                    with av.open(str(source), "w", format=container) as target:
                        stream = target.add_stream(codec, rate=10)
                        stream.width, stream.height, stream.pix_fmt = 128, 96, "yuv420p"
                        for _ in range(2):
                            for packet in stream.encode(av.VideoFrame.from_image(Image.new("RGB", (128, 96), "red"))):
                                target.mux(packet)
                        for packet in stream.encode():
                            target.mux(packet)
                    self.assertEqual(len(list(decoded_frames(source, mime))), 2)


if __name__ == "__main__":
    unittest.main()
