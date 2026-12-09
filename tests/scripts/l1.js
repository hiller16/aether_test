'use strict';
// K01: level 1, the tutorial line. Miner, four belts, furnace, ten belts, portal.
// One aether vent is on the map but this level's target (plates) does not need it: the furnace
// cycles its overheat guard and still ships 20 plates well inside 300 s (measured in the diag).
const OP = require('../ops.js').OP;
const B = (t, x, y, z, kind, rot) => [t, OP.BUILD, x, y, z, kind, rot || 0];

const ops = [];
let t = 1;
ops.push(B(t++, 7, 10, 3, 1));                       // miner on the vein
for (let x = 8; x <= 11; x++) ops.push(B(t++, x, 10, 3, 2, 0));   // belts east
ops.push(B(t++, 12, 10, 3, 9));                      // furnace
for (let x = 13; x <= 22; x++) ops.push(B(t++, x, 10, 3, 2, 0));  // belts to the portal

module.exports = { name: 'l1', level: 1, until: 300, ops: ops };
