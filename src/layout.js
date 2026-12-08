(function () {
  'use strict';
  // Single source of truth for the pre-allocated SoA layout (plan section 5).
  // docs/plans/01-aether-forge.md prints this table and tests/verify.js compares the
  // two row by row, so the document can never drift away from the code.
  const AF = globalThis.AF;

  // ---- world / simulation constants -------------------------------------------
  const GRID_X = 32, GRID_Y = 32, GRID_Z = 8;   // buildable grid (x, y, height)
  const NC = GRID_X * GRID_Y * GRID_Z;          // 8192 cells
  const LANES = 4;                              // max items per cell (spacing 1/LANES)
  const NI = NC * LANES;                        // 32768 item lanes (slot = cell * LANES + lane)
  const ITEM_SPACING = 0.25;                    // metres, hard minimum gap between items
  const BELT_SPEED = 0.60;                      // metres / s on a flat belt
  const TPS = 30;                               // logic ticks per second, fixed step
  const MAX_PASSES = 96;                        // item advance fix-point cap per tick

  // ---- rewind window ----------------------------------------------------------
  const REWIND_TICKS = 900;                     // 30 s at 30 TPS
  const KF_INTERVAL = 30;                       // full keyframe every 1 s of game time
  const KF_DEPTH = 32;                          // 32 * 30 = 960 > 900 ticks retained
  const TICK_HISTORY = 1024;                    // per-tick command index table
  const CMD_JOURNAL = 4096;                     // command journal slots

  // ---- blueprint / selection --------------------------------------------------
  const BP_MAX = 1024;                          // buildings in one blueprint
  const BP_W = 16, BP_H = 16;                   // max box footprint

  // ---- render proxies ---------------------------------------------------------
  const MAX_RENDER_ITEMS = 4096;                // instanced item budget per frame
  const MAX_PART_INST = 8192;                   // building part instances per frame
  const MAX_ROCK_INST = 2048;                   // terrain rock instances
  const MAX_CLOUD_INST = 512;                   // cloud sea billboard instances
  const INSTANCE_BYTES = 48;                    // 12 float: posScale + quat + misc (16 B aligned)

  // ---- GPU field --------------------------------------------------------------
  const FIELD_VOXELS = NC;                      // 1 visual voxel per logic cell
  const SIM_UPLOAD_FLOATS = NC * 3;             // fluid amount, heat, flow per cell

  const ELEM = {
    Uint8Array: 1, Int8Array: 1, Uint16Array: 2, Int16Array: 2,
    Uint32Array: 4, Int32Array: 4, Float32Array: 4, RawBytes: 1
  };

  // group: state (rewound) | derived (recomputed after rewind) | history |
  //        logic | render | boot
  const arrays = [];
  function def(name, type, len, group, note) {
    arrays.push({ name: name, type: type, len: len, bytes: len * ELEM[type], group: group, note: note });
  }

  // --- A. live state: the only arrays a keyframe has to hold --------------------
  def('cellKind', 'Uint8Array', NC, 'state', 'type id low nibble, rotation high nibble');
  def('cellFlags', 'Uint8Array', NC, 'state', 'bit0 overheated (latched), bit1 mixed fluid, bit2 accepted an item this tick, bit3 starved');
  def('cellProg', 'Float32Array', NC, 'state', 'machine cycle progress 0..1');
  def('cellTemp', 'Float32Array', NC, 'state', 'machine temperature (C), game value');
  def('cellFluid', 'Float32Array', NC, 'state', 'fluid units held in this cell');
  def('cellPress', 'Float32Array', NC, 'state', 'fluid pressure (solver output)');
  def('cellFlow', 'Float32Array', NC, 'state', 'throughput of this cell (u/s)');
  def('cellSlotKind', 'Uint8Array', NC, 'state', 'item kind in the machine input/output slot');
  def('cellSlotCount', 'Uint16Array', NC, 'state', 'items in the machine slot (<=255)');
  def('cellLaneCount', 'Uint8Array', NC, 'state', 'occupied item lanes of this cell');
  def('itemDist', 'Float32Array', NI, 'state', '1-D distance along the belt segment');
  def('itemKind', 'Uint8Array', NI, 'state', 'item kind of the lane (0 = empty lane)');
  // 16 counters (delivered per item kind, built, removed, discarded, peak temperature...),
  // part of the state so a keyframe restores them and the level goals stay reproducible.
  def('stats', 'Float32Array', 16, 'state', 'level/statistics counters, indices fixed in sim.js');

  const stateBytes = arrays.reduce(sumBytes, 0);
  function sumBytes(acc, a) { return a.group === 'state' ? acc + a.bytes : acc; }
  const KF_META_BYTES = 16;                     // tick, rng, journal head, journal count
  const KF_BYTES = stateBytes + KF_META_BYTES;

  // --- B. derived caches: pure functions of the state, rebuilt after a rewind ---
  def('cellNext', 'Int16Array', NC, 'derived', 'output cell 0 of the building');
  def('cellNext2', 'Int16Array', NC, 'derived', 'output cell 1 of a splitter');
  def('cellInMask', 'Uint8Array', NC, 'derived', 'bitmask of the 4/8 cells feeding this one');
  def('fluidNet', 'Int16Array', NC, 'derived', 'fluid network id, -1 outside a network');
  def('pressPrev', 'Float32Array', NC, 'derived', 'pressure solver double buffer (swap without allocating)');
  // Arc-length the front item of each lane wants to reach this tick (dist + speed), snapshotted
  // once so applying it is idempotent and the fix point does not depend on visit order.
  def('wantDist', 'Float32Array', NI, 'derived', 'desired distance for the advance fix-point');
  def('queue', 'Uint16Array', NC, 'derived', 'scratch BFS queue for the fluid network search');
  def('netList', 'Uint16Array', NC, 'derived', 'fluid cells grouped by network, the solver walk order');
  // Compact per-role cell lists, rebuilt only when the topology changes: a tick then walks the
  // cells that matter (a few hundred) instead of all 8192 cells.
  def('listPath', 'Uint16Array', NC, 'derived', 'cells that hold item lanes: belts, ramps, chute, lift, splitter, merger, machines');
  def('listFluid', 'Uint16Array', NC, 'derived', 'fluid cells in ascending order (the network search input)');
  def('listMachine', 'Uint16Array', NC, 'derived', 'powered devices: mine, furnace, forge, reactor, pump, lift');
  def('listCount', 'Uint16Array', 4, 'derived', 'entry counts of listPath, listFluid, listMachine, netList');
  // Per fluid network (id = index here), filled by the same BFS that fills listFluid.
  def('netStart', 'Uint16Array', 256, 'derived', 'first index of the network inside listFluid');
  def('netSize', 'Uint16Array', 256, 'derived', 'cells in the network');
  def('netFluid', 'Uint8Array', 256, 'derived', 'fluid type the network carries');
  def('netFlags', 'Uint8Array', 256, 'derived', 'bit 0 = more than one source fluid (mixed, no flow)');
  def('netCount', 'Uint16Array', 1, 'derived', 'number of fluid networks');

  // --- C. rewind history -------------------------------------------------------
  def('histStore', 'RawBytes', KF_DEPTH * KF_BYTES, 'history', 'keyframe ring, ' + KF_DEPTH + ' x ' + KF_BYTES + ' B');
  def('cmdType', 'Uint8Array', CMD_JOURNAL, 'history', 'build / remove / paste marker');
  def('cmdArg0', 'Int32Array', CMD_JOURNAL, 'history', 'cell index');
  def('cmdArg1', 'Int32Array', CMD_JOURNAL, 'history', 'rotation << 16 | type');
  def('cmdTick', 'Uint16Array', CMD_JOURNAL, 'history', 'tick the command was applied in');
  def('tickCmdStart', 'Int32Array', TICK_HISTORY, 'history', 'journal index of the first command of a tick');
  def('tickCmdEnd', 'Int32Array', TICK_HISTORY, 'history', 'one past the last command of a tick');

  // --- D. blueprint and selection ---------------------------------------------
  def('bpKind', 'Uint8Array', BP_MAX, 'logic', 'blueprint entry type id');
  def('bpDx', 'Int16Array', BP_MAX, 'logic', 'offset inside the selection box');
  def('bpDy', 'Int16Array', BP_MAX, 'logic', 'offset inside the selection box');
  def('bpRot', 'Uint8Array', BP_MAX, 'logic', 'stored rotation (before the paste rotation)');
  def('selMask', 'Uint8Array', NC, 'logic', 'selection box membership scratch');

  // --- E. render proxies (filled once per frame, uploaded with writeBuffer) ----
  def('itemInst', 'Float32Array', MAX_RENDER_ITEMS * (INSTANCE_BYTES / 4), 'render', 'pos+quat+misc per item');
  def('partInst', 'Float32Array', MAX_PART_INST * (INSTANCE_BYTES / 4), 'render', 'pos+quat+misc per building part');
  def('rockInst', 'Float32Array', MAX_ROCK_INST * (INSTANCE_BYTES / 4), 'render', 'terrain rock block');
  def('cloudInst', 'Float32Array', MAX_CLOUD_INST * (INSTANCE_BYTES / 4), 'render', 'cloud sea billboard');
  // Interpolation source for a 30 Hz simulation drawn at up to 180 Hz: one float per lane slot,
  // i.e. the lane distance of the previous tick. A world position needs (cell, dist) anyway, so
  // storing dist is cheaper than 3 floats per item and it survives a rewind the same way --
  // a value further away than one tick of travel (handover, teleport, keyframe load) is snapped
  // instead of interpolated. Render group, so keyframes do not carry it.
  def('prevDist', 'Float32Array', NI, 'render', 'previous tick lane distance, interpolated into the item proxies');

  // --- F. boot-time world description and measurement rings ---------------------
  def('terrainH', 'Uint8Array', GRID_X * GRID_Y, 'boot', 'terrain surface height per column');
  def('terrainTag', 'Uint8Array', GRID_X * GRID_Y, 'boot', 'ore vein / aether geyser / cloud spring');
  def('noisePerm', 'Uint8Array', 512, 'boot', 'Perlin permutation table');
  def('simUpload', 'Float32Array', SIM_UPLOAD_FLOATS, 'boot', 'per-tick boundary conditions for the GPU field');
  def('perfRing', 'Float32Array', 2048, 'boot', 'cpu/gpu frame time ring for the HUD and reports');

  const groups = ['state', 'derived', 'history', 'logic', 'render', 'boot'];
  const totals = {};
  let total = 0;
  for (let i = 0; i < groups.length; i++) {
    let t = 0;
    for (let j = 0; j < arrays.length; j++) if (arrays[j].group === groups[i]) t += arrays[j].bytes;
    totals[groups[i]] = t;
    total += t;
  }

  AF.LAYOUT = {
    GRID_X: GRID_X, GRID_Y: GRID_Y, GRID_Z: GRID_Z, NC: NC, LANES: LANES, NI: NI,
    ITEM_SPACING: ITEM_SPACING, BELT_SPEED: BELT_SPEED, TPS: TPS, MAX_PASSES: MAX_PASSES,
    REWIND_TICKS: REWIND_TICKS, KF_INTERVAL: KF_INTERVAL, KF_DEPTH: KF_DEPTH,
    KF_BYTES: KF_BYTES, KF_META_BYTES: KF_META_BYTES, TICK_HISTORY: TICK_HISTORY,
    CMD_JOURNAL: CMD_JOURNAL, BP_MAX: BP_MAX, BP_W: BP_W, BP_H: BP_H,
    MAX_RENDER_ITEMS: MAX_RENDER_ITEMS, MAX_PART_INST: MAX_PART_INST,
    MAX_ROCK_INST: MAX_ROCK_INST, MAX_CLOUD_INST: MAX_CLOUD_INST,
    INSTANCE_BYTES: INSTANCE_BYTES, FIELD_VOXELS: FIELD_VOXELS,
    SIM_UPLOAD_FLOATS: SIM_UPLOAD_FLOATS,
    arrays: arrays, groups: groups, totals: totals, total: total,
    stateBytes: stateBytes,
    alloc: function (L) {
      // Allocate every array of the table (boot only, never per frame).
      const store = {};
      for (let i = 0; i < L.arrays.length; i++) {
        const a = L.arrays[i];
        store[a.name] = a.type === 'RawBytes' ? new Uint8Array(a.len) : new globalThis[a.type](a.len);
      }
      return store;
    }
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = AF.LAYOUT;
})();
