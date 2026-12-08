(function () {
  'use strict';
  // 3D DDA (Amanatides & Woo) over the 32 x 32 x 8 build volume (plan section 9).
  // A hit reports the solid voxel and the empty voxel in front of it, which is where a new
  // building goes - so ground, cliff side, roof top and an elevated belt all come out of the
  // same loop. Results land in a module level Int32Array: nothing is allocated per pick.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS;
  const GX = L.GRID_X, GY = L.GRID_Y, GZ = L.GRID_Z;

  // x, y, z of the hit voxel, the placement cell, face axis, face sign, valid, hit kind
  const pickOut = new Int32Array(9);

  // Screen -> world ray. ndcX/ndcY in [-1,1] (y up), written into ray (6 floats).
  function makeRay(cam, ndcX, ndcY, ray) {
    const m = cam.invViewProj;
    // near point
    let x = ndcX, y = ndcY, z = 0.0, w = 1;
    let px = m[0] * x + m[4] * y + m[8] * z + m[12] * w;
    let py = m[1] * x + m[5] * y + m[9] * z + m[13] * w;
    let pz = m[2] * x + m[6] * y + m[10] * z + m[14] * w;
    let pw = m[3] * x + m[7] * y + m[11] * z + m[15] * w;
    const nx = px / pw, ny = py / pw, nz = pz / pw;
    let dx = nx - cam.eye[0], dy = ny - cam.eye[1], dz = nz - cam.eye[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    ray[0] = cam.eye[0]; ray[1] = cam.eye[1]; ray[2] = cam.eye[2];
    ray[3] = dx / len; ray[4] = dy / len; ray[5] = dz / len;
    return ray;
  }

  // A voxel is solid for picking when it is rock (z < terrainH) or holds a building.
  function solid(s, x, y, z) {
    if (x < 0 || y < 0 || z < 0 || x >= GX || y >= GY || z >= GZ) return 0;
    const col = y * GX + x;
    if (z < s.terrainH[col]) return 1;
    // cell index is x + GX*y + GX*GY*z, and col already contains x
    return (s.cellKind[col + L.GRID_X * GY * z] & 15) !== 0 ? 2 : 0;
  }

  // Marches the ray and fills pickOut. Returns pickOut.
  // The camera normally sits outside the 32 x 32 x 8 build volume, so the loop first clips the
  // ray against that box and starts marching where the ray enters it. Stopping on "voxel outside
  // the volume" instead would reject every pick the moment the camera pulled back.
  function pick(s, ray) {
    pickOut[8] = 0;
    const ox = ray[0], oy = ray[1], oz = ray[2];
    const dxr = ray[3], dyr = ray[4], dzr = ray[5];
    let tEnter = 0, tExit = 1e30, outside = 0;
    for (let a = 0; a < 3; a++) {
      const ori = a === 0 ? ox : a === 1 ? oy : oz;
      const dr = a === 0 ? dxr : a === 1 ? dyr : dzr;
      const hi = a === 0 ? GX : a === 1 ? GY : GZ;
      if (dr > -1e-9 && dr < 1e-9) { if (ori < 0 || ori > hi) outside = 1; continue; }
      let t0 = -ori / dr, t1 = (hi - ori) / dr;
      if (t0 > t1) { const sw = t0; t0 = t1; t1 = sw; }
      if (t0 > tEnter) tEnter = t0;
      if (t1 < tExit) tExit = t1;
    }
    if (outside || tExit <= tEnter) return pickOut;
    const tIn = tEnter + 1e-4;
    let ix = Math.floor(ox + dxr * tIn), iy = Math.floor(oy + dyr * tIn), iz = Math.floor(oz + dzr * tIn);
    const sx = ray[3] > 0 ? 1 : -1, sy = ray[4] > 0 ? 1 : -1, sz = ray[5] > 0 ? 1 : -1;
    const dx = ray[3] !== 0 ? Math.abs(1 / ray[3]) : 1e30;
    const dy = ray[4] !== 0 ? Math.abs(1 / ray[4]) : 1e30;
    const dz = ray[5] !== 0 ? Math.abs(1 / ray[5]) : 1e30;
    let tx = ray[3] !== 0 ? (sx > 0 ? (ix + 1 - ox) : (ox - ix)) * dx : 1e30;
    let ty = ray[4] !== 0 ? (sy > 0 ? (iy + 1 - oy) : (oy - iy)) * dy : 1e30;
    let tz = ray[5] !== 0 ? (sz > 0 ? (iz + 1 - oz) : (oz - iz)) * dz : 1e30;
    let axis = 0, sign = 0;
    const maxSteps = GX + GY + GZ + 6;
    let px = ix, py = iy, pz = iz;
    for (let i = 0; i < maxSteps; i++) {
      const k = solid(s, ix, iy, iz);
      if (k !== 0) {
        pickOut[0] = ix; pickOut[1] = iy; pickOut[2] = iz;
        pickOut[3] = px; pickOut[4] = py; pickOut[5] = pz;
        pickOut[6] = axis; pickOut[7] = sign;
        pickOut[8] = k;
        return pickOut;
      }
      px = ix; py = iy; pz = iz;
      let advanced = tExit + 1;
      if (tx < ty && tx < tz) { ix += sx; axis = 0; sign = -sx; advanced = tx; tx += dx; }
      else if (ty < tz) { iy += sy; axis = 1; sign = -sy; advanced = ty; ty += dy; }
      else { iz += sz; axis = 2; sign = -sz; advanced = tz; tz += dz; }
      if (advanced > tExit) break;               // ray has left the build volume
    }
    return pickOut;
  }

  const RAYCAST = { pickOut: pickOut, makeRay: makeRay, pick: pick, solid: solid };
  AF.RAYCAST = RAYCAST;
  if (typeof module !== 'undefined' && module.exports) module.exports = RAYCAST;
})();
