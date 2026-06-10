// Magic mode: procedurally replicate the drawn strokes into canvas-filling
// patterns. Clones are real Stroke instances sharing the original's geometry
// and materials (cheap), so they breathe and catch the wind like everything
// else. Patterns are picked at random; re-rolling never repeats the current one.

import * as THREE from 'three';
import { Stroke } from './stroke.js';

const MAX_CLONES = 240;
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const _q = new THREE.Quaternion();

const PATTERNS = ['chain', 'mandala', 'scatter', 'grid'];

export class MagicField {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.name = 'MagicClones';
    scene.add(this.group);
    this.clones = [];
    this.pattern = null;
  }

  clear() {
    for (const c of this.clones) this.group.remove(c.mesh);
    this.clones = []; // geometry + materials are shared with the originals — nothing to dispose
  }

  update(t, dt) {
    for (const c of this.clones) c.update(t, dt);
  }

  // viewHalf = world half-extents of the front view at z=0; patternName null = random (≠ current)
  generate(strokes, viewHalf, patternName = null) {
    this.clear();
    if (!strokes.length) return false;
    let pick = patternName;
    if (!pick || !PATTERNS.includes(pick)) {
      const pool = PATTERNS.filter((n) => n !== this.pattern);
      pick = pool[(Math.random() * pool.length) | 0];
    }
    this.pattern = pick;
    this[pick](strokes, viewHalf);
    return true;
  }

  addClone(src, x, y, z, angle, scale = 1) {
    if (this.clones.length >= MAX_CLONES) return;
    const clone = new Stroke(null, src.color, src.radius, {
      geometry: src.mesh.geometry,
      center: new THREE.Vector3(x, y, z),
      length3D: src.length3D,
    });
    _q.setFromAxisAngle(Z_AXIS, angle);
    clone.home.quat.copy(_q);
    clone.mesh.quaternion.copy(_q);
    if (scale !== 1) clone.mesh.scale.setScalar(scale);
    clone.isClone = true;
    this.clones.push(clone);
    this.group.add(clone.mesh);
  }

  // --- pattern: chain ---------------------------------------------------
  // The procedural continuation: each copy starts where the previous one
  // ended (plus a small gap), rotated so it keeps "drawing" in the direction
  // the stroke was heading. Curved strokes spiral; straight ones march off.
  // Runs both forward from the end and backward from the start.

  chain(strokes, vh) {
    const bound = Math.max(vh.x, vh.y) + 4;
    for (const s of strokes) {
      if (!s.closed && s.points.length >= 2) {
        this.chainFrom(s, bound, +1);
        this.chainFrom(s, bound, -1);
      } else {
        this.orbitRing(s); // dabs, shapes, text, fills get a ring instead
      }
    }
  }

  chainFrom(s, bound, dirSign) {
    const pts = s.points;
    const hp = s.home.pos;
    const n = pts.length;
    let p0, p1, pa, pb;
    if (dirSign > 0) { p0 = pts[0]; p1 = pts[1]; pa = pts[n - 2]; pb = pts[n - 1]; }
    else { p0 = pts[n - 1]; p1 = pts[n - 2]; pa = pts[1]; pb = pts[0]; }
    const S = { x: hp.x + p0.x, y: hp.y + p0.y };
    const E = { x: hp.x + pb.x, y: hp.y + pb.y };
    const dIn = norm2(p1.x - p0.x, p1.y - p0.y);
    const dOut = norm2(pb.x - pa.x, pb.y - pa.y);
    if (!dIn || !dOut) return;
    // turning of the whole stroke = rotation applied per copy
    const dTheta = Math.atan2(dIn.x * dOut.y - dIn.y * dOut.x, dIn.x * dOut.x + dIn.y * dOut.y);
    if (Math.abs(dTheta) > 1.0) {
      // tight curls would chain into a dense overlapping rosette — a clean
      // kaleidoscope ring reads far better
      if (dirSign > 0) this.orbitRing(s);
      return;
    }
    // curving chains stop after ~2 laps so the spiral stays readable
    const kMax = Math.min(50, dTheta ? Math.ceil((Math.PI * 4.4) / Math.abs(dTheta)) : 50);
    const gap = Math.max(0.45, s.radius * 3);
    const relX = E.x - S.x, relY = E.y - S.y;   // source start → end
    const cenX = hp.x - S.x, cenY = hp.y - S.y; // source start → centroid
    let rot = 0;
    let endX = E.x, endY = E.y;
    let dirX = dOut.x, dirY = dOut.y;
    for (let k = 1; k <= kMax; k++) {
      rot += dTheta;
      const ax = endX + dirX * gap;
      const ay = endY + dirY * gap;
      if (Math.hypot(ax, ay) > bound) break;
      const cos = Math.cos(rot), sin = Math.sin(rot);
      const z = THREE.MathUtils.clamp(hp.z + k * 0.02 * dirSign, -1.6, 1.7);
      this.addClone(s, ax + cenX * cos - cenY * sin, ay + cenX * sin + cenY * cos, z, rot);
      endX = ax + relX * cos - relY * sin;
      endY = ay + relX * sin + relY * cos;
      dirX = dOut.x * cos - dOut.y * sin;
      dirY = dOut.x * sin + dOut.y * cos;
    }
  }

  // ring of copies around the canvas center — chain's fallback for strokes
  // with no free ends (and a kaleidoscope in its own right)
  orbitRing(s) {
    const hp = s.home.pos;
    let r = Math.hypot(hp.x, hp.y);
    const baseA = Math.atan2(hp.y, hp.x);
    if (r < 1.2) r = 2.2 + Math.random() * 2.5;
    const n = 7;
    for (let k = 1; k < n; k++) {
      const a = baseA + (k / n) * Math.PI * 2;
      const z = THREE.MathUtils.clamp(hp.z + (Math.random() - 0.5) * 0.8, -1.6, 1.7);
      this.addClone(s, Math.cos(a) * r, Math.sin(a) * r, z, a - baseA);
    }
  }

  // --- pattern: mandala ---------------------------------------------------
  // N-fold rotational symmetry of the whole drawing around the canvas center.

  mandala(strokes) {
    const n = [6, 8, 10, 12][(Math.random() * 4) | 0];
    for (const s of strokes) {
      const hp = s.home.pos;
      for (let k = 1; k < n; k++) {
        const a = (k / n) * Math.PI * 2;
        const cos = Math.cos(a), sin = Math.sin(a);
        this.addClone(s, hp.x * cos - hp.y * sin, hp.x * sin + hp.y * cos, hp.z, a);
      }
    }
  }

  // --- pattern: scatter -----------------------------------------------------
  // Overlapping copies at random positions, depths and sizes — a floating field.

  scatter(strokes, vh) {
    const count = Math.min(MAX_CLONES, 16 + strokes.length * 9);
    for (let i = 0; i < count; i++) {
      const s = strokes[(Math.random() * strokes.length) | 0];
      this.addClone(
        s,
        (Math.random() * 2 - 1) * vh.x * 1.15,
        (Math.random() * 2 - 1) * vh.y * 1.15,
        -3.4 + Math.random() * 5, // a deeper band than drawing — rich parallax
        (Math.random() - 0.5) * 1.6,
        0.55 + Math.random() * 1.35,
      );
    }
  }

  // --- pattern: grid -----------------------------------------------------
  // Wallpaper tiling of the whole drawing, alternate cells flipped 180°.

  grid(strokes, vh) {
    let cell = 2.2;
    for (const s of strokes) {
      if (!s.mesh.geometry.boundingSphere) s.mesh.geometry.computeBoundingSphere();
      cell = Math.max(cell, s.mesh.geometry.boundingSphere.radius * 2.3);
    }
    const nx = Math.ceil((vh.x + 2) / cell);
    const ny = Math.ceil((vh.y + 2) / cell);
    const offsets = [];
    for (let i = -nx; i <= nx; i++) {
      for (let j = -ny; j <= ny; j++) {
        if (i || j) offsets.push([i, j]);
      }
    }
    offsets.sort((a, b) => (Math.abs(a[0]) + Math.abs(a[1])) - (Math.abs(b[0]) + Math.abs(b[1])));
    for (const [i, j] of offsets) {
      for (const s of strokes) {
        const hp = s.home.pos;
        this.addClone(
          s,
          hp.x + i * cell + (Math.random() - 0.5) * 0.3,
          hp.y + j * cell + (Math.random() - 0.5) * 0.3,
          THREE.MathUtils.clamp(hp.z + (Math.random() - 0.5) * 0.7, -1.6, 1.7),
          (i + j) % 2 ? Math.PI : 0,
        );
      }
    }
  }
}

function norm2(x, y) {
  const l = Math.hypot(x, y);
  return l < 1e-9 ? null : { x: x / l, y: y / l };
}
