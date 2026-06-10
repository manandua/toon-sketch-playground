// Keyframe animation: morph between two drawn keys. Tube strokes morph their
// actual spines (resampled to a shared point count, endpoints aligned); text
// and bucket fills crossfade by scale; unmatched strokes shrink away and back.
// The whole loop sways along the chosen arrow direction, peaking mid-morph and
// settling exactly on each key.

import * as THREE from 'three';
import { getToonMaterial } from './stroke.js';

const RADIAL = 10;
const SWAY_AMP = 1.6;
const HOLD_SEC = 1.6; // rest on each key for a beat or two
const MOVE_SEC = 1.4; // then ease across
// hemisphere cap rings, tip-most first: sin = offset along tangent, cos = ring radius
const CAP_PROFILE = [
  { sin: 0.985, cos: 0.174 },
  { sin: 0.819, cos: 0.574 },
  { sin: 0.469, cos: 0.883 },
];
const CAP_RINGS = CAP_PROFILE.length;

// quintic ease — zero velocity AND acceleration at both keys, feels silky
function smootherstep(t) {
  return t * t * t * (t * (6 * t - 15) + 10);
}

// arc-length resample a 3D polyline to exactly K points
function resample3(pts, K) {
  if (pts.length === 1) {
    const out = [];
    for (let i = 0; i < K; i++) {
      const p = pts[0].clone();
      p.x += (i / (K - 1) - 0.5) * 0.06; // tiny spread keeps tube frames stable
      out.push(p);
    }
    return out;
  }
  const lens = [0];
  for (let i = 1; i < pts.length; i++) lens.push(lens[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const total = lens[lens.length - 1] || 1e-6;
  const out = [];
  let seg = 0;
  for (let i = 0; i < K; i++) {
    const d = (i / (K - 1)) * total;
    while (seg < pts.length - 2 && lens[seg + 1] < d) seg++;
    const span = lens[seg + 1] - lens[seg] || 1e-9;
    out.push(pts[seg].clone().lerp(pts[seg + 1], (d - lens[seg]) / span));
  }
  return out;
}

function spinePoints(s) {
  const pts = s.points.map((p) => p.clone().add(s.home.pos));
  if (s.closed && pts.length > 2) pts.push(pts[0].clone());
  return pts;
}

// Write a parallel-transport tube (with rounded-ish cap rings) into a
// preallocated geometry. Layout: 2 cap rings + K body rings + 2 cap rings,
// RADIAL verts each, indices prebuilt once.
const _t = new THREE.Vector3();
const _n = new THREE.Vector3();
const _bn = new THREE.Vector3();
const _c = new THREE.Vector3();

function writeTube(geo, pts, radius) {
  const K = pts.length;
  const pos = geo.attributes.position.array;
  const nor = geo.attributes.normal.array;
  const tans = [];
  for (let i = 0; i < K; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(K - 1, i + 1)];
    const t = new THREE.Vector3().subVectors(b, a);
    if (t.lengthSq() < 1e-12) t.copy(i ? tans[i - 1] : _t.set(1, 0, 0));
    tans.push(t.normalize());
  }
  _n.set(0, 0, 1).cross(tans[0]);
  if (_n.lengthSq() < 1e-6) _n.set(0, 1, 0).cross(tans[0]);
  _n.normalize();

  let vi = 0;
  // capSin tilts the vertex normals toward the tangent so hemisphere caps
  // shade as one continuous rounded surface — no hard edge where they meet
  const ring = (center, tangent, r, capSin = 0, capSign = 1) => {
    const capCos = Math.sqrt(1 - capSin * capSin);
    _bn.crossVectors(tangent, _n).normalize();
    for (let j = 0; j < RADIAL; j++) {
      const a = (j / RADIAL) * Math.PI * 2;
      const cx = Math.cos(a), sx = Math.sin(a);
      const rx = _n.x * cx + _bn.x * sx;
      const ry = _n.y * cx + _bn.y * sx;
      const rz = _n.z * cx + _bn.z * sx;
      pos[vi] = center.x + rx * r; nor[vi] = rx * capCos + tangent.x * capSign * capSin; vi++;
      pos[vi] = center.y + ry * r; nor[vi] = ry * capCos + tangent.y * capSign * capSin; vi++;
      pos[vi] = center.z + rz * r; nor[vi] = rz * capCos + tangent.z * capSign * capSin; vi++;
    }
  };

  // start cap: hemisphere, tip-most ring first
  for (const p of CAP_PROFILE) {
    ring(_c.copy(pts[0]).addScaledVector(tans[0], -radius * p.sin), tans[0], radius * p.cos, p.sin, -1);
  }
  // body, parallel-transporting the frame normal
  for (let i = 0; i < K; i++) {
    if (i) {
      _n.addScaledVector(tans[i], -_n.dot(tans[i])).normalize();
    }
    ring(pts[i], tans[i], radius);
  }
  // end cap: hemisphere, body-most ring first
  const tl = tans[K - 1];
  for (let i = CAP_RINGS - 1; i >= 0; i--) {
    const p = CAP_PROFILE[i];
    ring(_c.copy(pts[K - 1]).addScaledVector(tl, radius * p.sin), tl, radius * p.cos, p.sin, 1);
  }

  geo.attributes.position.needsUpdate = true;
  geo.attributes.normal.needsUpdate = true;
}

class SpineMorph {
  constructor(a, b) {
    const K = THREE.MathUtils.clamp(Math.round(Math.max(a.length3D, b.length3D) * 9), 10, 56);
    this.K = K;
    this.A = resample3(spinePoints(a), K);
    this.B = resample3(spinePoints(b), K);
    // flip B when reversed travel is shorter — strokes morph along, not across
    const straight = this.A[0].distanceTo(this.B[0]) + this.A[K - 1].distanceTo(this.B[K - 1]);
    const flipped = this.A[0].distanceTo(this.B[K - 1]) + this.A[K - 1].distanceTo(this.B[0]);
    if (flipped < straight) this.B.reverse();
    this.rA = a.radius * (a.points.length < 2 ? 1.5 : 1);
    this.rB = b.radius * (b.points.length < 2 ? 1.5 : 1);
    this.cA = new THREE.Color(a.color);
    this.cB = new THREE.Color(b.color);
    this._pts = this.A.map((p) => p.clone());

    const rings = K + CAP_RINGS * 2;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(rings * RADIAL * 3), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(rings * RADIAL * 3), 3));
    const idx = [];
    for (let i = 0; i < rings - 1; i++) {
      for (let j = 0; j < RADIAL; j++) {
        const a0 = i * RADIAL + j;
        const a1 = i * RADIAL + ((j + 1) % RADIAL);
        const b0 = (i + 1) * RADIAL + j;
        const b1 = (i + 1) * RADIAL + ((j + 1) % RADIAL);
        idx.push(a0, b0, a1, a1, b0, b1);
      }
    }
    geo.setIndex(idx);
    this.geometry = geo;
    this.material = getToonMaterial(a.color).clone();
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false; // verts are rewritten every frame
  }

  get meshes() { return [this.mesh]; }

  update(e, swayX, swayY) {
    const K = this.K;
    for (let i = 0; i < K; i++) this._pts[i].lerpVectors(this.A[i], this.B[i], e);
    // pointwise lerp between two shapes can kink mid-morph — a couple of
    // gentle passes keeps every in-between path rounded
    for (let pass = 0; pass < 2; pass++) {
      let px = this._pts[0].x, py = this._pts[0].y, pz = this._pts[0].z;
      for (let i = 1; i < K - 1; i++) {
        const c = this._pts[i], n = this._pts[i + 1];
        const ox = c.x, oy = c.y, oz = c.z;
        c.x = (px + 2 * ox + n.x) / 4;
        c.y = (py + 2 * oy + n.y) / 4;
        c.z = (pz + 2 * oz + n.z) / 4;
        px = ox; py = oy; pz = oz;
      }
    }
    writeTube(this.geometry, this._pts, this.rA + (this.rB - this.rA) * e);
    this.material.color.lerpColors(this.cA, this.cB, e);
    this.mesh.position.set(swayX, swayY, 0);
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

// Text / fills / null-partners: position-lerped scale crossfade.
class SwapMorph {
  constructor(a, b) {
    if (a) {
      this.meshA = new THREE.Mesh(a.mesh.geometry, getToonMaterial(a.color));
      this.meshA.quaternion.copy(a.home.quat);
    }
    if (b) {
      this.meshB = new THREE.Mesh(b.mesh.geometry, getToonMaterial(b.color));
      this.meshB.quaternion.copy(b.home.quat);
    }
    this.posA = (a || b).home.pos.clone();
    this.posB = (b || a).home.pos.clone();
    this._p = new THREE.Vector3();
  }

  get meshes() { return [this.meshA, this.meshB].filter(Boolean); }

  update(e, swayX, swayY) {
    this._p.lerpVectors(this.posA, this.posB, e);
    if (this.meshA) {
      const s = Math.max(1 - e, 1e-4);
      this.meshA.scale.setScalar(s);
      this.meshA.visible = s > 0.02;
      this.meshA.position.set(this._p.x + swayX, this._p.y + swayY, this._p.z);
    }
    if (this.meshB) {
      const s = Math.max(e, 1e-4);
      this.meshB.scale.setScalar(s);
      this.meshB.visible = s > 0.02;
      this.meshB.position.set(this._p.x + swayX, this._p.y + swayY, this._p.z);
    }
  }

  dispose() {} // geometry and materials are shared with the source strokes
}

export class KeyAnimator {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'KeyAnim';
    scene.add(this.group);
    this.morphs = [];
    this.t = 0;
    this.period = (HOLD_SEC + MOVE_SEC) * 2; // hold 1 → glide → hold 2 → glide back
    this.dirX = 1;
    this.dirY = 0;
    this.dirName = 'right';
    this.active = false;
  }

  setDirection(name) {
    const d = { left: [-1, 0], right: [1, 0], up: [0, 1], down: [0, -1] }[name];
    if (!d) return;
    this.dirX = d[0];
    this.dirY = d[1];
    this.dirName = name;
  }

  // pair strokes by color first (key 2 is drawn with key 1's colors), then by
  // draw order; leftovers morph to/from nothing
  build(aStrokes, bStrokes) {
    this.clear();
    const byColor = new Map();
    for (const b of bStrokes) {
      if (!byColor.has(b.color)) byColor.set(b.color, []);
      byColor.get(b.color).push(b);
    }
    const pairs = [];
    const leftoverA = [];
    for (const a of aStrokes) {
      const q = byColor.get(a.color);
      if (q && q.length) pairs.push([a, q.shift()]);
      else leftoverA.push(a);
    }
    const leftoverB = [];
    for (const q of byColor.values()) leftoverB.push(...q);
    while (leftoverA.length && leftoverB.length) pairs.push([leftoverA.shift(), leftoverB.shift()]);
    for (const a of leftoverA) pairs.push([a, null]);
    for (const b of leftoverB) pairs.push([null, b]);

    const spineOK = (s) => s && s.points.length >= 1;
    for (const [a, b] of pairs) {
      const m = a && b && spineOK(a) && spineOK(b) ? new SpineMorph(a, b) : new SwapMorph(a, b);
      this.morphs.push(m);
      for (const mesh of m.meshes) this.group.add(mesh);
    }
    this.t = 0;
    this.active = true;
    this.update(0);
  }

  clear() {
    for (const m of this.morphs) {
      for (const mesh of m.meshes) this.group.remove(mesh);
      m.dispose();
    }
    this.morphs = [];
    this.active = false;
  }

  update(dt) {
    this.t += dt;
    const tt = this.t % this.period;
    this.morphs.forEach((m, i) => {
      const lag = Math.min(0.45, i * 0.07); // strokes ripple into place (seconds)
      const u = (tt - lag + this.period) % this.period;
      let e, sway;
      if (u < HOLD_SEC) { // resting on frame 1
        e = 0; sway = 0;
      } else if (u < HOLD_SEC + MOVE_SEC) { // easing 1 → 2
        const p = (u - HOLD_SEC) / MOVE_SEC;
        e = smootherstep(p);
        sway = Math.sin(p * Math.PI);
      } else if (u < HOLD_SEC * 2 + MOVE_SEC) { // resting on frame 2
        e = 1; sway = 0;
      } else { // easing 2 → 1, swaying back the other way
        const p = (u - HOLD_SEC * 2 - MOVE_SEC) / MOVE_SEC;
        e = 1 - smootherstep(p);
        sway = -Math.sin(p * Math.PI);
      }
      m.update(e, this.dirX * sway * SWAY_AMP, this.dirY * sway * SWAY_AMP);
    });
  }
}
