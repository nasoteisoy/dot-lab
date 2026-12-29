// Officer brains: random personality generation + utility-AI plan scoring.
// The officer only sees what his side sees (knowledge passed in by sim.js).
(function () {
  const DL = window.DL;

  const TRAITS = [
    { key: 'aggr',   icon: '🔥', name: 'Aggression' },
    { key: 'caut',   icon: '🛡️', name: 'Caution' },
    { key: 'conc',   icon: '🎯', name: 'Concentration' },
    { key: 'flank',  icon: '↪️', name: 'Flanking' },
    { key: 'res',    icon: '🪑', name: 'Reserve size' },
    { key: 'react',  icon: '⚡', name: 'Reaction speed' },
  ];

  const FIRST = ['Hale','Voss','Reyes','Brandt','Okafor','Sato','Moreau','Keller','Novak','Duarte','Ivers','Marlow','Petrov','Castillo','Lindqvist','Adeyemi','Rossi','Haddad','Bauer','Nakamura'];
  const RANK = ['Lt.', 'Capt.', 'Maj.'];

  function archetype(b) {
    const t = b.traits;
    if (b.competence < 0.4) return { tag: 'Erratic', icon: '🎲' };
    if (t.conc < 0.3) return { tag: 'Spreads Thin', icon: '↔️' };
    if (t.res > 0.72 && t.caut > 0.5) return { tag: 'Over-Reserver', icon: '🪑' };
    if (t.aggr > 0.72 && t.caut < 0.4) return { tag: 'Glory Hound', icon: '🐗' };
    if (t.caut > 0.72 && t.aggr < 0.4) return { tag: 'Turtle', icon: '🐢' };
    if (t.flank > 0.75) return { tag: 'Flanker', icon: '↪️' };
    if (b.competence > 0.8 && t.conc > 0.55) return { tag: 'Sharp', icon: '🧠' };
    if (t.react < 0.25) return { tag: 'Slow', icon: '🐌' };
    return { tag: 'Steady', icon: '⚖️' };
  }

  function generateBrain(seed, team, salt) {
    const rng = new DL.RNG(seed + '|brain|' + team + '|' + (salt || 0));
    const traits = {};
    for (const t of TRAITS) traits[t.key] = Math.round(rng.range(0.08, 0.98) * 100) / 100;
    // competence: mostly decent, sometimes poor
    let comp = rng.range(0.45, 1.0);
    if (rng.chance(0.25)) comp = rng.range(0.15, 0.45);
    const b = {
      team, salt: salt || 0,
      name: rng.pick(RANK) + ' ' + rng.pick(FIRST),
      traits, competence: Math.round(comp * 100) / 100,
    };
    b.archetype = archetype(b);
    return b;
  }

  // ---------- plan catalog ----------
  const PLANS = {
    ME_L:    { icon: '⬆️', label: 'Main effort LEFT' },
    ME_C:    { icon: '➡️', label: 'Main effort CENTER' },
    ME_R:    { icon: '⬇️', label: 'Main effort RIGHT' },
    HOLD:    { icon: '🛡️', label: 'Hold & overwatch' },
    FLANK_L: { icon: '⤴️', label: 'Flank LEFT' },
    FLANK_R: { icon: '⤵️', label: 'Flank RIGHT' },
    SPREAD:  { icon: '↔️', label: 'Spread across front' },
    RESERVE: { icon: '🪑', label: 'Keep reserve back' },
    COMMIT:  { icon: '⏩', label: 'Commit reserve' },
    FALLBACK:{ icon: '↩️', label: 'Fall back' },
    RUSH:    { icon: '🏃', label: 'Rush the objective' },
  };

  // Axis: the officer thinks in "forward" coordinates. u = 0 own edge .. 1 enemy edge. v = 0 top .. 1 bottom.
  function axisOf(map, team) {
    // attack direction: horizontal normally; for AD the attacker still goes toward the defender side.
    return team === 0 ? 1 : -1;
  }

  function laneOf(v) { return v < 0.36 ? 'L' : v > 0.64 ? 'R' : 'C'; }

  // K: knowledge object built by sim
  // {
  //   team, time, map, mode, role ('attack'|'defend'|'both'),
  //   squads: [{id, x, y, alive, strength0, morale, pinned, role, state, fallback}],
  //   enemies: [{x, y, n, squadGuess, age}],  // known enemy contacts (seen now or remembered)
  //   objectives: [{x, y, kind, owner, mine, enemy, team}],
  //   reserveIds: [],
  //   prevPlan
  // }
  function scorePlans(brain, K, rnd) {
    rnd = rnd || Math.random;
    const t = brain.traits;
    const map = K.map;
    const dir = axisOf(map, K.team);
    const W = map.w, H = map.h;
    const u = (x) => dir === 1 ? x / W : 1 - x / W;
    const v = (y) => y / H;

    const alive = K.squads.filter(s => s.alive > 0);
    const n = alive.length;
    const opts = [];
    const add = (id, score, why) => opts.push({ id, score, why });

    // enemy strength by lane (known only)
    const laneE = { L: 0, C: 0, R: 0 };
    let enemySeen = 0;
    for (const e of K.enemies) {
      const w = Math.max(0.25, 1 - e.age / 60) * e.n;
      laneE[laneOf(v(e.y))] += w; enemySeen += w;
    }
    const enemyTotal = Math.max(0.001, laneE.L + laneE.C + laneE.R);
    const weakest = ['L', 'C', 'R'].sort((a, b) => laneE[a] - laneE[b])[0];
    const strongest = ['L', 'C', 'R'].sort((a, b) => laneE[b] - laneE[a])[0];

    // own condition
    const strengthFrac = alive.reduce((s, q) => s + q.alive, 0) / Math.max(1, K.squads.reduce((s, q) => s + q.strength0, 0));
    const pinnedN = alive.filter(s => s.pinned).length;
    const brokenN = alive.filter(s => s.morale < 0.35).length;
    const inContact = K.enemies.some(e => e.age < 3);
    const reserveAlive = alive.filter(s => s.role === 'reserve').length;
    const frontBroken = K.frontBroken;

    // objective pull by lane
    const objLane = { L: 0, C: 0, R: 0 };
    let objU = 0.5, objCount = 0;
    for (const o of K.objectives) {
      const w = o.weight || 1;
      objLane[laneOf(v(o.y))] += w; objU += u(o.x) * w; objCount += w;
    }
    objU = objCount ? objU / objCount : 0.5;
    const objLaneBest = ['L', 'C', 'R'].sort((a, b) => objLane[b] - objLane[a])[0];

    const noise = () => (1 - brain.competence) * (rnd() * 2 - 1) * 0.55;
    const defend = K.role === 'defend';

    // --- main efforts ---
    for (const L of ['L', 'C', 'R']) {
      let s = 0.35 + t.conc * 0.35;
      const reasons = [];
      if (enemySeen > 0.5) {
        const weak = 1 - laneE[L] / enemyTotal;
        s += weak * 0.35 * (0.4 + brain.competence * 0.6);
        if (weakest === L) reasons.push('enemy weak on ' + laneName(L));
      }
      s += (objLane[L] / Math.max(1, objCount)) * 0.45;
      if (objLaneBest === L && objCount) reasons.push('objective on ' + laneName(L));
      if (L === 'C') s += 0.05;
      if (defend) s += 0.05;
      s += t.aggr * 0.12;
      if (K.prevPlan === 'ME_' + L) s += 0.08; // a little consistency
      s += noise();
      add('ME_' + L, s, reasons.join(', ') || ('push ' + laneName(L)));
    }

    // --- spread ---
    {
      let s = 0.25 + (1 - t.conc) * 0.75;
      if (defend) s += 0.12;
      if (K.mode === 'bridges') s += (1 - t.conc) * 0.2;
      s -= brain.competence * 0.1;
      s += noise();
      add('SPREAD', s, 'cover every lane');
    }

    // --- hold ---
    {
      let s = 0.2 + t.caut * 0.45;
      if (defend) s += 0.3;
      if (!inContact && !defend) s -= 0.2;
      if (K.winning && defend) s += 0.15;
      if (pinnedN > 0) s += 0.05;
      s -= t.aggr * 0.2;
      s += noise();
      add('HOLD', s, defend ? 'defend in place' : 'wait and watch');
    }

    // --- flanks ---
    if (n >= 2) {
      for (const L of ['L', 'R']) {
        let s = 0.15 + t.flank * 0.5 + t.aggr * 0.1;
        if (enemySeen > 0.5 && strongest !== L) s += 0.15 * brain.competence;
        if (n < 3) s -= 0.15;
        if (defend) s -= 0.15;
        s += noise();
        add('FLANK_' + L, s, 'go around ' + laneName(L));
      }
    }

    // --- rush (reckless) ---
    if (!defend) {
      let s = 0.1 + t.aggr * 0.55 - t.caut * 0.3;
      s += (1 - brain.competence) * 0.15;
      s += noise();
      add('RUSH', s, 'charge straight in');
    }

    // --- reserve back ---
    if (n >= 3) {
      let s = 0.1 + t.res * 0.55 + t.caut * 0.15;
      if (frontBroken) s -= 0.35 * brain.competence; // good officers notice the front needs help
      if (reserveAlive > 0) s += 0.05;
      s += noise();
      add('RESERVE', s, frontBroken ? 'keep reserve (front in trouble)' : 'keep a reserve');
    }

    // --- commit reserve ---
    if (reserveAlive > 0) {
      let s = 0.25 + t.aggr * 0.25 - t.res * 0.3;
      if (frontBroken) s += 0.4 * (0.3 + brain.competence * 0.7);
      if (inContact) s += 0.1;
      s += noise();
      add('COMMIT', s, frontBroken ? 'front needs help' : 'add weight to attack');
    }

    // --- fallback ---
    {
      let s = -0.1 + t.caut * 0.3 + (1 - strengthFrac) * 0.6 + brokenN * 0.15 + pinnedN * 0.06;
      if (strengthFrac > 0.7) s -= 0.25;
      s += noise();
      add('FALLBACK', s, strengthFrac < 0.6 ? 'heavy losses' : 'preserve force');
    }

    opts.sort((a, b) => b.score - a.score);
    // incompetent officers sometimes pick the 2nd or 3rd best
    let chosenIdx = 0;
    if (rnd() > brain.competence && opts.length > 1) {
      chosenIdx = rnd() < 0.7 ? 1 : Math.min(opts.length - 1, 2);
    }
    return { options: opts, chosenIdx };
  }

  function laneName(L) { return L === 'L' ? 'left' : L === 'R' ? 'right' : 'center'; }

  // Turn a plan into squad assignments: [{squadId, role, tx, ty, lane}]
  // Roles: main, support, overwatch, reserve, screen, flank
  function assignRoles(brain, K, planId) {
    const t = brain.traits;
    const map = K.map;
    const dir = axisOf(map, K.team);
    const W = map.w, H = map.h;
    const alive = K.squads.filter(s => s.alive > 0).slice();
    const n = alive.length;
    const out = [];
    if (!n) return out;

    // objective focus point (in world coords)
    let ox = 0, oy = 0, ow = 0;
    for (const o of K.objectives) { const w = o.weight || 1; ox += o.x * w; oy += o.y * w; ow += w; }
    if (ow) { ox /= ow; oy /= ow; } else { ox = W / 2; oy = H / 2; }

    const laneY = { L: H * 0.2, C: H * 0.5, R: H * 0.8 };
    const defend = K.role === 'defend';
    // how far forward the "line" is: for defenders, near objective; attackers push to objective
    const fwd = dir; // +1 blue moves right

    const byY = alive.slice().sort((a, b) => a.y - b.y);
    const take = (arr, pred) => { const i = arr.findIndex(pred || (() => true)); return i >= 0 ? arr.splice(i, 1)[0] : null; };

    // reserve count from personality
    let reserveN = 0;
    if (n >= 3) reserveN = t.res > 0.75 ? Math.max(1, Math.round(n * 0.34)) : t.res > 0.45 ? 1 : 0;
    if (n >= 6 && t.res > 0.6) reserveN = Math.max(reserveN, 2);
    const prevReserve = alive.filter(s => s.role === 'reserve');

    if (planId === 'COMMIT') reserveN = 0;
    if (planId === 'RESERVE') reserveN = Math.max(1, reserveN);
    if (planId === 'FALLBACK') reserveN = 0;
    reserveN = Math.min(reserveN, Math.max(0, n - 2));

    // choose reserves: prefer previous reserves, else the rearmost squads
    const reserves = [];
    const pool = alive.slice();
    for (const r of prevReserve) { if (reserves.length < reserveN) { const q = take(pool, s => s.id === r.id); if (q) reserves.push(q); } }
    pool.sort((a, b) => (dir === 1 ? a.x - b.x : b.x - a.x));
    while (reserves.length < reserveN && pool.length > 1) reserves.push(pool.shift());

    const reservePos = () => {
      // behind the objective (defend) or behind own line (attack)
      const back = defend ? 260 : 0;
      const rx = defend ? ox - fwd * (200 + back) : (dir === 1 ? W * 0.2 : W * 0.8);
      return { x: DL.clamp(rx, 80, W - 80), y: oy };
    };

    const rp = reservePos();
    reserves.forEach((s, i) => out.push({ squadId: s.id, role: 'reserve', tx: rp.x, ty: DL.clamp(rp.y + (i - (reserves.length - 1) / 2) * 90, 60, H - 60) }));

    const rest = pool;
    const m = rest.length;
    if (!m) return out;

    const pushPoint = (lane, ahead) => {
      // target for a lane: toward objective depth, lane y
      let x = ox + fwd * (ahead || 0);
      let y = laneY[lane];
      if (K.mode === 'bridges' && K.objectives.length) {
        // pick objective closest to lane
        let best = null, bd = 1e9;
        for (const o of K.objectives) { const d = Math.abs(o.y - laneY[lane]) + (o.enemy ? -80 : 0); if (d < bd) { bd = d; best = o; } }
        if (best) { x = best.x + fwd * (ahead || 0); y = best.y; }
      }
      if (K.mode === 'ctf') y = oy; // go to the flag / home itself, not a lane
      return { x: DL.clamp(x, 60, W - 60), y: DL.clamp(y, 60, H - 60) };
    };

    if (planId === 'SPREAD') {
      const lanes = ['L', 'C', 'R'];
      rest.sort((a, b) => a.y - b.y);
      rest.forEach((s, i) => {
        const lane = lanes[Math.min(2, Math.floor(i * 3 / m))];
        const p = defend ? pushPoint(lane, -40) : pushPoint(lane, 0);
        out.push({ squadId: s.id, role: defend ? 'overwatch' : 'main', tx: p.x, ty: p.y, lane });
      });
      return out;
    }

    if (planId === 'HOLD') {
      rest.forEach((s, i) => {
        const spread = (i - (m - 1) / 2) * Math.min(150, 520 / m) * (t.conc < 0.4 ? 2.2 : 1);
        const hx = defend ? ox - fwd * 60 : s.x + fwd * 40;
        out.push({ squadId: s.id, role: 'overwatch', tx: DL.clamp(defend ? hx : Math.max(s.x * (fwd === 1 ? 1 : 0) , 0) || hx, 60, W - 60), ty: DL.clamp(oy + spread, 60, H - 60) });
      });
      // fix hold x for attackers: stay where they are (overwatch from current position)
      if (!defend) for (const a of out) { const s = rest.find(q => q.id === a.squadId); if (s) a.tx = s.x; }
      return out;
    }

    if (planId === 'FALLBACK') {
      rest.forEach((s, i) => {
        const bx = dir === 1 ? Math.max(W * 0.12, s.x - 500) : Math.min(W * 0.88, s.x + 500);
        out.push({ squadId: s.id, role: 'fallback', tx: bx, ty: s.y });
      });
      return out;
    }

    if (planId === 'RUSH') {
      rest.forEach((s, i) => {
        out.push({ squadId: s.id, role: 'rush', tx: ox, ty: DL.clamp(oy + (i - (m - 1) / 2) * 70, 60, H - 60) });
      });
      return out;
    }

    if (planId.startsWith('FLANK_')) {
      const lane = planId.endsWith('L') ? 'L' : 'R';
      const other = lane === 'L' ? 'R' : 'L';
      rest.sort((a, b) => Math.abs(a.y - laneY[lane]) - Math.abs(b.y - laneY[lane]));
      const flankN = Math.max(1, Math.round(m * 0.4));
      rest.forEach((s, i) => {
        if (i < flankN) {
          const p = pushPoint(lane, 120);
          out.push({ squadId: s.id, role: 'flank', tx: p.x, ty: lane === 'L' ? H * 0.08 : H * 0.92, lane, fx: p.x, fy: p.y });
        } else if (i === flankN && m - flankN >= 2) {
          const p = pushPoint('C', -160);
          out.push({ squadId: s.id, role: 'support', tx: p.x, ty: p.y, lane: 'C' });
        } else {
          const p = pushPoint('C', defend ? -40 : 0);
          out.push({ squadId: s.id, role: defend ? 'overwatch' : 'main', tx: p.x, ty: p.y, lane: 'C' });
        }
      });
      return out;
    }

    // Main effort LEFT / CENTER / RIGHT
    const lane = planId.endsWith('L') ? 'L' : planId.endsWith('R') ? 'R' : 'C';
    const offLane = lane === 'L' ? 'R' : 'L';
    // concentration decides how many squads join the main effort
    let mainN = Math.max(1, Math.round(m * (0.34 + t.conc * 0.5)));
    mainN = Math.min(mainN, m);
    let supportN = m - mainN >= 2 ? 1 : (m - mainN >= 1 && !defend ? 1 : 0);
    let screenN = m - mainN - supportN;
    if (defend) { supportN = 0; screenN = m - mainN; }

    rest.sort((a, b) => Math.abs(a.y - laneY[lane]) - Math.abs(b.y - laneY[lane]));
    rest.forEach((s, i) => {
      if (i < mainN) {
        const p = pushPoint(lane, defend ? -30 : 30);
        out.push({ squadId: s.id, role: defend ? 'overwatch' : 'main', tx: DL.clamp(p.x, 60, W - 60), ty: DL.clamp(p.y + (i - (mainN - 1) / 2) * 80, 60, H - 60), lane });
      } else if (i < mainN + supportN) {
        const p = pushPoint(lane, -200);
        out.push({ squadId: s.id, role: 'support', tx: p.x, ty: DL.clamp(p.y + 60, 60, H - 60), lane });
      } else {
        // screen the other side / watch
        const k = i - mainN - supportN;
        const lanes = lane === 'C' ? ['L', 'R'] : [offLane, 'C'];
        const sl = lanes[k % lanes.length];
        const p = pushPoint(sl, defend ? -60 : -80);
        out.push({ squadId: s.id, role: 'screen', tx: p.x, ty: p.y, lane: sl });
      }
    });
    return out;
  }

  DL.Brain = { TRAITS, PLANS, generateBrain, scorePlans, assignRoles, archetype };
})();
