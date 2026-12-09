(function () {
  'use strict';
  // Hand written linear algebra and procedural geometry (plan sections 8 and 11).
  //
  // Everything here runs at boot except the mat4/quat helpers, which only ever write into a
  // Float32Array the caller owns - the render loop therefore allocates nothing.
  //
  // Geometry policy: flat (faceted) normals computed while generating, one combined index
  // buffer of 0..71 shared by every building part. A part occupies the vertex range
  // [partBase, partBase + used) and the leftover triangles are collapsed onto the last vertex,
  // so one drawIndexed renders all building parts.
  const AF = globalThis.AF;

  // ---- mat4 (column major, right handed, +Z up) --------------------------------
  function identity(o) {
    o[0] = 1; o[1] = 0; o[2] = 0; o[3] = 0;
    o[4] = 0; o[5] = 1; o[6] = 0; o[7] = 0;
    o[8] = 0; o[9] = 0; o[10] = 1; o[11] = 0;
    o[12] = 0; o[13] = 0; o[14] = 0; o[15] = 1;
    return o;
  }

  function mul(a, b, o) {          // o = a * b (o may not alias a or b)
    for (let c = 0; c < 4; c++) {
      const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
      o[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
      o[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
      o[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
      o[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
    }
    return o;
  }

  function perspective(fovyRad, aspect, near, far, o) {
    const f = 1 / Math.tan(fovyRad * 0.5), nf = 1 / (near - far);
    identity(o);
    o[0] = f / aspect; o[5] = f;
    o[10] = (far + near) * nf; o[11] = -1;
    o[14] = 2 * far * near * nf; o[15] = 0;
    return o;
  }

  function ortho(l, r, b, t, n, f, o) {
    const lr = 1 / (l - r), bt = 1 / (b - t), nf = 1 / (n - f);
    identity(o);
    o[0] = -2 * lr; o[5] = -2 * bt; o[10] = 2 * nf;
    o[12] = (l + r) * lr; o[13] = (t + b) * bt; o[14] = (f + n) * nf;
    return o;
  }

  function lookAt(ex, ey, ez, cx, cy, cz, ux, uy, uz, o) {
    let zx = ex - cx, zy = ey - cy, zz = ez - cz;
    let len = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
    zx /= len; zy /= len; zz /= len;
    let xx = uy * zz - uz * zy, xy = uz * zx - ux * zz, xz = ux * zy - uy * zx;
    len = Math.sqrt(xx * xx + xy * xy + xz * xz) || 1;
    xx /= len; xy /= len; xz /= len;
    const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
    o[0] = xx; o[1] = yx; o[2] = zx; o[3] = 0;
    o[4] = xy; o[5] = yy; o[6] = zy; o[7] = 0;
    o[8] = xz; o[9] = yz; o[10] = zz; o[11] = 0;
    o[12] = -(xx * ex + xy * ey + xz * ez);
    o[13] = -(yx * ex + yy * ey + yz * ez);
    o[14] = -(zx * ex + zy * ey + zz * ez);
    o[15] = 1;
    return o;
  }

  function invert(m, o) {          // general 4x4 inverse, o may not alias m
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3],
      a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7],
      a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11],
      a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10,
      b02 = a00 * a13 - a03 * a10, b03 = a01 * a12 - a02 * a11,
      b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12,
      b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30,
      b08 = a20 * a33 - a23 * a30, b09 = a21 * a32 - a22 * a31,
      b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return identity(o);
    det = 1 / det;
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return o;
  }

  // ---- quaternion --------------------------------------------------------------
  function qAxis(ax, ay, az, ang, o) {
    const len = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    const s = Math.sin(ang * 0.5) / len;
    o[0] = ax * s; o[1] = ay * s; o[2] = az * s; o[3] = Math.cos(ang * 0.5);
    return o;
  }

  function qMul(a, b, o) {
    const ax = a[0], ay = a[1], az = a[2], aw = a[3],
      bx = b[0], by = b[1], bz = b[2], bw = b[3];
    o[0] = aw * bx + ax * bw + ay * bz - az * by;
    o[1] = aw * by - ax * bz + ay * bw + az * bx;
    o[2] = aw * bz + ax * by - ay * bx + az * bw;
    o[3] = aw * bw - ax * bx - ay * by - az * bz;
    return o;
  }

  // yaw (about +Z) then pitch (about +X) then roll (about +Y), written into a scratch quat.
  const qT = new Float32Array(4), qT2 = new Float32Array(4);
  function qEuler(yaw, pitch, roll, o) {
    qAxis(0, 0, 1, yaw, qT);
    qAxis(1, 0, 0, pitch, qT2);
    qMul(qT, qT2, o);
    if (roll !== 0) {
      qAxis(0, 1, 0, roll, qT2);
      qMul(o, qT2, o);
    }
    return o;
  }

  // ---- geometry builder --------------------------------------------------------
  // Interleaved vertex: pos.xyz, normal.xyz, materialId, aux  (8 float = 32 B)
  const VERT_FLOATS = 8;
  const MAX_PART_VERTS = 72;              // 24 triangles, the shared index range
  const MAX_PARTS = 32;

  function Builder() {
    this.v = [];                          // boot time only
    this.count = 0;
    this.last = 0;
  }

  // Same writer into an array the caller owns, so reloading a level rewrites the island shell
  // without allocating geometry. Overflow is reported instead of growing (see buildIsland).
  function FixedBuilder(arr) {
    this.arr = arr;
    this.cap = (arr.length / VERT_FLOATS) | 0;
    this.count = 0;
    this.last = 0;
    this.overflow = 0;
  }

  // flatShade: the normal is computed from the triangle, so quad order matters (CCW)
  function tri(b, p0, p1, p2, m, aux) {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const vs = [p0, p1, p2];
    for (let i = 0; i < 3; i++) {
      const p = vs[i];
      if (b.arr) {
        if (b.count >= b.cap) { b.overflow = 1; continue; }
        const o = b.count * VERT_FLOATS;
        b.arr[o] = p[0]; b.arr[o + 1] = p[1]; b.arr[o + 2] = p[2]; b.arr[o + 3] = m;
        b.arr[o + 4] = nx; b.arr[o + 5] = ny; b.arr[o + 6] = nz; b.arr[o + 7] = aux;
      } else {
        b.v.push(p[0], p[1], p[2], m, nx, ny, nz, aux);
      }
      b.count++;
      b.last = b.count - 1;
    }
  }

  function quad(b, a, c, d, e, m, aux) { tri(b, a, c, d, m, aux); tri(b, a, d, e, m, aux); }

  // axis aligned box centred at (cx,cy,cz); the caller may scale through the instance
  function box(b, cx, cy, cz, sx, sy, sz, m, aux) {
    const x0 = cx - sx * 0.5, x1 = cx + sx * 0.5;
    const y0 = cy - sy * 0.5, y1 = cy + sy * 0.5;
    const z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;
    const P = [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
      [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]];
    quad(b, P[4], P[5], P[6], P[7], m, aux);   // +Z top
    quad(b, P[1], P[0], P[3], P[2], m, aux);   // -Z bottom
    quad(b, P[1], P[5], P[4], P[0], m, aux);   // -Y
    quad(b, P[2], P[6], P[7], P[3], m, aux);   // +Y
    quad(b, P[5], P[1], P[2], P[6], m, aux);   // +X
    quad(b, P[0], P[4], P[7], P[3], m, aux);   // -X
  }

  // box with the four top edges cut, reads much better than a plain cube
  function chamferBox(b, cx, cy, cz, sx, sy, sz, cut, m, aux) {
    const hx = sx * 0.5, hy = sy * 0.5, z0 = cz - sz * 0.5, z1 = cz + sz * 0.5;
    const c = Math.min(cut, hx * 0.9, hy * 0.9);
    const L = [[cx - hx, cy - hy], [cx + hx, cy - hy], [cx + hx, cy + hy], [cx - hx, cy + hy]];
    const Tin = [[cx - hx + c, cy - hy + c], [cx + hx - c, cy - hy + c],
      [cx + hx - c, cy + hy - c], [cx - hx + c, cy + hy - c]];
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) & 3;
      quad(b, [L[i][0], L[i][1], z0], [L[j][0], L[j][1], z0],
        [L[j][0], L[j][1], z1 - c], [L[i][0], L[i][1], z1 - c], m, aux);
      quad(b, [L[i][0], L[i][1], z1 - c], [L[j][0], L[j][1], z1 - c],
        [Tin[j][0], Tin[j][1], z1], [Tin[i][0], Tin[i][1], z1], m, aux);
    }
    quad(b, Tin[0], Tin[1], Tin[2], Tin[3], m, aux);            // top
    quad(b, L[1], L[0], L[3], L[2], m, aux);                    // bottom
  }

  // cylinder around +Z, base at z0, n segments (12 is plenty at this scale)
  function cylinder(b, cx, cy, z0, h, r, n, m, aux) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      const x0 = cx + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
      const x1 = cx + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
      quad(b, [x0, y0, z0], [x1, y1, z0], [x1, y1, z0 + h], [x0, y0, z0 + h], m, aux);
      tri(b, [cx, cy, z0], [x1, y1, z0], [x0, y0, z0], m, aux);
      tri(b, [cx, cy, z0 + h], [x0, y0, z0 + h], [x1, y1, z0 + h], m, aux);
    }
  }

  function cone(b, cx, cy, z0, h, r, n, m, aux) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      tri(b, [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, z0],
        [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, z0], [cx, cy, z0 + h], m, aux);
    }
    tri(b, [cx, cy, z0], [cx + r, cy, z0], [cx + Math.cos(2 / n * Math.PI * 2) * r,
      cy + Math.sin(2 / n * Math.PI * 2) * r, z0], m, aux);
  }

  function torus(b, cx, cy, cz, R, r, n, k, m, aux) {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < k; j++) {
        const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
        const b0 = j / k * Math.PI * 2, b1 = (j + 1) / k * Math.PI * 2;
        const ring = (a, bb) => [cx + (R + Math.cos(bb) * r) * Math.cos(a),
          cy + (R + Math.cos(bb) * r) * Math.sin(a), cz + Math.sin(bb) * r];
        quad(b, ring(a0, b0), ring(a1, b0), ring(a1, b1), ring(a0, b1), m, aux);
      }
    }
  }

  // subdivided icosahedron (order 1 = 42 verts / 80 faces) - too big for a part, used for items
  function sphere(b, cx, cy, cz, r, m, aux) {
    const t = (1 + Math.sqrt(5)) / 4;
    const raw = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
      [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]];
    const faces = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
      [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
      [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
      [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
    const v = raw.map((p) => {
      const l = Math.sqrt(p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
      return [cx + p[0] / l * r, cy + p[1] / l * r, cz + p[2] / l * r];
    });
    for (const f of faces) tri(b, v[f[0]], v[f[1]], v[f[2]], m, aux);
  }

  function part(b, name, drawFn) {
    b.count = 0;
    b.v.length = 0;
    drawFn(b);
    return { name: name, v: b.v.slice(), count: b.count };
  }

  // ---- building parts ----------------------------------------------------------
  // Every part is baked into the one combined buffer and shares the fixed index range
  // 0..(MAX_PART_VERTS-1). Unused index slots are collapsed onto the last vertex, which turns
  // into degenerate triangles the rasteriser drops for free.
  const PART = {
    DECK: 0, RAIL: 1, ROLLER: 2, PILLAR: 3, MINE_BASE: 4, DRILL: 5, FURN_BODY: 6,
    CHIMNEY: 7, MOUTH: 8, COIL: 9, PIPE: 10, PIPE_FLUID: 11, PUMP_BODY: 12, PISTON: 13,
    RING: 14, CORE: 15, PANE: 16, SPLIT_TOP: 17, MERG_TOP: 18, CHUTE: 19, LIFT_SHAFT: 20,
    LIFT_CAR: 21, ROCK: 22, ITEM: 23, CLOUD: 24, PUFF: 25, COUNT: 26
  };
  const PART_NAMES = ['deck', 'rail', 'roller', 'pillar', 'mine_base', 'drill', 'furn_body',
    'chimney', 'mouth', 'coil', 'pipe', 'pipe_fluid', 'pump_body', 'piston', 'ring', 'core',
    'pane', 'split_top', 'merg_top', 'chute', 'lift_shaft', 'lift_car', 'rock', 'item', 'cloud',
    'puff'];

  // a roller: cylinder about +Y, so it can spin around the belt's sideways axis
  function roller(b, cx, cy, cz, len, r, n, m) {
    for (let i = 0; i < n; i++) {
      const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
      const z0 = cz + Math.cos(a0) * r, y0 = cy + Math.sin(a0) * r;
      const z1 = cz + Math.cos(a1) * r, y1 = cy + Math.sin(a1) * r;
      quad(b, [cx, y0, z0], [cx, y1, z1], [cx + len, y1, z1], [cx + len, y0, z0], m, 0);
    }
  }

  function makePartSpecs() {
    const b = new Builder();
    const specs = [];
    const add = (id, fn) => { specs.push(part(b, PART_NAMES[id], fn)); };

    add(PART.DECK, (x) => box(x, 0, 0, 0, 0.98, 0.70, 0.08, 0, 0));
    add(PART.RAIL, (x) => {
      box(x, 0, -0.36, 0.06, 0.98, 0.06, 0.14, 0, 0);
      box(x, 0, 0.36, 0.06, 0.98, 0.06, 0.14, 0, 0);
    });
    add(PART.ROLLER, (x) => roller(x, -0.14, 0, 0.05, 0.28, 0.055, 6, 0));
    add(PART.PILLAR, (x) => cylinder(x, 0, 0, -1, 1, 0.09, 6, 0, 0));
    add(PART.MINE_BASE, (x) => {
      chamferBox(x, 0, 0, 0.22, 0.86, 0.86, 0.44, 0.12, 0, 0);
      box(x, 0, 0, 0.52, 0.44, 0.44, 0.18, 0, 0);
    });
    add(PART.DRILL, (x) => {
      cylinder(x, 0, 0, 0.55, 0.34, 0.13, 6, 0, 0);
      cone(x, 0, 0, 0.89, 0.26, 0.13, 6, 0, 0);
    });
    add(PART.FURN_BODY, (x) => {
      chamferBox(x, 0, 0, 0.30, 0.92, 0.92, 0.60, 0.16, 0, 0);
      box(x, 0, 0, 0.66, 0.50, 0.50, 0.14, 0, 0);
    });
    add(PART.CHIMNEY, (x) => {
      cylinder(x, 0.26, 0.26, 0.60, 0.46, 0.11, 6, 0, 0);
      cylinder(x, 0.26, 0.26, 1.06, 0.06, 0.15, 6, 0, 0);
    });
    add(PART.MOUTH, (x) => box(x, 0, -0.47, 0.24, 0.42, 0.06, 0.30, 0, 1));
    add(PART.COIL, (x) => torus(x, 0, 0, 0.62, 0.26, 0.07, 6, 3, 0, 0));
    add(PART.PIPE, (x) => {
      const n = 8;
      for (let i = 0; i < n; i++) {
        const a0 = i / n * Math.PI * 2, a1 = (i + 1) / n * Math.PI * 2;
        quad(x, [Math.cos(a0) * 0.17, Math.sin(a0) * 0.17, -0.5],
          [Math.cos(a1) * 0.17, Math.sin(a1) * 0.17, -0.5],
          [Math.cos(a1) * 0.17, Math.sin(a1) * 0.17, 0.5],
          [Math.cos(a0) * 0.17, Math.sin(a0) * 0.17, 0.5], 0, 0);
      }
    });
    add(PART.PIPE_FLUID, (x) => cylinder(x, 0, 0, -0.5, 1, 0.10, 6, 0, 1));
    add(PART.PUMP_BODY, (x) => {
      chamferBox(x, 0, 0, 0.18, 0.80, 0.80, 0.36, 0.10, 0, 0);
      box(x, 0, 0, 0.44, 0.34, 0.34, 0.22, 0, 0);
    });
    add(PART.PISTON, (x) => cylinder(x, 0, 0, 0.5, 0.30, 0.09, 6, 0, 0));
    add(PART.RING, (x) => torus(x, 0, 0, 0.78, 0.40, 0.10, 6, 3, 0, 0));
    add(PART.CORE, (x) => sphere(x, 0, 0, 0.78, 0.24, 0, 1));
    add(PART.PANE, (x) => quad(x, [-0.34, -0.34, 0], [0.34, -0.34, 0],
      [0.34, 0.34, 0], [-0.34, 0.34, 0], 0, 1));
    add(PART.SPLIT_TOP, (x) => {
      box(x, 0, 0, 0.14, 0.50, 0.50, 0.16, 0, 0);
      box(x, 0.18, 0, 0.26, 0.24, 0.24, 0.10, 0, 0);
    });
    add(PART.MERG_TOP, (x) => box(x, 0, 0, 0.14, 0.54, 0.54, 0.16, 0, 0));
    add(PART.CHUTE, (x) => {
      box(x, 0, -0.36, 0.10, 0.86, 0.08, 0.20, 0, 0);
      box(x, 0, 0.36, 0.10, 0.86, 0.08, 0.20, 0, 0);
      box(x, -0.36, 0, 0.10, 0.08, 0.86, 0.20, 0, 0);
    });
    add(PART.LIFT_SHAFT, (x) => box(x, 0, 0, 0.5, 0.30, 0.30, 1.0, 0, 0));
    add(PART.LIFT_CAR, (x) => box(x, 0, 0, 0, 0.62, 0.62, 0.10, 0, 0));
    add(PART.ROCK, (x) => box(x, 0, 0, 0, 1, 1, 1, 0, 0));
    add(PART.ITEM, (x) => sphere(x, 0, 0, 0, 0.16, 0, 0));
    add(PART.CLOUD, (x) => quad(x, [-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], 0, 1));
    // The particle billboard (R15): same authored quad as a cloud puff, own pipeline in gpu.js so
    // the pool can be coloured and faded separately from the cloud sea.
    add(PART.PUFF, (x) => quad(x, [-0.5, -0.5, 0], [0.5, -0.5, 0], [0.5, 0.5, 0], [-0.5, 0.5, 0], 0, 1));
    return specs;
  }

  // Combined geometry: MAX_PART_VERTS slots per part, degenerate leftovers after each part.
  function buildCombined(specs) {
    let maxV = 0;
    for (const s of specs) if (s.count > maxV) maxV = s.count;
    const stride = Math.ceil(maxV / 3) * 3;
    const total = stride * specs.length;
    const data = new Float32Array(total * VERT_FLOATS);
    const base = new Int32Array(specs.length);
    for (let p = 0; p < specs.length; p++) {
      const s = specs[p], off = p * stride;
      base[p] = off;
      for (let i = 0; i < s.count; i++) {
        for (let k = 0; k < VERT_FLOATS; k++) {
          data[(off + i) * VERT_FLOATS + k] = s.v[i * VERT_FLOATS + k];
        }
      }
      // collapse the padding triangles onto the last real vertex
      const lv = s.count - 1;
      for (let i = s.count; i < stride; i++) {
        for (let k = 0; k < VERT_FLOATS; k++) {
          data[(off + i) * VERT_FLOATS + k] = s.v[lv * VERT_FLOATS + k];
        }
      }
    }
    const index = new Uint16Array(stride);
    for (let i = 0; i < stride; i++) index[i] = i;
    return { data: data, index: index, base: base, stride: stride, parts: specs.length };
  }

  // ---- building -> part list ---------------------------------------------------
  // One entry per part instance, eight floats: part, material, offset xyz, scale xyz.
  // A part whose axis has to follow the belt rotation is marked by its own entry: rotFlag is
  // encoded by using a negative material id +1 (see render.js, which reads it without branching).
  const ENTRY = 8;
  const PER_KIND = 8;               // max parts a single building can expand to
  function buildPartLists() {
    const K = AF.DEFS.K;
    const table = new Float32Array(16 * PER_KIND * ENTRY);
    const count = new Int32Array(16);
    const put = (kind, part, mat, ox, oy, oz, sx, sy, sz) => {
      const i = (kind * PER_KIND + count[kind]) * ENTRY;
      table[i] = part; table[i + 1] = mat; table[i + 2] = ox; table[i + 3] = oy;
      table[i + 4] = oz; table[i + 5] = sx; table[i + 6] = sy; table[i + 7] = sz;
      count[kind]++;
    };
    const BELT_PARTS = (kind, rollers) => {
      put(kind, PART.DECK, 2, 0, 0, 0.05, 1, 1, 1);
      put(kind, PART.RAIL, 0, 0, 0, 0.05, 1, 1, 1);
      if (rollers) {
        put(kind, PART.ROLLER, 1, -0.37, 0, 0.05, 1, 1, 1);
        put(kind, PART.ROLLER, 1, -0.12, 0, 0.05, 1, 1, 1);
        put(kind, PART.ROLLER, 1, 0.13, 0, 0.05, 1, 1, 1);
        put(kind, PART.ROLLER, 1, 0.38, 0, 0.05, 1, 1, 1);
      }
    };
    BELT_PARTS(K.BELT, true);
    BELT_PARTS(K.RAMP, true);
    BELT_PARTS(K.BELT_EL, true);
    put(K.BELT_EL, PART.PILLAR, 0, 0, 0, 0.05, 1, 1, 1);
    put(K.SPLITTER, PART.DECK, 2, 0, 0, 0.05, 1, 1, 1);
    put(K.SPLITTER, PART.SPLIT_TOP, 0, 0, 0, 0.05, 1, 1, 1);
    put(K.MERGER, PART.DECK, 2, 0, 0, 0.05, 1, 1, 1);
    put(K.MERGER, PART.MERG_TOP, 0, 0, 0, 0.05, 1, 1, 1);
    put(K.CHUTE, PART.CHUTE, 0, 0, 0, 0.10, 1, 1, 1);
    put(K.LIFT, PART.LIFT_SHAFT, 0, 0, 0, 0.5, 1, 1, 1);
    put(K.LIFT, PART.LIFT_CAR, 1, 0, 0, 0, 1, 1, 1);
    put(K.MINE, PART.MINE_BASE, 0, 0, 0, 0, 1, 1, 1);
    put(K.MINE, PART.DRILL, 3, 0, 0, 0, 1, 1, 1);
    put(K.FURNACE, PART.FURN_BODY, 11, 0, 0, 0, 1, 1, 1);
    put(K.FURNACE, PART.CHIMNEY, 1, 0, 0, 0, 1, 1, 1);
    put(K.FURNACE, PART.MOUTH, 7, 0, 0, 0, 1, 1, 1);
    put(K.FORGE, PART.FURN_BODY, 12, 0, 0, 0, 1, 1, 1);
    put(K.FORGE, PART.COIL, 3, 0, 0, 0, 1, 1, 1);
    put(K.FORGE, PART.MOUTH, 8, 0, 0, 0, 1, 1, 1);
    put(K.PIPE, PART.PIPE, 10, 0, 0, 0.5, 1, 1, 1);
    put(K.PIPE, PART.PIPE_FLUID, 9, 0, 0, 0.5, 1, 1, 1);
    put(K.PUMP, PART.PUMP_BODY, 0, 0, 0, 0, 1, 1, 1);
    put(K.PUMP, PART.PISTON, 3, 0, 0, 0, 1, 1, 1);
    // The ring and the core are authored with their centre well above the part origin, so both
    // buildings need a housing under them or they float in the air on their own.
    put(K.REACTOR, PART.MINE_BASE, 11, 0, 0, -0.16, 1.20, 1.20, 0.80);
    put(K.REACTOR, PART.MINE_BASE, 1, 0, 0, -0.16, 0.55, 0.55, 1.80);
    put(K.REACTOR, PART.RING, 0, 0, 0, -0.10, 1.20, 1.20, 1.20);
    put(K.REACTOR, PART.CORE, 13, 0, 0, -0.10, 1.20, 1.20, 1.20);
    // pane and ring are authored around the part origin (the pane) and 0.78 above it (the ring),
    // so the column under them has to be tall enough to actually reach the halo
    put(K.PORTAL, PART.MINE_BASE, 11, 0, 0, -0.50, 0.75, 0.75, 1.90);
    put(K.PORTAL, PART.RING, 3, 0, 0, -0.30, 1.30, 1.30, 1.30);
    put(K.PORTAL, PART.PANE, 14, 0, 0, 0.71, 1.30, 1.30, 1.30);
    return { table: table, count: count, entry: ENTRY, perKind: PER_KIND };
  }

  // ---- floating island surface -------------------------------------------------
  // One box voxel per (x, y, z < terrainH); only faces that touch air are emitted, so the island
  // is a watertight shell rather than a pile of cubes. Every lattice corner is displaced by a
  // smooth function of its own integer position, which keeps corners shared by several faces
  // identical (no cracks) while still reading as hand hewn rock.
  // Materials: 5 grass on the deck, 4 rock on the cliffs, 11 pale stone on the underside.
  const ISLAND_TOP = 5, ISLAND_SIDE = 4, ISLAND_BOTTOM = 11;
  // A resource column wears the colour of what it holds, indexed by TAG: ore vein = 6 (rust),
  // aether geyser = 8 (glows), cloud spring = 9 (pale water). The tutorial says "build a miner on
  // the ore field", so the field has to be readable from the air; the palette already carries
  // these, which keeps the material block and the draw call count untouched.
  const DECK_MAT = new Int32Array([ISLAND_TOP, 6, 8, 9]);
  // `out` (optional) is a Float32Array the caller owns, wide enough for the shell: the boot path
  // leaves it out and gets an array of its own, a level reload passes one in and only has to
  // report `count`. Heights are clamped to 1..4 by genWorld, so a shell never needs more than
  // gx*gy*(12 + 24*4) vertices; render reserves twice the boot island, which is well above that
  // for the worlds the page can show (measured: 14.7k boot, 15.8k for levels 1..3).
  function buildIsland(terrainH, gx, gy, perm, out, tag) {
    const b = out ? new FixedBuilder(out) : new Builder();
    const solid = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < gx && y < gy &&
      z < terrainH[y * gx + x];
    const wob = (i, j, k) => perlin2(perm, i * 0.31 + k * 7.13, j * 0.29 - k * 3.71);
    const A = [0, 0, 0], B = [0, 0, 0], C = [0, 0, 0], E = [0, 0, 0];
    const corner = (x, y, z, o) => {
      o[0] = x + wob(y + 3.7, z + 11.1, x) * 0.20;
      o[1] = y + wob(x + 17.3, z + 23.9, y) * 0.20;
      // the deck may only dip, so a building placed on z = terrainH is never buried
      o[2] = z === 0 ? 0 : z - Math.abs(wob(x + 41.7, y + 53.1, z)) * 0.24;
      return o;
    };
    for (let y = 0; y < gy; y++) {
      for (let x = 0; x < gx; x++) {
        const h = terrainH[y * gx + x];
        const tg = tag ? tag[y * gx + x] : 0;
        const deck = tg > 0 && tg < DECK_MAT.length ? DECK_MAT[tg] : ISLAND_TOP;
        for (let z = 0; z < h; z++) {
          if (z + 1 >= h) {                            // deck
            corner(x, y, z + 1, A); corner(x + 1, y, z + 1, B);
            corner(x + 1, y + 1, z + 1, C); corner(x, y + 1, z + 1, E);
            quad(b, A, B, C, E, deck, 0.55);
          }
          if (z === 0) {                               // underside, seen from the cloud sea
            corner(x, y, z, A); corner(x + 1, y, z, B);
            corner(x + 1, y + 1, z, C); corner(x, y + 1, z, E);
            quad(b, A, E, C, B, ISLAND_BOTTOM, 0.9);
          }
          const d = h - z;                             // how deep this face sits under the deck
          if (!solid(x + 1, y, z)) {                   // +X
            corner(x + 1, y, z, A); corner(x + 1, y + 1, z, B);
            corner(x + 1, y + 1, z + 1, C); corner(x + 1, y, z + 1, E);
            quad(b, A, B, C, E, ISLAND_SIDE, d);
          }
          if (!solid(x - 1, y, z)) {                   // -X
            corner(x, y, z, A); corner(x, y, z + 1, B);
            corner(x, y + 1, z + 1, C); corner(x, y + 1, z, E);
            quad(b, A, B, C, E, ISLAND_SIDE, d);
          }
          if (!solid(x, y + 1, z)) {                   // +Y
            corner(x + 1, y + 1, z, A); corner(x, y + 1, z, B);
            corner(x, y + 1, z + 1, C); corner(x + 1, y + 1, z + 1, E);
            quad(b, A, B, C, E, ISLAND_SIDE, d);
          }
          if (!solid(x, y - 1, z)) {                   // -Y
            corner(x, y, z, A); corner(x + 1, y, z, B);
            corner(x + 1, y, z + 1, C); corner(x, y, z + 1, E);
            quad(b, A, B, C, E, ISLAND_SIDE, d);
          }
        }
      }
    }
    return out ? { data: out, count: b.count, overflow: b.overflow }
      : { data: new Float32Array(b.v), count: b.count, overflow: 0 };
  }

  // ---- procedural noise (self contained, seeded) -------------------------------
  // One 512 entry permutation in noisePerm; 2D fbm for the textures, 3D value noise for the
  // rock displacement in the vertex shader (shaders reimplement the same grad function).
  function makePerm(seed, out) {
    let s = (seed | 0) || 1;
    const p = new Int32Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      s ^= s << 13; s |= 0; s ^= s >>> 17; s ^= s << 5; s |= 0;
      const j = ((s >>> 0) % (i + 1));
      const t = p[i]; p[i] = p[j]; p[j] = t;
    }
    for (let i = 0; i < 512; i++) out[i] = p[i & 255];
    return out;
  }

  function fade(t) { return t * t * t * (t * (t * 6 - 15) + 10); }
  function grad2(h, x, y) {
    switch (h & 7) {
      case 0: return x + y; case 1: return -x + y; case 2: return x - y; case 3: return -x - y;
      case 4: return x; case 5: return -x; case 6: return y; default: return -y;
    }
  }
  function perlin2(perm, x, y) {
    const xi = Math.floor(x) & 255, yi = Math.floor(y) & 255;
    const xf = x - Math.floor(x), yf = y - Math.floor(y);
    const u = fade(xf), v = fade(yf);
    const aa = perm[perm[xi] + yi], ab = perm[perm[xi] + yi + 1];
    const ba = perm[perm[xi + 1] + yi], bb = perm[perm[xi + 1] + yi + 1];
    const x1 = grad2(aa, xf, yf) + u * (grad2(ba, xf - 1, yf) - grad2(aa, xf, yf));
    const x2 = grad2(ab, xf, yf - 1) + u * (grad2(bb, xf - 1, yf - 1) - grad2(ab, xf, yf - 1));
    return x1 + v * (x2 - x1);
  }
  function fbm2(perm, x, y, oct, gain, lac) {
    let sum = 0, amp = 1, freq = 1, norm = 0;
    for (let i = 0; i < oct; i++) {
      sum += perlin2(perm, x * freq, y * freq) * amp;
      norm += amp; amp *= gain; freq *= lac;
    }
    return sum / norm;
  }

  // ---- procedural textures (r8unorm, generated at boot) ------------------------
  function genTextures(seed) {
    const perm = makePerm(seed, new Uint8Array(512));
    const out = [];
    const bake = (name, size, fn) => {
      const data = new Uint8Array(size * size);
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          data[y * size + x] = Math.max(0, Math.min(255, (fn(x / size, y / size) * 255) | 0));
        }
      }
      out.push({ name: name, size: size, data: data });
    };
    bake('rockNoise', 256, (u, v) => 0.5 + 0.5 * fbm2(perm, u * 6, v * 6, 4, 0.5, 2.1));
    bake('cloudNoise', 256, (u, v) => Math.pow(Math.max(0, 0.55 + 0.6 * fbm2(perm, u * 4 + 11, v * 4 - 3, 5, 0.55, 2.0)), 1.6));
    bake('detailNoise', 128, (u, v) => 0.5 + 0.5 * fbm2(perm, u * 18 - 5, v * 18 + 7, 3, 0.5, 2.0));
    // rockNormal: derivatives of rockNoise, packed as (nx*0.5+0.5) in R, (ny*0.5+0.5) in G
    const rn = new Uint8Array(128 * 128 * 2);
    const h = (x, y) => fbm2(perm, x / 128 * 6, y / 128 * 6, 4, 0.5, 2.1);
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const dx = h((x + 1) & 127, y) - h((x + 127) & 127, y);
        const dy = h(x, (y + 1) & 127) - h(x, (y + 127) & 127);
        rn[(y * 128 + x) * 2] = (128 - dx * 220) | 0;
        rn[(y * 128 + x) * 2 + 1] = (128 - dy * 220) | 0;
      }
    }
    out.push({ name: 'rockNormal', size: 128, data: rn, rg: true });
    return { perm: perm, list: out };
  }

  // ---- material palette (index used by the instance, 16 entries) ---------------
  // albedo rgb, roughness | metal, emissive, emissive gain, useRockDetail
  const MATERIALS = [
    [0.42, 0.45, 0.50, 0.42, 0.85, 0.00, 1.0, 0],   // 0 steel
    [0.18, 0.20, 0.24, 0.55, 0.80, 0.00, 1.0, 0],   // 1 dark steel
    [0.10, 0.11, 0.13, 0.85, 0.00, 0.00, 1.0, 1],   // 2 belt rubber
    [0.72, 0.53, 0.24, 0.30, 1.00, 0.00, 1.0, 0],   // 3 brass
    [0.36, 0.33, 0.30, 0.95, 0.00, 0.00, 1.0, 1],   // 4 rock
    [0.26, 0.44, 0.24, 0.90, 0.00, 0.00, 1.0, 1],   // 5 grass
    [0.55, 0.35, 0.16, 0.60, 0.20, 0.25, 1.0, 1],   // 6 ore
    [1.00, 0.45, 0.12, 0.50, 0.10, 3.00, 1.0, 0],   // 7 furnace mouth (gain x temp)
    [0.35, 0.85, 1.00, 0.25, 0.00, 2.20, 1.0, 0],   // 8 aether glow
    [0.45, 0.75, 0.95, 0.15, 0.00, 1.20, 1.0, 0],   // 9 water column
    [0.55, 0.80, 0.95, 0.12, 0.00, 0.25, 1.0, 0],   // 10 glass pipe
    [0.55, 0.55, 0.52, 0.90, 0.00, 0.00, 1.0, 1],   // 11 concrete
    [0.62, 0.32, 0.22, 0.45, 1.00, 0.00, 1.0, 0],   // 12 copper
    [0.55, 0.95, 1.00, 0.20, 0.00, 4.00, 1.0, 0],   // 13 reactor core
    [0.45, 0.90, 1.00, 0.10, 0.00, 3.00, 1.0, 0],   // 14 portal pane
    [0.45, 1.00, 0.60, 0.35, 0.00, 1.20, 1.0, 0]    // 15 marker
  ];

  const MESH = {
    identity: identity, mul: mul, perspective: perspective, ortho: ortho, lookAt: lookAt,
    invert: invert, qAxis: qAxis, qMul: qMul, qEuler: qEuler,
    Builder: Builder, box: box, chamferBox: chamferBox, cylinder: cylinder, cone: cone,
    torus: torus, sphere: sphere, quad: quad, tri: tri, part: part, roller: roller,
    PART: PART, PART_NAMES: PART_NAMES, makePartSpecs: makePartSpecs,
    buildCombined: buildCombined, buildPartLists: buildPartLists,
    buildIsland: buildIsland,
    makePerm: makePerm, perlin2: perlin2, fbm2: fbm2, genTextures: genTextures,
    MATERIALS: MATERIALS,
    VERT_FLOATS: VERT_FLOATS, MAX_PART_VERTS: MAX_PART_VERTS, MAX_PARTS: MAX_PARTS
  };
  AF.MESH = MESH;
  if (typeof module !== 'undefined' && module.exports) module.exports = MESH;
})();
