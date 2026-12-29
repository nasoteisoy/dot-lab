// Simulation: dots, squad FSMs, officer decisions, objectives, fog of war, stats.
(function () {
  const DL = window.DL;
  const { dist, clamp } = DL;

  const UNIT_TYPES = {
    rifle: { name: 'Rifle squad', dots: 8, speed: 34, range: 250, sight: 260, hillSight: 1.15, acc: 0.055, fireEvery: 1.1 },
    // future: mg, mortar, vehicle ...
  };

  const ROLE_ICON = { main: '⚔️', support: '💥', overwatch: '👁️', reserve: '🪑', screen: '🛡️', flank: '↪️', rush: '🏃', fallback: '↩️' };
  const STATE_ICON = { Move: '🚶', Hold: '⏸️', Suppress: '💥', Assault: '⚔️', FallBack: '↩️' };

  const P = {
    battleTime: 420,        // seconds per round
    decideEvery: 9,         // base officer rethink interval
    supportDist: 330,       // friendly squad within this = supporting
    pinLevel: 0.6,
    breakMorale: 0.28,
  };

  function createBattle(opts) {
    const seed = opts.seed;
    const mode = opts.mode;
    const round = opts.round || 1;
    const map = DL.MapGen.generate(seed, mode, round);
    const rng = new DL.RNG(seed + '|forces|' + round);
    const nSquads = opts.squads || 3;

    const B = {
      seed, mode, round, map, rng: new DL.RNG(seed + '|sim|' + round + '|' + (opts.brains[0].salt || 0) + '|' + (opts.brains[1].salt || 0)), time: 0, over: false, result: null,
      squads: [], dots: [], officers: [],
      decisions: [], events: [], tracers: [],
      stats: [mkStats(), mkStats()],
      score: [0, 0],
      brains: opts.brains,
      nextDecisionId: 1,
      pendingThink: [],
    };

    for (let team = 0; team < 2; team++) {
      const brain = B.brains[team];
      const sp = map.spawn[team];
      B.officers.push({ team, x: sp.x + (team === 0 ? -60 : 60), y: sp.y, brain, nextThink: 2, prevPlan: null, lastDecision: null, knowledge: null });
      for (let i = 0; i < nSquads; i++) {
        const frac = rng.range(0.6, 1.0);
        const ut = UNIT_TYPES.rifle;
        const nDots = Math.max(3, Math.round(ut.dots * frac));
        const col = i % 3, row = Math.floor(i / 3);
        const cx = sp.x + (team === 0 ? -1 : 1) * col * 70;
        const cy = sp.y + (row - (Math.ceil(nSquads / 3) - 1) / 2) * 150 + (col - 1) * 0;
        const sq = {
          id: team * 100 + i + 1, team, label: (team === 0 ? 'B' : 'R') + (i + 1),
          unitType: 'rifle', x: cx, y: cy, strength0: nDots, alive: nDots,
          state: 'Move', role: 'main', tx: cx, ty: cy, path: [], pathGoal: null,
          morale: 1, suppression: 0, pinned: false, facing: team === 0 ? 0 : Math.PI,
          dots: [], enemySeen: null, lastContact: -99, isolated: false, idleReserve: 0,
          assaultNoSupp: false, stateTime: 0, fallbackUntil: 0, speedMul: 1,
        };
        for (let d = 0; d < nDots; d++) {
          const dot = {
            id: B.dots.length, squad: sq, team, alive: true,
            x: cx + ((d % 4) - 1.5) * 13 * (team === 0 ? 1 : -1), y: cy + (Math.floor(d / 4) - 0.5) * 14,
            hp: 1, supp: 0, cool: rng.range(0, 1), slot: d, cover: 0, facing: sq.facing,
          };
          sq.dots.push(dot); B.dots.push(dot);
        }
        // keep spawn off blocked terrain
        if (map.blocked(sq.x, sq.y)) { sq.x = sp.x; }
        B.squads.push(sq);
      }
    }
    // initial knowledge
    for (const o of B.officers) o.knowledge = { contacts: [] };
    return B;
  }

  function mkStats() {
    return { lost: 0, objTime: 0, isolated: 0, idleReserve: 0, assaultNoSupp: 0, captures: 0, decisions: 0 };
  }

  // ---------------- perception ----------------
  function updateVision(B) {
    const map = B.map;
    for (const d of B.dots) { d.visibleToEnemy = false; d.seenBy = 0; }
    const contacts = [[], []];
    for (const a of B.dots) {
      if (!a.alive) continue;
      const ut = UNIT_TYPES[a.squad.unitType];
      let sight = ut.sight * (map.onHill(a.x, a.y) ? (ut.hillSight || 1.15) : 1);
      if (a.squad.state === 'Move') sight *= 1;
      for (const b of B.dots) {
        if (!b.alive || b.team === a.team || b.visibleToEnemy) continue;
        const dd = dist(a.x, a.y, b.x, b.y);
        if (dd > sight) continue;
        // view cone: 150 degrees around facing; close targets (<70) noticed anyway
        if (dd > 70) {
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          let diff = Math.abs(ang - a.facing); if (diff > Math.PI) diff = 2 * Math.PI - diff;
          if (diff > Math.PI * 0.42) continue;
        }
        let vis = map.los(a.x, a.y, b.x, b.y);
        if (map.terrainAt(b.x, b.y) === map.T.WOODS) vis *= 0.6;
        if (vis > 0.2) { b.visibleToEnemy = true; b.seenBy = vis; }
      }
    }
    // squad-level contacts for each team
    for (let team = 0; team < 2; team++) {
      const k = B.officers[team].knowledge;
      for (const es of B.squads) {
        if (es.team === team) continue;
        const seen = es.dots.filter(d => d.alive && d.visibleToEnemy);
        if (seen.length) {
          const cx = seen.reduce((s, d) => s + d.x, 0) / seen.length;
          const cy = seen.reduce((s, d) => s + d.y, 0) / seen.length;
          const c = k.contacts.find(c => c.squadId === es.id);
          if (c) { c.x = cx; c.y = cy; c.n = seen.length; c.age = 0; c.live = true; }
          else k.contacts.push({ squadId: es.id, x: cx, y: cy, n: seen.length, age: 0, live: true });
        }
      }
      for (const c of k.contacts) { if (c.age > 0 || !c.live) c.age += 0; }
    }
  }

  function ageContacts(B, dt) {
    for (const o of B.officers) {
      for (const c of o.knowledge.contacts) { c.age += dt; c.live = c.age < 0.3; }
      o.knowledge.contacts = o.knowledge.contacts.filter(c => c.age < 75);
    }
  }

  // what a squad itself sees (for its FSM)
  function squadSeesEnemy(B, sq) {
    const k = B.officers[sq.team].knowledge;
    let best = null, bd = 1e9;
    for (const c of k.contacts) {
      if (c.age > 4) continue;
      const d = dist(sq.x, sq.y, c.x, c.y);
      if (d < bd && d < 520) { bd = d; best = c; }
    }
    return best;
  }

  // ---------------- officers ----------------
  function roleFor(B, team) {
    if (B.mode === 'ad') return B.map.attacker === team ? 'attack' : 'defend';
    return 'both';
  }

  function objectivesFor(B, team) {
    const m = B.map, out = [];
    if (B.mode === 'ctf') {
      const enemyFlag = m.objectives.find(o => o.team !== team);
      const ownFlag = m.objectives.find(o => o.team === team);
      const carrier = enemyFlag.carrier != null ? B.dots[enemyFlag.carrier] : null;
      if (carrier && carrier.team === team) {
        out.push({ x: ownFlag.homeX, y: ownFlag.homeY, weight: 2 }); // bring it home
      } else if (carrier && carrier.team !== team) {
        out.push({ x: carrier.x, y: carrier.y, weight: 2 }); // stop enemy carrier
      } else {
        out.push({ x: enemyFlag.x, y: enemyFlag.y, weight: 1.5 });
      }
      // own flag taken? go get it back
      if (ownFlag.carrier != null || dist(ownFlag.x, ownFlag.y, ownFlag.homeX, ownFlag.homeY) > 5) out.push({ x: ownFlag.x, y: ownFlag.y, weight: 1 });
    } else {
      for (const o of m.objectives) {
        let w = 1;
        if (o.owner === team) w = 0.6;
        out.push({ x: o.x, y: o.y, weight: w, owner: o.owner });
      }
    }
    return out;
  }

  function buildKnowledge(B, team) {
    const off = B.officers[team];
    const squads = B.squads.filter(s => s.team === team).map(s => ({
      id: s.id, x: s.x, y: s.y, alive: s.alive, strength0: s.strength0, morale: s.morale, pinned: s.pinned, role: s.role, state: s.state,
    }));
    const enemies = off.knowledge.contacts.map(c => ({ x: c.x, y: c.y, n: c.n, age: c.age }));
    const mine = B.squads.filter(s => s.team === team && s.alive > 0);
    const frontBroken = mine.some(s => s.role !== 'reserve' && (s.isolated || s.morale < 0.4 || s.alive < s.strength0 * 0.5)) ||
      mine.filter(s => s.alive < s.strength0).length >= Math.ceil(mine.length / 2);
    const winning = B.score[team] > B.score[1 - team];
    return {
      team, time: B.time, map: B.map, mode: B.mode, role: roleFor(B, team),
      squads, enemies, objectives: objectivesFor(B, team), prevPlan: off.prevPlan, frontBroken, winning,
    };
  }

  function officerThink(B, off, trigger) {
    const K = buildKnowledge(B, off.team);
    const res = DL.Brain.scorePlans(off.brain, K, () => B.rng.next());
    const chosen = res.options[res.chosenIdx];
    const assigns = DL.Brain.assignRoles(off.brain, K, chosen.id);
    for (const a of assigns) {
      const sq = B.squads.find(s => s.id === a.squadId);
      if (!sq) continue;
      const changed = sq.role !== a.role || dist(sq.tx, sq.ty, a.tx, a.ty) > 40;
      sq.role = a.role;
      sq.tx = a.tx; sq.ty = a.ty;
      if (a.role === 'flank') { sq.flankStage = sq.flankStage || 0; sq.fx = a.fx; sq.fy = a.fy; }
      if (changed) sq.pathGoal = null;
      if (a.role === 'fallback') { sq.state = 'FallBack'; sq.fallbackUntil = B.time + 12; }
    }
    off.prevPlan = chosen.id;
    const dec = {
      id: B.nextDecisionId++, team: off.team, time: B.time, trigger,
      plan: chosen.id, planInfo: DL.Brain.PLANS[chosen.id],
      options: res.options.slice(0, 5).map(o => ({ id: o.id, score: Math.round(o.score * 100) / 100, why: o.why, icon: DL.Brain.PLANS[o.id].icon, label: DL.Brain.PLANS[o.id].label })),
      pickedRank: res.chosenIdx,
      reason: chosen.why,
      assigns: assigns.map(a => ({ ...a })),
      seen: K.enemies.map(e => ({ ...e })),
      own: K.squads.map(s => ({ ...s })),
      objectives: K.objectives.map(o => ({ ...o })),
      role: K.role,
    };
    if (res.chosenIdx > 0) dec.reason = 'odd pick (#' + (res.chosenIdx + 1) + '): ' + chosen.why;
    B.decisions.push(dec);
    off.lastDecision = dec;
    B.stats[off.team].decisions++;
    const react = off.brain.traits.react;
    off.nextThink = B.time + P.decideEvery * (1.6 - react * 1.1) + B.rng.next() * 2;
    B.pendingThink.push(dec);
    return dec;
  }

  // ---------------- squad FSM ----------------
  function setGoal(B, sq, x, y) {
    if (sq.pathGoal && dist(sq.pathGoal.x, sq.pathGoal.y, x, y) < 25 && sq.path.length) return;
    sq.path = DL.MapGen.findPath(B.map, sq.x, sq.y, x, y);
    sq.pathGoal = { x, y };
  }

  function moveSquadAlongPath(B, sq, dt, speed) {
    if (!sq.path.length) return true;
    const wp = sq.path[0];
    const d = dist(sq.x, sq.y, wp.x, wp.y);
    if (d < 14) { sq.path.shift(); return sq.path.length === 0; }
    const step = Math.min(d, speed * dt);
    const nx = sq.x + (wp.x - sq.x) / d * step, ny = sq.y + (wp.y - sq.y) / d * step;
    if (!B.map.blocked(nx, ny)) { sq.x = nx; sq.y = ny; }
    else { sq.pathGoal = null; sq.path = []; }
    sq.facing = Math.atan2(wp.y - sq.y, wp.x - sq.x);
    return false;
  }

  function supportCount(B, sq) {
    let friends = 0, foes = 0, foeDots = 0;
    for (const o of B.squads) {
      if (o === sq || o.alive <= 0) continue;
      const d = dist(o.x, o.y, sq.x, sq.y);
      if (o.team === sq.team && d < P.supportDist) friends++;
      if (o.team !== sq.team && d < P.supportDist + 60) { foes++; foeDots += o.alive; }
    }
    return { friends, foes, foeDots };
  }

  function updateSquad(B, sq, dt) {
    if (sq.alive <= 0) { sq.state = 'Dead'; return; }
    const ut = UNIT_TYPES[sq.unitType];
    sq.stateTime += dt;
    const enemy = squadSeesEnemy(B, sq);
    sq.enemySeen = enemy;
    if (enemy) sq.lastContact = B.time;

    // suppression / morale aggregate
    const live = sq.dots.filter(d => d.alive);
    sq.suppression = live.reduce((s, d) => s + d.supp, 0) / Math.max(1, live.length);
    sq.pinned = sq.suppression > P.pinLevel;
    const lossFrac = 1 - sq.alive / sq.strength0;
    const sc = supportCount(B, sq);
    const wasIso = sq.isolated;
    sq.isolated = sc.foeDots >= sq.alive * 2.5 && sc.friends === 0 && (B.time - sq.lastContact < 4);
    if (sq.isolated && !wasIso) B.stats[sq.team].isolated++;
    const target = clamp(1 - lossFrac * 0.9 - sq.suppression * 0.35 - (sq.isolated ? 0.3 : 0) + (sc.friends > 0 ? 0.08 : 0), 0, 1);
    sq.morale += (target - sq.morale) * Math.min(1, dt * 0.25);
    if (sq.morale > target + 0.3) sq.morale -= dt * 0.05;

    // CTF: the squad carrying the enemy flag heads straight home
    sq.carrying = false;
    if (B.mode === 'ctf') {
      const ef = B.map.objectives.find(o => o.kind === 'flag' && o.team !== sq.team);
      if (ef && ef.carrier != null && B.dots[ef.carrier].squad === sq) {
        const own = B.map.objectives.find(o => o.kind === 'flag' && o.team === sq.team);
        sq.carrying = true;
        sq.tx = own.homeX; sq.ty = own.homeY;
        if (sq.role === 'reserve' || sq.role === 'screen' || sq.role === 'fallback') sq.role = 'main';
      }
    }
    const speed = ut.speed * (sq.pinned ? 0 : 1) * (B.map.terrainAt(sq.x, sq.y) === B.map.T.WOODS ? 0.75 : 1);
    const goalDist = dist(sq.x, sq.y, sq.tx, sq.ty);
    const prev = sq.state;

    // --- transitions ---
    if (sq.state === 'FallBack' && sq.role !== 'fallback' && B.time >= sq.fallbackUntil && sq.morale < 0.5 && sq.stateTime < 25) {
      sq.state = 'FallBack'; // stay broken until morale recovers
    } else if (sq.morale < P.breakMorale || B.time < sq.fallbackUntil) {
      sq.state = 'FallBack';
    } else if (sq.pinned) {
      sq.state = enemy ? 'Suppress' : 'Hold';
    } else {
      switch (sq.role) {
        case 'reserve':
          sq.state = goalDist > 30 ? 'Move' : 'Hold';
          break;
        case 'overwatch':
          if (enemy && dist(sq.x, sq.y, enemy.x, enemy.y) < ut.range * 1.05) sq.state = 'Suppress';
          else sq.state = goalDist > 30 ? 'Move' : 'Hold';
          break;
        case 'support':
          if (enemy && dist(sq.x, sq.y, enemy.x, enemy.y) < ut.range * 1.1) sq.state = 'Suppress';
          else sq.state = goalDist > 30 ? 'Move' : 'Hold';
          break;
        case 'screen':
          if (enemy && dist(sq.x, sq.y, enemy.x, enemy.y) < ut.range) sq.state = 'Suppress';
          else sq.state = goalDist > 30 ? 'Move' : 'Hold';
          break;
        case 'fallback':
          sq.state = goalDist > 30 ? 'FallBack' : 'Hold';
          break;
        case 'flank': {
          if (enemy && dist(sq.x, sq.y, enemy.x, enemy.y) < ut.range * 0.8 && sq.flankStage >= 1) sq.state = 'Assault';
          else sq.state = 'Move';
          break;
        }
        case 'rush':
          if (enemy && dist(sq.x, sq.y, enemy.x, enemy.y) < ut.range * 0.9) sq.state = 'Assault';
          else sq.state = goalDist > 30 ? 'Move' : 'Hold';
          break;
        case 'main':
        default: {
          if (enemy) {
            const ed = dist(sq.x, sq.y, enemy.x, enemy.y);
            const enemySq = B.squads.find(s => s.id === enemy.squadId);
            const enemySupp = enemySq ? enemySq.suppression : 0;
            if (ed > ut.range * 0.95) sq.state = 'Move';
            else if (enemySupp < 0.35 && sq.state !== 'Assault') sq.state = 'Suppress';
            else if (enemySupp < 0.35 && sq.state === 'Assault' && sq.stateTime < 4) sq.state = 'Assault';
            else sq.state = 'Assault';
            // support nearby suppressing? then assault sooner
            if (sq.state === 'Suppress') {
              const helper = B.squads.some(o => o.team === sq.team && o !== sq && o.alive > 0 && o.state === 'Suppress' && dist(o.x, o.y, enemy.x, enemy.y) < ut.range * 1.1);
              if (helper && enemySupp > 0.2) sq.state = 'Assault';
            }
          } else sq.state = goalDist > 30 ? 'Move' : (B.mode === 'koth' || B.mode === 'bridges' || B.mode === 'ad' ? 'Hold' : 'Hold');
          break;
        }
      }
    }
    if (sq.carrying && !sq.pinned && sq.state !== 'FallBack' && dist(sq.x, sq.y, sq.tx, sq.ty) > 30) sq.state = 'Move'; // run the flag home
    if (sq.state !== prev) {
      sq.stateTime = 0;
      if (sq.state === 'Assault' && enemy) {
        const enemySq = B.squads.find(s => s.id === enemy.squadId);
        const helper = B.squads.some(o => o.team === sq.team && o !== sq && o.alive > 0 && o.state === 'Suppress');
        const helperOnThem = enemySq && B.squads.some(o => o.team === sq.team && o !== sq && o.alive > 0 && o.state === 'Suppress' && dist(o.x, o.y, enemySq.x, enemySq.y) < ut.range * 1.2);
        if (enemySq && enemySq.suppression < 0.25 && !helperOnThem) {
          B.stats[sq.team].assaultNoSupp++;
          sq.assaultNoSupp = true;
        } else sq.assaultNoSupp = false;
      }
    }

    // --- actions ---
    let moveSpeed = speed;
    switch (sq.state) {
      case 'Move': {
        let gx = sq.tx, gy = sq.ty;
        if (sq.role === 'flank') {
          const edgeY = sq.ty;
          if (!sq.flankStage) {
            gx = sq.tx; gy = edgeY;
            if (Math.abs(sq.y - edgeY) < 60) sq.flankStage = 1;
          }
          if (sq.flankStage === 1) { gx = sq.fx; gy = edgeY; if (Math.abs(sq.x - sq.fx) < 80) sq.flankStage = 2; }
          if (sq.flankStage >= 2) { gx = sq.fx; gy = sq.fy; }
        }
        // main effort: bound toward enemy if seen but far, still toward goal
        setGoal(B, sq, gx, gy);
        moveSquadAlongPath(B, sq, dt, moveSpeed);
        break;
      }
      case 'Assault': {
        if (enemy) {
          // advance on the enemy, but stop at close range
          const ed = dist(sq.x, sq.y, enemy.x, enemy.y);
          if (ed > 70) {
            setGoal(B, sq, enemy.x, enemy.y);
            moveSquadAlongPath(B, sq, dt, moveSpeed * 1.15);
          }
          sq.facing = Math.atan2(enemy.y - sq.y, enemy.x - sq.x);
        } else {
          setGoal(B, sq, sq.tx, sq.ty);
          moveSquadAlongPath(B, sq, dt, moveSpeed);
        }
        break;
      }
      case 'Suppress':
        if (enemy) sq.facing = Math.atan2(enemy.y - sq.y, enemy.x - sq.x);
        break;
      case 'Hold':
        if (enemy) sq.facing = Math.atan2(enemy.y - sq.y, enemy.x - sq.x);
        else sq.facing = sq.team === 0 ? 0 : Math.PI;
        if (sq.role === 'reserve' && goalDist > 30 && !sq.pinned) { setGoal(B, sq, sq.tx, sq.ty); moveSquadAlongPath(B, sq, dt, moveSpeed); }
        break;
      case 'FallBack': {
        const bx = sq.team === 0 ? Math.max(60, sq.x - 420) : Math.min(B.map.w - 60, sq.x + 420);
        if (sq.role !== 'fallback') setGoal(B, sq, bx, sq.y);
        else setGoal(B, sq, sq.tx, sq.ty);
        moveSquadAlongPath(B, sq, dt, ut.speed * 1.1);
        break;
      }
    }

    // idle reserve tracking: reserve sitting while a friendly front squad is in trouble
    if (sq.role === 'reserve' && (sq.state === 'Hold')) {
      const frontTrouble = B.squads.some(o => o.team === sq.team && o !== sq && o.alive > 0 && o.role !== 'reserve' && (o.isolated || o.morale < 0.45 || o.pinned));
      if (frontTrouble) B.stats[sq.team].idleReserve += dt;
    }
  }

  // ---------------- dots ----------------
  function slotOffset(sq, slot) {
    const cols = 4;
    const c = slot % cols, r = Math.floor(slot / cols);
    const lx = (r - 0.5) * 15;       // depth
    const ly = (c - 1.5) * 14;       // width
    const f = sq.facing;
    // local: -lx is behind facing
    const fx = Math.cos(f), fy = Math.sin(f);
    return { x: -lx * fx - ly * fy, y: -lx * fy + ly * fx };
  }

  function updateDots(B, dt) {
    const map = B.map;
    for (const d of B.dots) {
      if (!d.alive) continue;
      const sq = d.squad;
      const ut = UNIT_TYPES[sq.unitType];
      const off = slotOffset(sq, d.slot);
      let tx = sq.x + off.x, ty = sq.y + off.y;
      if (map.blocked(tx, ty)) { tx = sq.x; ty = sq.y; }
      const dd = dist(d.x, d.y, tx, ty);
      const pinned = d.supp > P.pinLevel;
      if (dd > 3 && !pinned) {
        const sp = ut.speed * 1.25 * (dd > 80 ? 1.4 : 1);
        const st = Math.min(dd, sp * dt);
        const nx = d.x + (tx - d.x) / dd * st, ny = d.y + (ty - d.y) / dd * st;
        if (!map.blocked(nx, ny)) { d.x = nx; d.y = ny; }
        else if (!map.blocked(nx, d.y)) d.x = nx;
        else if (!map.blocked(d.x, ny)) d.y = ny;
        d.facing = Math.atan2(ty - d.y, tx - d.x);
      } else d.facing = sq.facing;
      d.cover = map.coverAt(d.x, d.y);
      d.supp = Math.max(0, d.supp - dt * (d.cover > 0 ? 0.16 : 0.11));

      // shooting
      d.cool -= dt;
      if (d.cool > 0) continue;
      if (sq.state === 'FallBack' && B.rng.next() < 0.5) { d.cool = 0.5; continue; }
      let best = null, bd = 1e9;
      const range = ut.range * (map.onHill(d.x, d.y) ? 1.2 : 1);
      for (const e of B.dots) {
        if (!e.alive || e.team === d.team) continue;
        const ed = dist(d.x, d.y, e.x, e.y);
        if (ed > range || ed > bd) continue;
        let ang = Math.atan2(e.y - d.y, e.x - d.x) - d.facing;
        ang = Math.atan2(Math.sin(ang), Math.cos(ang));
        if (Math.abs(ang) > Math.PI * 0.5 && ed > 60) continue;
        const vis = map.los(d.x, d.y, e.x, e.y);
        if (vis < 0.2) continue;
        bd = ed; best = e;
      }
      d.cool = ut.fireEvery * (0.8 + B.rng.next() * 0.5) * (pinned ? 1.8 : 1);
      if (!best) continue;
      // fire
      let p = ut.acc * (1 - bd / (range * 1.3));
      p *= 1 - best.cover * 0.75;
      if (sq.state === 'Move' || sq.state === 'Assault') p *= 0.7;
      if (pinned) p *= 0.5;
      if (best.squad.state === 'Assault' || best.squad.state === 'Move') p *= 1.25; // moving in open
      if (map.terrainAt(best.x, best.y) === map.T.WOODS) p *= 0.8;
      const hit = B.rng.next() < p;
      best.supp = Math.min(1.2, best.supp + 0.13 * (1 - best.cover * 0.5));
      B.tracers.push({ x0: d.x, y0: d.y, x1: best.x + (hit ? 0 : (B.rng.next() - 0.5) * 18), y1: best.y + (hit ? 0 : (B.rng.next() - 0.5) * 18), team: d.team, life: 0.18, hit });
      if (hit) {
        best.alive = false;
        best.squad.alive--;
        B.stats[best.team].lost++;
        best.squad.morale -= 0.06;
        // flag drop
        for (const o of map.objectives) if (o.kind === 'flag' && o.carrier === best.id) { o.carrier = null; o.x = best.x; o.y = best.y; }
      }
    }
    for (const t of B.tracers) t.life -= dt;
    B.tracers = B.tracers.filter(t => t.life > 0);
  }

  // ---------------- objectives ----------------
  function updateObjectives(B, dt) {
    const m = B.map;
    const liveDots = (team) => B.dots.filter(d => d.alive && d.team === team);
    if (B.mode === 'ctf') {
      for (const f of m.objectives) {
        if (f.carrier == null && dist(f.x, f.y, f.homeX, f.homeY) > 5) {
          f.dropTime = (f.dropTime || 0) + dt;
          if (f.dropTime > 45) { f.x = f.homeX; f.y = f.homeY; f.dropTime = 0; }
        } else f.dropTime = 0;
        if (f.carrier != null) {
          const c = B.dots[f.carrier];
          f.x = c.x; f.y = c.y;
          const own = m.objectives.find(o => o.team === c.team);
          if (dist(c.x, c.y, own.homeX, own.homeY) < 70 && dist(own.x, own.y, own.homeX, own.homeY) < 5) {
            B.score[c.team]++; B.stats[c.team].captures++;
            f.carrier = null; f.x = f.homeX; f.y = f.homeY;
            B.events.push({ time: B.time, team: c.team, icon: '🚩', text: 'capture' });
            if (B.score[c.team] >= 3) endBattle(B, c.team, 'flags');
          }
        } else {
          for (const d of B.dots) {
            if (!d.alive) continue;
            if (dist(d.x, d.y, f.x, f.y) < 26) {
              if (d.team !== f.team) { f.carrier = d.id; break; }
              else if (dist(f.x, f.y, f.homeX, f.homeY) > 5) { f.x = f.homeX; f.y = f.homeY; break; } // return own flag
            }
          }
        }
      }
      return;
    }
    for (const o of m.objectives) {
      const cnt = [0, 0];
      for (const d of B.dots) if (d.alive && dist(d.x, d.y, o.x, o.y) < o.r) cnt[d.team]++;
      let who = -1;
      if (cnt[0] > 0 && cnt[1] === 0) who = 0;
      if (cnt[1] > 0 && cnt[0] === 0) who = 1;
      if (who >= 0 && o.owner !== who) {
        if (o.capTeam !== who) { o.capTeam = who; o.cap = 0; }
        o.cap += dt / 12;
        if (o.cap >= 1) { o.owner = who; o.cap = 0; o.capTeam = -1; B.events.push({ time: B.time, team: who, icon: '⚑', text: 'zone' }); }
      } else if (who < 0 && cnt[0] === 0 && cnt[1] === 0) { o.cap = Math.max(0, o.cap - dt / 20); }
      if (o.owner >= 0) { B.stats[o.owner].objTime += dt; }
      o.cnt = cnt;
    }
    if (B.mode === 'ad') {
      const o = m.objectives[0];
      if (o.owner === m.attacker && B.stats[m.attacker].objTime > 25) endBattle(B, m.attacker, 'objective');
    }
  }

  function endBattle(B, winner, why) {
    if (B.over) return;
    B.over = true;
    B.result = { winner, why, time: B.time };
  }

  function checkEnd(B) {
    if (B.over) return;
    for (let t = 0; t < 2; t++) {
      if (!B.squads.some(s => s.team === t && s.alive > 0)) { endBattle(B, 1 - t, 'eliminated'); return; }
    }
    if (B.time >= P.battleTime) {
      let w = -1;
      if (B.mode === 'ctf') w = B.score[0] === B.score[1] ? -1 : (B.score[0] > B.score[1] ? 0 : 1);
      else if (B.mode === 'ad') { const o = B.map.objectives[0]; w = o.owner === B.map.defender ? B.map.defender : B.map.attacker; }
      else w = B.stats[0].objTime === B.stats[1].objTime ? -1 : (B.stats[0].objTime > B.stats[1].objTime ? 0 : 1);
      endBattle(B, w, 'time');
    }
  }

  // ---------------- step ----------------
  function step(B, dt) {
    if (B.over) return;
    B.time += dt;
    B.visionTimer = (B.visionTimer || 0) - dt;
    if (B.visionTimer <= 0) { updateVision(B); B.visionTimer = 0.25; }
    ageContacts(B, dt);

    for (const off of B.officers) {
      // event triggers: contact newly, squad lost
      const lost = B.squads.filter(s => s.team === off.team && s.alive <= 0).length;
      let trigger = null;
      if (off.lastLost != null && lost > off.lastLost) trigger = '💀';
      off.lastLost = lost;
      const contact = off.knowledge.contacts.some(c => c.age < 1);
      if (off.hadContact === false && contact && B.time > (off.nextThink - 4)) trigger = trigger || '👁️';
      off.hadContact = contact;
      if (B.time >= off.nextThink) trigger = trigger || '⏱️';
      if (trigger && B.time > 1) officerThink(B, off, trigger);
      else if (trigger) officerThink(B, off, '🏁');
    }

    for (const sq of B.squads) updateSquad(B, sq, dt);
    updateDots(B, dt);
    updateObjectives(B, dt);
    checkEnd(B);

    // officers follow behind their squads
    for (const off of B.officers) {
      const mine = B.squads.filter(s => s.team === off.team && s.alive > 0);
      if (!mine.length) continue;
      const cx = mine.reduce((s, q) => s + q.x, 0) / mine.length;
      const cy = mine.reduce((s, q) => s + q.y, 0) / mine.length;
      const tx = cx + (off.team === 0 ? -140 : 140), ty = cy;
      const d = dist(off.x, off.y, tx, ty);
      if (d > 10) { const st = Math.min(d, 40 * dt); const nx = off.x + (tx - off.x) / d * st, ny = off.y + (ty - off.y) / d * st; if (!B.map.blocked(nx, ny)) { off.x = nx; off.y = ny; } }
    }
  }

  DL.Sim = { UNIT_TYPES, ROLE_ICON, STATE_ICON, P, createBattle, step, roleFor };
})();
