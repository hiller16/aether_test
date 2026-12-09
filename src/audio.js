(function () {
  'use strict';
  // Sound (plan 13): one AudioContext created at boot with every node of every instrument wired
  // once, so playing a sound only moves parameters. Two sounds (beep, chord) need an envelope that
  // restarts, and they share an eight voice pool; a voice is an oscillator that runs forever with a
  // gain of zero, which is what keeps Z06 satisfied - a hit never creates a node.
  //
  // The context is created suspended until the visitor's first click (browsers ask for that), so
  // nothing here may wait on resume(): the promise is fired, caught and forgotten. Without Web
  // Audio every entry point below turns into a no-op and the game runs exactly as before.
  const AF = globalThis.AF;

  const VOICES = 8;                  // beep and chord share these (Z06 allows eight per second)
  const CHORD = [261.6, 392, 523.3];   // the cleared-level triad, one voice each
  const FACTORIES = ['createOscillator', 'createGain', 'createBiquadFilter', 'createBufferSource',
    'createBuffer', 'createDynamicsCompressor', 'createStereoPanner', 'createWaveShaper',
    'createDelay', 'createChannelMerger', 'createPanner', 'createConstantSource'];

  // Count every node the game asks the context for, boot included. A test reads the difference
  // between two samples, which is exactly the Z06 quantity.
  function countNodes(ctx, A) {
    for (let i = 0; i < FACTORIES.length; i++) {
      const name = FACTORIES[i];
      if (typeof ctx[name] !== 'function') continue;
      const inner = ctx[name].bind(ctx);
      ctx[name] = function () {
        const n = inner.apply(null, arguments);
        A.created++;
        return n;
      };
    }
  }

  // One second of white noise, used by the furnace hiss and the rewind sweep.
  function noiseBuffer(ctx) {
    const rate = ctx.sampleRate | 0 || 44100;
    const buf = ctx.createBuffer(1, rate, rate);
    const d = buf.getChannelData(0);
    let seed = 20261208;
    for (let i = 0; i < d.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      d[i] = (seed >>> 8) / 8388608 - 1;
    }
    return buf;
  }

  // ---- one instrument -----------------------------------------------------------
  // osc -> gain -> out, with an optional modulator driving the carrier frequency (the thunk).
  function tone(A, type, freq, out) {
    const ctx = A.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    osc.connect(gain);
    gain.connect(out);
    osc.start();
    return { osc: osc, gain: gain };
  }

  // A bare oscillator into a shared gain: the two halves of the reactor hum share one envelope.
  function saw(A, freq, out) {
    const osc = A.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.value = freq;
    osc.connect(out);
    osc.start();
    return osc;
  }

  // A short loud-then-silent shape on a node that is otherwise silent.
  function hit(A, gain, peak, attack, decay, at) {
    const p = gain.gain;
    p.cancelScheduledValues(at);
    p.setValueAtTime(0.0002, at);
    p.linearRampToValueAtTime(peak, at + attack);
    p.exponentialRampToValueAtTime(0.0002, at + attack + decay);
  }

  function attach() {
    const A = {
      ok: 0, muted: 0, state: 'none', created: 0, hits: 0, drops: 0, updates: 0,
      ctx: null, master: null, pool: null, cursor: 0
    };
    let Ctor = null;
    try { Ctor = globalThis.AudioContext || globalThis.webkitAudioContext || null; } catch (e) { Ctor = null; }
    if (!Ctor) return A;
    let ctx = null;
    try { ctx = new Ctor(); } catch (e) { return A; }
    A.ctx = ctx;
    countNodes(ctx, A);
    A.state = ctx.state || 'suspended';

    const master = ctx.createGain();
    master.gain.value = 0.9;
    const limiter = ctx.createDynamicsCompressor ? ctx.createDynamicsCompressor() : null;
    if (limiter) { master.connect(limiter); limiter.connect(ctx.destination); }
    else master.connect(ctx.destination);
    A.master = master;

    const noise = noiseBuffer(ctx);

    // the placement thunk: a sine whose pitch falls away, shaken by a second oscillator (FM)
    const thunk = tone(A, 'sine', 150, master);
    const shake = ctx.createOscillator();
    shake.type = 'sine';
    shake.frequency.value = 7;
    const depth = ctx.createGain();
    depth.gain.value = 60;
    shake.connect(depth);
    depth.connect(thunk.osc.frequency);
    shake.start();
    A.thunk = thunk;

    // the removal click, two octaves above the thunk and four times shorter
    A.click = tone(A, 'square', 660, master);

    // the furnace: the noise loop through a band pass, levelled by how much it produces
    const hissSrc = ctx.createBufferSource();
    hissSrc.buffer = noise;
    hissSrc.loop = 1;
    const hissBand = ctx.createBiquadFilter();
    hissBand.type = 'bandpass';
    hissBand.frequency.value = 1150;
    hissBand.Q.value = 1.1;
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0;
    hissSrc.connect(hissBand);
    hissBand.connect(hissGain);
    hissGain.connect(master);
    hissSrc.start();
    A.hiss = hissGain;

    // the reactor: two saws a hair apart, both gain and pitch follow the core temperature
    const humGain = ctx.createGain();
    humGain.gain.value = 0;
    humGain.connect(master);
    const humA = saw(A, 55, humGain), humB = saw(A, 55.7, humGain);
    A.hum = humGain;
    A.humA = humA;
    A.humB = humB;

    // the rewind sweep: the same noise, filtered low, its rate set by the rewind speed
    const backSrc = ctx.createBufferSource();
    backSrc.buffer = noise;
    backSrc.loop = 1;
    const backLp = ctx.createBiquadFilter();
    backLp.type = 'lowpass';
    backLp.frequency.value = 900;
    const backGain = ctx.createGain();
    backGain.gain.value = 0;
    backSrc.connect(backLp);
    backLp.connect(backGain);
    backGain.connect(master);
    backSrc.start();
    A.back = backGain;
    A.backSrc = backSrc;

    // the pool the beep and the chord take their voices from
    const pool = [];
    for (let i = 0; i < VOICES; i++) {
      const v = tone(A, 'sine', 440, master);
      pool.push({ gain: v.gain, osc: v.osc, end: 0 });
    }
    A.pool = pool;

    A.ok = 1;
    return A;
  }

  // The first click or key: the browser only lets the clock start after one of those, and the
  // promise it hands back may never settle in a headless run, so it is deliberately not awaited.
  function wake(A) {
    if (!A || !A.ok || A.state === 'running') return;
    try {
      const p = A.ctx.resume();
      if (p && p.catch) p.catch(function () {});
    } catch (e) { return; }
    A.state = A.ctx.state || 'running';
  }

  // The next free voice, or -1 when all eight are still ringing.
  function freeVoice(A, now, need) {
    let run = 0;
    for (let i = 0; i < VOICES; i++) {
      const v = A.pool[(A.cursor + i) % VOICES];
      if (v.end <= now) run++;
    }
    if (run < need) return -1;
    const at = A.cursor;
    A.cursor = (A.cursor + need) % VOICES;
    return at;
  }

  function play(A, name) {
    if (!A || !A.ok || A.muted) return 0;
    const ctx = A.ctx, now = ctx.currentTime;
    if (name === 'thunk') {
      A.thunk.osc.frequency.setValueAtTime(170, now);
      A.thunk.osc.frequency.exponentialRampToValueAtTime(62, now + 0.14);
      hit(A, A.thunk.gain, 0.34, 0.004, 0.16, now);
    } else if (name === 'click') {
      hit(A, A.click.gain, 0.18, 0.002, 0.05, now);
    } else if (name === 'beep') {
      const i = freeVoice(A, now, 1);
      if (i < 0) { A.drops++; return 0; }
      const v = A.pool[i];
      v.osc.type = 'sine';
      v.osc.frequency.setValueAtTime(880, now);
      hit(A, v.gain, 0.2, 0.006, 0.2, now);
      v.end = now + 0.21;
    } else if (name === 'chord') {
      const i = freeVoice(A, now, 3);
      if (i < 0) { A.drops++; return 0; }
      for (let k = 0; k < 3; k++) {
        const v = A.pool[(i + k) % VOICES];
        v.osc.type = 'triangle';
        v.osc.frequency.setValueAtTime(CHORD[k], now);
        hit(A, v.gain, 0.15, 0.02, 0.55, now);
        v.end = now + 0.58;
      }
    } else return 0;
    A.hits++;
    return 1;
  }

  // The sounds that are a level instead of an event, updated on the 4 Hz interface clock:
  // how busy the furnaces are, how hot the reactor core is, how fast the world runs backwards.
  // A negative temperature means the map has no reactor at all, which keeps the hum silent.
  function levels(A, furnace, reactor, rewind) {
    if (!A || !A.ok) return;
    A.updates++;
    const ctx = A.ctx, now = ctx.currentTime;
    const f = furnace > 1 ? 1 : (furnace > 0 ? furnace : 0);
    const h = reactor > 1 ? 1 : (reactor > 0 ? reactor : 0);
    const r = rewind > 4 ? 4 : (rewind > 0 ? rewind : 0);
    A.hiss.gain.linearRampToValueAtTime(A.muted ? 0 : 0.055 * f, now + 0.3);
    A.hum.gain.linearRampToValueAtTime(!A.muted && reactor > 0 ? 0.012 + 0.05 * h : 0, now + 0.3);
    const hz = 46 + 52 * h;
    A.humA.frequency.linearRampToValueAtTime(hz, now + 0.3);
    A.humB.frequency.linearRampToValueAtTime(hz * 1.012, now + 0.3);
    A.back.gain.linearRampToValueAtTime(r > 0 && !A.muted ? 0.05 : 0, now + 0.15);
    if (r > 0) A.backSrc.playbackRate.value = 0.6 + 0.5 * r;
  }

  function toggle(A) {
    if (!A || !A.ok) return 0;
    A.muted = A.muted ? 0 : 1;
    A.master.gain.value = A.muted ? 0 : 0.9;
    return A.muted;
  }

  // The counters a test reads. The object is reused, so this stays cheap enough to call from the
  // throttled interface update; a test that keeps a copy has to JSON it.
  const info = {
    ok: 0, muted: 0, state: 'none', created: 0, hits: 0, drops: 0, updates: 0, voices: 0, free: 0
  };
  function stats(A) {
    info.ok = A ? A.ok : 0;
    info.muted = A ? A.muted : 0;
    info.created = A ? A.created : 0;
    info.hits = A ? A.hits : 0;
    info.drops = A ? A.drops : 0;
    info.updates = A ? A.updates : 0;
    info.state = A && A.ctx ? (A.ctx.state || '') : 'none';
    info.voices = A && A.pool ? VOICES : 0;
    let free = 0;
    if (A && A.pool) {
      const now = A.ctx.currentTime;
      for (let i = 0; i < VOICES; i++) if (A.pool[i].end <= now) free++;
    }
    info.free = free;
    return info;
  }

  // What the page hands to a test: the counters, plus a way to fire a sound without a mouse.
  function hooks(A) {
    return {
      stats: function () { return stats(A); },
      play: function (name) { return play(A, name); },
      toggle: function () { return toggle(A); },
      wake: function () { return wake(A); },
      voices: VOICES
    };
  }

  AF.AUDIO = { attach, wake, play, levels, toggle, stats, hooks, VOICES };
})();
