'use strict';
// The shared scripted run for W03 (cross environment determinism).
//
// One table, read by Node (require) and by the page (the test passes it in as JSON), so the two
// environments really do execute the same data instead of two hand written scripts.
//
// Each row is [tick, what, x, y, z, arg, arg2] and is applied just before that tick runs:
//   FLATTEN 1  the flat bench: (x, y) is the corner, arg = w, arg2 = h, z = the layer
//   TAG     2  terrainTag[y * GRID_X + x] = arg          (1 vein, 2 geyser, 3 spring)
//   BUILD   3  a journal entry (cell(x, y, z), kind = arg, rot = arg2), exactly like a click
//   REMOVE  4  a journal entry that clears cell(x, y, z)
// Kinds are the DEFS.K ids: 1 mine, 2 belt, 5 splitter, 6 merger, 9 furnace, 10 forge,
// 11 pipe, 12 pump.
const OP = { FLATTEN: 1, TAG: 2, BUILD: 3, REMOVE: 4 };

const SEED = 20261208;
const TICKS = 600;

const OPS = [
  [1, OP.FLATTEN, 2, 8, 2, 24, 12],
  [2, OP.TAG, 4, 10, 0, 1, 0],                 // ore vein under the miner
  [2, OP.TAG, 7, 11, 0, 3, 0],                 // cloud water under the furnace
  [2, OP.TAG, 10, 11, 0, 2, 0],                // aether geyser under the forge
  [3, OP.BUILD, 4, 10, 2, 1, 0],               // miner
  [3, OP.BUILD, 5, 10, 2, 2, 0],
  [4, OP.BUILD, 6, 10, 2, 2, 0],
  [4, OP.BUILD, 7, 10, 2, 9, 0],               // furnace
  [5, OP.BUILD, 8, 10, 2, 2, 0],
  [5, OP.BUILD, 9, 10, 2, 2, 0],
  [6, OP.BUILD, 10, 10, 2, 10, 0],             // forge
  [6, OP.BUILD, 7, 11, 2, 12, 0],              // water pump
  [7, OP.BUILD, 10, 11, 2, 12, 0],             // aether pump
  [120, OP.BUILD, 12, 10, 2, 5, 0],            // splitter once the line is running
  [121, OP.BUILD, 13, 10, 2, 2, 1],
  [122, OP.BUILD, 13, 11, 2, 6, 0],            // merger
  [300, OP.REMOVE, 5, 10, 2, 0, 0],            // pull a belt out from under the miner
  [420, OP.BUILD, 14, 11, 2, 11, 0],           // and a pipe run late in the session
  [421, OP.BUILD, 15, 11, 2, 11, 2]
];

module.exports = { OP: OP, SEED: SEED, TICKS: TICKS, OPS: OPS };
