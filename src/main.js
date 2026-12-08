(function () {
  'use strict';
  // Boot module (M0). Reserves the WebGPU device, locks the drawing buffer to
  // 1920 x 1200 and reports the result in the overlay. The renderer, simulation and
  // UI arrive in M2..M5; nothing here is on the per-frame path yet except frame().
  const AF = globalThis.AF;
  const L = AF.LAYOUT;

  const canvas = document.getElementById('view');
  const boot = document.getElementById('boot');
  const api = {
    version: AF.VERSION,
    gpu: 'pending',
    adapter: '',
    frames: 0,
    layoutTotalBytes: L.total,
    stateHash: function () { return 0; },
    tick: function () { return 0; }
  };
  globalThis.__aether = api;

  function show(text) { if (boot) boot.textContent = text; }

  // Fixed drawing buffer regardless of devicePixelRatio (spec 3).
  function fit() {
    const w = 1920, h = 1200;
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const scale = Math.min(window.innerWidth / w, window.innerHeight / h);
    canvas.style.width = Math.round(w * scale) + 'px';
    canvas.style.height = Math.round(h * scale) + 'px';
  }

  async function bootup() {
    fit();
    window.addEventListener('resize', fit);
    if (!navigator.gpu) {
      api.gpu = 'unavailable';
      show('Aether Forge ' + api.version + '\nWebGPU unavailable - Chrome/Edge 158 with WebGPU is required');
      return;
    }
    let device = null;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) throw new Error('no adapter');
      api.adapter = (adapter.info && (adapter.info.device || adapter.info.description)) || '';
      device = await adapter.requestDevice();
    } catch (e) {
      api.gpu = 'unavailable';
      show('Aether Forge ' + api.version + '\nWebGPU request failed: ' + e.message);
      return;
    }
    const ctx = canvas.getContext('webgpu');
    const format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({ device: device, format: format, alphaMode: 'opaque' });
    api.gpu = 'ok';
    api.device = device;
    api.format = format;
    api.ctx = ctx;
    show('Aether Forge ' + api.version + '\nWebGPU ready' + (api.adapter ? ' - ' + api.adapter : ''));

    function frame() {
      const e = device.createCommandEncoder();
      const pass = e.beginRenderPass({
        colorAttachments: [{
          view: ctx.getCurrentTexture().createView(),
          clearValue: { r: 0.02, g: 0.03, b: 0.05, a: 1 },
          loadOp: 'clear', storeOp: 'store'
        }]
      });
      pass.end();
      device.queue.submit([e.finish()]);
      api.frames++;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  if (typeof window !== 'undefined') window.addEventListener('DOMContentLoaded', bootup);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
