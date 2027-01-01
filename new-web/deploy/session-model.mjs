import weights from './session-model-weights.mjs';

export const engine = 'session-state-logit-v1';
const STEPS = 5;
const log = Math.log1p;

function streak(history, predicate) {
  let count = 0;
  for (let i = history.length - 1; i >= 0 && predicate(history[i]); i--) count++;
  return count / STEPS;
}

export function features(clip, history, shownCount, gapMs, now) {
  const angle = ((now / 1000 + 28800) % 86400) * (2 * Math.PI / 86400);
  const match = row => Boolean(clip.category) && row.clip.category === clip.category;
  const gt3 = row => row.watchMs > 3000;
  const missing = STEPS - history.length;
  return [
    0, log(clip.duration), log(gapMs / 1000), log(shownCount), Math.sin(angle), Math.cos(angle),
    streak(history, row => !gt3(row)), streak(history, gt3), streak(history, match), Number(Boolean(clip.category)),
    ...Array(missing * 5).fill(0),
    ...history.flatMap(row => [
      log(row.watchMs / 1000), log(row.clip.duration),
      Math.min(row.watchMs / (1000 * row.clip.duration), 1), Number(gt3(row)), Number(match(row)),
    ]),
    ...Array(missing).fill(-1 / 60),
    ...history.map((row, i) => i ? row.gapMs / 60000 : 0),
  ];
}

export function predict(input) {
  const logit = weights.weight.reduce((sum, coef, i) =>
    sum + coef * (input[i] - weights.mean[i]) / weights.scale[i], weights.intercept);
  return 1 / (1 + Math.exp(-logit));
}

export function rankSession(catalog, { shown, history, gapMs }, now = Date.now()) {
  if (!history?.length || gapMs > 300_000) return null;
  const byId = new Map(catalog.map(clip => [clip.id, clip]));
  const prior = history.map(row => ({ ...row, clip: byId.get(row.id) }));
  const shownSet = new Set(shown);
  let best = null;
  for (const clip of catalog) {
    if (shownSet.has(clip.id)) continue;
    const score = predict(features(clip, prior, shown.length, gapMs, now));
    if (!best || score > best.score || (score === best.score && clip.id < best.clip.id)) best = { clip, score };
  }
  return best && { ...best, rule: 'model', engine };
}
