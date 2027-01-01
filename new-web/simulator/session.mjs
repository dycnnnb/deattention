import { rankNext, samples } from './recommend-api.mjs';
export { samples };

export const breakInterval = 300_000;

export function newSession(catalog = samples) {
  return {
    catalog, path: [catalog[0]], cursor: 0, watched: new Set(), durations: new Map(),
    elapsed: 0, switches: 0, quickSkips: 0, failed: new Set(),
  };
}

export function recordPlayback(session, ms) {
  const { id } = session.path[session.cursor];
  session.watched.add(id);
  session.durations.set(id, (session.durations.get(id) ?? 0) + ms);
  session.elapsed += ms;
}

export function recommendationInput(session) {
  const current = session.path[session.cursor];
  const duration = session.durations.get(current.id) ?? 0;
  const quick = !session.failed.has(current.id) && session.watched.has(current.id) && duration < 3000;
  return { shown: session.path.map(({ id }) => id), quick, streak: session.quickSkips };
}

export function nextDecision(session) {
  const { path, cursor, catalog } = session;
  if (cursor < path.length - 1) return { clip: path[cursor + 1], rule: 'history', remaining: catalog.length - path.length };
  return rankNext(catalog, recommendationInput(session));
}

export function move(session, direction, decision) {
  if (direction < 0) {
    if (session.cursor < 1) return false;
  } else {
    decision ??= nextDecision(session);
    if (!decision.clip) return false;
    if (decision.rule !== 'history') {
      session.path.push(decision.clip);
      session.quickSkips = decision.quickSkips;
    }
  }
  session.cursor += direction;
  session.switches += 1;
  return true;
}
