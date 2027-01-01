"""Full-weights DeepGaze IIE with a bounded inference raster."""
from math import sqrt
from fractions import Fraction
from pathlib import Path
import os

import av
import numpy as np
import torch
from PIL import Image, ImageOps

MAX_SOURCE_PIXELS = 16_000_000
MAX_SOURCE_SIDE = 8192
MAX_NATIVE_PIXELS = 2_100_000
LARGE_MEDIA_INFERENCE_PIXELS = 1_000_000
MAX_FRAMES = 3600
MAX_RESULT_BYTES = 3 * 1024**3
VIDEO_MAP_PIXELS = 65536
Image.MAX_IMAGE_PIXELS = MAX_SOURCE_PIXELS


class MediaLimit(ValueError):
    pass


def inference_geometry(width, height):
    pixels = width * height
    if min(width, height) < 64 or max(width, height) > MAX_SOURCE_SIDE or pixels > MAX_SOURCE_PIXELS:
        raise MediaLimit("image_size")
    if pixels <= MAX_NATIVE_PIXELS:
        return width, height
    scale = sqrt(LARGE_MEDIA_INFERENCE_PIXELS / pixels)
    return int(width * scale), int(height * scale)


def decoded_frames(source, mime):
    try:
        yield from _decode(source, mime)
    except Image.DecompressionBombError as error:
        raise MediaLimit("image_size") from error
    except (av.error.DecoderNotFoundError, av.error.PatchWelcomeError) as error:
        raise MediaLimit("unsupported_media") from error
    except (av.error.FFmpegError, OSError, SyntaxError) as error:
        raise MediaLimit("invalid_media") from error


def _decode(source, mime):
    if mime.startswith("image/"):
        with Image.open(source) as image:
            inference_geometry(*image.size)
            if getattr(image, "n_frames", 1) != 1:
                raise MediaLimit("animated_image")
            image = ImageOps.exif_transpose(image).convert("RGB")
            size = inference_geometry(*image.size)
            if size != image.size:
                image = image.resize(size, Image.Resampling.LANCZOS)
            yield 0.0, np.array(image)
        return
    with source.open("rb") as original, av.open(original, mode="r") as clip:
        if not clip.streams.video:
            raise MediaLimit("invalid_media")
        stream = clip.streams.video[0]
        inference_geometry(stream.width, stream.height)
        if stream.frames > MAX_FRAMES:
            raise MediaLimit("frame_limit")
        stream.codec_context.thread_count = 2
        first_pts = None
        last = 0.0
        for index, frame in enumerate(clip.decode(stream)):
            if index >= MAX_FRAMES:
                raise MediaLimit("frame_limit")
            width, height = inference_geometry(frame.width, frame.height)
            timestamp = frame.time
            if timestamp is not None:
                if first_pts is None:
                    first_pts = timestamp
                last = max(last, timestamp - first_pts)
            else:
                last = max(last, index / float(stream.average_rate or 30))
            # PyAV's decoded raster does not apply display-matrix rotation.
            rotation = int(getattr(frame, "rotation", 0)) % 360
            if rotation % 90 != 0:
                raise MediaLimit("unsupported_rotation")
            rgb = frame.reformat(width=width, height=height, format="rgb24").to_ndarray()
            if rotation:
                rgb = np.rot90(rgb, rotation // 90).copy()
            yield last, rgb


def compact_density(density):
    height, width = density.shape
    if height * width <= VIDEO_MAP_PIXELS:
        return density
    scale = sqrt(VIDEO_MAP_PIXELS / (height * width))
    size = (max(1, int(height * scale)), max(1, int(width * scale)))
    result = torch.nn.functional.interpolate(torch.from_numpy(density)[None, None], size=size, mode="area")[0, 0].numpy()
    return (result / result.sum()).astype("<f4", copy=False)


class PreviewWriter:
    """Preserve every frame and its presentation time in a compatible playback copy."""
    def __init__(self, path):
        self.container = av.open(str(path), "w", format="mp4", options={"movflags": "+faststart"})
        self.stream = None
        self.last = -1

    def append(self, timestamp, pixels):
        if self.stream is None:
            height, width = pixels.shape[:2]
            self.stream = self.container.add_stream("libx264", rate=30, options={"preset": "ultrafast", "crf": "25", "maxrate": "2000k", "bufsize": "4000k"})
            self.stream.width, self.stream.height = max(2, width // 2 * 2), max(2, height // 2 * 2)
            self.stream.pix_fmt = "yuv420p"
            self.stream.codec_context.time_base = Fraction(1, 1000)
            self.stream.time_base = Fraction(1, 1000)
        frame = av.VideoFrame.from_ndarray(pixels, format="rgb24").reformat(
            width=self.stream.width, height=self.stream.height, format="yuv420p")
        self.last = max(self.last + 1, round(timestamp * 1000))
        frame.pts, frame.time_base = self.last, Fraction(1, 1000)
        for packet in self.stream.encode(frame):
            self.container.mux(packet)

    def close(self):
        if self.stream is not None:
            for packet in self.stream.encode():
                self.container.mux(packet)
        self.container.close()

    def abort(self):
        try:
            self.container.close()
        except Exception:
            pass


class FullPrediction:
    def __init__(self):
        from deepgaze_reference import DeepGazeReference

        torch.set_num_threads(int(os.environ.get("IIE_THREADS", "4")))
        torch.set_num_interop_threads(1)
        location = Path(os.environ.get("IIE_WEIGHTS", "deepgaze2e.pth"))
        self.net = DeepGazeReference(location, None, "cpu").model

    @torch.inference_mode()
    def frame(self, pixels):
        image = torch.from_numpy(pixels).permute(2, 0, 1)[None].float()
        height, width = pixels.shape[:2]
        # The official network uses a uniform log prior on the inference raster.
        prior = torch.full((1, height, width), -np.log(height * width))
        prediction = self.net(image, prior).reshape(height, width)
        out = prediction.exp().numpy().astype("<f4", copy=False)
        if not np.isfinite(out).all() or not np.any(out > 0):
            raise RuntimeError("invalid_density")
        return out
