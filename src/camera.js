// Orbiting third-person camera with an over-the-shoulder aim mode.
import * as THREE from 'three';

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
    this.yaw -= input.mouseDX * this.sensitivity * (aiming ? 0.6 : 1);
    this.pitch -= input.mouseDY * this.sensitivity * (aiming ? 0.6 : 1);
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
