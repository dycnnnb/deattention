export const targets = [
  [.5, .5], [.1, .14], [.5, .14], [.9, .14], [.9, .5],
  [.9, .86], [.5, .86], [.1, .86], [.1, .5],
];
// These locations are never used for fitting, including after a local repair.
export const checks = [
  [[.24, .28], [.76, .28], [.76, .72], [.24, .72], [.54, .45]],
  [[.72, .32], [.28, .32], [.28, .68], [.72, .68], [.46, .55]],
];

export function fitRect(width, height, mediaWidth, mediaHeight) {
  const scale = Math.min(width / mediaWidth, height / mediaHeight);
  const w = mediaWidth * scale;
  const h = mediaHeight * scale;
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
}

export function eyeFeatures(landmarks, aspect) {
  if (!landmarks || landmarks.length < 478) return null;
  const get = i => [landmarks[i].x * aspect, landmarks[i].y];
  const iris = (start, end, top, bottom, center) => {
    const [a, b, upper, lower, pupil] = [start, end, top, bottom, center].map(get);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const width = Math.hypot(dx, dy);
    if (width < .02 || Math.hypot(upper[0] - lower[0], upper[1] - lower[1]) / width < .12) return null;
    const px = pupil[0] - (a[0] + b[0]) / 2;
    const py = pupil[1] - (a[1] + b[1]) / 2;
    return [(px * dx + py * dy) / width ** 2, (py * dx - px * dy) / width ** 2];
  };
  const right = iris(33, 133, 159, 145, 468);
  const left = iris(362, 263, 386, 374, 473);
  if (!right || !left) return null;
  if (Math.abs(left[0] - right[0]) > .26 || Math.abs(left[1] - right[1]) > .14) return null;
  const a = get(33), b = get(263), nose = get(1);
  const faceWidth = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (faceWidth < .09) return null;
  const features = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2, ...nose,
    faceWidth, (b[1] - a[1]) / faceWidth,
    ...nose.map((v, i) => (v - (a[i] + b[i]) / 2) / faceWidth)];
  return features.every(Number.isFinite) ? features : null;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function medianFeatures(samples) {
  return samples[0].map((_, i) => median(samples.map(frame => frame[i])));
}

export function poseMatches(f, reference) {
  const width = reference[4];
  return Math.hypot(f[2] - reference[2], f[3] - reference[3]) < width * .34 &&
    Math.abs(f[4] - width) < width * .27 && Math.abs(f[5] - reference[5]) < .22 &&
    Math.hypot(f[6] - reference[6], f[7] - reference[7]) < .17;
}

export const fixationFrames = 5;
export const fixationWindow = 8;

// A sliding window tolerates isolated tracking glitches but not a moving fixation.
export function stableFixation(frames) {
  if (frames.length < fixationFrames) return null;
  const center = medianFeatures(frames);
  const short = frames.length === fixationFrames;
  const tolerance = short ? .8 : 1;
  const steady = frames.filter(f =>
    Math.abs(f[0] - center[0]) <= .026 * tolerance && Math.abs(f[1] - center[1]) <= .021 * tolerance &&
    Math.hypot(f[2] - center[2], f[3] - center[3]) <= center[4] * .07 &&
    Math.abs(f[4] - center[4]) <= center[4] * .07);
  if (steady.length < fixationFrames || steady.length < Math.ceil(frames.length * .75)) return null;
  const span = Math.floor(steady.length / 2);
  const early = medianFeatures(steady.slice(0, span));
  const late = medianFeatures(steady.slice(-span));
  if (Math.hypot(early[0] - late[0], early[1] - late[1]) > .019 * tolerance) return null;
  return medianFeatures(steady);
}

// Ridge regression on standardized iris/pose features; solve both axes together.
function regress(samples, curved) {
  const n = samples[0].features.length;
  const mean = Array.from({ length: n }, (_, i) => samples.reduce((sum, s) => sum + s.features[i], 0) / samples.length);
  const sd = mean.map((m, i) => Math.sqrt(samples.reduce((sum, s) => sum + (s.features[i] - m) ** 2, 0) / samples.length));
  if (!sd.every(Number.isFinite) || sd[0] < .006 || sd[1] < .004) return null;
  const terms = f => {
    const row = f.map((x, i) => {
      const term = (x - mean[i]) / Math.max(sd[i], i < 2 ? .004 : .035);
      // A small calibration cannot reliably extrapolate a large pose correction.
      return i < 2 ? term : Math.max(-2, Math.min(2, term));
    });
    const [x, y] = row;
    if (curved) row.push(x * y, x * x, y * y);
    return [1, ...row];
  };
  const k = n + 1 + (curved ? 3 : 0);
  const a = Array.from({ length: k }, () => new Array(k + 2).fill(0));
  for (const { features, point } of samples) {
    const row = terms(features);
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) a[i][j] += row[i] * row[j];
      a[i][k] += row[i] * point[0];
      a[i][k + 1] += row[i] * point[1];
    }
  }
  for (let i = 1; i < k; i++) a[i][i] += i < 3 ? .12 : i > n ? 1.5 : 4;
  for (let i = 0; i < k; i++) {
    let p = i;
    for (let j = i + 1; j < k; j++) if (Math.abs(a[j][i]) > Math.abs(a[p][i])) p = j;
    [a[i], a[p]] = [a[p], a[i]];
    const pivot = a[i][i];
    if (Math.abs(pivot) < 1e-8) return null;
    for (let j = i; j < k + 2; j++) a[i][j] /= pivot;
    for (let l = 0; l < k; l++) {
      if (l === i) continue;
      const multiplier = a[l][i];
      for (let j = i; j < k + 2; j++) a[l][j] -= multiplier * a[i][j];
    }
  }
  return features => {
    const row = terms(features);
    return [k, k + 1].map(j => row.reduce((sum, val, i) => sum + val * a[i][j], 0));
  };
}

function heldOutErrors(samples, curved) {
  return samples.map(({ features, point }, index) => {
    const model = regress(samples.filter((_, i) => i !== index), curved);
    if (!model) return Infinity;
    const [x, y] = model(features);
    return Math.hypot(x - point[0], y - point[1]);
  });
}

export function suspectTargets(samples) {
  const errors = heldOutErrors(samples, false);
  const limit = Math.max(.17, 2.3 * median(errors));
  return errors.map((error, i) => ({ error, i })).filter(s => s.error > limit)
    .sort((a, b) => b.error - a.error).slice(0, 2).map(s => s.i);
}

export function fitCalibration(samples) {
  if (samples.length < targets.length) return null;
  // Only add curvature if it predicts unseen grid points better than the linear fit.
  const score = curved => heldOutErrors(samples, curved).reduce((sum, d) => sum + d ** 2, 0);
  const linear = score(false), quadratic = score(true);
  if (!Number.isFinite(linear) || Math.min(linear, quadratic) > samples.length * .23 ** 2) return null;
  return regress(samples, quadratic < linear * .85);
}

export function validateCalibration(model, readings, width, height) {
  const diagonal = Math.hypot(width, height);
  const errors = readings.map(({ features, point }) => {
    const [x, y] = model(features);
    const dx = x - point[0], dy = y - point[1];
    const px = Math.hypot(dx * width, dy * height);
    const axisError = Math.max(Math.abs(dx), Math.abs(dy));
    return { point, px, axisError, severity: Math.max(px / (.11 * diagonal), axisError / .18) };
  });
  const mean = errors.reduce((sum, e) => sum + e.px, 0) / errors.length;
  const worst = Math.max(...errors.map(e => e.px));
  const complete = errors.length === checks[0].length;
  const passed = complete && mean <= diagonal * .06 && errors.every(e => e.severity <= 1);
  const usable = complete && mean <= diagonal * .09 && worst <= diagonal * .15 && errors.every(e => e.axisError <= .23);
  return { passed, usable, mean, worst, errors: errors.sort((a, b) => b.severity - a.severity) };
}

export function recenterCalibration(model, anchor, check, width, height) {
  const offset = model(anchor.features).map((value, i) => anchor.point[i] - value);
  if (!offset.every(delta => Number.isFinite(delta) && Math.abs(delta) <= .26)) return null;
  const predict = features => model(features).map((value, i) => value + offset[i]);
  const baseline = model(check.features).map((value, i) => value - check.point[i]);
  const delta = baseline.map((value, i) => value + offset[i]);
  const error = Math.hypot(delta[0] * width, delta[1] * height);
  const diagonal = Math.hypot(width, height);
  const before = Math.hypot(baseline[0] * width, baseline[1] * height);
  return error <= .1 * diagonal && error <= before + .015 * diagonal && delta.every(value => Math.abs(value) <= .15)
    ? { predict, error }
    : null;
}
