// Text → outline loops, in any CSS-renderable font (so both Lato from Google
// Fonts and the local SF Pro Rounded work). Pipeline: rasterize to an offscreen
// canvas → binary alpha grid → marching squares → chain segments into closed
// loops → resample + smooth (reusing the stroke pipeline) → solid/hole grouping.
// Output is plain {x,y} loops in pixel space; the caller scales into world units
// and extrudes. No Three.js in here.

import { resample, smooth, simplifyClosed, pathLength } from './pipeline.js';

export const FONT_STACKS = {
  lato: 'Lato, system-ui, sans-serif',
  rounded: '"SF Pro Rounded", ui-rounded, -apple-system, system-ui, sans-serif',
};

// Pick a family string the canvas font parser actually accepts. A missing-but-
// valid name still parses (it would silently fall back), so SF Pro Rounded is
// gated on document.fonts.check; ui-rounded is a parse-checked Safari fallback.
function resolveCanvasFamily(fontKey, ctx, px) {
  const candidates = fontKey === 'lato'
    ? ['Lato', 'system-ui', 'sans-serif']
    : [
      ...(document.fonts.check('16px "SF Pro Rounded"') ? ['"SF Pro Rounded"'] : []),
      'ui-rounded', '-apple-system', 'system-ui', 'sans-serif',
    ];
  ctx.font = `${px}px serif`;
  const sentinel = ctx.font;
  for (const fam of candidates) {
    ctx.font = `700 ${px}px ${fam}`;
    if (ctx.font !== sentinel) return fam;
  }
  return 'sans-serif';
}

function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > pt.y) !== (b.y > pt.y)
      && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

// Marching squares over a binary grid; vertices live on pixel-edge midpoints
// (doubled coords so keys stay integers). Undirected segment chaining — every
// boundary vertex has degree 2, so walking unused segments yields closed loops.
function traceLoops(grid, w, h) {
  const segList = [];
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const tl = grid[y * w + x], tr = grid[y * w + x + 1];
      const br = grid[(y + 1) * w + x + 1], bl = grid[(y + 1) * w + x];
      const idx = tl * 8 + tr * 4 + br * 2 + bl;
      if (idx === 0 || idx === 15) continue;
      const T = [2 * x + 1, 2 * y], R = [2 * x + 2, 2 * y + 1];
      const B = [2 * x + 1, 2 * y + 2], L = [2 * x, 2 * y + 1];
      const add = (p, q) => segList.push({ a: p, b: q, used: false });
      switch (idx) {
        case 1: case 14: add(L, B); break;
        case 2: case 13: add(B, R); break;
        case 3: case 12: add(L, R); break;
        case 4: case 11: add(T, R); break;
        case 6: case 9: add(T, B); break;
        case 7: case 8: add(L, T); break;
        case 5: add(L, T); add(B, R); break;  // saddles: two independent segments
        case 10: add(T, R); add(L, B); break;
      }
    }
  }
  const adj = new Map();
  for (const s of segList) {
    for (const p of [s.a, s.b]) {
      const k = p[0] + '|' + p[1];
      if (!adj.has(k)) adj.set(k, []);
      adj.get(k).push(s);
    }
  }
  const loops = [];
  for (const s0 of segList) {
    if (s0.used) continue;
    s0.used = true;
    const loop = [s0.a, s0.b];
    let pt = s0.b;
    while (true) {
      const candidates = (adj.get(pt[0] + '|' + pt[1]) || []).filter((s) => !s.used);
      if (!candidates.length) break;
      const n = candidates[0];
      n.used = true;
      pt = n.a[0] === pt[0] && n.a[1] === pt[1] ? n.b : n.a;
      loop.push(pt);
    }
    // drop the duplicated closing vertex
    const first = loop[0], last = loop[loop.length - 1];
    if (first[0] === last[0] && first[1] === last[1]) loop.pop();
    if (loop.length > 5) loops.push(loop.map(([x, y]) => ({ x: x / 2, y: y / 2 })));
  }
  return loops;
}

// Resample + smooth a closed loop (the stroke pipeline works on open paths, so
// close it explicitly, refine, and reopen). Corner threshold is high so glyph
// corners keep their design — the 3D bevel rounds them off.
function refineLoop(loop, spacing = 3.5) {
  const closed = [...loop, { ...loop[0] }];
  let pts = resample(closed, spacing);
  pts = smooth(pts, 2, 75); // just enough to kill pixel stairs without melting glyph corners
  const first = pts[0], last = pts[pts.length - 1];
  if (Math.hypot(first.x - last.x, first.y - last.y) < spacing * 0.6) pts.pop();
  return simplifyClosed(pts, 0.9); // sub-pixel fidelity at a fraction of the points
}

// Binary mask → smoothed solid/hole loop specs. Shared by text rasterization
// and the paint-bucket flood fill.
export function maskToSpecs(grid, w, h, spacing = 3.5) {
  const loops = traceLoops(grid, w, h).map((l) => refineLoop(l, spacing));
  return groupLoops(loops);
}

// Even-odd nesting: a loop inside an even number of bigger loops is a solid,
// odd = a hole of its smallest containing solid (the counters of o, e, a…).
function groupLoops(loops) {
  const info = loops
    .map((pts) => ({ pts, abs: Math.abs(signedArea(pts)), holes: [] }))
    .filter((i) => i.abs > 25);
  info.sort((a, b) => b.abs - a.abs);
  for (const i of info) {
    i.depth = info.filter((o) => o !== i && o.abs > i.abs && pointInPoly(i.pts[0], o.pts)).length;
  }
  const solids = info.filter((i) => i.depth % 2 === 0);
  for (const i of info) {
    if (i.depth % 2 === 0) continue;
    let best = null;
    for (const s of solids) {
      if (s.abs > i.abs && pointInPoly(i.pts[0], s.pts) && (!best || s.abs < best.abs)) best = s;
    }
    if (best) best.holes.push(i.pts);
  }
  return solids.map((s) => ({ outer: s.pts, holes: s.holes }));
}

// Main entry: returns { specs: [{outer, holes}], bbox, perimeter, family } in px.
export async function textToLoops(text, fontKey, fontPx = 160) {
  if (fontKey === 'lato') {
    // make sure the webfont is in before rasterizing; don't hang if offline
    await Promise.race([
      document.fonts.load(`700 ${fontPx}px Lato`).catch(() => {}),
      new Promise((r) => setTimeout(r, 1500)),
    ]);
  }
  const pad = 24;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const family = resolveCanvasFamily(fontKey, ctx, fontPx);
  ctx.font = `700 ${fontPx}px ${family}`;
  const w = Math.min(4096, Math.ceil(ctx.measureText(text).width) + pad * 2);
  const h = Math.ceil(fontPx * 1.5) + pad * 2;
  c.width = w;
  c.height = h;
  ctx.font = `700 ${fontPx}px ${family}`; // canvas resize resets state
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#000';
  ctx.fillText(text, pad, pad + fontPx);

  const data = ctx.getImageData(0, 0, w, h).data;
  const grid = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) grid[i] = data[i * 4 + 3] > 127 ? 1 : 0;
  // clear the border so every loop closes inside the canvas
  for (let x = 0; x < w; x++) { grid[x] = 0; grid[(h - 1) * w + x] = 0; }
  for (let y = 0; y < h; y++) { grid[y * w] = 0; grid[y * w + w - 1] = 0; }

  const specs = maskToSpecs(grid, w, h);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, perimeter = 0;
  for (const spec of specs) {
    perimeter += pathLength(spec.outer);
    for (const p of spec.outer) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return {
    specs,
    family,
    perimeter,
    bbox: { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) },
  };
}
