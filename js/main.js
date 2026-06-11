import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { resample, smooth, softenCorners, roundedRectPoints, ellipsePoints } from './pipeline.js';
import { Stroke, Sketch, extrudeShapes, getToonMaterial } from './stroke.js';
import { WindField, screenToWorld } from './interaction.js';
import { textToLoops, maskToSpecs, FONT_STACKS } from './text.js';
import { MagicField } from './magic.js';
import { KeyAnimator } from './anim.js';
import { svgToStrokeSpecs } from './svgimport.js';

const PALETTE = {
  red: '#D7263D', blue: '#1B6CD4', yellow: '#F5C518', teal: '#1E9E8E',
  ochre: '#B07D2B', black: '#1A1A1A', magenta: '#E0245E',
};
const BRUSHES = { S: 0.07, M: 0.12, L: 0.2 }; // base tube radius, world units
const CAM_HOME = new THREE.Vector3(0, 0, 14);
const ORIGIN = new THREE.Vector3(0, 0, 0);
const DEPTH_BAND = 1.5;        // strokes live at z = ±DEPTH_BAND for parallax
const AUTOROTATE_DELAY = 5000; // ms of stillness before the scene starts turning

let mode = 'draw';
let currentColor = PALETTE.red;
let brushRadius = BRUSHES.M;
let currentTool = 'free'; // 'free' | 'rect' | 'oval' | 'text' | 'bucket' | 'select'
let currentFont = 'lato'; // 'lato' | 'rounded'
let isRecording = false;

// ---------- renderer / scene ----------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.domElement.id = 'gl';
document.body.prepend(renderer.domElement);
const gl = renderer.domElement;

const scene = new THREE.Scene();
scene.background = new THREE.Color('#FAFAF7');

const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.1, 200);
camera.position.copy(CAM_HOME);

const sun = new THREE.DirectionalLight('#fff2e0', 1.15); // warm, upper-left-front
sun.position.set(-6, 8, 10);
scene.add(sun, new THREE.AmbientLight('#ffffff', 0.62));

const controls = new OrbitControls(camera, gl);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 5;
controls.maxDistance = 45;
controls.autoRotateSpeed = 0.9;
controls.enabled = false; // draw mode locks the camera

// two keyframes — `sketch` always points at the one being edited
const sketchA = new Sketch(scene);
const sketchB = new Sketch(scene);
let sketch = sketchA;
let stage = 'edit'; // 'edit' | 'anim' (keys locked, animating between them)
let activeKey = 1;
const animator = new KeyAnimator(scene);
const wind = new WindField();
const magic = new MagicField(scene);

// world half-extents of the front view at z=0 — magic patterns fill this
function viewHalf() {
  const halfY = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * CAM_HOME.z;
  return { x: halfY * camera.aspect, y: halfY };
}

// ---------- UI refs ----------

const overlay = document.getElementById('preview2d');
const octx = overlay.getContext('2d');
const cursorDot = document.getElementById('cursorDot');
const countEl = document.getElementById('count');
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const clearAllBtn = document.getElementById('clearAllBtn');
const recBtn = document.getElementById('recBtn');
const clearBtn = document.getElementById('clearBtn');
const exportBtn = document.getElementById('exportBtn');
const modeSeg = document.getElementById('modeSeg');
const customSwatch = document.getElementById('customSwatch');
const customColor = document.getElementById('customColor');

// px per world unit on the z=0 draw plane, for cursor dot + 2D preview width
function pxPerUnit() {
  const planeH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * CAM_HOME.z;
  return innerHeight / planeH;
}

function sizeOverlay() {
  const dpr = Math.min(devicePixelRatio, 2);
  overlay.width = Math.round(innerWidth * dpr);
  overlay.height = Math.round(innerHeight * dpr);
  overlay.style.width = `${innerWidth}px`;
  overlay.style.height = `${innerHeight}px`;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
sizeOverlay();

// ---------- palette + brush UI ----------

const swatchWrap = document.getElementById('swatches');
for (const [name, hex] of Object.entries(PALETTE)) {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.title = name;
  b.style.setProperty('--c', hex);
  b.dataset.hex = hex;
  b.addEventListener('click', () => selectColor(hex, b));
  swatchWrap.appendChild(b);
}
swatchWrap.firstChild.classList.add('active');

customColor.addEventListener('input', () => {
  customSwatch.style.setProperty('--c', customColor.value);
  customSwatch.dataset.hex = customColor.value;
  selectColor(customColor.value, customSwatch);
});
customSwatch.addEventListener('click', () => {
  customSwatch.style.setProperty('--c', customColor.value);
  customSwatch.dataset.hex = customColor.value;
  selectColor(customColor.value, customSwatch);
});

function selectColor(hex, el) {
  if (mode !== 'draw') setMode('draw'); // picking a color means you want to draw
  currentColor = hex;
  document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === el));
  if (selectedStroke) recolorSelected(hex); // picking a color with a selection recolors it
}

// ---------- selection (recolor / delete existing strokes) ----------

let selectedStroke = null;
let selectionMaterial = null;
const raycaster = new THREE.Raycaster();

// Sample a small ring around the click so thin tubes and letter strokes don't
// demand pixel-perfect aim.
function pickStroke(x, y) {
  camera.updateMatrixWorld();
  sketch.group.updateMatrixWorld(true); // raycast needs fresh world matrices even before first render
  const offsets = [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6], [12, 0], [-12, 0], [0, 12], [0, -12]];
  for (const [dx, dy] of offsets) {
    raycaster.setFromCamera(
      new THREE.Vector2(((x + dx) / innerWidth) * 2 - 1, (-(y + dy) / innerHeight) * 2 + 1),
      camera,
    );
    const hits = raycaster.intersectObjects(sketch.group.children, false);
    if (hits.length) return sketch.strokes.find((s) => s.mesh === hits[0].object) || null;
  }
  return null;
}

// shared materials can't carry per-stroke highlight — selected stroke gets a
// private clone with a soft emissive lift, restored on deselect
function applySelectionVisual(s) {
  if (selectionMaterial) selectionMaterial.dispose();
  selectionMaterial = getToonMaterial(s.color).clone();
  selectionMaterial.emissive.set('#3c3c3c');
  s.mesh.material = selectionMaterial;
}

function selectStroke(s) {
  if (selectedStroke === s) return;
  deselectStroke();
  selectedStroke = s;
  applySelectionVisual(s);
}

function deselectStroke() {
  if (!selectedStroke) return;
  selectedStroke.mesh.material = getToonMaterial(selectedStroke.color);
  selectedStroke.mesh.scale.setScalar(1);
  selectedStroke = null;
  if (selectionMaterial) { selectionMaterial.dispose(); selectionMaterial = null; }
}

function recolorSelected(hex) {
  selectedStroke.color = hex;
  applySelectionVisual(selectedStroke);
}

document.querySelectorAll('.sizebtn').forEach((b) => {
  b.addEventListener('click', () => {
    if (mode !== 'draw') setMode('draw'); // picking a brush means you want to draw
    brushRadius = BRUSHES[b.dataset.size];
    document.querySelectorAll('.sizebtn').forEach((x) => x.classList.toggle('active', x === b));
  });
});

document.querySelectorAll('.toolbtn[data-tool]').forEach((b) => {
  b.addEventListener('click', () => {
    if (mode !== 'draw') setMode('draw'); // picking a tool means you want to draw
    closeTextEntry(true);
    if (b.dataset.tool !== 'select') deselectStroke();
    currentTool = b.dataset.tool;
    document.body.dataset.tool = currentTool;
    document.querySelectorAll('.toolbtn[data-tool]').forEach((x) => x.classList.toggle('active', x === b));
  });
});
document.body.dataset.tool = currentTool;

const fontSeg = document.getElementById('fontSeg');
fontSeg.querySelectorAll('button').forEach((b) => {
  b.addEventListener('click', () => {
    currentFont = b.dataset.font;
    fontSeg.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
    if (textEntry.style.display !== 'none') textEntry.style.fontFamily = FONT_STACKS[currentFont];
  });
});

// ---------- drawing ----------

let active = null; // in-progress stroke: {kind:'free', points} or {kind:'rect'|'oval', anchor, cur}

gl.addEventListener('pointerdown', (e) => {
  if (mode !== 'draw' || stage !== 'edit') return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  // key 2 has a stroke budget: same number of marks as key 1
  if (activeKey === 2 && currentTool !== 'select' && sketchB.count >= sketchA.count) {
    showFillHint(e.clientX, e.clientY, 'out of strokes — undo one or press play');
    return;
  }
  if (currentTool === 'text') {
    if (entryAt) closeTextEntry(true); // commit the open entry first
    else openTextEntry(e.clientX, e.clientY);
    return;
  }
  if (currentTool === 'bucket') {
    bucketFill(e.clientX, e.clientY);
    return;
  }
  if (currentTool === 'select') {
    const s = pickStroke(e.clientX, e.clientY);
    if (s) selectStroke(s);
    else deselectStroke();
    return;
  }
  try { gl.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  active = currentTool === 'free'
    ? { kind: 'free', pointerId: e.pointerId, points: [{ x: e.clientX, y: e.clientY }] }
    : { kind: currentTool, pointerId: e.pointerId, anchor: { x: e.clientX, y: e.clientY }, cur: { x: e.clientX, y: e.clientY } };
  renderOverlay();
});

gl.addEventListener('pointermove', (e) => {
  if (mode !== 'draw') {
    wind.setPointer(e.clientX, e.clientY, e.buttons === 0); // hover only — dragging means orbiting
    return;
  }
  if (!active || e.pointerId !== active.pointerId) return;
  if (active.kind === 'free') {
    const last = active.points[active.points.length - 1];
    if (Math.hypot(e.clientX - last.x, e.clientY - last.y) >= 2) {
      active.points.push({ x: e.clientX, y: e.clientY });
      renderOverlay();
    }
  } else {
    let bx = e.clientX, by = e.clientY;
    if (e.shiftKey) { // constrain to square / circle
      const dx = bx - active.anchor.x, dy = by - active.anchor.y;
      const m = Math.max(Math.abs(dx), Math.abs(dy));
      bx = active.anchor.x + Math.sign(dx || 1) * m;
      by = active.anchor.y + Math.sign(dy || 1) * m;
    }
    active.cur = { x: bx, y: by };
    renderOverlay();
  }
});

function endStroke(e) {
  if (!active || (e && e.pointerId !== active.pointerId)) return;
  const a = active;
  active = null;
  octx.clearRect(0, 0, innerWidth, innerHeight);
  if (a.kind === 'free') commitStroke(a.points);
  else commitShape(a);
}
gl.addEventListener('pointerup', endStroke);
gl.addEventListener('pointercancel', endStroke);
gl.addEventListener('pointerleave', () => wind.deactivate());
gl.addEventListener('contextmenu', (e) => e.preventDefault());

// random depth in a shallow band, biased so later strokes sit subtly in front
function depthFor() {
  return THREE.MathUtils.clamp(
    (Math.random() * 2 - 1) * 1.1 + sketch.count * 0.02,
    -DEPTH_BAND, DEPTH_BAND + 0.1,
  );
}

// Project 2D screen points into the depth band and register the stroke.
function addStroke(pts2, opts = {}) {
  const depth = depthFor(); // one depth per stroke — the whole stroke is coplanar
  const pts3 = pts2.map((p) => screenToWorld(p.x, p.y, depth, camera));
  sketch.add(new Stroke(pts3, opts.color ?? currentColor, opts.radius ?? brushRadius, opts));
  updateCount();
}

// ---------- svg import (paths become strokes) ----------

const importBtn = document.getElementById('importBtn');
const importInput = document.getElementById('importInput');
importBtn.addEventListener('click', () => importInput.click());
importInput.addEventListener('change', () => {
  const f = importInput.files && importInput.files[0];
  importInput.value = '';
  if (f) f.text().then(importSvgText).catch(() => {});
});

function importSvgText(text) {
  if (stage !== 'edit') return;
  if (mode !== 'draw') setMode('draw');
  let { specs, truncated } = svgToStrokeSpecs(text);
  if (!specs.length) {
    showFillHint(innerWidth / 2, innerHeight * 0.45, 'no paths found in that svg');
    return;
  }
  if (activeKey === 2) { // frame 2 keeps its stroke budget
    const left = Math.max(0, sketchA.count - sketchB.count);
    if (!left) {
      showFillHint(innerWidth / 2, innerHeight * 0.45, 'out of strokes on frame 2');
      return;
    }
    if (specs.length > left) { specs = specs.slice(0, left); truncated = true; }
  }
  // fit the artwork into the middle ~60% of the view
  let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
  for (const s of specs) {
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  const bw = Math.max(1e-6, maxX - minX), bh = Math.max(1e-6, maxY - minY);
  const scale = Math.min((innerWidth * 0.6) / bw, (innerHeight * 0.6) / bh);
  const ox = innerWidth / 2 - (minX + bw / 2) * scale;
  const oy = innerHeight / 2 - (minY + bh / 2) * scale;
  for (const s of specs) {
    const pts2 = s.points.map((p) => ({ x: p.x * scale + ox, y: p.y * scale + oy }));
    const radius = s.widthSvg
      ? THREE.MathUtils.clamp((s.widthSvg * scale) / 2 / pxPerUnit(), 0.045, 0.3)
      : brushRadius;
    addStroke(resample(pts2, 5), { closed: s.closed, color: s.color ?? currentColor, radius });
  }
  if (truncated) showFillHint(innerWidth / 2, innerHeight * 0.4, 'imported a simplified version');
}

function commitStroke(raw) {
  if (!raw || !raw.length) return;
  // under ~3 points = a dab; otherwise capture → resample → smooth → soften corners
  const pts2 = raw.length < 3 ? [raw[0]] : softenCorners(smooth(resample(raw, 5), 3, 60));
  addStroke(pts2);
}

function commitShape(a) {
  const { anchor, cur } = a;
  if (Math.hypot(cur.x - anchor.x, cur.y - anchor.y) < 6) { commitStroke([anchor]); return; } // tiny drag = dab
  const pts2 = a.kind === 'rect'
    ? roundedRectPoints(anchor.x, anchor.y, cur.x, cur.y, 5)
    : ellipsePoints(anchor.x, anchor.y, cur.x, cur.y, 5);
  if (pts2.length < 3) { commitStroke([anchor]); return; }
  addStroke(pts2, { closed: true });
}

// ---------- paint bucket ----------
// Rasterize every stroke's footprint to an ink mask, flood fill from the click,
// trace the region (same marching-squares pipeline as text) and extrude a paint
// slab tucked just behind the backmost boundary stroke.

const _proj = new THREE.Vector3();
function worldToScreen(x, y, z) {
  _proj.set(x, y, z).project(camera);
  return { x: ((_proj.x + 1) / 2) * innerWidth, y: ((-_proj.y + 1) / 2) * innerHeight };
}

function pxScaleAt(z) {
  const planeH = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (CAM_HOME.z - z);
  return innerHeight / planeH;
}

function rasterizeInk() {
  const w = innerWidth, h = innerHeight;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = ctx.strokeStyle = '#000';
  const bboxes = [];
  for (const s of sketch.strokes) {
    const hp = s.home.pos;
    let minX = 1e9, minY = 1e9, maxX = -1e9, maxY = -1e9;
    const track = (p) => {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    };
    const pathLoop = (loop) => {
      loop.forEach((lp, i) => {
        const p = worldToScreen(hp.x + lp.x, hp.y + lp.y, hp.z);
        track(p);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      ctx.closePath();
    };
    if (s.footprint) { // text / bucket fills rasterize solid, holes punched even-odd
      for (const region of s.footprint) {
        ctx.beginPath();
        pathLoop(region.outer);
        region.holes.forEach(pathLoop);
        ctx.fill('evenodd');
      }
    } else if (s.points.length < 2) { // dab
      const p = worldToScreen(hp.x, hp.y, hp.z);
      track(p);
      const r = s.radius * 1.6 * pxScaleAt(hp.z);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
      minX -= r; maxX += r; minY -= r; maxY += r;
    } else { // tube spine at brush width
      const lw = 2 * s.radius * pxScaleAt(hp.z);
      ctx.lineWidth = lw;
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.beginPath();
      s.points.forEach((lp, i) => {
        const p = worldToScreen(hp.x + lp.x, hp.y + lp.y, hp.z + lp.z);
        track(p);
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      if (s.closed) ctx.closePath();
      ctx.stroke();
      minX -= lw / 2; maxX += lw / 2; minY -= lw / 2; maxY += lw / 2;
    }
    bboxes.push({ minX, minY, maxX, maxY, stroke: s });
  }
  const data = ctx.getImageData(0, 0, w, h).data;
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) ink[i] = data[i * 4 + 3] > 50 ? 1 : 0;
  return { ink, w, h, bboxes };
}

function floodRegion(ink, w, h, sx, sy) {
  if (sx < 0 || sy < 0 || sx >= w || sy >= h || ink[sy * w + sx]) return null;
  const mask = new Uint8Array(w * h);
  const stack = [sy * w + sx];
  mask[sy * w + sx] = 1;
  let area = 0, touchesBorder = false;
  let minX = w, minY = h, maxX = 0, maxY = 0;
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i - x) / w;
    area++;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { touchesBorder = true; continue; }
    for (const j of [i - 1, i + 1, i - w, i + w]) {
      if (!mask[j] && !ink[j]) { mask[j] = 1; stack.push(j); }
    }
  }
  return { mask, area, touchesBorder, bbox: { minX, minY, maxX, maxY } };
}

// Expand the region a couple of pixels so the fill tucks under its outline.
function dilate(mask, w, h, iters) {
  for (let k = 0; k < iters; k++) {
    const src = mask.slice();
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (!src[i] && (src[i - 1] || src[i + 1] || src[i - w] || src[i + w])) mask[i] = 1;
      }
    }
  }
}

function showFillHint(x, y, msg) {
  const el = document.createElement('div');
  el.className = 'fillHint';
  el.textContent = msg;
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1500);
}

function bucketFill(sx, sy) {
  if (!sketch.count) { showFillHint(sx, sy, 'draw a closed shape first'); return; }
  const { ink, w, h, bboxes } = rasterizeInk();
  const region = floodRegion(ink, w, h, Math.round(sx), Math.round(sy));
  if (!region) { showFillHint(sx, sy, 'click inside a shape, not on it'); return; }
  if (region.touchesBorder || region.area < 80) { showFillHint(sx, sy, 'shape isn’t closed'); return; }
  dilate(region.mask, w, h, 2);
  const specs = maskToSpecs(region.mask, w, h);
  if (!specs.length) { showFillHint(sx, sy, 'shape isn’t closed'); return; }

  // sit just behind the backmost stroke bordering the region
  const rb = region.bbox;
  let boundary = null;
  for (const b of bboxes) {
    if (b.maxX >= rb.minX - 8 && b.minX <= rb.maxX + 8 && b.maxY >= rb.minY - 8 && b.minY <= rb.maxY + 8) {
      if (!boundary || b.stroke.home.pos.z < boundary.home.pos.z) boundary = b.stroke;
    }
  }
  const depth = boundary ? boundary.home.pos.z - 0.12 : depthFor();

  const worldSpecs = specs.map((spec) => ({
    outer: spec.outer.map((p) => screenToWorld(p.x, p.y, depth, camera)),
    holes: spec.holes.map((hl) => hl.map((p) => screenToWorld(p.x, p.y, depth, camera))),
  }));
  const center = new THREE.Vector3();
  let n = 0;
  worldSpecs.forEach((ws) => ws.outer.forEach((p) => { center.add(p); n++; }));
  center.divideScalar(n);
  center.z = depth;

  let perim = 0;
  const toLocal2 = (pts) => pts.map((p) => ({ x: p.x - center.x, y: p.y - center.y }));
  const shapes = worldSpecs.map((ws) => {
    for (let i = 1; i < ws.outer.length; i++) perim += ws.outer[i].distanceTo(ws.outer[i - 1]);
    const sh = new THREE.Shape(ws.outer.map((p) => new THREE.Vector2(p.x - center.x, p.y - center.y)));
    ws.holes.forEach((hl) => sh.holes.push(new THREE.Path(hl.map((p) => new THREE.Vector2(p.x - center.x, p.y - center.y)))));
    return sh;
  });
  const footprint = worldSpecs.map((ws) => ({ outer: toLocal2(ws.outer), holes: ws.holes.map(toLocal2) }));

  const fill = new Stroke(null, currentColor, brushRadius, {
    geometry: extrudeShapes(shapes, brushRadius * 0.7), // paint sits a touch slimmer than the tubes
    center,
    length3D: perim * 2, // big paint pools are heavy in the wind
    footprint,
  });
  if (boundary) {
    // breathe in step with the outline so paint never drifts off its shape
    fill.idle = {
      ...boundary.idle,
      bobDir: boundary.idle.bobDir.clone(),
      swayAxis: boundary.idle.swayAxis.clone(),
    };
  }
  sketch.add(fill);
  updateCount();
}

// ---------- text tool ----------

const textEntry = document.getElementById('textEntry');
const measureCtx = document.createElement('canvas').getContext('2d');
let entryAt = null; // screen point where the entry was opened
let committingText = false;

function entryFontPx() {
  return Math.max(14, brushRadius * 11.5 * pxPerUnit());
}

function openTextEntry(x, y) {
  entryAt = { x, y };
  const px = entryFontPx();
  textEntry.value = '';
  textEntry.style.display = 'block';
  textEntry.style.left = `${x}px`;
  textEntry.style.top = `${y - px * 0.72}px`;
  textEntry.style.fontSize = `${px}px`;
  textEntry.style.fontFamily = FONT_STACKS[currentFont];
  textEntry.style.color = currentColor;
  textEntry.style.caretColor = currentColor;
  textEntry.style.width = '40px';
  setTimeout(() => textEntry.focus(), 0);
}

function closeTextEntry(commit) {
  if (textEntry.style.display === 'none' || !entryAt) return;
  const str = textEntry.value.trim();
  const rect = textEntry.getBoundingClientRect();
  textEntry.style.display = 'none';
  const at = entryAt;
  entryAt = null;
  if (commit && str) {
    measureCtx.font = `700 ${entryFontPx()}px ${FONT_STACKS[currentFont]}`;
    const tw = Math.min(measureCtx.measureText(str).width, rect.width);
    commitText(str, { x: rect.left + tw / 2, y: at.y });
  }
}

textEntry.addEventListener('keydown', (e) => {
  e.stopPropagation(); // typing must not trigger Tab/R/Cmd-Z app shortcuts
  if (e.key === 'Enter') closeTextEntry(true);
  else if (e.key === 'Escape') closeTextEntry(false);
});
textEntry.addEventListener('blur', () => closeTextEntry(true));
textEntry.addEventListener('input', () => {
  measureCtx.font = `700 ${textEntry.style.fontSize} ${FONT_STACKS[currentFont]}`;
  textEntry.style.width = `${Math.min(innerWidth * 0.8, measureCtx.measureText(textEntry.value).width + 24)}px`;
});
textEntry.addEventListener('pointerdown', (e) => e.stopPropagation());

async function commitText(str, screenCenter) {
  if (committingText) return;
  committingText = true;
  try {
    const { specs, perimeter, bbox } = await textToLoops(str, currentFont, 220);
    if (!specs.length) return;
    const worldH = brushRadius * 11.5; // text height tracks brush size
    const s = worldH / bbox.h;
    const cx = bbox.x + bbox.w / 2, cy = bbox.y + bbox.h / 2;
    const toV2 = (pts) => pts.map((p) => new THREE.Vector2((p.x - cx) * s, -(p.y - cy) * s));
    const shapes = specs.map((spec) => {
      const sh = new THREE.Shape(toV2(spec.outer));
      spec.holes.forEach((hl) => sh.holes.push(new THREE.Path(toV2(hl))));
      return sh;
    });
    const center = screenToWorld(screenCenter.x, screenCenter.y, depthFor(), camera);
    sketch.add(new Stroke(null, currentColor, brushRadius, {
      // inward-compensated bevel: rounded edges without bloating the letterforms
      geometry: extrudeShapes(shapes, brushRadius, {
        bevelThickness: brushRadius * 0.4,
        bevelSize: brushRadius * 0.18,
        bevelOffset: -brushRadius * 0.18,
        bevelSegments: 2,
      }),
      center,
      length3D: Math.max(2, perimeter * s),
      footprint: specs.map((spec) => ({
        outer: toV2(spec.outer).map((v) => ({ x: v.x, y: v.y })),
        holes: spec.holes.map((hl) => toV2(hl).map((v) => ({ x: v.x, y: v.y }))),
      })),
    }));
    updateCount();
  } catch (err) {
    console.error('text commit failed:', err);
  } finally {
    committingText = false;
  }
}

// Live 2D preview of the in-progress stroke/shape, matching the final tube.
function renderOverlay() {
  octx.clearRect(0, 0, innerWidth, innerHeight);
  if (!active) return;
  const w = brushRadius * 2 * pxPerUnit();
  octx.strokeStyle = octx.fillStyle = currentColor;
  octx.lineWidth = w;
  octx.lineCap = octx.lineJoin = 'round';
  if (active.kind !== 'free') {
    const { anchor: a, cur: b } = active;
    const pts = active.kind === 'rect'
      ? roundedRectPoints(a.x, a.y, b.x, b.y, 5)
      : ellipsePoints(a.x, a.y, b.x, b.y, 5);
    if (pts.length < 3) return;
    octx.beginPath();
    octx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) octx.lineTo(pts[i].x, pts[i].y);
    octx.closePath();
    octx.stroke();
    return;
  }
  const pts = active.points.length < 3 ? active.points : smooth(resample(active.points, 5), 2, 60);
  if (pts.length < 2) {
    octx.beginPath();
    octx.arc(pts[0].x, pts[0].y, w * 0.8, 0, Math.PI * 2);
    octx.fill();
    return;
  }
  octx.beginPath();
  octx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) octx.lineTo(pts[i].x, pts[i].y);
  octx.stroke();
}

// ---------- cursor dot (draw mode) ----------

window.addEventListener('pointermove', (e) => {
  noteInput();
  if (mode === 'draw' && !isRecording && currentTool !== 'text' && currentTool !== 'select' && e.pointerType !== 'touch' && (e.target === gl || active)) {
    const d = brushRadius * 2 * pxPerUnit();
    cursorDot.style.display = 'block';
    cursorDot.style.width = `${d}px`;
    cursorDot.style.height = `${d}px`;
    cursorDot.style.left = `${e.clientX}px`;
    cursorDot.style.top = `${e.clientY}px`;
    cursorDot.style.background = currentColor;
  } else {
    cursorDot.style.display = 'none';
  }
});
window.addEventListener('pointerdown', noteInput);
window.addEventListener('wheel', noteInput, { passive: true });

// ---------- modes ----------

let camTween = null;

function rollMagic(patternName = null) {
  magic.generate(sketch.strokes, viewHalf(), patternName);
}

// after undo/redo/clear while watching magic, rebuild the same pattern
function refreshMagic() {
  if (mode !== 'magic') return;
  if (!sketch.count) { setMode('draw'); return; }
  rollMagic(magic.pattern);
}

function setMode(next) {
  if (next === mode) {
    if (next === 'magic') rollMagic(); // clicking Magic again re-rolls a new pattern
    return;
  }
  if (next === 'magic' && !sketch.count) {
    showFillHint(innerWidth / 2, innerHeight * 0.45, 'draw something first');
    return;
  }
  if (active) endStroke(null); // finalize a mid-air stroke before switching
  closeTextEntry(true);
  const prev = mode;
  mode = next;
  document.body.dataset.mode = mode;
  modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  deselectStroke();
  wind.deactivate();
  controls.autoRotate = false;
  if (prev === 'magic') magic.clear();
  if (mode === 'draw') {
    controls.enabled = false;
    camTween = { k: 0, fromPos: camera.position.clone(), fromTgt: controls.target.clone() };
  } else {
    controls.enabled = true;
    camTween = null;
    cursorDot.style.display = 'none';
    if (mode === 'magic') rollMagic();
  }
}
modeSeg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

// ---------- toolbar actions ----------

undoBtn.addEventListener('click', () => {
  deselectStroke();
  sketch.undo();
  updateCount();
  refreshMagic();
});

redoBtn.addEventListener('click', () => {
  deselectStroke();
  sketch.redo();
  updateCount();
  refreshMagic();
});

let clearAllTimer = null;
clearAllBtn.addEventListener('click', () => {
  if (clearAllTimer) {
    clearTimeout(clearAllTimer);
    clearAllTimer = null;
    clearAllBtn.classList.remove('armed');
    clearAllBtn.textContent = 'clear all';
    deselectStroke();
    sketchA.clear();
    sketchB.clear();
    activeKey = 1;
    applyKeyState();
    refreshMagic();
  } else {
    clearAllBtn.classList.add('armed');
    clearAllBtn.textContent = 'sure?';
    clearAllTimer = setTimeout(() => {
      clearAllTimer = null;
      clearAllBtn.classList.remove('armed');
      clearAllBtn.textContent = 'clear all';
    }, 2500);
  }
});

let clearTimer = null;
const clearIcon = clearBtn.innerHTML;
clearBtn.addEventListener('click', () => {
  if (clearTimer) {
    clearTimeout(clearTimer);
    clearTimer = null;
    clearBtn.classList.remove('armed');
    clearBtn.innerHTML = clearIcon;
    deselectStroke();
    sketch.clear();
    updateCount();
    refreshMagic();
  } else {
    clearBtn.classList.add('armed');
    clearBtn.textContent = 'sure?';
    clearTimer = setTimeout(() => {
      clearTimer = null;
      clearBtn.classList.remove('armed');
      clearBtn.innerHTML = clearIcon;
    }, 2500);
  }
});

exportBtn.addEventListener('click', async () => {
  if (!sketch.count || exportBtn.disabled) return;
  exportBtn.disabled = true;
  const exportIcon = exportBtn.innerHTML;
  exportBtn.textContent = '…';
  try {
    const buffer = await sketch.exportGLB(mode === 'magic' ? magic.clones : []);
    const blob = new Blob([buffer], { type: 'model/gltf-binary' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'sketch.glb';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } finally {
    exportBtn.disabled = false;
    exportBtn.innerHTML = exportIcon;
  }
});

function updateCount() {
  if (stage === 'edit' && activeKey === 2) {
    const left = sketchA.count - sketchB.count;
    countEl.textContent = left > 0 ? `${left} stroke${left === 1 ? '' : 's'} left` : 'no strokes left';
  } else {
    countEl.textContent = `${sketch.count} stroke${sketch.count === 1 ? '' : 's'}`;
  }
  // clear-all only makes sense once both frames have strokes
  clearAllBtn.style.display = sketchA.count && sketchB.count ? 'grid' : 'none';
}

// ---------- keyframes ----------

const keySeg = document.getElementById('keySeg');
const arrowSeg = document.getElementById('arrowSeg');
const finishBtn = document.getElementById('finishBtn');
const editKeysBtn = document.getElementById('editKeysBtn');

// the inactive key shows as a 5% onion skin, frozen at home
const ghostMats = new Map();
function ghostMaterial(color) {
  let m = ghostMats.get(color);
  if (!m) {
    m = getToonMaterial(color).clone();
    m.transparent = true;
    m.opacity = 0.05;
    m.depthWrite = false;
    ghostMats.set(color, m);
  }
  return m;
}

function setGhost(sk, on) {
  for (const s of sk.strokes) {
    s.mesh.material = on ? ghostMaterial(s.color) : getToonMaterial(s.color);
    if (on) {
      s.mesh.position.copy(s.home.pos);
      s.mesh.quaternion.copy(s.home.quat);
    }
  }
}

// on key 2, only key 1's colors are available
function updateColorConstraints() {
  const palette = document.querySelectorAll('#swatches .swatch');
  if (stage !== 'edit' || activeKey === 1) {
    palette.forEach((b) => b.classList.remove('disabled'));
    customSwatch.classList.remove('disabled');
    customColor.disabled = false;
    return;
  }
  const allowed = new Set(sketchA.strokes.map((s) => s.color));
  let firstEl = null, firstHex = null;
  palette.forEach((b) => {
    const ok = allowed.has(b.dataset.hex);
    b.classList.toggle('disabled', !ok);
    if (ok && !firstEl) { firstEl = b; firstHex = b.dataset.hex; }
  });
  // if key 1 used a custom color, the custom swatch becomes that color
  const paletteSet = new Set(Object.values(PALETTE));
  const customAllowed = [...allowed].find((c) => !paletteSet.has(c));
  if (customAllowed) {
    customColor.value = customAllowed;
    customSwatch.style.setProperty('--c', customAllowed);
    customSwatch.dataset.hex = customAllowed;
    customSwatch.classList.remove('disabled');
    customColor.disabled = true; // reuse the color, don't pick new ones
    if (!firstEl) { firstEl = customSwatch; firstHex = customAllowed; }
  } else {
    customSwatch.classList.add('disabled');
    customColor.disabled = true;
  }
  if (!allowed.has(currentColor) && firstEl) selectColor(firstHex, firstEl);
}

function applyKeyState() {
  sketch = activeKey === 1 ? sketchA : sketchB;
  setGhost(sketchA, activeKey !== 1);
  setGhost(sketchB, activeKey !== 2);
  sketchA.group.visible = true;
  sketchB.group.visible = true;
  keySeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', +b.dataset.key === activeKey));
  updateColorConstraints();
  updateCount();
}

function switchKey(k) {
  if (stage !== 'edit' || k === activeKey) return;
  if (k === 2 && !sketchA.count) {
    showFillHint(innerWidth / 2, innerHeight * 0.45, 'draw Frame 1 first');
    return;
  }
  if (mode !== 'draw') setMode('draw');
  deselectStroke();
  closeTextEntry(true);
  activeKey = k;
  applyKeyState();
}
keySeg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => switchKey(+b.dataset.key)));

function finishKeys() {
  if (stage !== 'edit') return;
  if (!sketchA.count || !sketchB.count) {
    showFillHint(innerWidth / 2, innerHeight * 0.45,
      sketchA.count ? 'draw Frame 2 first' : 'draw Frame 1 first');
    return;
  }
  if (mode !== 'play') setMode('play'); // clears magic, deselects, enables orbit
  setGhost(sketchA, false);
  setGhost(sketchB, false);
  sketchA.group.visible = false;
  sketchB.group.visible = false;
  stage = 'anim';
  document.body.dataset.stage = 'anim';
  animator.build(sketchA.strokes, sketchB.strokes);
  animator.setDirection(arrowSeg.querySelector('.active').dataset.dir);
}
finishBtn.addEventListener('click', finishKeys);

function unlockKeys() {
  if (stage !== 'anim') return;
  animator.clear();
  stage = 'edit';
  document.body.dataset.stage = 'edit';
  setMode('draw');
  applyKeyState();
}
editKeysBtn.addEventListener('click', unlockKeys);

function setAnimDirection(dir) {
  animator.setDirection(dir);
  arrowSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.dir === dir));
}
arrowSeg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => setAnimDirection(b.dataset.dir)));

// ---------- recording ----------
// Records a composite of the WebGL canvas + the 2D stroke preview, so live
// drawing shows up in the video too. The cursor hides while recording.

let recorder = null;
let recTimer = null;
const recCanvas = document.createElement('canvas');
const rctx = recCanvas.getContext('2d');

function recFrame() {
  rctx.drawImage(gl, 0, 0, recCanvas.width, recCanvas.height);
  rctx.drawImage(overlay, 0, 0, recCanvas.width, recCanvas.height);
}

const recIcon = recBtn.innerHTML;

function toggleRecording() {
  if (recorder) { recorder.stop(); return; }
  const mime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4']
    .find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m));
  if (!mime) {
    recBtn.textContent = 'no rec';
    setTimeout(() => { recBtn.innerHTML = recIcon; }, 1800);
    return;
  }
  recCanvas.width = gl.width;
  recCanvas.height = gl.height;
  recFrame();
  const chunks = [];
  recorder = new MediaRecorder(recCanvas.captureStream(60), { mimeType: mime, videoBitsPerSecond: 12e6 });
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    const type = recorder.mimeType || mime;
    const blob = new Blob(chunks, { type });
    window.__app.lastRecording = { size: blob.size, type };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sketch.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    recorder = null;
    isRecording = false;
    document.body.classList.remove('recording');
    clearInterval(recTimer);
    recBtn.classList.remove('rec-on');
    recBtn.innerHTML = recIcon;
  };
  recorder.start(250);
  isRecording = true;
  document.body.classList.add('recording');
  cursorDot.style.display = 'none';
  recBtn.classList.add('rec-on');
  const t0 = performance.now();
  recBtn.textContent = '0:00';
  recTimer = setInterval(() => {
    const s = Math.floor((performance.now() - t0) / 1000);
    recBtn.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 250);
}
recBtn.addEventListener('click', toggleRecording);

// ---------- keyboard ----------

window.addEventListener('keydown', (e) => {
  if (e.target === textEntry) return; // typing in the text entry
  noteInput();
  if (stage === 'anim') { // locked: only direction arrows and recording
    const dir = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key];
    if (dir) { e.preventDefault(); setAnimDirection(dir); }
    else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) toggleRecording();
    else if (e.key === 'Escape') unlockKeys();
    return;
  }
  if (e.key === 'Tab') {
    e.preventDefault();
    let next = { draw: 'play', play: 'magic', magic: 'draw' }[mode];
    if (next === 'magic' && !sketch.count) next = 'draw';
    setMode(next);
  } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    deselectStroke();
    sketch.redo();
    updateCount();
    refreshMagic();
  } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
    e.preventDefault();
    deselectStroke();
    sketch.redo();
    updateCount();
    refreshMagic();
  } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    deselectStroke();
    sketch.undo();
    updateCount();
    refreshMagic();
  } else if ((e.key === 'Backspace' || e.key === 'Delete') && selectedStroke && mode === 'draw') {
    e.preventDefault();
    const s = selectedStroke;
    deselectStroke();
    sketch.remove(s);
    updateCount();
  } else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    toggleRecording();
  }
});

// ---------- auto-rotate bookkeeping ----------

let lastInput = performance.now();
function noteInput() {
  lastInput = performance.now();
  controls.autoRotate = false;
}

// ---------- resize ----------

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  sizeOverlay();
  renderOverlay();
});

// ---------- frame loop ----------

const clock = new THREE.Clock();
function tick() {
  requestAnimationFrame(tick);
  const dt = Math.min(clock.getDelta(), 0.05);
  const t = clock.elapsedTime;

  if (camTween) { // glide back to the front view when entering draw mode
    camTween.k = Math.min(1, camTween.k + dt / 0.7);
    const ease = 1 - Math.pow(1 - camTween.k, 3);
    camera.position.lerpVectors(camTween.fromPos, CAM_HOME, ease);
    controls.target.lerpVectors(camTween.fromTgt, ORIGIN, ease);
    camera.lookAt(controls.target);
    if (camTween.k >= 1) camTween = null;
  }

  if (mode !== 'draw') {
    if (performance.now() - lastInput > AUTOROTATE_DELAY) controls.autoRotate = true;
    controls.update();
    if (stage !== 'anim') {
      wind.update(dt, camera, mode === 'magic' ? sketch.strokes.concat(magic.clones) : sketch.strokes);
    }
  }
  if (mode === 'magic') magic.update(t, dt);
  if (stage === 'anim') animator.update(dt);

  if (selectedStroke) { // gentle pulse marks the selection
    selectedStroke.mesh.scale.setScalar(1 + 0.035 * Math.sin(t * 6));
  }
  sketch.update(t, dt);
  renderer.render(scene, camera);
  if (isRecording) recFrame();
}
tick();
updateCount();

// automation/debug hooks
window.__app = {
  setMode, commitStroke, commitShape, commitText, bucketFill, toggleRecording, camera, renderer,
  pickStroke, selectStroke, deselectStroke, magic, rollMagic,
  sketchA, sketchB, animator, switchKey, finishKeys, unlockKeys, setAnimDirection, importSvgText,
  setTool: (t) => { currentTool = t; document.body.dataset.tool = t; },
  setFont: (f) => { currentFont = f; },
  get sketch() { return sketch; },
  get stage() { return stage; },
  get activeKey() { return activeKey; },
  get selected() { return selectedStroke; },
  get mode() { return mode; },
  get tool() { return currentTool; },
  get font() { return currentFont; },
  get color() { return currentColor; },
  get brushRadius() { return brushRadius; },
  get isRecording() { return isRecording; },
  lastRecording: null,
};
