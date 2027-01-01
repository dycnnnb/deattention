export function swipeDirection(dx, dy, stageHeight) {
  const minimum = Math.max(20, Math.min(32, stageHeight * 0.05));
  if (Math.abs(dy) < minimum || Math.abs(dy) < Math.abs(dx) * 1.05) return 0;
  return dy < 0 ? 1 : -1;
}

export function wheelDirection() {
  let lastAt = -Infinity;
  let total = 0;
  let consumed = false;
  return (pixels, time) => {
    // A trackpad throws a tail of smaller wheel events after the fingers leave the surface.
    if (time - lastAt >= 420) {
      total = 0;
      consumed = false;
    }
    lastAt = time;
    if (consumed) return 0;
    total += pixels;
    if (Math.abs(total) < 20) return 0;
    consumed = true;
    return Math.sign(total);
  };
}
