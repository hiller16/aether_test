(function () {
  'use strict';
  // Shared namespace. Every src/*.js file is one IIFE that hangs its exports off AF,
  // so the build can concatenate all of them into a single classic script without
  // clashing top-level names. Runs once at load time; nothing here is per frame.
  if (typeof globalThis.AF === 'undefined') globalThis.AF = {};
  if (!globalThis.AF.SHADERS) globalThis.AF.SHADERS = {};
  // The version follows the milestone that is finished: docs/progress.md 的 §0 寫哪一個里程碑
  // 完成，這裡就是同一個數字，tests/verify.js 會把兩者對在一起檢查（M6）。
  if (!globalThis.AF.VERSION) globalThis.AF.VERSION = '0.0.0-m6';
  if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.AF;
})();
