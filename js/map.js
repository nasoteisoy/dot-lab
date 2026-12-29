// Procedural big map: terrain grid, river + bridges, roads, woods, hills, buildings, walls, objectives.
(function () {
  const DL = window.DL;
  const T = { OPEN: 0, ROAD: 1, WOODS: 2, HILL: 3, BUILDING: 4, WALL: 5, WATER: 6, BRIDGE: 7 };
  const CELL = 20;
  const COLS = 180, ROWS = 110;
  const W = COLS * CELL, H = ROWS * CELL;

  const MODES = {
    ctf:     { id: 'ctf',     icon: '🚩', name: 'Capture the Flag' },
    ad:      { id: 'ad',      icon: '⚔️🛡️', name: 'Attack / Defend' },
    koth:    { id: 'koth',    icon: '👑', name: 'Hold the Center' },
    bridges: { id: 'bridges', icon: '🌉', name: 'Take the Bridges' },
  };
  const MODE_IDS = ['ctf', 'ad', 'koth', 'bridges'];

  function generate(seed, mode, round) {
    const rng = new DL.RNG(seed + '|map');
    const g = new Uint8Array(COLS * ROWS);
    const idx = (c, r) => r * COLS + c;
    const inb = (c, r) => c >= 0 && r >= 0 && c < COLS && r < ROWS;

    // --- river (runs top to bottom, meanders) ---
    const riverC = new Float32Array(ROWS);
    const phase = rng.range(0, 6.28), amp = rng.range(4, 9), freq = rng.range(0.04, 0.08);
    const mid = COLS / 2 + rng.range(-4, 4);
    for (let r = 0; r < ROWS; r++) riverC[r] = mid + Math.sin(r * freq + phase) * amp + Math.sin(r * freq * 2.3 + phase) * 2;
    const halfW = rng.range(1.6, 2.4);
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) if (Math.abs(c + 0.5 - riverC[r]) <= halfW) g[idx(c, r)] = T.WATER;
    }

    // --- bridges ---
    const nBridges = rng.int(2, 4);
    const bridges = [];
    for (let i = 0; i < nBridges; i++) {
      const r = Math.round(((i + 0.5) / nBridges) * ROWS + rng.range(-6, 6));
      const rr = DL.clamp(r, 6, ROWS - 7);
      let c0 = COLS, c1 = 0;
      for (let c = 0; c < COLS; c++) if (g[idx(c, rr)] === T.WATER) { c0 = Math.min(c0, c); c1 = Math.max(c1, c); }
      for (let dr = -1; dr <= 1; dr++) for (let c = c0 - 1; c <= c1 + 1; c++) if (inb(c, rr + dr)) g[idx(c, rr + dr)] = T.BRIDGE;
      bridges.push({ row: rr, c0: c0 - 1, c1: c1 + 1, cx: ((c0 + c1 + 1) / 2) * CELL, cy: (rr + 0.5) * CELL });
    }

    // --- roads: horizontal through each bridge, plus a vertical road on each bank ---
    const road = (c, r) => { if (inb(c, r) && (g[idx(c, r)] === T.OPEN)) g[idx(c, r)] = T.ROAD; };
    for (const b of bridges) for (let c = 0; c < COLS; c++) { road(c, b.row); road(c, b.row + (rng.chance(0.5) ? 0 : 0)); }
    const bankL = Math.round(mid - amp - 12), bankR = Math.round(mid + amp + 12);
    for (let r = 0; r < ROWS; r++) { road(bankL, r); road(bankL + 1, r); road(bankR, r); road(bankR + 1, r); }

    // --- hills ---
    const hills = [];
    const nHills = rng.int(7, 11);
    for (let i = 0; i < nHills; i++) {
      const cx = rng.range(10, COLS - 10), cy = rng.range(6, ROWS - 6);
      const rx = rng.range(4, 9), ry = rng.range(3, 7);
      if (Math.abs(cx - riverC[Math.round(cy)]) < halfW + 3) continue;
      for (let r = Math.floor(cy - ry); r <= cy + ry; r++) for (let c = Math.floor(cx - rx); c <= cx + rx; c++) {
        if (!inb(c, r)) continue;
        const d = ((c - cx) / rx) ** 2 + ((r - cy) / ry) ** 2;
        if (d < 1 && g[idx(c, r)] === T.OPEN) g[idx(c, r)] = T.HILL;
      }
      hills.push({ x: cx * CELL, y: cy * CELL, rx: rx * CELL, ry: ry * CELL });
    }

    // --- woods ---
    const nWoods = rng.int(16, 24);
    for (let i = 0; i < nWoods; i++) {
      const cx = rng.range(6, COLS - 6), cy = rng.range(4, ROWS - 4);
      const rx = rng.range(3, 8), ry = rng.range(3, 7);
      for (let r = Math.floor(cy - ry); r <= cy + ry; r++) for (let c = Math.floor(cx - rx); c <= cx + rx; c++) {
        if (!inb(c, r)) continue;
        const d = ((c - cx) / rx) ** 2 + ((r - cy) / ry) ** 2;
        const t = g[idx(c, r)];
        if (d < 1 + rng.range(-0.35, 0.25) && (t === T.OPEN || t === T.HILL)) g[idx(c, r)] = T.WOODS;
      }
    }

    // --- villages: clusters of buildings + walls ---
    const nVill = rng.int(5, 8);
    for (let i = 0; i < nVill; i++) {
      const cx = Math.round(rng.range(12, COLS - 12)), cy = Math.round(rng.range(8, ROWS - 8));
      if (Math.abs(cx - riverC[cy]) < halfW + 5) continue;
      const nb = rng.int(3, 7);
      for (let k = 0; k < nb; k++) {
        const bx = cx + rng.int(-7, 7), by = cy + rng.int(-5, 5);
        const bw = rng.int(2, 4), bh = rng.int(2, 3);
        let ok = true;
        for (let r = by; r < by + bh && ok; r++) for (let c = bx; c < bx + bw && ok; c++) {
          if (!inb(c, r) || g[idx(c, r)] === T.WATER || g[idx(c, r)] === T.BRIDGE || g[idx(c, r)] === T.BUILDING) ok = false;
        }
        if (!ok) continue;
        for (let r = by; r < by + bh; r++) for (let c = bx; c < bx + bw; c++) g[idx(c, r)] = T.BUILDING;
      }
      // a few wall/hedge segments around the village
      const nw = rng.int(2, 4);
      for (let k = 0; k < nw; k++) {
        const horiz = rng.chance(0.5);
        const len = rng.int(4, 9);
        const wx = cx + rng.int(-10, 10), wy = cy + rng.int(-8, 8);
        for (let s = 0; s < len; s++) {
          const c = horiz ? wx + s : wx, r = horiz ? wy : wy + s;
          if (inb(c, r) && (g[idx(c, r)] === T.OPEN || g[idx(c, r)] === T.HILL || g[idx(c, r)] === T.WOODS)) g[idx(c, r)] = T.WALL;
        }
      }
    }
    // lone hedges in fields
    for (let k = 0; k < 14; k++) {
      const horiz = rng.chance(0.5), len = rng.int(5, 12);
      const wx = rng.int(4, COLS - 14), wy = rng.int(3, ROWS - 12);
      for (let s = 0; s < len; s++) {
        const c = horiz ? wx + s : wx, r = horiz ? wy : wy + s;
        if (inb(c, r) && (g[idx(c, r)] === T.OPEN || g[idx(c, r)] === T.HILL)) g[idx(c, r)] = T.WALL;
      }
    }

    const map = {
      seed, mode, round: round || 1, g, cols: COLS, rows: ROWS, cell: CELL, w: W, h: H, T,
      bridges, riverC, hills,
      terrainAt(x, y) {
        const c = Math.floor(x / CELL), r = Math.floor(y / CELL);
        if (!inb(c, r)) return T.WALL;
        return g[idx(c, r)];
      },
    };
    map.blocked = (x, y) => { const t = map.terrainAt(x, y); return t === T.WATER || t === T.BUILDING || t === T.WALL; };
    map.coverAt = (x, y) => {
      // cover if standing in woods or next to a wall/building
      const t = map.terrainAt(x, y);
      if (t === T.WOODS) return 0.45;
      for (const [dx, dy] of [[CELL, 0], [-CELL, 0], [0, CELL], [0, -CELL], [CELL, CELL], [-CELL, -CELL], [CELL, -CELL], [-CELL, CELL]]) {
        const tt = map.terrainAt(x + dx, y + dy);
        if (tt === T.WALL || tt === T.BUILDING) return 0.6;
      }
      return 0;
    };
    map.onHill = (x, y) => map.terrainAt(x, y) === T.HILL;

    // line of sight: returns visibility factor 0..1 (woods reduce, walls/buildings block)
    map.los = (x0, y0, x1, y1) => {
      const d = Math.hypot(x1 - x0, y1 - y0);
      const steps = Math.max(1, Math.ceil(d / (CELL * 0.5)));
      let woods = 0, vis = 1;
      for (let s = 1; s < steps; s++) {
        const t = s / steps;
        const tt = map.terrainAt(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t);
        if (tt === T.BUILDING || tt === T.WALL) return 0;
        if (tt === T.WOODS) woods++;
      }
      if (woods > 0) vis *= Math.max(0.15, 1 - woods * 0.12);
      return vis;
    };

    // --- objectives by mode ---
    const objs = [];
    const leftBankX = (r) => (riverC[Math.round(r)] - halfW) * CELL;
    const rightBankX = (r) => (riverC[Math.round(r)] + halfW) * CELL;
    const clearSpot = (x, y) => { // nudge to passable
      for (let rad = 0; rad < 12; rad++) for (let a = 0; a < 12; a++) {
        const xx = x + Math.cos(a * 0.52) * rad * CELL, yy = y + Math.sin(a * 0.52) * rad * CELL;
        if (!map.blocked(xx, yy)) return { x: xx, y: yy };
      }
      return { x, y };
    };
    map.attacker = 0; map.defender = 1;
    if (mode === 'ad' && round === 2) { map.attacker = 1; map.defender = 0; }
    if (mode === 'ctf') {
      const a = clearSpot(W * 0.07, H * rng.range(0.35, 0.65));
      const b = clearSpot(W * 0.93, H * rng.range(0.35, 0.65));
      objs.push({ kind: 'flag', team: 0, x: a.x, y: a.y, homeX: a.x, homeY: a.y, carrier: null, r: 50 });
      objs.push({ kind: 'flag', team: 1, x: b.x, y: b.y, homeX: b.x, homeY: b.y, carrier: null, r: 50 });
    } else if (mode === 'ad') {
      const defSide = map.defender;
      const rr = Math.round(ROWS * rng.range(0.35, 0.65));
      const x = defSide === 1 ? rightBankX(rr) + rng.range(220, 420) : leftBankX(rr) - rng.range(220, 420);
      const p = clearSpot(x, rr * CELL);
      objs.push({ kind: 'zone', x: p.x, y: p.y, r: 150, owner: defSide, capTeam: -1, cap: 0, hold: [0, 0] });
    } else if (mode === 'koth') {
      const rr = Math.round(ROWS / 2);
      const p = clearSpot(riverC[rr] * CELL + rng.range(-60, 60), H / 2);
      objs.push({ kind: 'zone', x: p.x, y: p.y, r: 190, owner: -1, capTeam: -1, cap: 0, hold: [0, 0] });
    } else if (mode === 'bridges') {
      for (const b of bridges) objs.push({ kind: 'zone', x: b.cx, y: b.cy, r: 110, owner: -1, capTeam: -1, cap: 0, hold: [0, 0], bridge: true });
    }
    map.objectives = objs;

    // spawn areas
    map.spawn = [
      { x: W * 0.06, y: H * 0.5 },
      { x: W * 0.94, y: H * 0.5 },
    ];
    return map;
  }

  // ---------- grid A* ----------
  function passableCell(map, c, r) {
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return false;
    const t = map.g[r * COLS + c];
    return t !== T.WATER && t !== T.BUILDING && t !== T.WALL;
  }
  function nearestPassable(map, c, r) {
    if (passableCell(map, c, r)) return [c, r];
    for (let rad = 1; rad < 15; rad++) for (let dr = -rad; dr <= rad; dr++) for (let dc = -rad; dc <= rad; dc++) {
      if (Math.max(Math.abs(dr), Math.abs(dc)) !== rad) continue;
      if (passableCell(map, c + dc, r + dr)) return [c + dc, r + dr];
    }
    return [c, r];
  }
  class Heap {
    constructor() { this.a = []; }
    push(n) { const a = this.a; a.push(n); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p].f <= a[i].f) break; [a[p], a[i]] = [a[i], a[p]]; i = p; } }
    pop() { const a = this.a; const top = a[0]; const last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { let l = 2 * i + 1, rr = l + 1, m = i; if (l < a.length && a[l].f < a[m].f) m = l; if (rr < a.length && a[rr].f < a[m].f) m = rr; if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m; } } return top; }
    get size() { return this.a.length; }
  }
  function findPath(map, x0, y0, x1, y1) {
    let sc = Math.floor(x0 / CELL), sr = Math.floor(y0 / CELL);
    let tc = Math.floor(x1 / CELL), tr = Math.floor(y1 / CELL);
    [sc, sr] = nearestPassable(map, sc, sr);
    [tc, tr] = nearestPassable(map, tc, tr);
    const start = sr * COLS + sc, goal = tr * COLS + tc;
    if (start === goal) return [{ x: x1, y: y1 }];
    const N = COLS * ROWS;
    const gScore = new Float32Array(N).fill(Infinity);
    const came = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const open = new Heap();
    gScore[start] = 0;
    const h = (i) => { const c = i % COLS, r = (i / COLS) | 0; return Math.hypot(c - tc, r - tr); };
    open.push({ i: start, f: h(start) });
    let found = false, iter = 0;
    while (open.size && iter++ < 60000) {
      const cur = open.pop().i;
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goal) { found = true; break; }
      const c = cur % COLS, r = (cur / COLS) | 0;
      for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
        if (!dc && !dr) continue;
        const nc = c + dc, nr = r + dr;
        if (!passableCell(map, nc, nr)) continue;
        if (dc && dr && (!passableCell(map, c + dc, r) || !passableCell(map, c, r + dr))) continue;
        const ni = nr * COLS + nc;
        if (closed[ni]) continue;
        const t = map.g[ni];
        const cost = (dc && dr ? 1.414 : 1) * (t === T.WOODS ? 1.35 : t === T.HILL ? 1.15 : t === T.ROAD || t === T.BRIDGE ? 0.85 : 1);
        const ng = gScore[cur] + cost;
        if (ng < gScore[ni]) { gScore[ni] = ng; came[ni] = cur; open.push({ i: ni, f: ng + h(ni) }); }
      }
    }
    if (!found) return [{ x: (tc + 0.5) * CELL, y: (tr + 0.5) * CELL }];
    const cells = [];
    let c = goal;
    while (c !== -1 && c !== start) { cells.push(c); c = came[c]; }
    cells.reverse();
    const pts = cells.map((i) => ({ x: ((i % COLS) + 0.5) * CELL, y: (((i / COLS) | 0) + 0.5) * CELL }));
    // simplify: keep points where direction changes
    const out = [];
    let px = x0, py = y0, pdx = 0, pdy = 0;
    for (let i = 0; i < pts.length; i++) {
      const dx = Math.sign(pts[i].x - px), dy = Math.sign(pts[i].y - py);
      if (i > 0 && (dx !== pdx || dy !== pdy)) out.push(pts[i - 1]);
      pdx = dx; pdy = dy; px = pts[i].x; py = pts[i].y;
    }
    if (pts.length) out.push(pts[pts.length - 1]);
    return out.length ? out : [{ x: x1, y: y1 }];
  }

  DL.MapGen = { T, CELL, COLS, ROWS, W, H, MODES, MODE_IDS, generate, findPath, passableCell };
})();
