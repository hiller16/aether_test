(function () {
  'use strict';
  // Shared namespace. Every src/*.js file is one IIFE that hangs its exports off AF,
  // so the build can concatenate all of them into a single classic script without
  // clashing top-level names. Runs once at load time; nothing here is per frame.
  if (typeof globalThis.AF === 'undefined') globalThis.AF = {};
  if (!globalThis.AF.SHADERS) globalThis.AF.SHADERS = {};
  if (!globalThis.AF.VERSION) globalThis.AF.VERSION = '0.0.0-m2';
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.AF;
})();
