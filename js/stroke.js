// Stroke = one drawn mark: chunky toon tube (or dab sphere) + home transform +
// idle wiggle params + simple spring physics. Sketch = the registry that owns them.
// Nothing here assumes strokes are only tubes — buildGeometry is the single swap point
// for Phase 2 primitives.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

// ---------- shared toon materials (one per color) ----------

let gradientMap = null;
function getGradientMap() {
  if (gradientMap) return gradientMap;
  const c = document.createElement('canvas');
  c.width = 3;
  c.height = 1;
  const ctx = c.getContext('2d');
  ['#8c8c8c', '#cccccc', '#ffffff'].forEach((shade, i) => {
    ctx.fillStyle = shade;
    ctx.fillRect(i, 0, 1, 1);
  });
  gradientMap = new THREE.CanvasTexture(c);
  gradientMap.minFilter = THREE.NearestFilter;
  gradientMap.magFilter = THREE.NearestFilter;
  gradientMap.generateMipmaps = false;
  return gradientMap;
}

const toonMaterials = new Map();
export function getToonMaterial(hex) {
  let m = toonMaterials.get(hex);
  if (!m) {
    m = new THREE.MeshToonMaterial({ color: hex, gradientMap: getGradientMap() });
    toonMaterials.set(hex, m);
  }
  return m;
}

// ---------- geometry ----------

const RADIAL_SEGMENTS = 10;
const MAX_TUBULAR = 200;
const TAPER_START = 0.9;       // last 10% of the tube tapers — lifted-pastel feel
const TAPER_END_SCALE = 0.65;
const DAB_SCALE = 1.6;         // a click becomes a dot a bit fatter than the line

function buildGeometry(localPts, radius, closed = false) {
  if (localPts.length < 2) return new THREE.SphereGeometry(radius * DAB_SCALE, 16, 12);
  const curve = new THREE.CatmullRomCurve3(localPts, closed, 'centripetal');
  const length = curve.getLength();
  if (length < radius * 1.2) return new THREE.SphereGeometry(radius * DAB_SCALE, 16, 12);

  const tubular = Math.max(12, Math.min(MAX_TUBULAR, Math.round(length * 14)));
  const tube = new THREE.TubeGeometry(curve, tubular, radius, RADIAL_SEGMENTS, closed);
  if (closed) return tube; // seamless loop — no caps, no taper

  // Taper the trailing rings toward the spine. TubeGeometry lays vertices out as
  // (tubular+1) rings of (RADIAL_SEGMENTS+1) verts, ring i centered at getPointAt(i/tubular).
  const pos = tube.attributes.position;
  const ring = RADIAL_SEGMENTS + 1;
  const center = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= tubular; i++) {
    const u = i / tubular;
    if (u < TAPER_START) continue;
    const k = (u - TAPER_START) / (1 - TAPER_START);
    const s = 1 - (1 - TAPER_END_SCALE) * k;
    curve.getPointAt(u, center);
    for (let j = 0; j < ring; j++) {
      const idx = i * ring + j;
      v.fromBufferAttribute(pos, idx).sub(center).multiplyScalar(s).add(center);
      pos.setXYZ(idx, v.x, v.y, v.z);
    }
  }

  const first = localPts[0];
  const last = localPts[localPts.length - 1];
  const head = new THREE.SphereGeometry(radius, 14, 10).translate(first.x, first.y, first.z);
  const tail = new THREE.SphereGeometry(radius * TAPER_END_SCALE, 14, 10).translate(last.x, last.y, last.z);
  const merged = mergeGeometries([tube, head, tail]);
  tube.dispose();
  head.dispose();
  tail.dispose();
  return merged;
}

// Filled shapes and text: extrude THREE.Shape(s) into a chunky slab. Thickness
// and the rounded bevel scale with the brush, so fills read as the same medium
// as the tubes. Slab is centered on the draw plane (z = 0 locally).
export function extrudeShapes(shapes, radius, opts = {}) {
  const depth = radius * 1.2;
  const geo = new THREE.ExtrudeGeometry(shapes, {
    depth,
    bevelEnabled: true,
    bevelThickness: opts.bevelThickness ?? radius * 0.7,
    // bevelSize grows the silhouette — fine for paint fills (tucks under the
    // outline), wrong for text (bloats letterforms; pair with a negative
    // bevelOffset there to keep the silhouette true to the glyph).
    bevelSize: opts.bevelSize ?? radius * 0.6,
    bevelOffset: opts.bevelOffset ?? 0,
    bevelSegments: opts.bevelSegments ?? 3,
    curveSegments: 32, // smooth arcs/ellipses; point-list shapes (text) are unaffected
  });
  geo.translate(0, 0, -depth / 2);
  return geo;
}

// ---------- physics / idle tuning ----------

const SPRING = 26;        // pull back to home — settles in ~1.5–2.5s
const DAMPING = 0.92;     // per-frame at 60fps (framerate-corrected below)
const ANG_SPRING = 20;
const ANG_DAMPING = 0.9;
const MAX_OFFSET = 6;     // nothing flies off to infinity
const MAX_SPIN = 1.4;     // rad — accumulated rotation clamp

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _qs = new THREE.Quaternion();
const _e = new THREE.Euler();

export class Stroke {
  constructor(points3, colorHex, radius, opts = {}) {
    this.color = colorHex;
    this.radius = radius;
    this.closed = !!opts.closed; // outline shapes (rect/oval) are seamless closed loops

    // For pre-built geometry (text, bucket fills): solid outline loops in local
    // coords, used to rasterize this stroke as ink for future bucket fills.
    this.footprint = opts.footprint || null;

    let geometry, center;
    if (opts.geometry) {
      // pre-built geometry (filled shapes, text) — already centered in local space
      geometry = opts.geometry;
      center = opts.center.clone();
      this.length3D = opts.length3D ?? 4;
      this.points = [];
    } else {
      // De-dup near-identical consecutive points (degenerate Frenet frames otherwise).
      const pts = [];
      for (const p of points3) {
        if (!pts.length || pts[pts.length - 1].distanceToSquared(p) > 1e-8) pts.push(p.clone());
      }
      center = new THREE.Vector3();
      pts.forEach((p) => center.add(p));
      center.divideScalar(pts.length);
      const local = pts.map((p) => p.sub(center)); // geometry lives in local space, mesh sits at centroid

      let len = 0;
      for (let i = 1; i < local.length; i++) len += local[i].distanceTo(local[i - 1]);
      if (this.closed && local.length > 2) len += local[local.length - 1].distanceTo(local[0]);
      this.length3D = len;

      this.points = local;
      geometry = buildGeometry(local, radius, this.closed);
    }

    this.mesh = new THREE.Mesh(geometry, getToonMaterial(colorHex));
    this.mesh.position.copy(center);

    this.home = { pos: center.clone(), quat: new THREE.Quaternion() };
    this.physics = {
      offset: new THREE.Vector3(),
      vel: new THREE.Vector3(),
      rot: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    };
    this.idle = {
      bobDir: new THREE.Vector3((Math.random() - 0.5) * 0.6, 1, (Math.random() - 0.5) * 0.6).normalize(),
      bobAmp: 0.05 + Math.random() * 0.1,
      bobFreq: (2 * Math.PI) / (3 + Math.random() * 4),
      bobPhase: Math.random() * Math.PI * 2,
      swayAxis: new THREE.Vector3().randomDirection(),
      swayAmp: THREE.MathUtils.degToRad(2 + Math.random() * 3),
      swayFreq: (2 * Math.PI) / (4 + Math.random() * 4),
      swayPhase: Math.random() * Math.PI * 2,
    };
  }

  applyImpulse(dir, strength, spin) {
    this.physics.vel.addScaledVector(dir, strength);
    this.physics.angVel.x += (Math.random() - 0.5) * spin * 2;
    this.physics.angVel.y += (Math.random() - 0.5) * spin * 2;
    this.physics.angVel.z += (Math.random() - 0.5) * spin * 2;
  }

  update(t, dt) {
    const ph = this.physics;
    const id = this.idle;

    // spring home + damping (damping exponent corrected for actual dt)
    ph.vel.addScaledVector(ph.offset, -SPRING * dt);
    ph.vel.multiplyScalar(Math.pow(DAMPING, dt * 60));
    ph.offset.addScaledVector(ph.vel, dt);
    if (ph.offset.lengthSq() > MAX_OFFSET * MAX_OFFSET) ph.offset.setLength(MAX_OFFSET);

    ph.angVel.addScaledVector(ph.rot, -ANG_SPRING * dt);
    ph.angVel.multiplyScalar(Math.pow(ANG_DAMPING, dt * 60));
    ph.rot.addScaledVector(ph.angVel, dt);
    if (ph.rot.lengthSq() > MAX_SPIN * MAX_SPIN) ph.rot.setLength(MAX_SPIN);

    // compose: home + idle bob + physics offset (all offsets from home)
    const bob = Math.sin(t * id.bobFreq + id.bobPhase) * id.bobAmp;
    this.mesh.position.copy(this.home.pos).addScaledVector(id.bobDir, bob).add(ph.offset);

    const sway = Math.sin(t * id.swayFreq + id.swayPhase) * id.swayAmp;
    _qs.setFromAxisAngle(id.swayAxis, sway);
    _q.setFromEuler(_e.set(ph.rot.x, ph.rot.y, ph.rot.z, 'XYZ'));
    this.mesh.quaternion.copy(this.home.quat).multiply(_q).multiply(_qs);
  }

  dispose() {
    this.mesh.geometry.dispose(); // materials are shared per color — keep them
  }
}

export class Sketch {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'ToonSketch';
    scene.add(this.group);
    this.strokes = [];
    this.redoStack = [];
  }

  get count() {
    return this.strokes.length;
  }

  add(stroke) {
    this.flushRedo(); // drawing something new forks history — drop the redo branch
    this.strokes.push(stroke);
    this.group.add(stroke.mesh);
    return stroke;
  }

  undo() {
    const s = this.strokes.pop();
    if (!s) return false;
    this.group.remove(s.mesh);
    this.redoStack.push(s); // geometry stays alive until the redo branch is dropped
    return true;
  }

  redo() {
    const s = this.redoStack.pop();
    if (!s) return false;
    this.strokes.push(s);
    this.group.add(s.mesh);
    return true;
  }

  // Remove a specific stroke (selection delete) — redoable like undo.
  remove(stroke) {
    const i = this.strokes.indexOf(stroke);
    if (i === -1) return false;
    this.strokes.splice(i, 1);
    this.group.remove(stroke.mesh);
    this.redoStack.push(stroke);
    return true;
  }

  flushRedo() {
    for (const s of this.redoStack) s.dispose();
    this.redoStack = [];
  }

  // Everything lands on the redo stack, so an accidental clear is redoable.
  clear() {
    while (this.undo());
  }

  update(t, dt) {
    for (const s of this.strokes) s.update(t, dt);
  }

  // Exports strokes at their home transforms (not mid-scatter). Toon shading
  // becomes MeshStandardMaterial in the GLB; colors are preserved. `extra`
  // takes magic clones (or any Stroke-likes) to include in the file.
  async exportGLB(extra = []) {
    const group = new THREE.Group();
    group.name = 'ToonSketch';
    const mats = new Map();
    for (const s of [...this.strokes, ...extra]) {
      let m = mats.get(s.color);
      if (!m) {
        m = new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.9, metalness: 0 });
        mats.set(s.color, m);
      }
      const mesh = new THREE.Mesh(s.mesh.geometry, m);
      mesh.position.copy(s.home.pos);
      mesh.quaternion.copy(s.home.quat);
      mesh.scale.copy(s.mesh.scale);
      group.add(mesh);
    }
    const exporter = new GLTFExporter();
    return exporter.parseAsync(group, { binary: true });
  }
}
