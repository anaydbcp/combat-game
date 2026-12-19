// Orbiting third-person camera with an over-the-shoulder aim mode.
import * as THREE from 'three';

const angleDelta = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

export class ThirdPersonCamera {
  constructor(camera) {
    this.camera = camera;
    this.yaw = Math.PI;      // start looking toward -Z (toward the archery range)
    this.pitch = -0.15;
    this.sensitivity = 0.0022;
    this.dist = 4.2;
    this.shoulder = 0.45;
    this.height = 1.55;
    this.fov = 60;
    this.pivot = new THREE.Vector3();
    this.smoothedPivot = new THREE.Vector3();
    this.initialized = false;
    this.lockAt = null;      // a point (an enemy's chest) the camera keeps framed while locked on (Q)
    this.lockOffYaw = 0;     // while aiming locked on, the mouse nudges the aim off the target
    this.lockOffPitch = 0;
  }

  // Unit vector the camera looks along.
  forward(out = new THREE.Vector3()) {
    const cp = Math.cos(this.pitch);
    return out.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
  }
  // Horizontal basis for movement input.
  flatForward(out = new THREE.Vector3()) { return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw)); }
  flatRight(out = new THREE.Vector3()) { return out.set(-Math.cos(this.yaw), 0, Math.sin(this.yaw)); }

  update(dt, input, target, aiming, heightAt) {
    if (this.lockAt && this.initialized) {
      // locked on: the camera turns to keep the target framed (the mouse only fine-tunes a bow / throw aim)
      if (aiming) {
        this.lockOffYaw = THREE.MathUtils.clamp(this.lockOffYaw - input.mouseDX * this.sensitivity * 0.6, -0.35, 0.35);
        this.lockOffPitch = THREE.MathUtils.clamp(this.lockOffPitch - input.mouseDY * this.sensitivity * 0.6, -0.3, 0.4);
      } else {
        const d = Math.exp(-dt * 6);
        this.lockOffYaw *= d; this.lockOffPitch *= d;
      }
      const eye = this.smoothedPivot.clone().addScaledVector(this.flatRight(), this.shoulder);
      const to = this.lockAt.clone().sub(eye);
      const h = Math.hypot(to.x, to.z);
      const k = 1 - Math.exp(-dt * 9);
      if (h > 0.8) this.yaw += angleDelta(this.yaw, Math.atan2(to.x, to.z) + this.lockOffYaw) * k;
      const wantPitch = THREE.MathUtils.clamp(Math.atan2(to.y, Math.max(h, 1.5)) - 0.06, -0.75, 0.35) + this.lockOffPitch;
      this.pitch += (wantPitch - this.pitch) * k;
    } else {
      this.lockOffYaw = this.lockOffPitch = 0;
      this.yaw -= input.mouseDX * this.sensitivity * (aiming ? 0.6 : 1);
      this.pitch -= input.mouseDY * this.sensitivity * (aiming ? 0.6 : 1);
    }
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.1, 0.75);

    const k = 1 - Math.exp(-dt * 10);
    this.dist += ((aiming ? 1.9 : 4.2) - this.dist) * k;
    this.shoulder += ((aiming ? 0.7 : 0.45) - this.shoulder) * k;
    this.height += ((aiming ? 1.62 : 1.55) - this.height) * k;
    this.fov += ((aiming ? 50 : 60) - this.fov) * k;
    if (Math.abs(this.camera.fov - this.fov) > 0.01) { this.camera.fov = this.fov; this.camera.updateProjectionMatrix(); }

    this.pivot.copy(target).y += this.height;
    if (!this.initialized) { this.smoothedPivot.copy(this.pivot); this.initialized = true; }
    // Slight lag gives weight to the camera without losing control.
    this.smoothedPivot.lerp(this.pivot, 1 - Math.exp(-dt * 18));

    const fwd = this.forward();
    const right = this.flatRight();
    const p = this.smoothedPivot.clone().addScaledVector(right, this.shoulder);
    const camPos = p.clone().addScaledVector(fwd, -this.dist);
    // Keep above the terrain.
    const ground = heightAt(camPos.x, camPos.z) + 0.35;
    if (camPos.y < ground) camPos.y = ground;
    this.camera.position.copy(camPos);
    this.camera.lookAt(p.addScaledVector(fwd, 10));
  }
}
