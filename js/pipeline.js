// Pure 2D point-pipeline helpers: capture → resample → smooth.
// No Three.js in here — Phase 2 reuses these to feed LatheGeometry / $1-recognizer,
// so keep everything as plain {x, y} arrays in and out.

export function pathLength(points) {
  let len = 0;
  for (let i = 1; i < points.length; i++) {
    len += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return len;
}

// Re-space points evenly (default ~5px) to remove pointer-event-rate clumping.
export function resample(points, spacing = 5) {
  if (points.length < 2) return points.map((p) => ({ ...p }));
  const out = [{ ...points[0] }];
  let prev = points[0];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    let p = points[i];
    let d = Math.hypot(p.x - prev.x, p.y - prev.y);
    while (acc + d >= spacing && d > 1e-6) {
      const t = (spacing - acc) / d;
      const np = { x: prev.x + (p.x - prev.x) * t, y: prev.y + (p.y - prev.y) * t };
      out.push(np);
      prev = np;
      d = Math.hypot(p.x - prev.x, p.y - prev.y);
      acc = 0;
    }
    acc += d;
    prev = p;
  }
  const last = points[points.length - 1];
  const tail = out[out.length - 1];
  if (Math.hypot(last.x - tail.x, last.y - tail.y) > spacing * 0.5) out.push({ ...last });
  return out;
}

// Turning angle at index i, measured over a small window so 5px sampling noise
// doesn't read as a corner. 0 = straight ahead.
export function turnAngle(points, i, reach = 2) {
  const a = points[Math.max(0, i - reach)];
  const b = points[i];
  const c = points[Math.min(points.length - 1, i + reach)];
  const v1x = b.x - a.x, v1y = b.y - a.y;
  const v2x = c.x - b.x, v2y = c.y - b.y;
  const l1 = Math.hypot(v1x, v1y), l2 = Math.hypot(v2x, v2y);
  if (l1 < 1e-6 || l2 < 1e-6) return 0;
  const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
  return Math.acos(Math.min(1, Math.max(-1, dot)));
}

export function findCorners(points, thresholdDeg = 60) {
  const thr = (thresholdDeg * Math.PI) / 180;
  const pinned = new Set();
  for (let i = 2; i < points.length - 2; i++) {
    if (turnAngle(points, i) > thr) pinned.add(i);
  }
  return pinned;
}

// Soften pinned corners after smoothing: a couple of local averaging passes in a
// small window around each sharp corner, so the corner keeps its shape but every
// bend stays rounded — chunky-pastel rule: no sharp miters anywhere.
export function softenCorners(points, passes = 2, thresholdDeg = 60, reach = 2) {
  if (points.length < 5) return points.map((p) => ({ ...p }));
  const pinned = findCorners(points, thresholdDeg);
  if (!pinned.size) return points.map((p) => ({ ...p }));
  const idx = new Set();
  pinned.forEach((i) => {
    for (let k = -reach; k <= reach; k++) {
      const j = i + k;
      if (j > 0 && j < points.length - 1) idx.add(j);
    }
  });
  let pts = points.map((p) => ({ ...p }));
  for (let pass = 0; pass < passes; pass++) {
    const next = pts.map((p) => ({ ...p }));
    idx.forEach((i) => {
      next[i].x = (pts[i - 1].x + 2 * pts[i].x + pts[i + 1].x) / 4;
      next[i].y = (pts[i - 1].y + 2 * pts[i].y + pts[i + 1].y) / 4;
    });
    pts = next;
  }
  return pts;
}

// Rounded-rectangle outline from a drag's two corners — corners are ALWAYS
// rounded. Returns an evenly sampled open loop meant for a closed stroke.
export function roundedRectPoints(x0, y0, x1, y1, spacing = 5) {
  const minX = Math.min(x0, x1), minY = Math.min(y0, y1);
  const w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
  if (w < 2 && h < 2) return [{ x: minX, y: minY }];
  const r = Math.min(Math.max(8, Math.min(w, h) * 0.18), Math.min(w, h) / 2);
  const maxX = minX + w, maxY = minY + h;
  const pts = [];
  const line = (ax, ay, bx, by) => {
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / spacing));
    for (let i = 0; i < n; i++) pts.push({ x: ax + ((bx - ax) * i) / n, y: ay + ((by - ay) * i) / n });
  };
  const arc = (cx, cy, a0, a1) => {
    const n = Math.max(3, Math.round((Math.abs(a1 - a0) * r) / spacing));
    for (let i = 0; i < n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
    }
  };
  line(minX + r, minY, maxX - r, minY);
  arc(maxX - r, minY + r, -Math.PI / 2, 0);
  line(maxX, minY + r, maxX, maxY - r);
  arc(maxX - r, maxY - r, 0, Math.PI / 2);
  line(maxX - r, maxY, minX + r, maxY);
  arc(minX + r, maxY - r, Math.PI / 2, Math.PI);
  line(minX, maxY - r, minX, minY + r);
  arc(minX + r, minY + r, Math.PI, 1.5 * Math.PI);
  return pts;
}

// Oval outline from a drag's bounding box — evenly sampled open loop for a closed stroke.
export function ellipsePoints(x0, y0, x1, y1, spacing = 5) {
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const rx = Math.max(3, Math.abs(x1 - x0) / 2);
  const ry = Math.max(3, Math.abs(y1 - y0) / 2);
  const perim = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const n = Math.min(220, Math.max(24, Math.round(perim / spacing)));
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * rx, y: cy + Math.sin(a) * ry });
  }
  return pts;
}

// Ramer–Douglas–Peucker: drop points that deviate less than epsilon from the
// line between their kept neighbors. Collapses straight runs and gentle curves
// to a fraction of the points with no visible change — keeps extruded text and
// fills light.
export function simplify(points, epsilon = 1) {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = points[a].x, ay = points[a].y;
    const dx = points[b].x - ax, dy = points[b].y - ay;
    const len = Math.hypot(dx, dy) || 1e-9;
    let maxD = 0, idx = -1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((points[i].x - ax) * dy - (points[i].y - ay) * dx) / len;
      if (d > maxD) { maxD = d; idx = i; }
    }
    if (maxD > epsilon && idx > 0) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

// RDP for closed loops (no duplicated end point). A straight RDP degenerates
// when start == end — zero-length baseline — so anchor on point 0 and the
// farthest point from it, then simplify the two arcs independently.
export function simplifyClosed(points, epsilon = 1) {
  if (points.length < 5) return points.map((p) => ({ ...p }));
  let far = 1, maxD = -1;
  for (let i = 1; i < points.length; i++) {
    const d = (points[i].x - points[0].x) ** 2 + (points[i].y - points[0].y) ** 2;
    if (d > maxD) { maxD = d; far = i; }
  }
  const arcA = simplify(points.slice(0, far + 1), epsilon);
  const arcB = simplify([...points.slice(far), points[0]], epsilon);
  return [...arcA.slice(0, -1), ...arcB.slice(0, -1)];
}

// Weighted moving-average smoothing. Endpoints and genuinely sharp corners
// (turn > thresholdDeg) are pinned; everything else relaxes into confident curves.
// Point count is preserved, so corner indices stay valid across passes.
export function smooth(points, passes = 3, cornerDeg = 60) {
  if (points.length < 3) return points.map((p) => ({ ...p }));
  const pinned = findCorners(points, cornerDeg);
  let pts = points.map((p) => ({ ...p }));
  for (let k = 0; k < passes; k++) {
    const next = pts.map((p) => ({ ...p }));
    for (let i = 1; i < pts.length - 1; i++) {
      if (pinned.has(i)) continue;
      next[i].x = (pts[i - 1].x + 2 * pts[i].x + pts[i + 1].x) / 4;
      next[i].y = (pts[i - 1].y + 2 * pts[i].y + pts[i + 1].y) / 4;
    }
    pts = next;
  }
  return pts;
}
