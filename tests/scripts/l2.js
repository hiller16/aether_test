'use strict';
// K02: level 2. Two miners merge onto one line that climbs the 4 m ridge with two ramps, a
// splitter feeds two forges in parallel, and the reactor sits at the end of that line. One cloud
// spring cools both furnaces and the reactor, both geysers feed the forges.
// The script deliberately uses a splitter (K02 wants >= 1) and two height layers (>= 2).
const OP = require('../ops.js').OP;
const B = (t, x, y, z, kind, rot) => [t, OP.BUILD, x, y, z, kind, rot || 0];

const ops = [
  B(1, 6, 9, 3, 1), B(2, 6, 11, 3, 1),                       // two miners on the two veins
  B(3, 7, 9, 3, 2, 1), B(4, 7, 11, 3, 2, 3), B(5, 7, 10, 3, 2, 0),
  B(6, 8, 10, 3, 2), B(7, 9, 10, 3, 2), B(8, 10, 10, 3, 2),
  B(9, 11, 10, 3, 2), B(10, 12, 10, 3, 2), B(11, 13, 10, 3, 2),
  B(12, 14, 10, 3, 3),                                      // ramp up to the ridge
  B(13, 15, 10, 4, 2), B(14, 16, 10, 4, 2), B(15, 17, 10, 4, 3),  // ramp back down
  B(16, 18, 10, 3, 2, 1), B(17, 18, 11, 3, 2, 1), B(18, 18, 12, 3, 2, 0),
  B(19, 19, 12, 3, 9),                                      // furnace
  B(20, 20, 12, 3, 2), B(21, 21, 12, 3, 5),                 // splitter
  B(22, 22, 12, 3, 10), B(23, 21, 13, 3, 2), B(24, 22, 13, 3, 10),  // two forges
  B(25, 23, 12, 3, 2, 1), B(26, 23, 13, 3, 2), B(27, 24, 13, 3, 13),  // and the reactor
  B(28, 19, 14, 3, 12), B(29, 22, 10, 3, 12),               // water pump, aether pump
  B(30, 19, 13, 3, 11),                                     // one hop to the furnace
  B(31, 19, 15, 3, 11), B(32, 20, 15, 3, 11), B(33, 21, 15, 3, 11),
  B(34, 22, 15, 3, 11), B(35, 23, 15, 3, 11), B(36, 24, 15, 3, 11),
  B(37, 24, 14, 3, 11),                                     // the reactor is water cooled too
  B(38, 22, 11, 3, 11)                                      // aether: one hop to both forges
];

module.exports = { name: 'l2', level: 2, until: 420, ops: ops };
