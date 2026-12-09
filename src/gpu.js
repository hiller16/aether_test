(function () {
  'use strict';
  // WebGPU resources: device, buffers, textures, samplers, pipelines, bind groups.
  // Everything is created here, once, at boot; the frame loop only mutates the preallocated
  // pass descriptors (plan section 8).
  const AF = globalThis.AF, L = AF.LAYOUT, M = AF.MESH;
  const W = 1920, H = 1200, SAMPLES = 4, SHADOW = 2048;

  // Wraps a render pass encoder so every draw family call is counted (R03). The wrapper object
  // itself is reused: beginRenderPass swaps the inner pass it forwards to.
  function makeCounter() {
    const c = { total: 0, frame: 0, frames: 0, min: 0, max: 0, byPass: {}, current: '' };
    c.begin = function (name, pass) { c.current = name; c.inner = pass; return c; };
    c.draw = function (vc, ic, first, base) {
      c.total++; c.frame++; c.byPass[c.current] = (c.byPass[c.current] || 0) + 1;
      c.inner.draw(vc, ic, first, base);
    };
    c.drawIndexed = function (ic, inst, first, base, vi) {
      c.total++; c.frame++; c.byPass[c.current] = (c.byPass[c.current] || 0) + 1;
      c.inner.drawIndexed(ic, inst, first, base, vi);
    };
    c.end = function () { c.inner.end(); };
    // close() runs once per frame so R03 can assert on the worst frame, not an average
    c.close = function () {
      c.frames++;
      if (c.min === 0 || c.frame < c.min) c.min = c.frame;
      if (c.frame > c.max) c.max = c.frame;
    };
    c.reset = function () {
      c.total = 0; c.frames = 0; c.min = 0; c.max = 0;
      for (const k in c.byPass) delete c.byPass[k];
    };
    return c;
  }

  // Z07: the calls a frame has to make anyway. Each one sits on a short whitelist, so the WebGPU
  // traffic of a frame is a measured number rather than an excuse. Anything else that creates an
  // object has to show up in device.counters (Z04) and stop once the world is warm.
  function makeCalls() {
    const c = { frame: 0, frames: 0, min: 0, max: 0, total: 0, byName: {} };
    c.hit = function (name) {
      c.frame++;
      c.total++;
      c.byName[name] = (c.byName[name] || 0) + 1;
    };
    c.close = function () {
      c.frames++;
      if (c.min === 0 || c.frame < c.min) c.min = c.frame;
      if (c.frame > c.max) c.max = c.frame;
      c.frame = 0;
    };
    c.reset = function () {
      c.total = 0; c.frames = 0; c.min = 0; c.max = 0; c.frame = 0;
      for (const k in c.byName) delete c.byName[k];
    };
    return c;
  }

  // The two pass openers live on the encoder prototype, so they are patched once for the page
  // instead of wrapping every encoder the frame builds.
  function wrapCalls(device, ctx, calls) {
    const hit = function (name) { calls.hit(name); };
    const on = (obj, name) => {
      if (!obj || typeof obj[name] !== 'function') return;
      const orig = obj[name].bind(obj);
      obj[name] = function () { hit(name); return orig.apply(null, arguments); };
    };
    on(device, 'createCommandEncoder');
    on(device.queue, 'submit');
    on(device.queue, 'writeBuffer');
    on(ctx, 'getCurrentTexture');
    const P = globalThis.GPUCommandEncoder;
    if (P && P.prototype && !P.prototype.callsCounted) {
      P.prototype.callsCounted = 1;
      const rp = P.prototype.beginRenderPass, cp = P.prototype.beginComputePass;
      P.prototype.beginRenderPass = function (desc) { hit('beginRenderPass'); return rp.call(this, desc); };
      P.prototype.beginComputePass = function (desc) { hit('beginComputePass'); return cp.call(this, desc); };
    }
  }

  function shader(name) {
    return AF.SHADERS.common + '\n' + AF.SHADERS[name];
  }

  const instanceLayout = {
    arrayStride: L.INSTANCE_BYTES,
    stepMode: 'instance',
    attributes: [
      { shaderLocation: 4, offset: 0, format: 'float32x4' },
      { shaderLocation: 5, offset: 16, format: 'float32x4' },
      { shaderLocation: 6, offset: 32, format: 'float32x4' }
    ]
  };

  // Counters that prove the two zero-allocation acceptance items without a profiler:
  //   Z04  no GPU object is created after the world is warm (create* counts must stop),
  //   G04  nothing is mapped back on the simulation path (mapAsync stays at zero while counting).
  // They wrap the device itself, so a call the frame loop forgets cannot slip past unnoticed.
  function wrapDevice(device) {
    const c = { buffer: 0, texture: 0, sampler: 0, bindGroup: 0, renderPipeline: 0,
      computePipeline: 0, shaderModule: 0 };
    const wrap = (name, key) => {
      const orig = device[name].bind(device);
      device[name] = function (desc) { c[key]++; return orig(desc); };
    };
    wrap('createBuffer', 'buffer');
    wrap('createTexture', 'texture');
    wrap('createSampler', 'sampler');
    wrap('createBindGroup', 'bindGroup');
    wrap('createRenderPipeline', 'renderPipeline');
    wrap('createComputePipeline', 'computePipeline');
    wrap('createShaderModule', 'shaderModule');
    device.counters = c;
    // mapAsync lives on GPUBuffer (the current spec), so the counter has to wrap it here rather
    // than at the queue. Nothing in the shipped frame loop maps anything, so a non zero count
    // means somebody added a read back to the production path.
    device.mapCalls = 0;              // only while mapCounting is on (the acceptance window)
    device.mapCallsAll = 0;           // every call, including the test hooks
    device.mapCounting = 0;
    device.mapAsyncWrap = function (buffer, offset, size) {
      device.mapCallsAll++;
      if (device.mapCounting) device.mapCalls++;
      return buffer.mapAsync(GPUMapMode.READ, offset, size);
    };
  }

  // ---- GPU frame times (acceptance P01) ----------------------------------------
  // A timestamp query set hands out the only GPU side frame time a browser gives: two stamps, one
  // at the top of the first pass of the frame and one at the end of the composite pass, whose
  // difference is what the GPU spent on the frame.
  // The resolve buffers form a ring and a slot is read
  // back TS_AGE frames later, so nothing in the frame path ever waits for the GPU; a frame whose
  // slot is still in flight is drawn without timestamps and counted in ts.skipped.
  // A slot lives from the frame that claims it until its resolve has been mapped, read and
  // unmapped, so the ring has to be wide enough to cover the map latency: sixteen frames of slack.
  const TS_SLOTS = 16, TS_AGE = 3;
  const PERF_CAP = 32768;                  // about two minutes of frames at 240 fps
  // Chromium only allows writeTimestamp inside a render pass when the adapter carries this
  // experimental feature (it arrives together with --enable-unsafe-webgpu).
  const TS_INSIDE = 'chromium-experimental-timestamp-query-inside-passes';

  function createTimestamps(gpu) {
    const device = gpu.device;
    if (!device.features || !device.features.has('timestamp-query') ||
        !device.features.has(TS_INSIDE)) return null;
    const ts = {
      on: 1, set: device.createQuerySet({ type: 'timestamp', count: 2 }),
      res: new Array(TS_SLOTS), buf: new Array(TS_SLOTS), state: new Uint8Array(TS_SLOTS),
      frame: new Int32Array(TS_SLOTS), index: new Int32Array(TS_SLOTS),
      w: 0, issued: 0, read: 0, skipped: 0, maps: 0, mapsFailed: 0,
      last: 0, max: 0, frameNow: 0
    };
    // state: 0 = free, 1 = resolved and waiting, 2 = mapped and waiting to be read
    for (let i = 0; i < TS_SLOTS; i++) {
      const slot = i;
      // Two buffers per slot: a resolve target may not be mappable at the same time (a MapRead
      // buffer only allows CopyDst next to it), so the stamps are resolved here and copied over.
      ts.res[i] = device.createBuffer({
        size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC
      });
      ts.buf[i] = device.createBuffer({
        size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
      });
      // One closure per slot, made at boot: mapAsync resolves between two frames, and the read
      // itself happens at the top of the next one (ts.drain) instead of inside a callback.
      ts['done' + i] = () => { ts.state[slot] = 2; };
      ts['fail' + i] = () => { ts.mapsFailed++; ts.state[slot] = 0; };
    }
    ts.pick = function (frame) {
      const s = this.w % TS_SLOTS;
      this.w++;
      if (this.state[s] !== 0) { this.skipped++; return -1; }
      this.state[s] = 1; this.frame[s] = frame; this.index[s] = -1; this.issued++; return s;
    };
    ts.drain = function (perf) {
      for (let s = 0; s < TS_SLOTS; s++) {
        const st = this.state[s];
        if (st === 0) continue;
        if (st === 1) {
          if (this.frameNow - this.frame[s] < TS_AGE) continue;
          this.maps++;
          this.buf[s].mapAsync(GPUMapMode.READ).then(this['done' + s], this['fail' + s]);
          this.state[s] = 3;                        // mapping, do not touch it again
          continue;
        }
        if (st !== 2) continue;
        const r = new Uint32Array(this.buf[s].getMappedRange());
        let lo = r[2] - r[0], hi = r[3] - r[1];
        if (lo < 0) hi -= 1;                        // borrow across the 32 bit halves
        const ms = (hi * 4294967296 + (lo >>> 0)) / 1e6;
        this.buf[s].unmap();
        this.state[s] = 0;
        this.last = ms; this.read++;
        if (ms > this.max) this.max = ms;
        if (perf && this.index[s] >= 0) perf.gpu[this.index[s]] = ms;
      }
    };
    return ts;
  }

  // The per frame ring tests/perf.js reads out: CPU time, the wall clock gap between two frames
  // (P06) and the GPU time the timestamp read back filled in afterwards (-1 = no sample).
  function createPerf() {
    const p = {
      cpu: new Float32Array(PERF_CAP), gpu: new Float32Array(PERF_CAP),
      gap: new Float32Array(PERF_CAP), n: 0, cap: PERF_CAP, wrapped: 0
    };
    p.gpu.fill(-1);
    p.push = function (cpuMs, gapMs) {
      const i = this.n % PERF_CAP;
      if (this.n >= PERF_CAP) this.wrapped = 1;
      this.cpu[i] = cpuMs; this.gap[i] = gapMs; this.gpu[i] = -1; this.n++;
      return i;
    };
    p.reset = function () { this.n = 0; this.wrapped = 0; this.gpu.fill(-1); };
    return p;
  }

  async function create(canvas) {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const info = adapter.info || (adapter.requestAdapterInfo ? await adapter.requestAdapterInfo() : null);
    // P01: GPU frame times come from render pass timestamps. Both features are optional: a browser
    // without them leaves gpu.ts null and the dashboard keeps saying "not measured". Chromium only
    // exposes writeTimestamp inside a pass, and only when the adapter offers
    // chromium-experimental-timestamp-query-inside-passes (--enable-unsafe-webgpu), which is what
    // tests/perf.js launches the browser with; the acceptance groups run without it.
    const features = [];
    if (adapter.features && adapter.features.has('timestamp-query')) features.push('timestamp-query');
    if (adapter.features && adapter.features.has(TS_INSIDE)) features.push(TS_INSIDE);
    const device = await adapter.requestDevice({
      requiredFeatures: features,
      requiredLimits: {
        maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
        maxVertexAttributes: 8
      }
    });
    wrapDevice(device);
    const ctx = canvas.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device: device, format: format, alphaMode: 'opaque' });
    const gpu = { device: device, adapter: adapter, ctx: ctx, format: format, info: info,
      draws: makeCounter(), calls: makeCalls(), errors: [] };
    wrapCalls(device, ctx, gpu.calls);
    device.onuncapturederror = (e) => {
      if (gpu.errors.length < 8) gpu.errors.push((e.error && e.error.message) || String(e));
    };
    return gpu;
  }

  // assets: { geom, index, textures: [{name,size,data,rg}], perm: Uint32Array(128), mats: MATERIALS,
  //          simUpload: the SoA per tick upload buffer }
  function init(gpu, assets) {
    const device = gpu.device, q = device.queue;
    gpu.simUpload = assets.simUpload;          // field.js reads and writes this one array
    // Frame time measurement (P01/P02): the query set, the resolve ring and the per frame table.
    // All of it is created here; the frame path only writes numbers into it.
    gpu.ts = createTimestamps(gpu);
    gpu.perf = createPerf();              // the per frame ring tests/perf.js reads out
    gpu.perf = createPerf();
    const geomSize = assets.geom.byteLength;
    gpu.geomBuf = device.createBuffer({ size: geomSize, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    q.writeBuffer(gpu.geomBuf, 0, assets.geom);
    gpu.indexBuf = device.createBuffer({
      size: assets.index.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    q.writeBuffer(gpu.indexBuf, 0, assets.index);
    gpu.indexCount = assets.index.length;
    gpu.partBase = assets.base;
    gpu.partStride = assets.stride;

    const ib = (bytes, extra) => device.createBuffer({
      size: Math.max(16, bytes), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST | (extra || 0)
    });
    gpu.bufPart = ib(L.MAX_PART_INST * L.INSTANCE_BYTES);
    gpu.bufItem = ib(L.MAX_RENDER_ITEMS * L.INSTANCE_BYTES);
    gpu.bufRock = ib(L.MAX_ROCK_INST * L.INSTANCE_BYTES);
    gpu.bufCloud = ib(L.MAX_CLOUD_INST * L.INSTANCE_BYTES);

    gpu.uboScene = device.createBuffer({ size: 288, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    gpu.uboMats = device.createBuffer({ size: 576, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    gpu.uboPerm = device.createBuffer({ size: 512, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    q.writeBuffer(gpu.uboPerm, 0, assets.perm);
    gpu.scene = new Float32Array(72);            // Scene is 288 B: 3 mat4 + 6 vec4
    gpu.mats = new Float32Array(144);

    const tex = (name, size, data, rg) => {
      const t = device.createTexture({
        size: [size, size], format: rg ? 'rg8unorm' : 'r8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      });
      q.writeTexture(
        { texture: t }, data,
        { bytesPerRow: size * (rg ? 2 : 1), rowsPerImage: size },
        [size, size]);
      return t;
    };
    gpu.tex = {};
    for (const t of assets.textures) gpu.tex[t.name] = tex(t.name, t.size, t.data, t.rg);

    gpu.sampler = device.createSampler({
      magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear',
      addressModeU: 'repeat', addressModeV: 'repeat', maxAnisotropy: 4
    });
    gpu.shadowSampler = device.createSampler({
      compare: 'less', magFilter: 'nearest', minFilter: 'nearest'
    });

    gpu.shadowView = (() => {
      gpu.shadowTex = device.createTexture({
        size: [SHADOW, SHADOW], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      return gpu.shadowTex.createView();
    })();

    gpu.hdrMs = device.createTexture({
      size: [W, H], sampleCount: SAMPLES, format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    gpu.hdrMsDepth = device.createTexture({
      size: [W, H], sampleCount: SAMPLES, format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    gpu.hdr = device.createTexture({
      size: [W, H], format: 'rgba16float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    gpu.hdrView = gpu.hdr.createView();
    gpu.hdrMsView = gpu.hdrMs.createView();
    gpu.hdrMsDepthView = gpu.hdrMsDepth.createView();

    // Bloom chain: two sizes, ping-ponged so that no pass ever samples what it writes.
    // bright -> bl0(480) -> bs0(240) -> bs1(240) -> bl1(480) -> bl0(480) -> composite
    const blt = (name, w, h) => {
      gpu[name] = device.createTexture({
        size: [w, h], format: 'rgba16float',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      });
      gpu[name + 'View'] = gpu[name].createView();
    };
    gpu.bloomW = 480; gpu.bloomH = 300; gpu.smallW = 240; gpu.smallH = 150;
    blt('bl0', 480, 300); blt('bl1', 480, 300); blt('bs0', 240, 150); blt('bs1', 240, 150);

    // The depth prepass (plan 8, pass 4) writes this single sampled texture, which the heat haze
    // pass reads to rebuild a world position. A multisampled depth cannot be resolved and read on
    // every backend (the resolve came out empty on this one), so the haze gets its own copy.
    gpu.depthRes = device.createTexture({
      size: [W, H], format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    gpu.depthResView = gpu.depthRes.createView();

    // Heat haze target (plan 8, pass 13). The composite reads this instead of the HDR resolve.
    gpu.dist = device.createTexture({
      size: [W, H], format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    gpu.distView = gpu.dist.createView();

    const bgLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
        { binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'comparison' } },
        { binding: 4, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 6, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 7, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        // perm is read by the shared noise helpers, which both vertex and fragment stages call
        { binding: 8, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 9, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        { binding: 10, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 11, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        // The GPU field: 12 is what the renderers read (always bufA, see src/field.js), 13 is the
        // write side of one compute dispatch, 14 the per tick upload and 15 the field constants.
        { binding: 12, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT | GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 13, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 14, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 15, visibility: GPUShaderStage.COMPUTE | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } }
      ]
    });
    gpu.dummyDepth = device.createTexture({
      size: [4, 4], format: 'depth24plus', usage: GPUTextureUsage.TEXTURE_BINDING
    });
    gpu.dummyHdr = device.createTexture({
      size: [4, 4], format: 'rgba16float', usage: GPUTextureUsage.TEXTURE_BINDING
    });
    gpu.dummyDepthView = gpu.dummyDepth.createView();
    gpu.dummyHdrView = gpu.dummyHdr.createView();

    // A render pass may not bind the field read only in slot 12 and read write in slot 13 at the
    // same time, so the write slot of every render bind group points at this 16 byte scratch.
    gpu.fieldDummy = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE });
    // One helper builds every bind group of the program, the render passes and the compute passes
    // alike, so the 16 slots can never drift apart. A pass may not sample what it writes, which is
    // what the dummy slots are for: the shadow pass gets a dummy depth view, the passes that
    // resolve into hdr get a dummy hdr view.
    gpu.makeBG = (shadowSlot, hdrSlot, bloomSlot, fieldRO, fieldRW, upBuf, metaBuf) => device.createBindGroup({
      layout: bgLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.uboScene } },
        { binding: 1, resource: { buffer: gpu.uboMats } },
        { binding: 2, resource: shadowSlot },
        { binding: 3, resource: gpu.shadowSampler },
        { binding: 4, resource: gpu.tex.rockNoise.createView() },
        { binding: 5, resource: gpu.tex.detailNoise.createView() },
        { binding: 6, resource: bloomSlot || gpu.tex.cloudNoise.createView() },
        { binding: 7, resource: gpu.sampler },
        { binding: 8, resource: { buffer: gpu.uboPerm } },
        { binding: 9, resource: hdrSlot },
        { binding: 10, resource: gpu.sampler },
        { binding: 11, resource: { buffer: gpu.geomBuf } },
        { binding: 12, resource: { buffer: fieldRO || gpu.field.bufA } },
        { binding: 13, resource: { buffer: fieldRW || gpu.fieldDummy } },
        { binding: 14, resource: { buffer: upBuf || gpu.field.upBuf } },
        { binding: 15, resource: { buffer: metaBuf || gpu.field.metaBuf } }
      ]
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgLayout] });
    gpu.pipelineLayout = pipelineLayout;
    gpu.field = AF.FIELD.create(gpu);        // src/field.js: field buffers, compute pipelines
    const variant = gpu.makeBG;
    gpu.bgShadow = variant(gpu.dummyDepthView, gpu.dummyHdrView);
    gpu.bgWrite = variant(gpu.shadowView, gpu.dummyHdrView);
    gpu.bgRead = variant(gpu.shadowView, gpu.hdrView);
    // One bind group per bloom source: binding 9 is the sampled texture, and the composite gets
    // the finished bloom in binding 6 next to the HDR scene in binding 9.
    gpu.bgBloom0 = variant(gpu.dummyDepthView, gpu.bl0View);
    gpu.bgBloom1 = variant(gpu.dummyDepthView, gpu.bl1View);
    gpu.bgBloomS0 = variant(gpu.dummyDepthView, gpu.bs0View);
    gpu.bgBloomS1 = variant(gpu.dummyDepthView, gpu.bs1View);
    gpu.bgComposite = variant(gpu.dummyDepthView, gpu.hdrView, gpu.bl0View);
    // The haze samples the resolved depth in slot 2 and the HDR scene in slot 9; the composite
    // then reads the hazed frame instead of the raw one.
    gpu.bgDistort = variant(gpu.depthResView, gpu.hdrView);
    gpu.bgCompositeDist = variant(gpu.dummyDepthView, gpu.distView, gpu.bl0View);
    gpu.bgLayout = bgLayout;

    const depthState = { format: 'depth24plus', depthWriteEnabled: true, depthCompare: 'less' };
    const depthReadOnly = { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'less' };
    // The depth prepass target is single sampled 32 bit float, so the haze pass can read it back.
    const depthPre = { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' };
    const blendAlpha = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' }
    };
    const HDR = { format: 'rgba16float', samples: SAMPLES };
    const HALF = { format: 'rgba16float' };

    // Winding of the procedural quads is not guaranteed everywhere, so nothing is culled and the
    // fragment shader flips the normal towards the viewer instead.
    const mk = (name, vs, fs, targets, depth, msaa, instanced) => device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: {
        module: device.createShaderModule({ code: shader(name) }), entryPoint: vs,
        buffers: instanced === false ? [] : [instanceLayout]
      },
      fragment: fs ? {
        module: device.createShaderModule({ code: shader(name) }), entryPoint: fs, targets: targets
      } : undefined,
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: depth,
      multisample: msaa ? { count: SAMPLES } : { count: 1 }
    });

    gpu.pipes = {
      shadowParts: mk('shadow', 'vsParts', null, null, depthState, false),
      shadowRock: mk('shadow', 'vsRock', null, null, depthState, false),
      depthParts: mk('shadow', 'vsPartsCam', null, null, depthPre, false),
      depthRock: mk('shadow', 'vsRockCam', null, null, depthPre, false),
      opaque: mk('pbr', 'vsParts', 'fsPbr', [HDR], depthState, true),
      rock: mk('pbr', 'vsRock', 'fsPbr', [HDR], depthState, true),
      cloud: mk('pbr', 'vsCloud', 'fsCloud', [{ format: 'rgba16float', samples: SAMPLES, blend: blendAlpha }], depthReadOnly, true),
      // R15: the particle pool reuses the billboard vertex shader of the cloud sea and brings its
      // own fragment stage, so the pool costs one pipeline and one draw call and nothing else.
      particles: mk('pbr', 'vsCloud', 'fsParticle', [{ format: 'rgba16float', samples: SAMPLES, blend: blendAlpha }], depthReadOnly, true),
      ghost: mk('pbr', 'vsParts', 'fsGhost', [{ format: 'rgba16float', samples: SAMPLES, blend: blendAlpha }], depthReadOnly, true),
      sky: mk('sky', 'vsSky', 'fsSky', [HDR], undefined, true, false),
      bloomBright: mk('bloom', 'vsFs', 'fsBright', [HALF], undefined, false, false),
      bloomDownH: mk('bloom', 'vsFs', 'fsDownH', [HALF], undefined, false, false),
      bloomDownV: mk('bloom', 'vsFs', 'fsDownV', [HALF], undefined, false, false),
      bloomUpH: mk('bloom', 'vsFs', 'fsUpH', [HALF], undefined, false, false),
      bloomUpV: mk('bloom', 'vsFs', 'fsUpV', [HALF], undefined, false, false),
      haze: mk('distort', 'vsHaze', 'fsHaze', [{ format: 'rgba16float' }], undefined, false, false),
      hazeOff: mk('distort', 'vsHaze', 'fsPassthrough', [{ format: 'rgba16float' }], undefined, false, false),
      composite: mk('composite', 'vsComposite', 'fsComposite', [{ format: gpu.format }], undefined, false, false)
    };

    // preallocated pass descriptors, the frame loop only rewrites the views
    gpu.descShadow = {
      label: 'shadow', colorAttachments: [],
      depthStencilAttachment: { view: gpu.shadowView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
    };
    gpu.descSky = {
      label: 'sky',
      colorAttachments: [{ view: gpu.hdrMsView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }]
    };
    // Depth prepass (plan 8, pass 4). The haze pass needs one sampled depth value per pixel and a
    // multisampled attachment cannot hand one out, so the geometry is drawn once more in here.
    gpu.descDepthPre = {
      label: 'depthPre', colorAttachments: [],
      depthStencilAttachment: { view: gpu.depthResView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
    };
    gpu.descScene = {
      label: 'scene',
      colorAttachments: [{ view: gpu.hdrMsView, resolveTarget: gpu.hdrView, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'load', storeOp: 'discard' }],
      depthStencilAttachment: { view: gpu.hdrMsDepthView, depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' }
    };
    gpu.descPost = { label: 'composite', colorAttachments: [{ view: null, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] };
    // Bloom targets. descBloom0 is used twice (the bright pass and the last upsample both
    // write bl0), which is fine because the passes never overlap.
    const pass = (label, view) => ({
      label: label,
      colorAttachments: [{ view: view, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }]
    });
    gpu.descBloom0 = pass('bloomBright', gpu.bl0View);
    gpu.descBloom1 = pass('bloomUpH', gpu.bl1View);
    gpu.descSmall0 = pass('bloomDownH', gpu.bs0View);
    gpu.descSmall1 = pass('bloomDownV', gpu.bs1View);
    gpu.descDistort = pass('haze', gpu.distView);
    return gpu;
  }

  // Materials and the ambient/fog/ghost block, written once into the staging array.
  function uploadMaterials(gpu, materials, ambient, fog, ghost) {
    const m = gpu.mats;
    for (let i = 0; i < 16; i++) {
      const s = materials[i];
      m[i * 4] = s[0]; m[i * 4 + 1] = s[1]; m[i * 4 + 2] = s[2]; m[i * 4 + 3] = s[3];
      m[64 + i * 4] = s[4]; m[64 + i * 4 + 1] = s[5]; m[64 + i * 4 + 2] = s[6]; m[64 + i * 4 + 3] = s[7];
    }
    m[128] = ambient[0]; m[129] = ambient[1]; m[130] = ambient[2]; m[131] = ambient[3];
    m[132] = fog[0]; m[133] = fog[1]; m[134] = fog[2]; m[135] = fog[3];
    m[136] = ghost[0]; m[137] = ghost[1]; m[138] = ghost[2]; m[139] = ghost[3];
    gpu.device.queue.writeBuffer(gpu.uboMats, 0, m);
  }

  function uploadScene(gpu) {
    gpu.device.queue.writeBuffer(gpu.uboScene, 0, gpu.scene);
  }

  const GPU = {
    create: create, init: init, makeCounter: makeCounter,
    uploadMaterials: uploadMaterials, uploadScene: uploadScene,
    W: W, H: H, SAMPLES: SAMPLES, SHADOW: SHADOW,
    TS_SLOTS: TS_SLOTS, TS_AGE: TS_AGE, PERF_CAP: PERF_CAP
  };
  AF.GPU = GPU;
  if (typeof module !== 'undefined' && module.exports) module.exports = GPU;
})();
