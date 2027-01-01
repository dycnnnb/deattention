const ramp = [
  [0, 59, 181, 170, 0],
  [.2, 89, 214, 164, 44],
  [.55, 224, 255, 105, 127],
  [.8, 255, 195, 84, 168],
  [1, 252, 125, 62, 190],
];

const colors = new Uint8ClampedArray(256 * 4);
let stop = 1;
for (let level = 0; level < 256; level++) {
  const value = level / 255;
  while (value > ramp[stop][0]) stop++;
  const low = ramp[stop - 1];
  const high = ramp[stop];
  const mix = (value - low[0]) / (high[0] - low[0]);
  for (let c = 0; c < 4; c++) colors[level * 4 + c] = low[c + 1] + mix * (high[c + 1] - low[c + 1]);
}

function gaussianPass(source, target, w, h, kernel, vertical) {
  const radius = kernel.length - 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const weight = source[i];
      if (!weight) continue;
      const center = vertical ? y : x;
      const end = vertical ? h : w;
      const stride = vertical ? w : 1;
      for (let d = Math.max(-radius, -center); d <= Math.min(radius, end - 1 - center); d++) {
        target[i + d * stride] += weight * kernel[Math.abs(d)];
      }
    }
  }
}

export function createGazeHeatmap() {
  const buffer = document.createElement('canvas');
  const surface = buffer.getContext('2d');
  let samples, horizontal, density, rgba, kernel;

  return function render(context, points, time = null) {
    if (!points.length || !surface) return;
    const { width, height } = context.canvas;
    const scale = Math.min(1, 192 / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    if (!samples || w !== buffer.width || h !== buffer.height) {
      buffer.width = w;
      buffer.height = h;
      samples = new Float32Array(w * h);
      horizontal = new Float32Array(w * h);
      density = new Float32Array(w * h);
      rgba = surface.createImageData(w, h);
      const sigma = Math.max(1, .06 * Math.min(w, h));
      kernel = Float32Array.from({ length: Math.ceil(3 * sigma) + 1 }, (_, d) => Math.exp(-.5 * (d / sigma) ** 2));
    }
    samples.fill(0);
    let active = false;
    for (const [x, y, t] of points) {
      if (time !== null && Math.abs(time - t) > 2) continue;
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) continue;
      active = true;
      // Split each point between adjacent pixels before smoothing to preserve subpixel position.
      const px = x * (w - 1), py = y * (h - 1);
      const left = Math.floor(px), top = Math.floor(py);
      const right = Math.min(w - 1, left + 1), bottom = Math.min(h - 1, top + 1);
      const dx = px - left, dy = py - top;
      samples[top * w + left] += (1 - dx) * (1 - dy);
      samples[top * w + right] += dx * (1 - dy);
      samples[bottom * w + left] += (1 - dx) * dy;
      samples[bottom * w + right] += dx * dy;
    }
    if (!active) return;
    horizontal.fill(0);
    density.fill(0);
    gaussianPass(samples, horizontal, w, h, kernel, false);
    gaussianPass(horizontal, density, w, h, kernel, true);
    let peak = 0;
    for (const value of density) peak = Math.max(peak, value);

    // Color the combined field once so overlapping gaze points cannot stack opacity.
    for (let i = 0; i < density.length; i++) {
      const color = Math.round(255 * Math.pow(density[i] / peak, .7)) * 4;
      for (let c = 0; c < 4; c++) rgba.data[i * 4 + c] = colors[color + c];
    }
    surface.putImageData(rgba, 0, 0);
    context.drawImage(buffer, 0, 0, width, height);
  };
}
