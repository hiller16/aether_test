(function () {
  'use strict';
  // Shared namespace. Every src/*.js file is one IIFE that hangs its exports off AF,
  // so the build can concatenate all of them into a single classic script without
  // clashing top-level names. Runs once at load time; nothing here is per frame.
  if (typeof globalThis.AF === 'undefined') globalThis.AF = {
    SHADERS: {},
    VERSION: '0.0.0-m0'
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.AF;
})();
