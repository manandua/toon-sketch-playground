// Cursor wind: raycast the pointer onto the strokes' depth band, track smoothed
// cursor velocity, and push nearby strokes away. Strokes spring back home on
// their own (see Stroke.update).

import * as THREE from 'three';

// Unproject a screen point onto the camera-facing plane z = depth.
export function screenToWorld(x, y, depth, camera, out = new THREE.Vector3()) {
  out.set((x / innerWidth) * 2 - 1, -(y / innerHeight) * 2 + 1, 0.5).unproject(camera);
  out.sub(camera.position).normalize();
  let t = (depth - camera.position.z) / out.z;
  // degenerate when the orbited camera looks along the plane — park the point mid-scene
  if (!Number.isFinite(t) || t < 0.1 || t > 120) t = camera.position.length();
  return out.multiplyScalar(t).add(camera.position);
}

const WIND_RADIUS = 2.5;
const WIND_STRENGTH = 55;
const MIN_SPEED = 0.08; // world units/s — below this the air is still

export class WindField {
  constructor() {
    this.screen = { x: 0, y: 0 };
    this.active = false;
    this.hasPrev = false;
    this.point = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this._prev = new THREE.Vector3();
    this._inst = new THREE.Vector3();
    this._dir = new THREE.Vector3();
  }

  setPointer(x, y, hovering) {
    this.screen.x = x;
    this.screen.y = y;
    if (hovering) this.active = true;
    else this.deactivate();
  }

  deactivate() {
    this.active = false;
    this.hasPrev = false;
    this.vel.set(0, 0, 0);
  }

  update(dt, camera, strokes) {
    if (!this.active || dt <= 0) return;
    this._prev.copy(this.point);
    screenToWorld(this.screen.x, this.screen.y, 0, camera, this.point);
    if (!this.hasPrev) {
      this.hasPrev = true;
      return;
    }
    this._inst.subVectors(this.point, this._prev).divideScalar(dt);
    this.vel.lerp(this._inst, 0.25); // ~5-frame smoothing
    const speed = this.vel.length();
    if (speed < MIN_SPEED) return;

    const speedF = Math.min(speed, 35) / 35; // slow hover = nudge, fast swipe = fling
    for (const s of strokes) {
      const d = s.mesh.position.distanceTo(this.point);
      if (d > WIND_RADIUS) continue;
      const falloff = Math.min(1.5, 1 / (0.35 + d * d));      // clamped inverse-square
      const massF = 1 / (0.5 + s.length3D * 0.45);            // dabs fly, heavy strokes barely budge
      const strength = WIND_STRENGTH * speedF * falloff * massF * dt;

      this._dir.subVectors(s.mesh.position, this.point);
      if (this._dir.lengthSq() < 1e-6) {
        this._dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      }
      this._dir.normalize().addScaledVector(this.vel, 0.012).normalize(); // radial push + a little drag
      s.applyImpulse(this._dir, strength, strength * 0.35);
    }
  }
}
