'use strict';
// K07: the counter example for level 3. Same script, but 30 s in the long cloud water run to the
// reactor is cut. The reactor loses its water cooling, the peak goes over the 85 C cut-out and
// 40 cores are not reachable inside 600 s.
const l3 = require('./l3.js');
const OP = require('../ops.js').OP;

const ops = l3.ops.concat([[900, OP.REMOVE, 17, 17, 4, 0, 0]]);

module.exports = { name: 'l3_dry', level: 3, until: 600, ops: ops };
