'use strict';
// K03: level 3. Two complete lines (one north, one south) on the 4 m plateau: each has two
// miners, a furnace and a forge; both meet at one reactor. Two cloud springs, one of them
// dedicated to the reactor through the long run down the map, and a geyser per forge, so the
// temperature stays under the 85 C cut-out while the throughput window stays green.
const OP = require('../ops.js').OP;
const B = (t, x, y, z, kind, rot) => [t, OP.BUILD, x, y, z, kind, rot || 0];

const ops = [
  // north line
  B(1, 6, 9, 3, 1), B(2, 6, 10, 3, 1),
  B(3, 7, 10, 3, 2, 3), B(4, 7, 9, 3, 2, 0), B(5, 8, 9, 3, 2, 1),
  B(6, 8, 10, 3, 2, 0), B(7, 9, 10, 3, 3),                  // ramp up to the plateau
  B(8, 10, 10, 4, 2, 1), B(9, 10, 11, 4, 9),                // furnace A
  B(10, 11, 11, 4, 2, 0), B(11, 12, 11, 4, 10, 1),          // forge A
  B(12, 12, 12, 4, 2, 1), B(13, 12, 13, 4, 2, 1), B(14, 12, 14, 4, 2, 0),
  B(15, 13, 14, 4, 2, 0), B(16, 14, 14, 4, 2, 0), B(17, 15, 14, 4, 2, 1),
  B(18, 15, 15, 4, 2, 0), B(19, 16, 15, 4, 13),             // the reactor
  // south line
  B(20, 6, 18, 3, 1), B(21, 6, 19, 3, 1),
  B(22, 7, 18, 3, 2, 1), B(23, 7, 19, 3, 2, 0), B(24, 8, 19, 3, 2, 0),
  B(25, 9, 19, 3, 3), B(26, 10, 19, 4, 9, 0),               // furnace B
  B(27, 11, 19, 4, 2, 0), B(28, 12, 19, 4, 10, 0),          // forge B
  B(29, 13, 19, 4, 2, 3), B(30, 13, 18, 4, 2, 3), B(31, 13, 17, 4, 2, 0),
  B(32, 14, 17, 4, 2, 0), B(33, 15, 17, 4, 2, 0), B(34, 16, 17, 4, 2, 3),
  B(35, 16, 16, 4, 2, 3),
  // pumps on the four fluid sources
  B(36, 9, 15, 3, 12), B(37, 24, 20, 3, 12),                // the two cloud springs
  B(38, 12, 8, 3, 12), B(39, 13, 22, 3, 12),                // the two geysers
  // water to furnace A (north) and furnace B (south) from one spring
  B(40, 9, 15, 4, 11), B(41, 9, 14, 4, 11), B(42, 9, 13, 4, 11),
  B(43, 9, 12, 4, 11), B(44, 9, 11, 4, 11),
  B(45, 9, 16, 4, 11), B(46, 9, 17, 4, 11), B(47, 9, 18, 4, 11),
  B(48, 10, 18, 4, 11),
  // aether, one hop from each geyser pump to its forge
  B(49, 12, 8, 4, 11), B(50, 12, 9, 4, 11), B(51, 12, 10, 4, 11),
  B(52, 13, 22, 4, 11), B(53, 13, 21, 4, 11), B(54, 13, 20, 4, 11),
  B(55, 12, 20, 4, 11),
  // the long cloud water run to the reactor
  B(56, 24, 20, 4, 11), B(57, 23, 20, 4, 11), B(58, 22, 20, 4, 11),
  B(59, 21, 20, 4, 11), B(60, 20, 20, 4, 11), B(61, 19, 20, 4, 11),
  B(62, 18, 20, 4, 11), B(63, 17, 20, 4, 11), B(64, 17, 19, 4, 11),
  B(65, 17, 18, 4, 11), B(66, 17, 17, 4, 11), B(67, 17, 16, 4, 11),
  B(68, 17, 15, 4, 11)
];

module.exports = { name: 'l3', level: 3, until: 600, ops: ops };
