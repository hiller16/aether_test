(function () {
  'use strict';
  // 3D orbit camera (plan section 10): right drag orbits, middle drag pans, wheel zooms.
  // The smoothed values only ever affect rendering, never the simulation state.
  const AF = globalThis.AF, M = AF.MESH;
  const DEG = Math.PI / 180;
  const FOV = 48 * DEG, NEAR = 0.5, FAR = 400;

  function create() {
    const cam = {
      yaw: 128, pitch: 34, dist: 34, tx: 16, ty: 16, tz: 3,
      sYaw: 128, sPitch: 34, sDist: 34, sTx: 16, sTy: 16,
      frozen: false,
      eye: new Float32Array(3),
      right: new Float32Array(3), up: new Float32Array(3),
      fwd: new Float32Array(3),
      view: new Float32Array(16), proj: new Float32Array(16),
      viewProj: new Float32Array(16), invViewProj: new Float32Array(16),
      sunDir: new Float32Array(3),
      sunView: new Float32Array(16), sunProj: new Float32Array(16),
      sunViewProj: new Float32Array(16), tmp: new Float32Array(16),
      sunYaw: 132, sunPitch: 34, sunSpan: 26
    };
    return cam;
  }

  function orbit(cam, dx, dy) {
    if (cam.frozen) return;
    cam.yaw -= dx * 0.30;
    cam.pitch = Math.max(12, Math.min(85, cam.pitch - dy * 0.30));
  }

  function pan(cam, dx, dy) {
    if (cam.frozen) return;
    const k = cam.dist * 0.0016;
    // pan in the view plane: right and the horizontal forward direction
    const ry = Math.cos(-cam.yaw * DEG), rx = Math.sin(-cam.yaw * DEG);
    cam.tx -= (dx * ry - dy * rx) * k;
    cam.ty -= (dx * rx + dy * ry) * k;
  }

  function zoom(cam, steps) {
    if (cam.frozen) return;
    cam.dist = Math.max(8, Math.min(90, cam.dist * Math.pow(1.12, steps)));
  }

  function freeze(cam, yaw, pitch, dist, tx, ty) {
    cam.yaw = yaw; cam.pitch = pitch; cam.dist = dist;
    cam.tx = tx; cam.ty = ty;
    cam.sYaw = yaw; cam.sPitch = pitch; cam.sDist = dist; cam.sTx = tx; cam.sTy = ty;
    cam.frozen = true;
    update(cam, 1);
  }

  // dt in seconds; tau = 90 ms exponential smoothing, skipped entirely when frozen
  function update(cam, dt) {
    if (!cam.frozen) {
      const a = 1 - Math.exp(-dt / 0.09);
      cam.sYaw += (cam.yaw - cam.sYaw) * a;
      cam.sPitch += (cam.pitch - cam.sPitch) * a;
      cam.sDist += (cam.dist - cam.sDist) * a;
      cam.sTx += (cam.tx - cam.sTx) * a;
      cam.sTy += (cam.ty - cam.sTy) * a;
    }
    const yaw = cam.sYaw * DEG, pitch = cam.sPitch * DEG, d = cam.sDist;
    const cp = Math.cos(pitch);
    cam.fwd[0] = -cp * Math.cos(yaw); cam.fwd[1] = -cp * Math.sin(yaw); cam.fwd[2] = -Math.sin(pitch);
    cam.eye[0] = cam.sTx - cam.fwd[0] * d;
    cam.eye[1] = cam.sTy - cam.fwd[1] * d;
    cam.eye[2] = cam.tz - cam.fwd[2] * d;
    // right = fwd x worldUp, up = right x fwd
    cam.right[0] = cam.fwd[1]; cam.right[1] = -cam.fwd[0]; cam.right[2] = 0;
    let len = Math.hypot(cam.right[0], cam.right[1]) || 1;
    cam.right[0] /= len; cam.right[1] /= len;
    cam.up[0] = cam.right[1] * cam.fwd[2] - 0 * cam.fwd[1];
    cam.up[1] = 0 * cam.fwd[0] - cam.right[0] * cam.fwd[2];
    cam.up[2] = cam.right[0] * cam.fwd[1] - cam.right[1] * cam.fwd[0];
    len = Math.hypot(cam.up[0], cam.up[1], cam.up[2]) || 1;
    cam.up[0] /= len; cam.up[1] /= len; cam.up[2] /= len;

    M.lookAt(cam.eye[0], cam.eye[1], cam.eye[2], cam.sTx, cam.sTy, cam.tz, 0, 0, 1, cam.view);
    M.perspective(FOV, 1920 / 1200, NEAR, FAR, cam.proj);
    M.mul(cam.proj, cam.view, cam.viewProj);
    M.invert(cam.viewProj, cam.invViewProj);

    // sun: fixed direction, orthographic box centred on the island, texel snapped
    const sy = cam.sunYaw * DEG, sp = cam.sunPitch * DEG;
    cam.sunDir[0] = Math.cos(sp) * Math.cos(sy);
    cam.sunDir[1] = Math.cos(sp) * Math.sin(sy);
    cam.sunDir[2] = Math.sin(sp);
    const cx = 16, cy = 16, cz = 3, R = cam.sunSpan;   // texel snapped below so shadows do not crawl
    M.ortho(-R, R, -R, R, 1, 140, cam.sunProj);
    M.lookAt(cx + cam.sunDir[0] * 70, cy + cam.sunDir[1] * 70, cz + cam.sunDir[2] * 70,
      cx, cy, cz, 0, 0, 1, cam.sunView);
    M.mul(cam.sunProj, cam.sunView, cam.sunViewProj);
    const texel = (2 * R) / 2048;
    for (let i = 0; i < 3; i++) cam.sunViewProj[i + 12] = Math.round(cam.sunViewProj[i + 12] / texel) * texel;
    return cam;
  }

  const CAMERA = {
    create: create, update: update, orbit: orbit, pan: pan, zoom: zoom, freeze: freeze,
    FOV: FOV, NEAR: NEAR, FAR: FAR
  };
  AF.CAMERA = CAMERA;
  if (typeof module !== 'undefined' && module.exports) module.exports = CAMERA;
})();
