(function () {
  'use strict';
  // The interface (plan 13): the goal panel, the dashboard, the build bar, the settlement panel
  // and the status line. Every node the interface will ever own is created here, at boot, and the
  // frame loop only ever replaces a text, a class or a bar width (Z05).
  //
  // Z05 counts the writes: one counter per node, bucketed on an aligned second, so what a test
  // reads is "how many times was this node written inside one second". A write that would repeat
  // the text that is already there is skipped, which keeps the count below the ceiling even when
  // a value sits still.
  const AF = globalThis.AF, L = AF.LAYOUT, D = AF.DEFS, LV = AF.LEVEL;
  const K = D.K, ITEM = D.ITEM, FLUID = D.FLUID;

  // Short item and fluid names, indexed by their constant, so a recipe line stays short enough
  // to sit under a button.
  const IN = ['-', 'ore', 'plate', 'core'];
  const FL = ['-', 'cloud water', 'aether'];
  // The button line uses the one letter names, the panel and the tooltip use the long ones.
  const IN1 = ['-', 'O', 'P', 'C'];
  const FL1 = ['-', 'A', 'W'];

  // ---- the write counter (Z05) --------------------------------------------------
  const cells = Object.create(null);      // id -> { el, text, n, tot }
  const order = [];                       // ids in creation order
  let bucket = -1, maxPerSec = 0, total = 0;

  // Fold the running bucket into the maximum and start a new one. Called on every update and
  // whenever a test reads the counters, so a bucket is never longer than a second.
  function closeBucket(now) {
    const b = Math.floor(now / 1000);
    if (b === bucket) return;
    bucket = b;
    for (let i = 0; i < order.length; i++) {
      const c = cells[order[i]];
      if (c.n > c.max) c.max = c.n;
      if (c.n > maxPerSec) maxPerSec = c.n;
      c.n = 0;
    }
  }

  function add(doc, tag, cls, parent, id) {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (parent) parent.appendChild(el);
    if (id) { cells[id] = { el: el, text: '', n: 0, tot: 0, max: 0 }; order.push(id); }
    return el;
  }

  function setText(id, text) {
    const c = cells[id];
    if (!c || c.text === text) return 0;
    c.text = text;
    c.el.textContent = text;
    c.n++; c.tot++; total++;
    return 1;
  }

  function writes() {
    closeBucket(typeof performance !== 'undefined' ? performance.now() : 0);
    const per = Object.create(null);
    let worst = '', worstN = 0;
    for (let i = 0; i < order.length; i++) {
      const c = cells[order[i]];
      per[order[i]] = c.tot;
      // the bucket still open is a window of under a second, so its running count counts too
      if (c.n > c.max) c.max = c.n;
      if (c.max > worstN) { worstN = c.max; worst = order[i]; }
    }
    return { total: total, maxPerSec: maxPerSec, worst: worst, worstPerSec: worstN,
      nodes: order.length, per: per };
  }

  function resetWrites() {
    total = 0; maxPerSec = 0; bucket = -1;
    for (let i = 0; i < order.length; i++) {
      const c = cells[order[i]];
      c.n = 0; c.tot = 0; c.max = 0;
    }
  }

  // ---- recipe lines -------------------------------------------------------------
  // The button subtitle is the live recipe, not a hand written string: what the building takes,
  // what it makes and how long a cycle takes. Machines with a heat budget also show the cut out.
  function recipeOf(kind) {
    const r = D.RECIPE[kind];
    if (!r) return { in: 0, out: 0 };
    return r;
  }
  // The key a button answers to (Q and E cycle the whole bar, so the last pieces have no digit).
  const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '', '', '', ''];

  function recipeText(kind) {
    if (kind === K.BELT || kind === K.RAMP || kind === K.BELT_EL) return 'moves items';
    if (kind === K.PIPE) return 'carries fluid';
    if (kind === K.LIFT) return 'up one level';
    if (kind === K.CHUTE) return 'drops one level';
    if (kind === K.SPLITTER) return 'splits the line';
    if (kind === K.MERGER) return 'joins two lines';
    if (kind === K.PORTAL) return 'delivers items';
    const r = recipeOf(kind);
    if (!r) return 'no recipe';
    let a = r.inAN > 0 ? r.inAN + IN1[r.inA] : '';
    if (r.fluid) a += (a ? '+' : '') + (r.fluidN > 0 ? r.fluidN : '') + FL1[r.fluid];
    if (!a) a = 'free';
    const out = r.out ? r.outN + IN1[r.out] : '-';
    const h = D.HEAT[kind];
    return a + '->' + out + (r.cycle ? ' ' + Math.round(r.cycle / L.TPS * 10) / 10 + 's' : '') +
      (h && h.over ? ' <' + h.over + 'C' : '');
  }

  // ---- build --------------------------------------------------------------------
  // opts: { palette: [kind x 14], names: [14], reasons: [...], onPick(i) }
  function create(doc, opts) {
    const root = doc.getElementById('hud');
    const boot = doc.getElementById('boot');
    cells.status = { el: boot, text: boot.textContent, n: 0, tot: 0, max: 0 };
    order.push('status');

    // Left, above the build bar: the goal of the level and what to do about it.
    const goal = add(doc, 'div', 'pan left off', root);
    add(doc, 'div', 'ttl', goal, 'goal.title');
    add(doc, 'div', 'big', goal, 'goal.text');
    const barWrap = add(doc, 'div', 'barw', goal);
    const bar = add(doc, 'div', 'bar', barWrap);
    const fill = add(doc, 'div', 'fill', bar);
    add(doc, 'div', 'row', goal, 'goal.count');
    add(doc, 'div', 'row', goal, 'goal.sub');
    add(doc, 'div', 'hint', goal, 'goal.teach');

    // Right: the dashboard. The label of a row is static, only its value node is ever written.
    const dash = add(doc, 'div', 'pan right off', root);
    add(doc, 'div', 'ttl', dash, 'dash.title');
    const rowIds = ['dash.items', 'dash.cpu', 'dash.gpu', 'dash.draw', 'dash.inst', 'dash.tick'];
    const rowLabels = ['delivered', 'cpu frame', 'gpu frame', 'draw calls', 'instances', 'ticks'];
    const rowEl = [];
    for (let i = 0; i < rowIds.length; i++) {
      const row = add(doc, 'div', 'row', dash);
      add(doc, 'span', 'lbl', row).textContent = rowLabels[i];
      rowEl.push(add(doc, 'span', 'val', row, rowIds[i]));
    }
    const gpuEl = rowEl[2];

    // Bottom: the 14 pieces. Clicking one selects it exactly like the number keys do (S05).
    const bar2 = add(doc, 'div', 'build', root);
    const btnRow = add(doc, 'div', 'btns', bar2);
    const buttons = [], subs = [];
    for (let i = 0; i < opts.palette.length; i++) {
      const kind = opts.palette[i];
      const b = add(doc, 'button', 'btn', btnRow);
      b.type = 'button';
      const short = (opts.shorts && opts.shorts[i]) || opts.names[i];
      add(doc, 'span', 'n', b).textContent = (KEYS[i] ? KEYS[i] + '  ' : '') + short;
      b.title = opts.names[i];                   // the full name is one hover away
      subs.push(add(doc, 'span', 'r', b, 'btn.' + i));
      subs[i].textContent = recipeText(kind);
      buttons.push(b);
      b.addEventListener('click', (function (n) {
        return function () { if (opts.onPick) opts.onPick(n); };
      })(i));
    }
    const sel = add(doc, 'div', 'sel', bar2, 'build.sel');

    // Middle: the settlement panel, one fixed row per statistics field (K08).
    const panel = add(doc, 'div', 'pan mid off', root);
    add(doc, 'div', 'ttl', panel, 'panel.title');
    const prow = [];
    for (let i = 0; i < LV.PANEL.length; i++) {
      const row = add(doc, 'div', 'row', panel);
      add(doc, 'span', 'lbl', row).textContent = LV.PANEL_LABEL[LV.PANEL[i]];
      prow.push(add(doc, 'span', 'val', row, 'panel.' + i));
    }
    add(doc, 'div', 'hint', panel, 'panel.hint');

    return {
      doc: doc, root: root, panels: [goal, dash], panelCls: ['pan left', 'pan right'],
      bar: bar, fill: fill,
      buttons: buttons, subs: subs, sel: sel, panel: panel, prow: prow, gpuEl: gpuEl,
      goalOut: { text: '', count: '', pct: 0, sub: '' },
      slot: 0, shown: 0, panelShown: 0, rewinds: 0,
      // 30 s window of delivered items and the real tick rate, both sampled once a second
      ring: new Float32Array(32), ringAt: 0, lastSec: -1, rate: 0,
      tickMark: 0, tickMarkSec: 0, tickRate: 0, gpuMs: 0, lastStats: null
    };
  }

  function show(hud, on) {
    hud.shown = on ? 1 : 0;
    for (let i = 0; i < hud.panels.length; i++) {
      hud.panels[i].className = hud.panelCls[i] + (on ? '' : ' off');
    }
    hud.root.className = on ? '' : 'idle';
  }

  // ---- per update (4 Hz) --------------------------------------------------------
  // c: { sim, ren, api, fps, cpuAvg, cpuP50, cpuP95, rewinding, rewindTicks, reason, reasons,
  //      rot, shift, bp, ghost }
  function update(hud, c) {
    const sim = c.sim, s = sim.s;
    closeBucket(typeof performance !== 'undefined' ? performance.now() : 0);

    // goal block: a sandbox scene (the showcase and pressure worlds) has no level, so the panel
    // stays hidden and only the dashboard runs.
    const lv = LV.current(sim);
    hud.panels[0].className = hud.panelCls[0] + (lv ? '' : ' off');
    if (lv) {
      setText('goal.title', 'Level ' + lv.id + ' - ' + lv.name);
      setText('goal.text', lv.goal);
      setText('goal.teach', lv.teach.join('\n'));
    } else {
      setText('goal.title', 'Sandbox - ' + c.scene);
      setText('goal.text', '');
      setText('goal.teach', '');
    }
    LV.goalText(sim, hud.goalOut);
    setText('goal.count', hud.goalOut.count + (lv ? '   ' + hud.goalOut.pct + ' %' : ''));
    setText('goal.sub', hud.goalOut.sub);
    hud.fill.style.width = hud.goalOut.pct + '%';

    // one second of history for the two rates the dashboard shows
    const sec = (sim.tick / L.TPS) | 0;
    if (sec !== hud.lastSec) {
      const st = s.stats;
      hud.lastSec = sec;
      hud.ring[hud.ringAt] = st[D.ST.DEL_ORE] + st[D.ST.DEL_PLATE] + st[D.ST.DEL_CORE];
      hud.ringAt = (hud.ringAt + 1) & 31;
      const ago = hud.ring[(hud.ringAt + 32 - 30) & 31];
      hud.rate = Math.max(0, hud.ring[hud.ringAt === 0 ? 31 : hud.ringAt - 1] - ago) * 60 / 30;
      if (sec >= 1) {
        hud.tickRate = (sim.tick - hud.tickMark) / (sec - hud.tickMarkSec || 1);
        hud.tickMark = sim.tick; hud.tickMarkSec = sec;
      }
    }
    setText('dash.title', (lv ? 'Level ' + lv.id : c.scene) + '   ' +
      (c.fps || 0).toFixed(0) + ' fps');
    setText('dash.items', hud.rate.toFixed(1) + ' /min');
    setText('dash.cpu', c.cpuP50.toFixed(2) + ' / ' + c.cpuP95.toFixed(2) + ' ms');
    // The GPU row shows the last frame time the timestamp query handed back (P01). An adapter
    // without the feature, or a frame whose read back was still in flight, keeps the row grey.
    hud.gpuMs = c.gpuMs || 0;
    // gpuNote says why an empty row is empty: the switch is off, the first read back is still in
    // flight, or the adapter has no timestamp queries at all.
    setText('dash.gpu', hud.gpuMs > 0 ? hud.gpuMs.toFixed(2) + ' ms'
      : (c.gpuNote === 2 ? 'not supported' : c.gpuNote === 1 ? 'reading...' : 'off (open with ?ts=1)'));
    setText('dash.draw', c.draws + ' / ' + LV.DRAWS);
    setText('dash.inst', '' + c.instances);
    setText('dash.tick', hud.tickRate.toFixed(1) + ' /s');

    // build bar: which piece is held, and whether the rule allows it right here
    for (let i = 0; i < hud.buttons.length; i++) {
      const want = 'btn' + (i === hud.slot ? ' on' : '') +
        (c.reasons && i === hud.slot && c.reason !== 0 ? ' dim' : '');
      if (hud.buttons[i].className !== want) hud.buttons[i].className = want;
    }
    setText('build.sel', (c.shift ? 'shift-click removes' : c.names[hud.slot] + '  rot ' + c.rot) +
      c.bp + '   -> ' + c.reasons[c.reason] + c.cell);

    // settlement: the panel is filled the moment every condition of the level is met, and then
    // kept current because the world keeps running behind it.
    if (LV.won(sim)) setPanel(hud, c);
  }

  // The settlement panel (K08 reads the same object through __aether.stats()).
  function setPanel(hud, c) {
    const st = c.stats;
    if (!st) return;
    hud.lastStats = st;
    hud.panelShown = 1;
    hud.panel.className = 'pan mid';
    setText('panel.title', 'Level ' + st.level + ' cleared - ' + st.name);
    for (let i = 0; i < LV.PANEL.length; i++) {
      setText('panel.' + i, '' + st[LV.PANEL[i]]);
    }
    setText('panel.hint', c.hint || 'Enter next level');
  }

  function hidePanel(hud) {
    hud.panelShown = 0;
    hud.panel.className = 'pan mid off';
  }

  // ---- the start menu (plan 13, M6) ---------------------------------------------
  // A card at the bottom of the screen with one button per level and a seed field. It is built at
  // boot like everything else here, so opening it never creates a node, and its texts are written
  // once, which keeps it far below the Z05 ceiling.
  // opts: { levels: LEVELS, onLevel(n), onSeed(text) }
  function menu(doc, opts) {
    const root = doc.getElementById('hud');
    const el = add(doc, 'div', 'menu off', root);
    add(doc, 'div', 'ttl', el).textContent = 'Aether Forge - pick a level';
    const buttons = [];
    for (let n = 1; n <= opts.levels.length; n++) {
      const lv = opts.levels[n];
      if (!lv) continue;
      const b = add(doc, 'button', 'lvb', el);
      b.type = 'button';
      b.textContent = n + '  ' + lv.name;
      b.title = lv.goal;
      buttons.push(b);
      b.addEventListener('click', (function (k) {
        return function () { m.pick(k); };
      })(n));
    }
    const row = add(doc, 'div', 'seedrow', el);
    add(doc, 'span', 'lbl', row).textContent = 'world seed';
    const input = add(doc, 'input', 'seed', row);
    input.type = 'text';
    input.value = 'level';
    input.spellcheck = false;
    add(doc, 'div', 'hint', el).textContent =
      '1 2 3 pick a level   Enter close   H open or close   typing in the seed box sets it';
    input.addEventListener('keydown', function (ev) {
      if (ev.code === 'Enter' || ev.code === 'NumpadEnter') {
        if (opts.onSeed) opts.onSeed(input.value);
        m.close();
        ev.preventDefault();
        ev.stopPropagation();
        if (input.blur) input.blur();
      } else if (ev.code === 'Escape') { m.close(); ev.preventDefault(); }
      else ev.stopPropagation();          // typing a seed is not a game key
    });
    const m = {
      el: el, input: input, buttons: buttons, isOpen: 0,
      open: function () { m.isOpen = 1; el.className = 'menu'; return 1; },
      close: function () { m.isOpen = 0; el.className = 'menu off'; return 0; },
      toggle: function () { return m.isOpen ? m.close() : m.open(); },
      // Handing over a seed rebuilds the same level with another world underneath it.
      pick: function (n) { m.isOpen = m.close(); if (opts.onLevel) opts.onLevel(n | 0); return n | 0; },
      seed: function () { return input.value; }
    };
    return m;
  }

  // Test hooks: the counters, and the two things a test needs to reach without a mouse.
  function hooks(hud) {
    return {
      writes: writes, reset: resetWrites,
      slot: function () { return hud.slot; },
      pick: function (i) { hud.slot = i | 0; return hud.slot; },
      buttonCount: function () { return hud.buttons.length; },
      buttonLabel: function (i) { return hud.buttons[i | 0].textContent; },
      recipe: function (i) { return hud.subs[i | 0].textContent; },
      text: function (id) { const c = cells[id]; return c ? c.text : ''; },
      panelText: function (i) { const c = cells['panel.' + (i | 0)]; return c ? c.text : ''; },
      panelKey: function (i) { return LV.PANEL[i | 0]; },
      panelFields: function () { return LV.PANEL.join(','); },
      panelShown: function () { return hud.panelShown; },
      visible: function () { return hud.shown; },
      cellIds: function () { return order.join(','); },
      // The build bar geometry, so an interface check measures the real boxes instead of assuming.
      buttonClip: function (i) {
        const n = hud.buttons[i | 0].querySelector('.n');
        return n.scrollWidth - n.clientWidth;
      },
      box: function (sel) {
        const e = hud.doc.querySelector(sel);
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom };
      },
      addRewind: function (n) { hud.rewinds += n | 0; return hud.rewinds; }
    };
  }

  const HUD = {
    create: create, update: update, show: show, setPanel: setPanel, hidePanel: hidePanel,
    menu: menu,
    hooks: hooks, writes: writes, resetWrites: resetWrites, setText: setText,
    recipeText: recipeText
  };
  AF.HUD = HUD;
  if (typeof module !== 'undefined' && module.exports) module.exports = HUD;
})();
