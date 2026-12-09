(function () {
  'use strict';
  // Terrain (boot, generated once from the seed) plus the topology caches that are a pure
  // function of cellKind. rebuildTopology() is therefore called after every build/remove and
  // after loading a keyframe, never per frame.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS, P = AF.PRNG;
  const K = D.K, GRID_X = L.GRID_X, GRID_Y = L.GRID_Y, GRID_Z = L.GRID_Z;
  const ZX = GRID_X, ZS = D.Z_STRIDE;

  // HOT-BEGIN: per-tick helpers, called 30x a second from sim.js (see tools/hotscan.js).
  // ---- neighbour helpers (index space) -----------------------------------------
  function nbDir(c, d) {
    const x = c % GRID_X, y = (c / GRID_X) % GRID_Y;
    const nx = x + D.DX[d], ny = y + D.DY[d];
    if (nx < 0 || nx >= GRID_X || ny < 0 || ny >= GRID_Y) return -1;
    return c + D.DX[d] + D.DY[d] * ZX;
  }
  function nbUp(c) { return (c / ZS) >= GRID_Z - 1 ? -1 : c + ZS; }
  function nbDown(c) { return c < ZS ? -1 : c - ZS; }
  // HOT-END

  // ---- accept masks -------------------------------------------------------------
  // Source classes used by linkH: CARRIER moves items along a lane, EMITTER hands items out of
  // a machine, VERTICAL changes height. A belt-like target accepts CARRIER + EMITTER + VERTICAL.
  const CARRIER = new Uint8Array(16);
  const EMITTER = new Uint8Array(16);
  const VERTICAL = new Uint8Array(16);
  for (const k of [D.K.BELT, D.K.RAMP, D.K.BELT_EL, D.K.SPLITTER, D.K.MERGER]) CARRIER[k] = 1;
  for (const k of [D.K.MINE, D.K.FURNACE, D.K.FORGE, D.K.REACTOR]) EMITTER[k] = 1;
  for (const k of [D.K.CHUTE, D.K.LIFT]) VERTICAL[k] = 1;

  // bit 0..3: an item may arrive from the neighbour in that direction;
  // bit 4: from the cell above (a chute drops in), bit 5: from the cell below (a lift pushes in).
  const SIDES = 1 | 2 | 4 | 8;
  function acceptMask(kind, rot) {
    switch (kind) {
      case K.BELT: case K.BELT_EL: case K.RAMP:
        return (1 << ((rot + 2) & 3)) | (1 << ((rot + 1) & 3)) | (1 << ((rot + 3) & 3)) | 48;
      case K.SPLITTER: return SIDES | 48;
      case K.MERGER:
        return (1 << ((rot + 1) & 3)) | (1 << ((rot + 2) & 3)) | (1 << ((rot + 3) & 3)) | 48;
      case K.CHUTE: case K.LIFT: return SIDES | 48;
      case K.MINE: return 0;
      case K.FURNACE: case K.FORGE: case K.REACTOR: case K.PORTAL: return SIDES | 48;
      default: return 0;
    }
  }

  // Horizontal link compatibility between two kinds at the same height. Anything that carries
  // or emits items may feed a plain belt at its own height; an elevated belt only accepts an
  // elevated or a vertical (chute / lift / mine) source, so layers cannot be crossed by accident.
  function linkH(sKind, tKind) {
    switch (tKind) {
      case K.SPLITTER: case K.MERGER: case K.CHUTE: case K.LIFT:
      case K.FURNACE: case K.FORGE: case K.REACTOR: case K.PORTAL: return true;
      case K.BELT: case K.RAMP:
        return CARRIER[sKind] === 1 || EMITTER[sKind] === 1;
      case K.BELT_EL:
        return sKind === K.BELT_EL || VERTICAL[sKind] === 1 || CARRIER[sKind] === 1 || EMITTER[sKind] === 1;
      default: return false;
    }
  }

  // ---- topology -----------------------------------------------------------------
  function rebuildTopology(s) {
    const kind = s.cellKind, inMask = s.cellInMask;
    let nPath = 0, nFluid = 0, nMach = 0;
    for (let c = 0; c < L.NC; c++) kind[c] = kind[c] & 255;
    for (let c = 0; c < L.NC; c++) {
      inMask[c] = 0; s.cellNext[c] = -1; s.cellNext2[c] = -1; s.fluidNet[c] = -1;
    }
    for (let c = 0; c < L.NC; c++) {
      const k = kind[c] & 15;
      if (k === 0) continue;
      const rot = kind[c] >> 4;
      inMask[c] = acceptMask(k, rot);
      if (AF.GRID.isLaneKind(k)) s.listPath[nPath++] = c;
      if (D.IS_MACHINE[k] || k === K.PUMP || k === K.LIFT) s.listMachine[nMach++] = c;
      if (D.IS_FLUID[k]) s.listFluid[nFluid++] = c;
    }
    s.listCount[0] = nPath; s.listCount[1] = nFluid; s.listCount[2] = nMach;

    // outputs, using the accept masks of the neighbours (two passes: masks first)
    const o0 = s.cellNext, o1 = s.cellNext2;
    for (let i = 0; i < nPath + nMach; i++) {
      const c = i < nPath ? s.listPath[i] : s.listMachine[i - nPath];
      const k = kind[c] & 15, rot = kind[c] >> 4;
      switch (k) {
        case K.BELT: case K.BELT_EL: case K.MERGER: case K.MINE:
        case K.FURNACE: case K.FORGE: case K.REACTOR: {
          const t = nbDir(c, rot);
          o0[c] = (t >= 0 && acceptsFrom(s, t, (rot + 2) & 3, k)) ? t : -1;
          break;
        }
        case K.RAMP: {
          const flat = nbDir(c, rot);
          let t = -1;
          if (flat >= 0) {
            const up = nbUp(flat);
            if (up >= 0 && acceptsFrom(s, up, (rot + 2) & 3, k)) t = up;
            else { const dn = nbDown(flat); if (dn >= 0 && acceptsFrom(s, dn, (rot + 2) & 3, k)) t = dn; }
          }
          o0[c] = t;
          break;
        }
        case K.SPLITTER: {
          // port A = front (rot), port B = left ((rot+1) & 3); the item arrives at a port from
          // the direction that points back at this cell, so dirAt = opposite of the port dir.
          const a = nbDir(c, rot), b = nbDir(c, (rot + 1) & 3);
          o0[c] = (a >= 0 && acceptsFrom(s, a, (rot + 2) & 3, k)) ? a : -1;
          o1[c] = (b >= 0 && acceptsFrom(s, b, (rot + 3) & 3, k)) ? b : -1;
          break;
        }
        case K.CHUTE: { const t = nbDown(c); o0[c] = (t >= 0 && (inMask[t] & 16)) ? t : -1; break; }
        case K.LIFT: { const t = nbUp(c); o0[c] = (t >= 0 && (inMask[t] & 32)) ? t : -1; break; }
        default: o0[c] = -1; break;
      }
    }
    fluidNetworks(s);
  }

  function acceptsFrom(s, t, dirAtT, srcKind) {
    const tKind = s.cellKind[t] & 15;
    if (tKind === 0) return false;
    if (!(s.cellInMask[t] & (1 << dirAtT))) return false;
    return linkH(srcKind, tKind);
  }

  // Fluid networks: BFS over 6-neighbour fluid cells, seeded in ascending cell order so the
  // ids are deterministic. Cells are appended to listFluid grouped by network, which lets the
  // per-tick solver walk one contiguous range per network.
  function fluidNetworks(s) {
    const src = s.listFluid, n = s.listCount[1], net = s.fluidNet, q = s.queue, out = s.netList;
    for (let i = 0; i < n; i++) net[src[i]] = -1;
    let nets = 0, write = 0;
    for (let i = 0; i < n; i++) {
      const seed = src[i];
      if (net[seed] !== -1) continue;
      if (nets >= 255) break;
      let qh = 0, qt = 0;
      const start = write;
      net[seed] = nets; q[qt++] = seed;
      while (qh < qt) {
        const c = q[qh++];
        out[write++] = c;
        for (let d = 0; d < 4; d++) {
          const t = nbDir(c, d);
          if (t >= 0 && net[t] === -1 && D.IS_FLUID[s.cellKind[t] & 15]) { net[t] = nets; q[qt++] = t; }
        }
        const u = nbUp(c);
        if (u >= 0 && net[u] === -1 && D.IS_FLUID[s.cellKind[u] & 15]) { net[u] = nets; q[qt++] = u; }
        const w = nbDown(c);
        if (w >= 0 && net[w] === -1 && D.IS_FLUID[s.cellKind[w] & 15]) { net[w] = nets; q[qt++] = w; }
      }
      // one pass over the network to work out its fluid and whether two sources disagree
      let fl = 0, mixed = 0;
      for (let j = start; j < write; j++) {
        if ((s.cellKind[out[j]] & 15) !== K.PUMP) continue;
        const pf = pumpFluid(s, out[j]);
        if (pf !== 0) { if (fl === 0) fl = pf; else if (fl !== pf) mixed = 1; }
      }
      s.netStart[nets] = start; s.netSize[nets] = write - start;
      s.netFluid[nets] = fl; s.netFlags[nets] = mixed;
      nets++;
    }
    s.netCount[0] = nets;
    s.listCount[3] = write;
  }

  // HOT-BEGIN pumpFluid is looked up for every source cell on every fluid solve.
  // A pump takes its fluid from the ground it stands on: geyser = aether, spring = cloud water.
  function pumpFluid(s, c) {
    const col = c & (GRID_X * GRID_Y - 1), z = (c / ZS) | 0;
    if (z !== s.terrainH[col]) return 0;
    const tag = s.terrainTag[col];
    return tag === D.TAG.GEYSER ? D.FLUID.AETHER : tag === D.TAG.SPRING ? D.FLUID.WATER : 0;
  }
  // HOT-END

  // ---- build rules --------------------------------------------------------------
  const R = { OK: 0, OCCUPIED: 1, OUT: 2, TOO_HIGH: 3, NO_SUPPORT: 4, NEEDS_VEIN: 5, NEEDS_SOURCE: 6, DUP_REACTOR: 7, NOT_BUILDABLE: 8 };

  function surfaceZ(s, c) { return s.terrainH[c & (GRID_X * GRID_Y - 1)]; }

  // The optional 5th argument is an occupancy mask. A blueprint paste runs the whole block through
  // this function first and treats the cells of the block as already built when it checks their
  // support, without any of them counting as occupied (plan 9.1, W12).
  function canBuild(s, c, kind, rot, extra) {
    if (c < 0 || c >= L.NC) return R.OUT;
    if (kind <= 0 || kind > 14) return R.NOT_BUILDABLE;
    if ((s.cellKind[c] & 15) !== 0) return R.OCCUPIED;
    const col = c & (GRID_X * GRID_Y - 1), z = (c / ZS) | 0;
    const h = s.terrainH[col];
    if (z >= GRID_Z) return R.OUT;
    if (z < h) return R.OUT;                        // buried inside the island
    if (kind === K.MINE) {
      if (s.terrainTag[col] !== D.TAG.VEIN || z !== h) return R.NEEDS_VEIN;
    } else if (kind === K.PUMP) {
      const t = s.terrainTag[col];
      if ((t !== D.TAG.GEYSER && t !== D.TAG.SPRING) || z !== h) return R.NEEDS_SOURCE;
    } else if (z !== h) {
      if (z - h > 3) return R.TOO_HIGH;
      const below = nbDown(c);
      let hang = extra !== undefined && below >= 0 && extra[below] !== 0;
      if (!hang && below >= 0 && (s.cellKind[below] & 15) !== 0) hang = true;
      for (let d = 0; d < 4 && !hang; d++) {
        const t = nbDir(c, d);
        if (t >= 0 && ((s.cellKind[t] & 15) !== 0 ||
            (extra !== undefined && extra[t] !== 0))) hang = true;
      }
      if (!hang) return R.NO_SUPPORT;
    }
    return R.OK;
  }

  // ---- terrain ------------------------------------------------------------------
  // Value noise from the permutation table, bilinear with smoothstep; 3 octaves.
  function valueNoise(perm, x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const h = (a, b) => perm[(((a & 255) + perm[(b & 255) & 255]) & 255)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const n00 = h(xi, yi) / 255, n10 = h(xi + 1, yi) / 255;
    const n01 = h(xi, yi + 1) / 255, n11 = h(xi + 1, yi + 1) / 255;
    const a = n00 + (n10 - n00) * sx, b = n01 + (n11 - n01) * sx;
    return a + (b - a) * sy;
  }

  function genWorld(s, seed) {
    const perm = s.noisePerm;
    let st = (seed | 0) || 1;
    for (let i = 0; i < 256; i++) perm[i] = i;
    for (let i = 255; i > 0; i--) {
      st = P.next(st);
      const j = (st >>> 8) % (i + 1);
      const t = perm[i]; perm[i] = perm[j]; perm[j] = t;
    }
    for (let i = 0; i < 256; i++) perm[256 + i] = perm[i];

    const cx = (GRID_X - 1) / 2, cy = (GRID_Y - 1) / 2;
    const rmax = Math.min(cx, cy);
    for (let y = 0; y < GRID_Y; y++) {
      for (let x = 0; x < GRID_X; x++) {
        let n = valueNoise(perm, x * 0.09, y * 0.09) * 0.6
              + valueNoise(perm, x * 0.21 + 11.5, y * 0.21 + 4.25) * 0.3
              + valueNoise(perm, x * 0.47 + 31.75, y * 0.47 + 27.5) * 0.1;
        const dx = (x - cx) / rmax, dy = (y - cy) / rmax;
        const r = Math.sqrt(dx * dx + dy * dy);
        const falloff = r >= 1 ? -9 : 1 - r * r;          // island rim drops away
        const e = n + falloff * 0.85;
        let h = Math.round(2 + e * 3.2);
        if (h < 1) h = 1; if (h > 4) h = 4;
        s.terrainH[y * GRID_X + x] = h;
        s.terrainTag[y * GRID_X + x] = 0;
      }
    }
    return s;
  }

  // Level/test helper: make a rectangular patch of the island surface flat at height z.
  function flatten(s, x0, y0, w, h, z) {
    for (let y = y0; y < y0 + h; y++) {
      for (let x = x0; x < x0 + w; x++) s.terrainH[y * GRID_X + x] = z;
    }
  }

  // Resource fields are stamped from the seed: N ore veins, plus one geyser and one spring
  // per requested count, always on ground that is reachable (height >= 2).
  function stampResources(s, seed, veins, geysers, springs) {
    let st = (seed * 2654435761) | 0;
    const put = (tag, want) => {
      let placed = 0, guard = 0;
      while (placed < want && guard++ < 4000) {
        st = P.next(st); const x = (st >>> 8) % (GRID_X - 6) + 3;
        st = P.next(st); const y = (st >>> 8) % (GRID_Y - 6) + 3;
        if (s.terrainH[y * GRID_X + x] < 2) continue;
        if (s.terrainTag[y * GRID_X + x] !== 0) continue;
        s.terrainTag[y * GRID_X + x] = tag;
        placed++;
      }
    };
    // veins are 3x3 fields so a mine has room to be moved around
    let placed = 0, guard = 0;
    while (placed < veins && guard++ < 4000) {
      st = P.next(st); const x = (st >>> 8) % (GRID_X - 8) + 4;
      st = P.next(st); const y = (st >>> 8) % (GRID_Y - 8) + 4;
      let ok = true;
      for (let dy = 0; dy < 3 && ok; dy++) {
        for (let dx = 0; dx < 3; dx++) {
          const col = (y + dy) * GRID_X + x + dx;
          if (s.terrainH[col] < 2 || s.terrainTag[col] !== 0) { ok = false; break; }
        }
      }
      if (!ok) continue;
      for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) s.terrainTag[(y + dy) * GRID_X + x + dx] = D.TAG.VEIN;
      placed++;
    }
    put(D.TAG.GEYSER, geysers);
    put(D.TAG.SPRING, springs);
    return st;
  }

  const isLaneKindCache = new Uint8Array(16);
  function initLaneKinds() {
    for (let k = 0; k < 16; k++) isLaneKindCache[k] = (D.IS_PATH[k] || D.IS_MACHINE[k] || k === K.PORTAL) ? 1 : 0;
  }
  initLaneKinds();
  function isLaneKind(k) { return isLaneKindCache[k] === 1; }

  AF.GRID = {
    R: R, nbDir: nbDir, nbUp: nbUp, nbDown: nbDown, acceptMask: acceptMask, linkH: linkH,
    rebuildTopology: rebuildTopology, acceptsFrom: acceptsFrom, pumpFluid: pumpFluid,
    canBuild: canBuild, surfaceZ: surfaceZ, genWorld: genWorld, stampResources: stampResources,
    flatten: flatten, isLaneKind: isLaneKind, valueNoise: valueNoise
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = AF.GRID;
})();
