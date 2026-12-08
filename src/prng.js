(function () {
  'use strict';
  // xorshift32. The state lives in the simulation (sim.rng) so a rewind restores it; this
  // module is pure arithmetic, so it is deterministic across V8 builds.
  const AF = globalThis.AF;

  function next(state) {
    let x = state | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return x | 0;
  }

  // nextFloat writes the [0,1) sample into out[0] and returns the new state: two results
  // without allocating a tuple (per-frame rule, plan section 14).
  const out = new Float32Array(1);
  function nextFloat(state) {
    const s = next(state);
    out[0] = ((s >>> 8) & 0xffffff) / 0x1000000;
    return s;
  }

  AF.PRNG = { next: next, nextFloat: nextFloat, out: out };
  if (typeof module !== 'undefined' && module.exports) module.exports = AF.PRNG;
})();
