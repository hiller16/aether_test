(function () {
  'use strict';
  // Frame assembly (plan section 8): simulation state -> instance proxies -> WebGPU passes.
  //
  // Every proxy array comes from AF.LAYOUT.alloc, so filling them writes into memory reserved at
  // boot; the only per-frame work is arithmetic. Pass order is
  //   shadow (parts, items, island) -> sky -> scene (island, parts, items, clouds, ghost) ->
  //   composite,
  // which is 10 draw calls and is counted by gpu.draws (R03).
  const AF = globalThis.AF, L = AF.LAYOUT, M = AF.MESH, D = AF.DEFS;
  const K = D.K, ITEM = D.ITEM, PART = M.PART;
  const NC = L.NC, LANES = L.LANES, IFLOATS = L.INSTANCE_BYTES / 4;   // 12 float per instance
  const GX = L.GRID_X, GY = L.GRID_Y, ZS = GX * GY;
  const PI = Math.PI;
  const LIFT_PERIOD = AF.SIM ? AF.SIM.LIFT_PERIOD : 67;
  const EDGE_CAP = D.EDGE_CAP;

  // Buildings are authored around the local origin; this puts each one on the floor of its cell.
  const BASE_Z = new Float32Array(16);
  BASE_Z[K.BELT] = -0.40; BASE_Z[K.RAMP] = -0.40; BASE_Z[K.BELT_EL] = -0.34;
  BASE_Z[K.SPLITTER] = -0.40; BASE_Z[K.MERGER] = -0.40; BASE_Z[K.CHUTE] = -0.34;
  BASE_Z[K.LIFT] = -0.50; BASE_Z[K.MINE] = -0.50; BASE_Z[K.FURNACE] = -0.50;
  BASE_Z[K.FORGE] = -0.50; BASE_Z[K.PIPE] = -0.26; BASE_Z[K.PUMP] = -0.50;
  BASE_Z[K.REACTOR] = -0.34; BASE_Z[K.PORTAL] = -0.30;
  const ITEM_LIFT = -0.14;                 // items ride on the belt deck
  const ITEM_MAT = new Int32Array([0, 6, 3, 13]);         // none, ore, plate, core
  const ITEM_EMI = new Float32Array([0, 0, 0.0, 0.75]);
  // Lighting block uploaded once (and again when the placement preview turns red). Module level
  // arrays so changing the tint allocates nothing.
  const AMBIENT = [0.18, 0.23, 0.34, 0.26];
  const FOG = [0.44, 0.55, 0.72, 0.0036];
  const GHOST_OK = [0.35, 1.00, 0.55, 0.40];
  const GHOST_BAD = [1.00, 0.32, 0.28, 0.42];
  const FLAG = AF.SIM ? AF.SIM.FLAG : { OVERHEAT: 1, MIXED: 2, ACCEPTED: 4, PRODUCING: 8 };

  // ---- boot assets -------------------------------------------------------------
  // One combined geometry buffer: 25 building parts (each MAX_PART_VERTS wide, sharing the fixed
  // index range) followed by the island shell, which is drawn non-indexed as a single instance.
  function makeAssets(sim) {
    const specs = M.makePartSpecs();
    const comb = M.buildCombined(specs);
    const island = M.buildIsland(sim.s.terrainH, GX, GY, sim.s.noisePerm, null, sim.s.terrainTag);
    // The shell is rebuilt whenever the world is replaced (a level load), so reserve room for it
    // instead of shipping a new buffer: twice the boot island is well over what any of the
    // worlds needs (mesh.js keeps the heights at 1..4).
    const islandCap = island.count * 2;
    const islandBuf = new Float32Array(islandCap * M.VERT_FLOATS);
    islandBuf.set(island.data);
    const geom = new Float32Array(comb.data.length + islandBuf.length);
    geom.set(comb.data, 0);
    geom.set(islandBuf, comb.data.length);
    const tex = M.genTextures(20261208);
    return {
      geom: geom, index: comb.index, base: comb.base, stride: comb.stride,
      islandBase: comb.stride * comb.parts, islandCount: island.count,
      islandBuf: islandBuf, islandCap: islandCap,
      islandVerts: island.data.length / M.VERT_FLOATS,
      textures: tex.list, perm: tex.perm,
      simUpload: sim.s.simUpload            // the per tick upload the GPU field reads
    };
  }

  // Content fingerprint of a shell, so a test can prove the buffer follows terrainH without
  // mapping a storage buffer back to the CPU. Strided because it only has to change when the
  // shell changes.
  function islandStamp(arr, count) {
    let h = 2166136261;
    const n = count * M.VERT_FLOATS;
    for (let i = 0; i < n; i += 7) h = Math.imul(h ^ (arr[i] * 4096), 16777619);
    return ((h >>> 0) * 1048576 + count) % 4294967296;
  }

  // Rebuild and re-upload the island shell after the world was replaced (level load, scripted
  // terrain edit). Never called from the frame loop, and it allocates nothing: mesh.js writes
  // into the reserved array. Returns the new vertex count, or 0 when the shell does not fit.
  function refreshIsland(ren) {
    const s = ren.store;
    const r = M.buildIsland(s.terrainH, GX, GY, s.noisePerm, ren.islandBuf, s.terrainTag);
    if (r.overflow || r.count > ren.islandCap) return 0;
    // The fifth argument counts elements, not bytes - the same form the instance uploads below use.
    ren.gpu.device.queue.writeBuffer(ren.gpu.geomBuf, ren.islandBase * M.VERT_FLOATS * 4,
      r.data, 0, r.count * M.VERT_FLOATS);
    ren.islandCount = r.count;
    ren.islandHash = islandStamp(r.data, r.count);
    return r.count;
  }

  // Which parts let the GPU field set their emissive instead of the CPU: 1 = fluid glow,
  // 2 = heat glow. See src/shaders/common.wgsl (the emissive channel).
  const FIELD_SEL = new Int32Array(16);
  FIELD_SEL[M.PART.PIPE_FLUID] = 1;
  FIELD_SEL[M.PART.COIL] = 2;
  FIELD_SEL[M.PART.MOUTH] = 2;

  // ---- instance writer ---------------------------------------------------------
  // Layout matches AF.LAYOUT.INSTANCE_BYTES: posScale(4) quat(4) misc(4) with
  // misc = (part base vertex, spin phase, emissive factor, material + 1).
  function putInst(a, o, px, py, pz, sc, qx, qy, qz, qw, partBase, phase, emis, mat) {
    a[o] = px; a[o + 1] = py; a[o + 2] = pz; a[o + 3] = sc;
    a[o + 4] = qx; a[o + 5] = qy; a[o + 6] = qz; a[o + 7] = qw;
    a[o + 8] = partBase; a[o + 9] = phase; a[o + 10] = emis; a[o + 11] = mat;
  }

  function attach(gpu, sim, assets) {
    const device = gpu.device;
    const parts = M.buildPartLists();
    const r = {
      sim: sim, gpu: gpu, store: sim.s,
      parts: parts,
      // direction traffic enters a lane cell, refreshed each frame from cellNext
      entry: new Int32Array(NC * 3),
      hasEntry: new Uint8Array(NC),
      q: new Float32Array(4),
      ghostArr: new Float32Array(parts.perKind * IFLOATS),
      nParts: 0, nItems: 0, nClouds: 0, nGhost: 0,
      ghostOn: 0, ghostCell: -1, ghostKind: 0, ghostRot: 0, ghostTintOk: -1,
      islandCount: assets.islandCount, islandBase: assets.islandBase,
      islandBuf: assets.islandBuf, islandCap: assets.islandCap,
      islandHash: islandStamp(assets.islandBuf, assets.islandCount),
      // The cut sits above the brightest cloud sea puff (~1.5 linear) and below every emissive
      // part, so a large bright background cannot add a screen wide veil over the island.
      sunI: 3.40, exposure: 0.95, shadowOn: 1, bloomOn: 1, bloomCut: 1.70, bloomSpread: 2.6,
      bloomGain: 3.2, hazeOn: 1, drawsLast: 0
    };
    // one instance holding the whole island shell: identity transform, own vertex range
    gpu.bufIsland = device.createBuffer({
      size: L.INSTANCE_BYTES, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    const id = new Float32Array(IFLOATS);
    putInst(id, 0, 0, 0, 0, 1, 0, 0, 0, 1, r.islandBase, 0, 0, 0);
    device.queue.writeBuffer(gpu.bufIsland, 0, id);
    gpu.bufGhost = device.createBuffer({
      size: r.parts.perKind * L.INSTANCE_BYTES, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    // The particle pool hands out one billboard per live slot (src/particle.js, R15).
    r.pt = null;
    r.particleOn = 1;
    r.nParticles = 0;
    gpu.bufParticle = device.createBuffer({
      size: (AF.PARTICLE ? AF.PARTICLE.MAX : 1) * L.INSTANCE_BYTES,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    r.store = sim.s;
    setGhostTint(r, true);
    buildClouds(r);
    return r;
  }

  // A jittered billboard field under the island; drift and shading come from the shader.
  function buildClouds(r) {
    const a = r.store.cloudInst, base = -8.5, step = 3.1, cloudBase = r.gpu.partBase[PART.CLOUD];
    let n = 0, row = 0;
    for (let gy = -6; gy < GY + 6 && n < L.MAX_CLOUD_INST; gy += 2) {
      let k = 0;
      for (let gx = -6; gx < GX + 6 && n < L.MAX_CLOUD_INST; gx += 2) {
        const jx = ((row * 37 + k * 91) % 17) * 0.11 - 0.9;
        const jy = ((row * 53 + k * 71) % 13) * 0.13 - 0.8;
        const z = base + ((row * 17 + k * 29) % 23) * 0.24;
        const s = 5.4 + ((row * 11 + k * 7) % 9) * 0.55;
        const o = n * IFLOATS;
        a[o] = gx * step + jx + 16; a[o + 1] = gy * step + jy + 16; a[o + 2] = z; a[o + 3] = s;
        a[o + 4] = 0; a[o + 5] = 0; a[o + 6] = 0; a[o + 7] = 1;
        a[o + 8] = cloudBase; a[o + 9] = 0;
        a[o + 10] = 0.30 + ((row * 3 + k * 5) % 7) * 0.075;      // puff brightness / opacity
        a[o + 11] = ((row * 13 + k * 29) % 11) / 11;             // silhouette seed
        n++; k++;
      }
      row++;
    }
    r.nClouds = n;
  }

  // ---- helpers -----------------------------------------------------------------
  function cellX(c) { return c % GX; }
  function cellY(c) { return ((c / GX) | 0) % GY; }
  function cellZ(c) { return (c / ZS) | 0; }

  // Which way traffic comes into each lane cell: one pass over the cells, no allocation.
  function refreshEntryDirs(r) {
    const s = r.store, en = r.entry, has = r.hasEntry;
    has.fill(0);
    for (let c = 0; c < NC; c++) {
      const n = s.cellNext[c];
      if (n < 0 || s.cellLaneCount[c] === 0) continue;
      const o = n * 3;
      en[o] = cellX(n) - cellX(c); en[o + 1] = cellY(n) - cellY(c); en[o + 2] = cellZ(n) - cellZ(c);
      has[n] = 1;
    }
  }

  // 0..1 how hot a machine is compared with its own cut-out limit.
  function heat01(kind, t) {
    const h = D.HEAT[kind];
    if (!h) return 0;
    let f = (t - D.AMB) / (h.over - D.AMB);
    return f < 0 ? 0 : (f > 1 ? 1 : f);
  }

  // ---- buildings and machines --------------------------------------------------
  function fillParts(r, time) {
    const s = r.store, a = s.partInst, list = r.parts;
    const spin = time * 2.6, slowSpin = time * 0.5;
    let n = 0;
    for (let c = 0; c < NC; c++) {
      const ck = s.cellKind[c];
      const kind = ck & 15;
      if (kind === 0) continue;
      const rot = ck >> 4;
      const count = list.count[kind];
      if (count <= 0 || n + count > L.MAX_PART_INST) continue;
      const px = cellX(c) + 0.5, py = cellY(c) + 0.5, pz = cellZ(c) + 0.5;
      // yaw follows the rotation; a ramp also pitches along its travel direction
      let pitch = 0;
      if (kind === K.RAMP || kind === K.BELT_EL) {
        const t = s.cellNext[c];
        if (t >= 0) pitch = Math.atan2(cellZ(t) - cellZ(c), 1) * (cellZ(t) > cellZ(c) ? -1 : 1);
      }
      M.qEuler(rot * PI * 0.5, 0, pitch, r.q);
      const q = r.q;
      const cosR = Math.cos(rot * PI * 0.5), sinR = Math.sin(rot * PI * 0.5);
      const h1 = heat01(kind, s.cellTemp[c]);
      const producing = (s.cellFlags[c] & FLAG.PRODUCING) !== 0 ? 1 : 0;
      const hot = (s.cellFlags[c] & FLAG.OVERHEAT) !== 0 ? 1 : 0;
      const flow = s.cellFlow[c] > EDGE_CAP ? EDGE_CAP : s.cellFlow[c];
      const fluid = (kind === K.PIPE || kind === K.PUMP) ? s.netFluid[s.fluidNet[c]] : 0;
      const drop = cellZ(c) - s.terrainH[c % ZS];
      for (let i = 0; i < count; i++) {
        const e = (kind * list.perKind + i) * list.entry;
        const part = list.table[e] | 0;
        let mat = list.table[e + 1], emis = 0, phase = 0, scale = list.table[e + 7];
        const sel = FIELD_SEL[part];
        let ox = list.table[e + 2], oy = list.table[e + 3], oz = list.table[e + 4] + BASE_Z[kind];
        switch (part) {
          case PART.ROLLER: phase = spin; break;
          case PART.DRILL: phase = producing ? time * 7.5 : 0.4; break;
          case PART.COIL: phase = slowSpin; emis = h1 * (0.4 + 0.6 * producing); break;
          case PART.RING: phase = slowSpin * 0.6; break;
          case PART.MOUTH: emis = h1 * (0.35 + 0.65 * producing); break;
          case PART.CORE: emis = 0.35 + 0.55 * h1 + 0.10 * Math.sin(time * 3.1); break;
          case PART.PANE: emis = 0.70 + 0.30 * Math.sin(time * 2.2 + px + py); break;
          case PART.CHIMNEY: phase = slowSpin; break;
          case PART.LIFT_CAR:
            oz = (s.cellProg[c] / LIFT_PERIOD) * 1.0 - 0.5 + BASE_Z[kind];
            break;
          case PART.PILLAR:
            scale = drop > 0.7 ? drop : 0.7; oz = 0;
            break;
          case PART.PIPE_FLUID:
            emis = flow / EDGE_CAP;
            mat = fluid === D.FLUID.AETHER ? 8 : 9;
            break;
          case PART.PISTON: phase = flow > 0.01 ? time * 3.4 : 0; break;
          default: break;
        }
        // the part offset is authored in belt space, so it has to turn with the building
        const wx = px + (ox * cosR - oy * sinR);
        const wy = py + (ox * sinR + oy * cosR);
        putInst(a, n * IFLOATS, wx, wy, pz + oz, scale, q[0], q[1], q[2], q[3],
          r.gpu.partBase[part], phase, hot ? emis * 0.3 : emis, mat + 1 + sel * 16);
        n++;
      }
    }
    r.nParts = n;
  }

  // ---- items on the belts ------------------------------------------------------
  function fillItems(r, time, alpha) {
    const s = r.store, a = s.itemInst, en = r.entry, has = r.hasEntry;
    const maxStep = 0.06;                // chute speed / TPS, anything larger is a handover
    let n = 0;
    for (let c = 0; c < NC && n < L.MAX_RENDER_ITEMS; c++) {
      const lane = s.cellLaneCount[c];
      if (lane !== 0) {
        const t = s.cellNext[c];
        let dx, dy, dz;
        if (has[c]) { dx = en[c * 3]; dy = en[c * 3 + 1]; dz = en[c * 3 + 2]; }
        else if (t >= 0) { dx = cellX(t) - cellX(c); dy = cellY(t) - cellY(c); dz = cellZ(t) - cellZ(c); }
        else { dx = 0; dy = 0; dz = 0; }
        const bx = cellX(c) + 0.5, by = cellY(c) + 0.5, bz = cellZ(c) + 0.5;
        for (let k = 0; k < lane; k++) {
          const slot = c * LANES + k;
          const dNow = s.itemDist[slot];
          const dPrev = s.prevDist[slot];
          const step = dNow - dPrev;
          const f = Math.abs(step) > maxStep ? 1 : alpha;
          const d = dPrev + step * f;
          const kind = s.itemKind[slot];
          putInst(a, n * IFLOATS,
            bx + dx * (d - 0.5), by + dy * (d - 0.5), bz + dz * (d - 0.5) + ITEM_LIFT,
            1, 0, 0, 0, 1, r.gpu.partBase[PART.ITEM], 0,
            ITEM_EMI[kind] * (0.75 + 0.25 * Math.sin(time * 4 + bx + by)),
            (ITEM_MAT[kind] || 6) + 1);
          n++;
          if (n >= L.MAX_RENDER_ITEMS) break;
        }
      }
      c++;
    }
    r.nItems = n;
  }

  // the previous tick's distances, so 30 Hz state animates smoothly at 180 Hz
  function snapshotPrev(r) {
    r.store.prevDist.set(r.store.itemDist);
  }

  // ---- ghost preview -----------------------------------------------------------
  function fillGhost(r) {
    const s = r.store, list = r.parts;
    if (r.ghostCell < 0 || !r.ghostOn) { r.nGhost = 0; return 0; }
    const kind = r.ghostKind & 15, rot = r.ghostRot;
    const count = list.count[kind];
    if (count <= 0) { r.nGhost = 0; return 0; }
    const c = r.ghostCell;
    const px = cellX(c) + 0.5, py = cellY(c) + 0.5, pz = cellZ(c) + 0.5;
    M.qEuler(rot * PI * 0.5, 0, 0, r.q);
    const cosR = Math.cos(rot * PI * 0.5), sinR = Math.sin(rot * PI * 0.5);
    for (let i = 0; i < count; i++) {
      const e = (kind * list.perKind + i) * list.entry;
      const ox = list.table[e + 2], oy = list.table[e + 3], oz = list.table[e + 4] + BASE_Z[kind];
      putInst(r.ghostArr, i * IFLOATS, px + ox * cosR - oy * sinR, py + ox * sinR + oy * cosR,
        pz + oz, 1, r.q[0], r.q[1], r.q[2], r.q[3],
        r.gpu.partBase[list.table[e] | 0], 0, 0,
        list.table[e + 1] + 1 + FIELD_SEL[list.table[e] | 0] * 16);
    }
    r.gpu.device.queue.writeBuffer(r.gpu.bufGhost, 0, r.ghostArr, 0, count * IFLOATS);
    r.nGhost = count;
    return count;
  }

  // ---- particles (R15) ----------------------------------------------------------
  // Emission, motion and the instance write for the smoke / spark / ember pool. The pool runs on
  // the game clock passed in as pdt, which is zero while the world is frozen, so R13 keeps
  // comparing identical frames. Emission reads the machine list of the live simulation and writes
  // nothing to it, so determinism and the rewind journal stay untouched.
  function fillParticles(r, pdt) {
    const p = r.pt;
    if (!p || r.particleOn <= 0) { r.nParticles = 0; return 0; }
    if (pdt > 0) AF.PARTICLE.emit(p, r.store, pdt);   // a still clock also emits nothing
    AF.PARTICLE.update(p, pdt);
    r.nParticles = AF.PARTICLE.write(p, p.inst, r.gpu.partBase[PART.PUFF]);
    return r.nParticles;
  }

  // ---- acceptance probes --------------------------------------------------------
  // Where the first instance of a part ended up in the world (x, y, z) or null. The acceptance
  // probes use this instead of assuming where a scene placed a building: R08 measures the bloom
  // around the reactor core, and the core is only in the instance list if a reactor is standing.
  function partAnchor(r, partId) {
    const base = r.gpu.partBase[partId], a = r.store.partInst;
    for (let i = 0; i < r.nParts; i++) {
      const o = i * IFLOATS;
      if (a[o + 8] === base) return [a[o], a[o + 1], a[o + 2]];
    }
    return null;
  }

  // The first cell holding a building of that kind, straight out of the machine list. A scene
  // builder may have written cellKind itself, so this is more reliable than a cached cell.
  function findCell(r, kind) {
    const s = r.store, lm = s.listMachine, n = s.listCount[2];
    for (let i = 0; i < n; i++) if ((s.cellKind[lm[i]] & 15) === kind) return lm[i];
    return -1;
  }

  // ---- uniforms ----------------------------------------------------------------
  function uploadScene(r, cam, time) {
    const gpu = r.gpu, sc = gpu.scene;
    sc.set(cam.viewProj, 0);
    sc.set(cam.invViewProj, 16);
    sc.set(cam.sunViewProj, 32);
    sc[48] = cam.eye[0]; sc[49] = cam.eye[1]; sc[50] = cam.eye[2]; sc[51] = AF.CAMERA.FOV;
    sc[52] = cam.sunDir[0]; sc[53] = cam.sunDir[1]; sc[54] = cam.sunDir[2]; sc[55] = r.sunI;
    sc[56] = cam.right[0]; sc[57] = cam.right[1]; sc[58] = cam.right[2]; sc[59] = AF.CAMERA.NEAR;
    sc[60] = cam.up[0]; sc[61] = cam.up[1]; sc[62] = cam.up[2]; sc[63] = AF.CAMERA.FAR;
    sc[64] = time; sc[65] = (2 * cam.sunSpan) / AF.GPU.SHADOW;
    sc[66] = r.shadowOn; sc[67] = r.exposure;
    sc[68] = r.bloomOn; sc[69] = r.bloomCut; sc[70] = r.bloomSpread; sc[71] = r.bloomGain;
    // scene.params.w is the bloom strength; the haze reads its own constants (binding 15)
    AF.GPU.uploadScene(gpu);
  }

  function setGhostTint(r, ok) {
    const gpu = r.gpu;
    if (ok === r.ghostTintOk) return;
    r.ghostTintOk = ok;
    AF.GPU.uploadMaterials(gpu, M.MATERIALS, AMBIENT, FOG, ok ? GHOST_OK : GHOST_BAD);
  }

  // One full screen pass of the post chain. A module level helper instead of a closure, because
  // the frame path must not allocate (rule 1.6).
  function fsPass(d, enc, name, desc, group, pipeline) {
    d.begin(name, enc.beginRenderPass(desc));
    d.inner.setBindGroup(0, group);
    d.inner.setPipeline(pipeline);
    d.draw(3);
    d.end();
  }

  // ---- one frame ---------------------------------------------------------------
  function frame(r, cam, time, alpha, pdt) {
    const gpu = r.gpu, device = gpu.device, q = device.queue, d = gpu.draws;
    const ts = gpu.ts;
    // P01: read back what the query set produced a few frames ago before anything new is issued.
    r.tsSlot = -1;
    if (ts) { ts.frameNow++; if (ts.on > 0) ts.drain(gpu.perf); }
    refreshEntryDirs(r);
    fillParts(r, time);
    fillItems(r, time, alpha);
    const nParticles = fillParticles(r, pdt || 0);
    fillGhost(r);
    uploadScene(r, cam, time);

    q.writeBuffer(gpu.bufPart, 0, r.store.partInst, 0, r.nParts * IFLOATS);
    q.writeBuffer(gpu.bufItem, 0, r.store.itemInst, 0, r.nItems * IFLOATS);
    q.writeBuffer(gpu.bufCloud, 0, r.store.cloudInst, 0, r.nClouds * IFLOATS);
    if (nParticles > 0) q.writeBuffer(gpu.bufParticle, 0, r.pt.inst, 0, nParticles * IFLOATS);

    d.frame = 0;
    const enc = device.createCommandEncoder();
    // A resolve slot for this frame, or -1 when the ring is still full (P01 counts those frames).
    // The opening stamp goes into the first pass that frame has (the shadow pass, or the depth
    // prepass when shadows are off) and the closing one into the composite pass, so the measured
    // span runs from the first thing the GPU does to the last.
    let tsSlot = -1, tsBegan = 0;
    if (ts && ts.on > 0) {
      tsSlot = ts.pick(ts.frameNow);
      r.tsSlot = tsSlot;
    }

    // The field advances first (3 compute passes, four dispatches) so every pass below reads
    // the values this frame produced, and never the buffer a dispatch is writing.
    AF.FIELD.step(gpu.field, enc);

    if (r.shadowOn) {
      d.begin('shadow', enc.beginRenderPass(gpu.descShadow));
      if (tsSlot >= 0) { d.inner.writeTimestamp(ts.set, 0); tsBegan = 1; }
      d.inner.setBindGroup(0, gpu.bgShadow);      // binding 2 must not be the live depth target
      d.inner.setIndexBuffer(gpu.indexBuf, 'uint16');
      d.inner.setPipeline(gpu.pipes.shadowParts);
      d.inner.setVertexBuffer(0, gpu.bufPart);
      d.drawIndexed(gpu.indexCount, r.nParts);
      d.inner.setVertexBuffer(0, gpu.bufItem);
      d.drawIndexed(gpu.indexCount, r.nItems);
      d.inner.setPipeline(gpu.pipes.shadowRock);   // same displacement as in the scene pass
      d.inner.setVertexBuffer(0, gpu.bufIsland);
      d.draw(r.islandCount);
      d.end();
    }

    // Depth prepass (plan 8, pass 4): the island, the buildings and the items once more into the
    // single sampled depth texture the heat haze pass reads.
    d.begin('depthPre', enc.beginRenderPass(gpu.descDepthPre));
    if (tsSlot >= 0 && tsBegan === 0) { d.inner.writeTimestamp(ts.set, 0); tsBegan = 1; }
    d.inner.setBindGroup(0, gpu.bgWrite);
    d.inner.setIndexBuffer(gpu.indexBuf, 'uint16');
    d.inner.setPipeline(gpu.pipes.depthRock);     // same displacement as in the colour pass
    d.inner.setVertexBuffer(0, gpu.bufIsland);
    d.draw(r.islandCount);
    d.inner.setPipeline(gpu.pipes.depthParts);
    d.inner.setVertexBuffer(0, gpu.bufPart);
    d.drawIndexed(gpu.indexCount, r.nParts);
    d.inner.setVertexBuffer(0, gpu.bufItem);
    d.drawIndexed(gpu.indexCount, r.nItems);
    d.end();

    d.begin('sky', enc.beginRenderPass(gpu.descSky));
    d.inner.setBindGroup(0, gpu.bgWrite);         // this pass writes hdr, so it must not sample it
    d.inner.setPipeline(gpu.pipes.sky);
    d.draw(3);
    d.end();

    d.begin('scene', enc.beginRenderPass(gpu.descScene));
    d.inner.setBindGroup(0, gpu.bgWrite);
    d.inner.setIndexBuffer(gpu.indexBuf, 'uint16');
    d.inner.setPipeline(gpu.pipes.opaque);
    d.inner.setVertexBuffer(0, gpu.bufIsland);
    d.draw(r.islandCount);
    d.inner.setVertexBuffer(0, gpu.bufPart);
    d.drawIndexed(gpu.indexCount, r.nParts);
    d.inner.setVertexBuffer(0, gpu.bufItem);
    d.drawIndexed(gpu.indexCount, r.nItems);
    d.inner.setPipeline(gpu.pipes.cloud);
    d.inner.setVertexBuffer(0, gpu.bufCloud);
    d.draw(6, r.nClouds);                            // the cloud quad is two triangles
    // R15: the whole particle pool in one draw. Always issued, empty pool included, so the pass
    // layout cannot change between frames - the same discipline the haze pass follows above.
    d.inner.setPipeline(gpu.pipes.particles);
    d.inner.setVertexBuffer(0, gpu.bufParticle);
    d.draw(6, nParticles);
    if (r.nGhost > 0) {
      d.inner.setPipeline(gpu.pipes.ghost);
      d.inner.setVertexBuffer(0, gpu.bufGhost);
      d.drawIndexed(gpu.indexCount, r.nGhost);
    }
    d.end();

    // Bloom: threshold, two separable blurs at quarter size, two wider ones back at half size.
    // The chain ping-pongs between two textures per size, so no pass reads its own target.
    if (r.bloomOn > 0) {
      fsPass(d, enc, 'bloomBright', gpu.descBloom0, gpu.bgRead, gpu.pipes.bloomBright);
      fsPass(d, enc, 'bloomDownH', gpu.descSmall0, gpu.bgBloom0, gpu.pipes.bloomDownH);
      fsPass(d, enc, 'bloomDownV', gpu.descSmall1, gpu.bgBloomS0, gpu.pipes.bloomDownV);
      fsPass(d, enc, 'bloomUpH', gpu.descBloom1, gpu.bgBloomS1, gpu.pipes.bloomUpH);
      fsPass(d, enc, 'bloomUpV', gpu.descBloom0, gpu.bgBloom1, gpu.pipes.bloomUpV);
    }

    // Heat haze (plan 8, pass 13): always one draw so the pass layout cannot change between
    // frames. With the haze off the same pass copies the frame through instead of displacing it,
    // which is what R09 compares against.
    fsPass(d, enc, 'distort', gpu.descDistort, gpu.bgDistort,
      r.hazeOn > 0 ? gpu.pipes.haze : gpu.pipes.hazeOff);

    gpu.descPost.colorAttachments[0].view = gpu.ctx.getCurrentTexture().createView();
    d.begin('composite', enc.beginRenderPass(gpu.descPost));
    // The composite reads the hazed frame; with the haze off it reads the HDR resolve directly.
    d.inner.setBindGroup(0, r.hazeOn > 0 ? gpu.bgCompositeDist : gpu.bgComposite);
    d.inner.setPipeline(gpu.pipes.composite);
    d.draw(3);
    // The measured span closes with the last pass of the frame and is resolved into the ring
    // slot this frame claimed; ts.drain reads it back a few frames later (P01).
    // The second stamp closes the span at the end of the last pass of the frame.
    if (tsSlot >= 0 && tsBegan === 1) d.inner.writeTimestamp(ts.set, 1);
    d.end();
    if (tsSlot >= 0) {
      if (tsBegan === 1) {
        // Both stamps go into the ring slot and one copy moves them to the buffer the CPU is
        // allowed to map; ts.drain reads them back a few frames later (P01).
        enc.resolveQuerySet(ts.set, 0, 2, ts.res[tsSlot], 0);
        enc.copyBufferToBuffer(ts.res[tsSlot], 0, ts.buf[tsSlot], 0, 16);
      } else ts.state[tsSlot] = 0;              // nothing written: hand the slot straight back
    }


    device.queue.submit([enc.finish()]);
    d.close();
    AF.FIELD.frameClose(gpu.field);
    gpu.calls.close();                  // one frame of the Z07 whitelist ledger
    r.drawsLast = d.frame;
  }

  const RENDER = {
    makeAssets: makeAssets, attach: attach, frame: frame, snapshotPrev: snapshotPrev,
    refreshIsland: refreshIsland, islandStamp: islandStamp,
    partAnchor: partAnchor, findCell: findCell,
    setGhostTint: setGhostTint, BASE_Z: BASE_Z, ITEM_LIFT: ITEM_LIFT
  };
  AF.RENDER = RENDER;
  if (typeof module !== 'undefined' && module.exports) module.exports = RENDER;
})();
