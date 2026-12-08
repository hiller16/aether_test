(function () {
  'use strict';
  // GPU field (plan 7.4): the fluid and heat fields that make the pipe runs glow and the air
  // above a hot machine shimmer. Everything is allocated here at boot; the frame loop only runs
  // dispatches and one writeBuffer per tick.
  //
  // The field is decoration. Game numbers stay on the CPU, so nothing on the simulation path
  // ever maps a field buffer back (G04 asserts the counter is zero); only test hooks read back.
  //
  // A frame runs four dispatches over 3 compute passes (plan 8, passes 5..7). Each dispatch
  // reads one buffer and writes the other, so the finished data lands back in bufA every frame
  // and the render bind groups only ever have to point at bufA.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS;
  const NC = L.NC, VF = 4;                       // one voxel per logic cell, four floats
  const FLOATS = NC * VF;                        // 32,768 float
  const BYTES = FLOATS * 4;                      // 131,072 B per buffer, 262,144 B for both
  const UPL_FLOATS = L.SIM_UPLOAD_FLOATS;        // 24,576 float = 98,304 B per tick
  const UPL_BYTES = UPL_FLOATS * 4;

  // Field coefficients (docs/plans/02-m3-gpu-field.md). heatDiff is picked with a CPU copy of the
  // iteration (_scratch/coef.js, retired): after ten steps the neighbour has to sit clearly above
  // 0.1x the source while four cells away is below 0.01x (G02). 0.15 only made 0.12x, so the
  // diffusion is 0.45, which gives 0.198x and 5.7e-4x: two times the lower bound, seventeen times
  // under the upper one.
  const HEAT_DIFF = 0.45, HEAT_DECAY = 0.010, HEAT_FORCE = 0.45;
  const FLUID_DIFF = 0.045, FLUID_INJECT = 0.10, FLUID_DECAY = 0.020, FLUID_ADV = 0.12;
  const FLOW_REF = D.EDGE_CAP;                   // 60 u/s caps one pipe edge
  // One full unit of the heat field is HEAT_NORM degrees above ambient, which is where a running
  // furnace sits. A machine hotter than that (a reactor cut-out is 85) clamps to 1.2 in csHeat.
  const HEAT_REF = 60;
  // Haze: HAZE_GAIN is the number of pixels a gradient of one glow per metre is worth, HAZE_REACH
  // how far back along the ray the walk goes, HAZE_FOOT how far apart the two gradient reads sit
  // and HAZE_CUT the glow a voxel needs before it is allowed to bend anything.
  // 40 pixels smeared the whole island (reviewed on a contact sheet: the frame read as fogged),
  // 8 keeps the shimmer where the gradient actually is.
  const HAZE_GAIN = 8.0, HAZE_REACH = 1.6, HAZE_CUT = 0.04, HAZE_FOOT = 0.7;
  const META = 20;                               // five vec4 slots
  // The 6 face neighbour index offsets of the logic grid (x + 32 * (y + 32 * z))
  const NB_OFF = [1, -1, L.GRID_X, -L.GRID_X, D.Z_STRIDE, -D.Z_STRIDE];

  // The metadata the compute shaders read. Kept as one Float32Array so a coefficient can be
  // retuned from a test without rebuilding anything.
  function writeMeta(f) {
    f.gpu.device.queue.writeBuffer(f.metaBuf, 0, f.meta);
  }

  function create(gpu) {
    const device = gpu.device;
    // A MAP_READ buffer may only also be COPY_DST, so the two compute buffers stay pure storage
    // and a third one is the window the acceptance probes copy fieldA into and read back.
    const sb = (size) => device.createBuffer({
      size: size,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC
    });
    const f = {
      gpu: gpu,
      bufA: sb(BYTES), bufB: sb(BYTES),
      rdBuf: device.createBuffer({ size: BYTES, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }),
      upBuf: sb(UPL_BYTES),
      metaBuf: device.createBuffer({
        size: META * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      }),
      up: gpu.simUpload,                         // the SoA array from src/layout.js
      zero: new Float32Array(FLOATS),            // read-back scratch, allocated once
      stall: new Uint8Array(NC),                 // test mask: force the uploaded flow to 0
      meta: new Float32Array(META),
      workgroup: 8, groups: NC / 8,
      wgSizes: [8, 16, 64],
      passes: 0, dispatches: 0, steps: 0, uploads: 0, uploadBytes: 0,
      frames: 0, framePasses: 0, frameDispatches: 0,
      minPasses: 0, maxPasses: 0, minDispatches: 0, maxDispatches: 0,
      mapAsync: 0, checksum: 0, paused: 0,
      statsFrames: 0, lastChecksum: 0, lastValues: null
    };
    // 8192 / 8 == 1024, so every allowed workgroup size divides the grid exactly.
    const m = f.meta;
    m[0] = L.GRID_X; m[1] = L.GRID_Y; m[2] = L.GRID_Z; m[3] = NC;
    m[4] = HEAT_DIFF; m[5] = HEAT_DECAY; m[6] = HEAT_FORCE; m[7] = D.AMB;
    m[8] = FLUID_DIFF; m[9] = FLUID_INJECT; m[10] = FLUID_DECAY; m[11] = FLUID_ADV;
    m[12] = FLOW_REF; m[13] = HEAT_REF; m[14] = HAZE_GAIN; m[15] = 0;
    m[16] = HAZE_REACH; m[17] = HAZE_CUT; m[18] = HAZE_FOOT; m[19] = 0;
    writeMeta(f);
    qWrite(gpu, f.upBuf, f.up);

    const mk = (entry) => device.createComputePipeline({
      layout: gpu.pipelineLayout,
      compute: { module: device.createShaderModule({ code: AF.SHADERS.field }), entryPoint: entry }
    });
    f.plFluid = mk('csFluid');
    f.plHeat = mk('csHeat');
    f.plEmit = mk('csEmit');

    // Two compute bind groups: A reads into B and B reads into A. The render bind groups bind
    // bufA read-only at 12, so the four dispatches of a frame have to end where they started.
    f.bgAB = gpu.makeBG(gpu.dummyDepthView, gpu.dummyHdrView, null, f.bufA, f.bufB, f.upBuf, f.metaBuf);
    f.bgBA = gpu.makeBG(gpu.dummyDepthView, gpu.dummyHdrView, null, f.bufB, f.bufA, f.upBuf, f.metaBuf);
    f.descFluid = { label: 'fluidStep' };
    f.descHeat = { label: 'heatStep' };
    f.descEmit = { label: 'emit' };
    // Chromium renamed dispatchCompute to dispatchWorkgroups; bind whichever this build has so
    // the frame path never looks a method up per dispatch.
    f.workgroupCount = (typeof GPUComputePassEncoder !== 'undefined' &&
      GPUComputePassEncoder.prototype.dispatchWorkgroups)
      ? function (p, n) { p.dispatchWorkgroups(n); }
      : function (p, n) { p.dispatchCompute(n); };
    f.lastValues = new Float32Array(FLOATS);
    return f;
  }

  function qWrite(gpu, buf, data) {
    gpu.device.queue.writeBuffer(buf, 0, data);
  }

  // ---- per tick ---------------------------------------------------------------
  // Pack the 3 CPU values every cell has into the single upload buffer and hand it over
  // (G05 counts this call and its size). No allocation: the loop only writes floats.
  // HOT-BEGIN: runs 30 times a second from the game loop.
  function pack(f, s) {
    const up = f.up, stall = f.stall;
    for (let c = 0; c < NC; c++) {
      const o = c * 3;
      up[o] = s.cellFluid[c];
      up[o + 1] = s.cellTemp[c];
      up[o + 2] = stall[c] !== 0 ? 0 : s.cellFlow[c];
    }
    f.gpu.device.queue.writeBuffer(f.upBuf, 0, up);
    f.uploads++;
    f.uploadBytes = UPL_BYTES;
  }
  function upload(f, s) {
    if (f.paused === 0) pack(f, s);
  }
  // HOT-END

  // ---- per frame --------------------------------------------------------------
  // 3 compute passes, four dispatches: two fluid substeps, one heat step, one emit.
  // Chromium renamed dispatchCompute to dispatchWorkgroups, so the name is resolved at boot.
  function dispatch(f, enc) {
    const wg = f.workgroupCount;
    let p = enc.beginComputePass(f.descFluid);
    p.setPipeline(f.plFluid); p.setBindGroup(0, f.bgAB); wg(p, f.groups); p.end();
    p = enc.beginComputePass(f.descFluid);
    p.setPipeline(f.plFluid); p.setBindGroup(0, f.bgBA); wg(p, f.groups); p.end();
    p = enc.beginComputePass(f.descHeat);
    p.setPipeline(f.plHeat); p.setBindGroup(0, f.bgAB); wg(p, f.groups); p.end();
    p = enc.beginComputePass(f.descEmit);
    p.setPipeline(f.plEmit); p.setBindGroup(0, f.bgBA); wg(p, f.groups); p.end();
    f.passes += 4; f.dispatches += 4; f.steps++;
    f.framePasses += 4; f.frameDispatches += 4;
  }

  function step(f, enc) {
    if (f.paused) return;
    dispatch(f, enc);
  }

  // close() runs once per rendered frame so G01 can assert on every frame, not an average.
  function frameClose(f) {
    f.frames++;
    if (f.minPasses === 0 || f.framePasses < f.minPasses) f.minPasses = f.framePasses;
    if (f.framePasses > f.maxPasses) f.maxPasses = f.framePasses;
    if (f.minDispatches === 0 || f.frameDispatches < f.minDispatches) f.minDispatches = f.frameDispatches;
    if (f.frameDispatches > f.maxDispatches) f.maxDispatches = f.frameDispatches;
    f.statsFrames = f.frames;
    f.framePasses = 0; f.frameDispatches = 0;
  }

  // ---- read back --------------------------------------------------------------
  // The one place a field buffer is mapped. Calls go through the wrapped mapAsync so a test can
  // tell a production read back from a hook read back; the counter only moves while reading.
  function readA(f, cb) {
    const device = f.gpu.device;
    const enc = device.createCommandEncoder();
    enc.copyBufferToBuffer(f.bufA, 0, f.rdBuf, 0, BYTES);
    device.queue.submit([enc.finish()]);
    device.mapAsyncWrap(f.rdBuf, 0, BYTES).then(() => {
      const view = f.rdBuf.getMappedRange();
      const out = new Float32Array(view.slice(0));
      f.rdBuf.unmap();
      cb(out);
    }, () => cb(null));
  }

  // Sum of every voxel component, truncated to an integer that survives a JSON round trip.
  // Two runs of the same field have to produce the same number (G06).
  function sumOf(a) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i];
    return Math.round(s * 1000) / 1000;
  }

  // ---- test hooks -------------------------------------------------------------
  // The acceptance probes (docs/acceptance.md G01..G06, Z03, Z04) drive the field by hand, so
  // everything they need is a plain function on one object built once at boot. Allocation here is
  // fine: the frame path never touches it.
  function hooks(f, sim) {
    const gpu = f.gpu, device = gpu.device;
    const h = {
      // G01: the per frame counters, and whether the field is actually non zero
      stats: function () {
        return {
          frames: f.frames, passes: f.passes, dispatches: f.dispatches, steps: f.steps,
          minPasses: f.minPasses, maxPasses: f.maxPasses,
          minDispatches: f.minDispatches, maxDispatches: f.maxDispatches,
          uploads: f.uploads, uploadBytes: f.uploadBytes, workgroup: f.workgroup,
          bytes: BYTES, paused: f.paused, tick: sim ? sim.tick : 0,
          mapCalls: device.mapCalls, mapCallsAll: device.mapCallsAll,
          checksum: f.lastChecksum,
          creates: device.counters, draws: gpu.draws.frame
        };
      },
      // Read the whole of fieldA back. This is a hook read, so it goes through mapAsyncWrap and
      // the counter only moves while the acceptance window (mapStart) is open.
      checksum: function () {
        return new Promise(function (res) {
          readA(f, function (a) { res(a ? sumOf(a) : -1); });
        });
      },
      // The four channels of the given voxel indices, plus the whole field checksum
      values: function (cells) {
        return new Promise(function (res) { values(f, cells, res); });
      },
      // Take the field out of the frame loop and start from a known state. pairs is
      // [[cell, degrees], ...] and only sets the uploaded boundary temperature.
      reset: function (pairs) { reset(f, pairs, 1); return 1; },
      step: function (n) { stepNow(f, n); return f.steps; },
      // Advance the field and the boundary conditions together, out of the frame loop (G03)
      run: function (n) {
        for (let i = 0; i < n; i++) { pack(f, sim.s); stepNow(f, 1); }
        return f.steps;
      },
      // Run the per tick upload once against the live world (G03 lights a real pipe run)
      upload: function () { upload(f, sim.s); return f.uploads; },
      // Force the uploaded flow of one cell to zero without touching the simulation
      stall: function (cell, on) { f.stall[cell] = on ? 1 : 0; return f.stall[cell]; },
      unstallAll: function () { f.stall.fill(0); return 1; },
      setWorkgroup: function (n) { return setWorkgroup(f, n) ? f.workgroup : -1; },
      setHaze: function (gain, reach, cut) { setHaze(f, gain, reach, cut); return f.meta[14]; },
      setMeta: function (i, v) { setMeta(f, i, v); return f.meta[i]; },
      // Test only: point the haze pass at another depth texture so a probe can tell a broken
      // depth resolve apart from a broken depth read.
      bindDepth: function (view) {
        f.gpu.bgDistort = f.gpu.makeBG(view, f.gpu.hdrView);
        return f.gpu.bgDistort ? 'ok' : 'no';
      },
      features: function () {
        const out = [];
        f.gpu.device.features.forEach((k) => out.push(k));
        return out.join(' ');
      },
      live: function (on) { f.paused = on ? 0 : 1; return f.paused; },
      // G04/G05: open a measurement window on the production path. Nothing inside it may map.
      mapStart: function () {
        device.mapCalls = 0; device.mapCallsAll = 0; device.mapCounting = 1;
        h.tickAt = sim.tick; h.uploadAt = f.uploads; h.timeAt = performance.now();
        return sim.tick;
      },
      mapStop: function () {
        device.mapCounting = 0;
        return { mapCalls: device.mapCalls, mapCallsAll: device.mapCallsAll,
          ms: performance.now() - h.timeAt,
          ticks: sim.tick - h.tickAt, uploads: f.uploads - h.uploadAt, uploadBytes: f.uploadBytes };
      },
      // Z04: the create* counters, so a test can snapshot them and demand that they stop moving
      creates: function () { return device.counters; },
      // Z03: the two memory sources Chrome offers. measureUserAgentSpecificMemory needs a
      // cross-origin isolated page, usedJSHeapSize needs --enable-precise-memory-info.
      heap: function () {
        const p = globalThis.performance;
        if (p && p.measureUserAgentSpecificMemory) {
          return p.measureUserAgentSpecificMemory().then(function (m) { return m.bytes; },
            function () { return p.memory ? p.memory.usedJSHeapSize : -1; });
        }
        return Promise.resolve(p && p.memory ? p.memory.usedJSHeapSize : -1);
      },
  // A pipe pair the acceptance test can stall: two adjacent cells that both carry flow, the
  // second one with enough lit neighbours of its own to stay bright (G03).
      pipePair: function () {
        const s = sim.s, flow = s.cellFlow;
        const xOf = (c) => c % L.GRID_X;
        const yOf = (c) => ((c / L.GRID_X) | 0) % L.GRID_Y;
        for (let c = 0; c < NC; c++) {
          if (flow[c] < 30) continue;
          const x = xOf(c), y = yOf(c);
          for (let k = 0; k < 6; k++) {
            // the partner must stay inside the same row / plane, an index step is not a neighbour
            if ((k === 0 && x === L.GRID_X - 1) || (k === 1 && x === 0) ||
                (k === 2 && y === 0) || (k === 3 && y === L.GRID_Y - 1)) continue;
            const p = c + NB_OFF[k];
            if (p < 0 || p >= NC || flow[p] < 30) continue;
            let nb = 0;
            for (let j = 0; j < 6; j++) {                // the partner's own supply, not c
              if (j === (k + (k & 1 ? -1 : 1))) continue;
              const o = p + NB_OFF[j];
              if (o >= 0 && o < NC && flow[o] >= 30) nb++;
            }
            if (nb >= 1) return [c, p];
          }
        }
        return null;
      },
      // The hottest machine cell and its neighbours, so a visual probe can frame the heat (R09)
      hotCell: function () {
        const t = sim.s.cellTemp;
        let best = 0, bi = 0;
        for (let c = 0; c < NC; c++) if (t[c] > best) { best = t[c]; bi = c; }
        return [bi, best, (bi % L.GRID_X) + 0.5,
          (((bi / L.GRID_X) | 0) % L.GRID_Y) + 0.5, ((bi / D.Z_STRIDE) | 0) + 0.5];
      },
      // The world position of a cell centre, so a test can point the camera at it (same mapping
      // as hotCell and as the instance positions in src/render.js).
      cellWorld: function (c) {
        return [(c % L.GRID_X) + 0.5,
          (((c / L.GRID_X) | 0) % L.GRID_Y) + 0.5,
          ((c / D.Z_STRIDE) | 0) + 0.5];
      },
    };
    return h;
  }

  // While paused the frame loop stops stepping, so the caller owns the field clock.
  function reset(f, pairs, paused) {
    const q = f.gpu.device.queue;
    q.writeBuffer(f.bufA, 0, f.zero);
    q.writeBuffer(f.bufB, 0, f.zero);
    f.up.fill(0);
    if (pairs) for (let i = 0; i < pairs.length; i++) {
      f.up[pairs[i][0] * 3 + 1] = pairs[i][1];
    }
    q.writeBuffer(f.upBuf, 0, f.up);
    f.steps = 0;
    f.paused = paused === undefined ? 1 : paused;
  }

  // Run the same four dispatches outside the frame loop (G02, G06).
  function stepNow(f, n) {
    const device = f.gpu.device;
    for (let i = 0; i < n; i++) {
      const enc = device.createCommandEncoder();
      dispatch(f, enc);
      device.queue.submit([enc.finish()]);
    }
  }

  // Rebuild the 3 compute pipelines at another workgroup size (G06). Test only: this is the
  // one place a pipeline is created after boot.
  function setWorkgroup(f, size) {
    if (f.wgSizes.indexOf(size) < 0) return false;
    const device = f.gpu.device;
    const code = AF.SHADERS.field.replace('const WORKGROUP : u32 = 8u;',
      'const WORKGROUP : u32 = ' + size + 'u;');
    const mod = device.createShaderModule({ code: code });
    const mk = (entry) => device.createComputePipeline({
      layout: f.gpu.pipelineLayout,
      compute: { module: mod, entryPoint: entry }
    });
    if (f.plFluid.destroy) f.plFluid.destroy();
    if (f.plHeat.destroy) f.plHeat.destroy();
    if (f.plEmit.destroy) f.plEmit.destroy();
    if (f.wgMod && f.wgMod.destroy) f.wgMod.destroy();
    f.wgMod = mod;
    f.plFluid = mk('csFluid'); f.plHeat = mk('csHeat'); f.plEmit = mk('csEmit');
    f.workgroup = size;
    f.groups = NC / size;
    return true;
  }

  // values(cells) reads the four channels of the given voxel indices.
  function values(f, cells, cb) {
    readA(f, (a) => {
      if (!a) { cb(null); return; }
      f.lastChecksum = sumOf(a);
      const out = [];
      for (let i = 0; i < cells.length; i++) {
        const o = cells[i] * VF;
        out.push([a[o], a[o + 1], a[o + 2], a[o + 3]]);
      }
      cb(out);
    });
  }

  // Retune a metadata slot without rebuilding anything. The acceptance probe uses this to find a
  // haze strength that is clearly visible, and a test that changes a field coefficient would
  // otherwise have to hard code the number twice.
  function setMeta(f, i, v) {
    f.meta[i] = v;
    writeMeta(f);
  }

  // The haze knobs: gain (how far a hot patch moves the sample), reach (how far back along
  // the ray the field is walked) and cut (how hot it has to be before it displaces anything).
  function setHaze(f, gain, reach, cut) {
    if (gain !== undefined) f.meta[14] = gain;
    if (reach !== undefined) f.meta[16] = reach;
    if (cut !== undefined) f.meta[17] = cut;
    writeMeta(f);
  }

  const FIELD = {
    create: create, upload: upload, step: step, frameClose: frameClose,
    dispatch: dispatch, readA: readA, values: values, sumOf: sumOf,
    reset: reset, stepNow: stepNow, setWorkgroup: setWorkgroup,
    setMeta: setMeta, setHaze: setHaze, hooks: hooks,
    BYTES: BYTES, UPL_BYTES: UPL_BYTES, VF: VF,
    HEAT_DIFF: HEAT_DIFF, FLUID_DECAY: FLUID_DECAY, HEAT_REF: HEAT_REF,
    HAZE_GAIN: HAZE_GAIN, HAZE_REACH: HAZE_REACH, HAZE_CUT: HAZE_CUT
  };
  AF.FIELD = FIELD;
  if (typeof module !== 'undefined' && module.exports) module.exports = FIELD;
})();
