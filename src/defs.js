(function () {
  'use strict';
  // Types, recipes, heat constants and the shared cell index helpers. Everything here is
  // plain data built at load time; the simulation reads it, never writes it.
  const AF = globalThis.AF;
  const L = AF.LAYOUT;

  const K = {
    EMPTY: 0, MINE: 1, BELT: 2, RAMP: 3, BELT_EL: 4, SPLITTER: 5, MERGER: 6,
    CHUTE: 7, LIFT: 8, FURNACE: 9, FORGE: 10, PIPE: 11, PUMP: 12, REACTOR: 13, PORTAL: 14
  };
  const ITEM = { NONE: 0, ORE: 1, PLATE: 2, CORE: 3 };
  const FLUID = { NONE: 0, AETHER: 1, WATER: 2, MIXED: 3 };
  const TAG = { PLAIN: 0, VEIN: 1, GEYSER: 2, SPRING: 3 };

  // stats[] slots; part of the state so a rewind restores the counters with everything else.
  const ST = {
    DEL_ORE: 0, DEL_PLATE: 1, DEL_CORE: 2, BUILT: 3, REMOVED: 4, DISCARDED: 5,
    PEAK_REACTOR: 6, PEAK_FORGE: 7, PEAK_FURNACE: 8, OVERHEAT: 9, MADE_ORE: 10,
    MADE_PLATE: 11, MADE_CORE: 12, AETHER_IN: 13, WATER_IN: 14, SPARE: 15
  };

  const NAMES = ['empty', 'mine', 'belt', 'ramp', 'belt_el', 'splitter', 'merger', 'chute',
    'lift', 'furnace', 'forge', 'pipe', 'pump', 'reactor', 'portal'];

  const IS_PATH = new Uint8Array(16);
  const IS_MACHINE = new Uint8Array(16);
  const IS_FLUID = new Uint8Array(16);
  const IS_FLUID_SINK = new Uint8Array(16);
  for (const k of [K.BELT, K.RAMP, K.BELT_EL, K.SPLITTER, K.MERGER, K.CHUTE, K.LIFT]) IS_PATH[k] = 1;
  for (const k of [K.MINE, K.FURNACE, K.FORGE, K.REACTOR]) IS_MACHINE[k] = 1;
  for (const k of [K.PIPE, K.PUMP, K.FURNACE, K.FORGE, K.REACTOR]) IS_FLUID[k] = 1;
  for (const k of [K.FURNACE, K.FORGE, K.REACTOR]) IS_FLUID_SINK[k] = 1;

  // Recipes, indexed by building kind. cycle is in ticks (30 TPS).
  const RECIPE = new Array(16).fill(null);
  RECIPE[K.MINE] = { inA: ITEM.NONE, inAN: 0, fluid: FLUID.NONE, fluidN: 0, out: ITEM.ORE, outN: 1, cycle: 27, slotCap: 0 };
  RECIPE[K.FURNACE] = { inA: ITEM.ORE, inAN: 3, fluid: FLUID.NONE, fluidN: 0, out: ITEM.PLATE, outN: 2, cycle: 60, slotCap: 6 };
  RECIPE[K.FORGE] = { inA: ITEM.PLATE, inAN: 2, fluid: FLUID.AETHER, fluidN: 30, out: ITEM.CORE, outN: 1, cycle: 90, slotCap: 8 };
  RECIPE[K.REACTOR] = { inA: ITEM.CORE, inAN: 1, fluid: FLUID.WATER, fluidN: 0, out: ITEM.NONE, outN: 0, cycle: 0, slotCap: 255 };

  // Heat constants, plan section 7.3. Temperatures are degrees Celsius, rates are per second:
  //   t += rate*producing + impulse*accepted;  t -= (t - AMB) * (passive + coolK*min(flow, 3*flowNeed)/flowNeed)
  // so a machine without cooling fluid settles at AMB + gain/passive (far above its limit).
  const AMB = 20;
  const HEAT = new Array(16).fill(null);
  HEAT[K.FURNACE] = { rate: 0.9, impulse: 0, passive: 0.0006, coolK: 0.022, flowNeed: 15, fluid: FLUID.WATER, over: 90, restart: 75 };
  HEAT[K.FORGE] = { rate: 1.2, impulse: 0, passive: 0.0006, coolK: 0.024, flowNeed: 15, fluid: FLUID.AETHER, over: 95, restart: 80 };
  HEAT[K.REACTOR] = { rate: 0.0, impulse: 6.0, passive: 0.0008, coolK: 0.060, flowNeed: 30, fluid: FLUID.WATER, over: 85, restart: 70 };

  // Belt speeds in m/s (per tick = speed / TPS).
  const SPEED = new Float32Array(16);
  SPEED[K.BELT] = 0.60; SPEED[K.BELT_EL] = 0.60; SPEED[K.SPLITTER] = 0.60; SPEED[K.MERGER] = 0.60;
  SPEED[K.RAMP] = 0.48;              // uphill; downhill uses SPEED_DOWN
  SPEED[K.CHUTE] = 1.20; SPEED[K.LIFT] = 0.45;
  const SPEED_RAMP_DOWN = 0.66;
  const BELT_UP = 0.48, BELT_DOWN = 0.66;

  // Fluid model, plan section 7.2.
  const PRESSURE = new Float32Array(4);
  PRESSURE[FLUID.AETHER] = 800; PRESSURE[FLUID.WATER] = 1200;
  const EDGE_CAP = 60;              // u/s per pipe edge
  const EDGE_G = 1.0;
  const SOLVER_ITERS = 8;
  const BUFFER_CAP = 200;           // u a machine may hold
  const PUMP_RATE = new Float32Array(4);
  PUMP_RATE[FLUID.AETHER] = 40; PUMP_RATE[FLUID.WATER] = 60;

  // cell index: c = x + 32 * (y + 32 * z)
  const DX = [1, 0, -1, 0], DY = [0, 1, 0, -1];
  const Z_STRIDE = L.GRID_X * L.GRID_Y;             // 1024 cells per height level
  const XY_MASK = L.GRID_X - 1;                     // wrap guard when stepping in x

  function cellOf(x, y, z) { return x + L.GRID_X * (y + L.GRID_Y * z); }
  function xOf(c) { return c % L.GRID_X; }
  function yOf(c) { return Math.floor(c / L.GRID_X) % L.GRID_Y; }
  function zOf(c) { return Math.floor(c / (L.GRID_X * L.GRID_Y)); }

  AF.DEFS = {
    K: K, ITEM: ITEM, FLUID: FLUID, TAG: TAG, ST: ST, NAMES: NAMES,
    IS_PATH: IS_PATH, IS_MACHINE: IS_MACHINE, IS_FLUID: IS_FLUID, IS_FLUID_SINK: IS_FLUID_SINK,
    RECIPE: RECIPE, HEAT: HEAT, AMB: AMB, SPEED: SPEED, SPEED_RAMP_DOWN: SPEED_RAMP_DOWN,
    PRESSURE: PRESSURE, EDGE_CAP: EDGE_CAP, EDGE_G: EDGE_G, SOLVER_ITERS: SOLVER_ITERS,
    BUFFER_CAP: BUFFER_CAP, PUMP_RATE: PUMP_RATE, DX: DX, DY: DY, Z_STRIDE: Z_STRIDE,
    XY_MASK: XY_MASK, cellOf: cellOf, xOf: xOf, yOf: yOf, zOf: zOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = AF.DEFS;
})();
