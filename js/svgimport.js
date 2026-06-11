// svg → stroke specs. Renders the svg in a hidden host, then samples every
// drawable element with the browser's own path-measuring API (handles beziers,
// arcs, shapes and transforms for free). Multi-subpath paths are split by
// detecting jumps between consecutive samples — no d-attribute parsing needed.

const GEOM_SELECTOR = 'path, line, polyline, polygon, rect, circle, ellipse';
const MAX_STROKES = 80;

function pickColor(style) {
  for (const v of [style.stroke, style.fill]) {
    if (v && v !== 'none') {
      const m = v.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/);
      if (m) {
        return `#${(+m[1]).toString(16).padStart(2, '0')}${(+m[2]).toString(16).padStart(2, '0')}${(+m[3]).toString(16).padStart(2, '0')}`;
      }
      if (v.startsWith('#')) return v;
    }
  }
  return null; // caller falls back to the current brush color
}

export function svgToStrokeSpecs(svgText) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-99999px;top:0;visibility:hidden;';
  document.body.appendChild(host);
  try {
    host.innerHTML = svgText; // innerHTML-inserted <script> tags do not execute
    const svg = host.querySelector('svg');
    if (!svg) return { specs: [], truncated: false };
    const specs = [];
    let truncated = false;
    for (const el of svg.querySelectorAll(GEOM_SELECTOR)) {
      if (specs.length >= MAX_STROKES) { truncated = true; break; }
      const style = getComputedStyle(el);
      if (style.display === 'none') continue; // (visibility is inherited from the hidden host — don't test it)
      let len;
      try { len = el.getTotalLength(); } catch { continue; }
      if (!Number.isFinite(len) || len < 1e-3) continue;
      const color = pickColor(style);
      const widthSvg = parseFloat(style.strokeWidth) || 0;
      const m = el.getCTM();

      const n = Math.max(16, Math.min(600, Math.round(len / 3)));
      const step = len / n;
      const raw = [];
      for (let i = 0; i <= n; i++) {
        const p = el.getPointAtLength((i / n) * len);
        const tp = m ? new DOMPoint(p.x, p.y).matrixTransform(m) : p;
        raw.push({ x: tp.x, y: tp.y });
      }
      // split at jumps (subpath boundaries appear as long sample-to-sample hops)
      const jump = Math.max(step * 6, 2);
      let frag = [raw[0]];
      const frags = [];
      for (let i = 1; i < raw.length; i++) {
        if (Math.hypot(raw[i].x - frag[frag.length - 1].x, raw[i].y - frag[frag.length - 1].y) > jump) {
          frags.push(frag);
          frag = [];
        }
        frag.push(raw[i]);
      }
      frags.push(frag);
      for (const pts of frags) {
        if (pts.length < 4) continue;
        if (specs.length >= MAX_STROKES) { truncated = true; break; }
        const closed = Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < step * 2.5;
        if (closed) pts.pop(); // closed loops handle the wrap themselves
        specs.push({ points: pts, closed, color, widthSvg });
      }
    }
    return { specs, truncated };
  } finally {
    host.remove();
  }
}
