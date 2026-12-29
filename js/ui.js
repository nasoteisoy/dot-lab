// UI: setup, loop, camera, panels, timeline, judging, scorecard.
(function () {
  const DL = window.DL;
  const $ = (id) => document.getElementById(id);
  const canvas = $('map'), ctx = canvas.getContext('2d');
  const mini = $('minimap'), mctx = mini.getContext('2d');

  const S = {
    seed: null, modeChoice: 'random', mode: 'ctf', squads: 3, round: 1,
    brainSalt: [0, 0], brains: null,
    B: null, terrain: null,
    paused: true, speed: 0.5, autoPause: true, cones: false, hideBrains: false,
    cam: { x: 1800, y: 1100, zoom: 0.4 },
    selected: null, showPlan: true, thinkQueue: [], queued: null,
    acc: 0, last: 0,
    rounds: [], // AD round results
    judgments: loadJudgments(),
  };

  function loadJudgments() { try { return JSON.parse(localStorage.getItem('dotlab.judgments') || '{}'); } catch (e) { return {}; } }
  function saveJudgments() { try { localStorage.setItem('dotlab.judgments', JSON.stringify(S.judgments)); } catch (e) {} }
  function jkey(dec) { return [S.seed, S.mode, S.round, S.brainSalt.join('-'), dec.team, dec.id].join('|'); }

  // ---------- setup ----------
  function pickMode(seed) {
    if (S.modeChoice !== 'random') return S.modeChoice;
    const r = new DL.RNG(seed + '|mode');
    return r.pick(DL.MapGen.MODE_IDS);
  }
  function makeBrains() {
    S.brains = [DL.Brain.generateBrain(S.seed, 0, S.brainSalt[0]), DL.Brain.generateBrain(S.seed, 1, S.brainSalt[1])];
  }
  function startBattle(newSeed, keepRound) {
    if (newSeed) S.seed = newSeed;
    if (!keepRound) { S.round = 1; S.rounds = []; }
    S.mode = pickMode(S.seed);
    if (!S.brains || newSeed) makeBrains();
    $('seedInput').value = S.seed;
    S.B = DL.Sim.createBattle({ seed: S.seed, mode: S.mode, round: S.round, squads: S.squads, brains: S.brains });
    S.terrain = DL.Render.buildTerrain(S.B.map);
    S.selected = null;
    S.thinkQueue = []; S.queued = null;
    S.paused = false;
    S.ended = false;
    $('scorecard').classList.add('hidden');
    fit();
    renderBrains();
    renderTimeline();
    renderThink();
    updateHud();
  }

  // ---------- camera ----------
  function resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = canvas.getBoundingClientRect();
    canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    S.vw = r.width; S.vh = r.height;
  }
  function fit() {
    if (!S.B) return;
    const m = S.B.map;
    S.cam.zoom = Math.min(S.vw / m.w, S.vh / m.h) * 0.98;
    S.cam.x = m.w / 2; S.cam.y = m.h / 2;
  }
  function screenToWorld(sx, sy) {
    return { x: (sx - S.vw / 2) / S.cam.zoom + S.cam.x, y: (sy - S.vh / 2) / S.cam.zoom + S.cam.y };
  }
  const pointers = new Map();
  let dragMoved = false;
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); dragMoved = false; });
  canvas.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    if (pointers.size === 1) {
      const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) dragMoved = true;
      S.cam.x -= dx / S.cam.zoom; S.cam.y -= dy / S.cam.zoom;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    } else if (pointers.size === 2) {
      const ids = [...pointers.keys()];
      const other = pointers.get(ids.find(i => i !== e.pointerId));
      const oldD = Math.hypot(prev.x - other.x, prev.y - other.y);
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const newD = Math.hypot(e.clientX - other.x, e.clientY - other.y);
      if (oldD > 0) zoomAt(newD / oldD, (e.clientX + other.x) / 2, (e.clientY + other.y) / 2);
      dragMoved = true;
    }
  });
  const endPtr = (e) => { pointers.delete(e.pointerId); };
  canvas.addEventListener('pointerup', endPtr); canvas.addEventListener('pointercancel', endPtr);
  function zoomAt(f, cx, cy) {
    const r = canvas.getBoundingClientRect();
    const sx = cx - r.left, sy = cy - r.top;
    const before = screenToWorld(sx, sy);
    S.cam.zoom = DL.clamp(S.cam.zoom * f, 0.12, 3);
    const after = screenToWorld(sx, sy);
    S.cam.x += before.x - after.x; S.cam.y += before.y - after.y;
  }
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY); }, { passive: false });
  mini.addEventListener('pointerdown', (e) => {
    const r = mini.getBoundingClientRect();
    S.cam.x = (e.clientX - r.left) / r.width * S.B.map.w;
    S.cam.y = (e.clientY - r.top) / r.height * S.B.map.h;
  });

  // ---------- panels ----------
  function brainCard(b, team) {
    const hide = S.hideBrains;
    const traits = DL.Brain.TRAITS.map(t => {
      const v = b.traits[t.key];
      return '<div class="trait" title="' + t.name + '"><span>' + t.icon + '</span><div class="bar"><i style="width:' + (hide ? 0 : v * 100) + '%"></i></div><span>' + (hide ? '?' : Math.round(v * 100)) + '</span></div>';
    }).join('');
    const comp = '<div class="trait" title="Competence (revealed at end)"><span>🧠</span><div class="bar"><i style="width:' + ((hide || !S.ended) ? 0 : b.competence * 100) + '%;background:#34d399"></i></div><span>' + ((hide || !S.ended) ? '?' : Math.round(b.competence * 100)) + '</span></div>';
    return '<div class="brain t' + team + (hide ? ' hiddenbrain' : '') + '">' +
      '<div class="nm"><span>' + (team === 0 ? '🔵' : '🔴') + ' ' + (hide ? '???' : b.name) + '</span><span class="arch">' + (hide ? '❓' : b.archetype.icon + ' ' + b.archetype.tag) + '</span></div>' +
      traits + comp + '</div>';
  }
  function renderBrains() {
    if (!S.brains) return;
    $('brainCards').innerHTML = brainCard(S.brains[0], 0) + brainCard(S.brains[1], 1);
    $('btnHide').textContent = S.hideBrains ? '👁️' : '🙈';
  }

  function fmtTime(t) { t = Math.floor(t); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }

  function thinkHTML(dec) {
    const maxS = Math.max(0.01, ...dec.options.map(o => Math.abs(o.score)));
    const opts = dec.options.map((o, i) => {
      const chosen = o.id === dec.plan;
      const w = Math.max(2, (Math.max(0, o.score) / maxS) * 100);
      return '<div class="opt' + (chosen ? ' chosen' : '') + '"><span>' + o.icon + '</span><div><div class="lbl">' + o.label + '</div><div class="bar"><i style="width:' + w + '%"></i></div></div><span>' + o.score.toFixed(2) + (chosen ? ' ✅' : '') + '</span></div>';
    }).join('');
    const roles = dec.assigns.map(a => { const sq = S.B.squads.find(s => s.id === a.squadId); return '<span>' + (sq ? sq.label : a.squadId) + DL.Sim.ROLE_ICON[a.role] + '</span>'; }).join('');
    const j = S.judgments[jkey(dec)] || {};
    return '<div class="th"><span>' + (dec.team === 0 ? '🔵' : '🔴') + ' 🧠 ' + dec.trigger + ' ⏱️' + fmtTime(dec.time) + '</span><span>' + dec.planInfo.icon + ' ' + dec.planInfo.label + '</span></div>' +
      opts +
      '<div class="reason">💬 ' + dec.reason + ' · 👻' + dec.seen.length + '</div>' +
      '<div class="roles">' + roles + '</div>' +
      '<div class="judge"><button data-v="up" class="' + (j.verdict === 'up' ? 'sel' : '') + '">👍</button><button data-v="down" class="' + (j.verdict === 'down' ? 'selbad' : '') + '">👎</button><input id="noteInput" maxlength="140" placeholder="📝" value="' + (j.note ? String(j.note).replace(/"/g, '&quot;') : '') + '"></div>';
  }
  function currentDec() {
    if (S.selected) return S.selected;
    if (!S.B) return null;
    // latest decision of either side
    return S.B.decisions.length ? S.B.decisions[S.B.decisions.length - 1] : null;
  }
  function renderThink() {
    const dec = currentDec();
    const el = $('think');
    if (!dec) { el.classList.add('hidden'); return; }
    el.classList.remove('hidden');
    el.classList.toggle('t0', dec.team === 0);
    el.classList.toggle('t1', dec.team === 1);
    let q = '';
    if (S.queued && S.thinkQueue.length) q = '<div class="queue">⏭️ ' + S.thinkQueue.length + ' 🧠</div>';
    el.innerHTML = q + thinkHTML(dec);
    el.querySelectorAll('.judge button').forEach(b => b.onclick = () => { judge(dec, b.dataset.v); });
    const ni = $('noteInput');
    if (ni) ni.onchange = () => { const k = jkey(dec); S.judgments[k] = S.judgments[k] || {}; S.judgments[k].note = ni.value; saveJudgments(); renderTimeline(); };
  }
  function judge(dec, v) {
    const k = jkey(dec);
    const j = S.judgments[k] || {};
    j.verdict = j.verdict === v ? null : v;
    S.judgments[k] = j; saveJudgments();
    renderThink(); renderTimeline();
  }

  function renderTimeline() {
    const tl = $('timeline');
    if (!S.B) { tl.innerHTML = ''; return; }
    const cur = currentDec();
    tl.innerHTML = S.B.decisions.map(d => {
      const j = S.judgments[jkey(d)] || {};
      return '<div class="tl t' + d.team + (cur === d ? ' sel' : '') + '" data-id="' + d.id + '">' +
        '<div class="row"><span>' + (d.team === 0 ? '🔵' : '🔴') + d.trigger + '</span><span>' + fmtTime(d.time) + '</span></div>' +
        '<div class="row"><span>' + d.planInfo.icon + '</span><span>' + (j.verdict === 'up' ? '👍' : j.verdict === 'down' ? '👎' : '') + (j.note ? '📝' : '') + '</span></div>' +
        '<div class="jb"><button data-v="up">👍</button><button data-v="down">👎</button></div></div>';
    }).join('');
    tl.querySelectorAll('.tl').forEach(el => {
      const d = S.B.decisions.find(x => x.id === +el.dataset.id);
      el.onclick = (e) => {
        if (e.target.dataset && e.target.dataset.v) { judge(d, e.target.dataset.v); return; }
        selectDecision(d);
      };
    });
    const n = Object.values(S.judgments).filter(j => j.verdict).length;
    $('judgeCount').textContent = n ? '👍👎 ' + n : '';
    const sel = tl.querySelector('.tl.sel');
    if (sel && !S.selected) sel.scrollIntoView({ inline: 'end', block: 'nearest' });
  }
  function selectDecision(d) {
    S.selected = d;
    S.paused = true; updatePauseBtn();
    // center camera on the deciding officer's squads at that time
    if (d.own.length) {
      S.cam.x = d.own.reduce((s, q) => s + q.x, 0) / d.own.length;
      S.cam.y = d.own.reduce((s, q) => s + q.y, 0) / d.own.length;
      if (S.cam.zoom < 0.35) S.cam.zoom = 0.45;
    }
    $('side').classList.remove('collapsed'); document.body.classList.remove('panel-collapsed'); $('btnPanelOpen').classList.add('hidden'); resize();
    renderThink(); renderTimeline();
  }

  function updateHud() {
    const B = S.B; if (!B) return;
    const M = DL.MapGen.MODES[B.mode];
    $('hudMode').textContent = M.icon + ' ' + M.name;
    let rtxt = '🌱 ' + B.seed;
    if (B.mode === 'ad') rtxt = 'R' + B.round + ' · ' + (B.map.attacker === 0 ? '🔵⚔️ 🔴🛡️' : '🔴⚔️ 🔵🛡️') + ' · ' + rtxt;
    $('hudRound').textContent = rtxt;
    $('hudTime').textContent = fmtTime(B.time) + ' / ' + fmtTime(DL.Sim.P.battleTime);
    if (B.mode === 'ctf') { $('scoreB').textContent = '🚩' + B.score[0]; $('scoreR').textContent = '🚩' + B.score[1]; }
    else { $('scoreB').textContent = Math.floor(B.stats[0].objTime) + 's'; $('scoreR').textContent = Math.floor(B.stats[1].objTime) + 's'; }
  }
  function updatePauseBtn() { $('btnPause').textContent = S.paused ? '▶️' : '⏸️'; }

  // ---------- scorecard ----------
  function scorecardHTML(B) {
    const r = B.result;
    const win = r.winner < 0 ? '🤝 Draw' : (r.winner === 0 ? '🔵 wins' : '🔴 wins');
    const why = { time: '⏱️', flags: '🚩', objective: '🎯', eliminated: '💀' }[r.why] || '';
    const st = B.stats;
    const alive = (t) => B.squads.filter(s => s.team === t).reduce((s, q) => s + q.alive, 0);
    const rows = [
      ['💀 lost', st[0].lost, st[1].lost],
      ['👥 left', alive(0), alive(1)],
      [B.mode === 'ctf' ? '🚩 captures' : '⏱️ obj seconds', B.mode === 'ctf' ? B.score[0] : Math.floor(st[0].objTime), B.mode === 'ctf' ? B.score[1] : Math.floor(st[1].objTime)],
      ['⚠️ 3v1 isolated', st[0].isolated, st[1].isolated],
      ['🪑 idle reserve s', Math.floor(st[0].idleReserve), Math.floor(st[1].idleReserve)],
      ['🏃💥 assault w/o suppression', st[0].assaultNoSupp, st[1].assaultNoSupp],
      ['🧠 decisions', st[0].decisions, st[1].decisions],
      ['🧠 competence', Math.round(B.brains[0].competence * 100), Math.round(B.brains[1].competence * 100)],
    ];
    let roundsHTML = '';
    if (B.mode === 'ad') {
      S.rounds[B.round - 1] = { winner: r.winner, attacker: B.map.attacker };
      if (S.rounds.length >= 1) {
        roundsHTML = '<div style="text-align:center;margin-top:6px">' + S.rounds.map((rr, i) => 'R' + (i + 1) + ': ' + (rr.winner < 0 ? '🤝' : rr.winner === 0 ? '🔵' : '🔴')).join(' · ') + '</div>';
      }
    }
    const nextRound = B.mode === 'ad' && B.round === 1;
    return '<div class="card"><h2>' + win + ' ' + why + '</h2>' +
      '<table><tr><th></th><th>🔵 ' + B.brains[0].archetype.icon + '</th><th>🔴 ' + B.brains[1].archetype.icon + '</th></tr>' +
      rows.map(r => '<tr><td title="' + r[0] + '">' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td></tr>').join('') +
      '</table>' + roundsHTML +
      '<div class="actions">' +
      (nextRound ? '<button id="scNext">🔁 R2: swap ⚔️🛡️</button>' : '') +
      '<button id="scRerun">🔁 Rerun</button><button id="scNew">🎲 New</button><button id="scClose">✖️</button><button id="scExport">💾</button></div></div>';
  }
  function showScorecard() {
    S.ended = true;
    renderBrains();
    const el = $('scorecard');
    el.innerHTML = scorecardHTML(S.B);
    el.classList.remove('hidden');
    const on = (id, fn) => { const b = $(id); if (b) b.onclick = fn; };
    on('scNext', () => { S.round = 2; startBattle(null, true); });
    on('scRerun', () => { S.brainSalt = S.brainSalt; startBattle(null, false); });
    on('scNew', () => startBattle(DL.randomSeed(), false));
    on('scClose', () => el.classList.add('hidden'));
    on('scExport', exportJudgments);
  }

  function exportJudgments() {
    const B = S.B;
    const out = {
      exported: new Date().toISOString(),
      seed: S.seed, mode: S.mode, round: S.round, squads: S.squads,
      brains: B.brains.map(b => ({ team: b.team, name: b.name, archetype: b.archetype.tag, traits: b.traits, competence: b.competence })),
      result: B.result, stats: B.stats,
      decisions: B.decisions.map(d => {
        const j = S.judgments[jkey(d)] || {};
        return { id: d.id, team: d.team, time: Math.round(d.time), trigger: d.trigger, plan: d.plan, reason: d.reason, pickedRank: d.pickedRank, options: d.options, roles: d.assigns.map(a => ({ squad: a.squadId, role: a.role })), seenEnemies: d.seen.length, verdict: j.verdict || null, note: j.note || '' };
      }),
      allJudgments: S.judgments,
    };
    const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'dotlab-judgments-' + S.seed + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // Show the next queued officer decision (either side) and pause on it.
  function presentQueued() {
    const dec = S.thinkQueue.shift();
    if (!dec) { S.queued = null; return false; }
    S.queued = dec;
    S.selected = dec;
    S.paused = true; updatePauseBtn();
    if (window.innerWidth <= 820) { $('side').classList.remove('collapsed'); document.body.classList.remove('panel-collapsed'); $('btnPanelOpen').classList.add('hidden'); resize(); }
    renderTimeline(); renderThink();
    if (window.innerWidth <= 820) $('think').scrollIntoView({ block: 'nearest' });
    return true;
  }
  // Resume: if more decisions are waiting in the queue, show the next one instead of running.
  function resumeOrNext() {
    if (S.thinkQueue.length && S.autoPause) { presentQueued(); return; }
    S.queued = null;
    S.paused = false; S.selected = null; updatePauseBtn(); renderThink();
  }

  // ---------- loop ----------
  const DT = 0.1;
  function frame(ts) {
    const dtReal = Math.min(0.1, (ts - S.last) / 1000 || 0);
    S.last = ts;
    const B = S.B;
    if (B && !S.paused && !B.over) {
      S.acc += dtReal * S.speed;
      let guard = 0;
      while (S.acc >= DT && guard++ < 60) {
        DL.Sim.step(B, DT);
        S.acc -= DT;
        if (B.pendingThink.length) {
          for (const d of B.pendingThink) S.thinkQueue.push(d);
          B.pendingThink.length = 0;
          if (S.autoPause && S.thinkQueue[0].time > 1.5) { presentQueued(); S.acc = 0; break; }
          // auto-pause off: show the newest decision, drop nothing from the timeline
          S.queued = null; S.selected = null;
          S.thinkQueue.length = 0;
          renderTimeline(); renderThink();
        }
        if (B.over) break;
      }
      if (B.pendingThink.length) B.pendingThink.length = 0;
      if (B.over && !S.ended) { S.paused = true; updatePauseBtn(); showScorecard(); }
      updateHud();
    }
    if (B) {
      const view = { cam: S.cam, terrain: S.terrain, w: S.vw, h: S.vh };
      const plans = [];
      const cd = currentDec();
      if (cd && (S.selected || S.paused)) plans.push(cd);
      DL.Render.draw(ctx, B, view, { cones: S.cones, planDecisions: plans });
      DL.Render.drawMinimap(mctx, B, view);
    }
    requestAnimationFrame(frame);
  }

  // ---------- controls ----------
  $('btnPause').onclick = () => { if (S.paused) resumeOrNext(); else { S.paused = true; updatePauseBtn(); } };
  $('btnStep').onclick = () => {
    const B = S.B; if (!B) return;
    if (B.over) { if (!S.ended) showScorecard(); return; }
    S.paused = true; S.selected = null; updatePauseBtn();
    S.thinkQueue.length = 0; S.queued = null;
    for (let i = 0; i < 10 && !B.over; i++) {
      DL.Sim.step(B, DT);
      if (B.pendingThink.length) { for (const d of B.pendingThink) S.thinkQueue.push(d); B.pendingThink.length = 0; }
    }
    if (S.thinkQueue.length) presentQueued();
    if (B.over && !S.ended) showScorecard();
    renderTimeline(); renderThink(); updateHud();
  };
  document.querySelectorAll('.spd').forEach(b => b.onclick = () => {
    S.speed = +b.dataset.s;
    document.querySelectorAll('.spd').forEach(x => x.classList.toggle('active', x === b));
  });
  document.querySelector('.spd[data-s="0.5"]').classList.add('active');
  $('btnAuto').onclick = () => { S.autoPause = !S.autoPause; $('btnAuto').classList.toggle('on', S.autoPause); };
  $('btnCones').onclick = () => { S.cones = !S.cones; $('btnCones').classList.toggle('on', S.cones); };
  $('btnFit').onclick = fit;
  $('btnNew').onclick = () => startBattle(DL.randomSeed(), false);
  $('btnRerun').onclick = () => startBattle(null, false);
  $('btnBrains').onclick = () => { S.brainSalt = [S.brainSalt[0] + 1, S.brainSalt[1] + 1]; makeBrains(); startBattle(null, false); };
  $('modeSel').onchange = (e) => { S.modeChoice = e.target.value; startBattle(null, false); };
  $('squadSlider').oninput = (e) => { $('squadN').textContent = e.target.value; };
  $('squadSlider').onchange = (e) => { S.squads = +e.target.value; startBattle(null, false); };
  $('seedInput').onchange = (e) => { const v = e.target.value.trim(); if (v) startBattle(v.toUpperCase(), false); };
  $('btnHide').onclick = () => { S.hideBrains = !S.hideBrains; renderBrains(); };
  $('btnPanel').onclick = () => { $('side').classList.add('collapsed'); document.body.classList.add('panel-collapsed'); $('btnPanelOpen').classList.remove('hidden'); positionMini(); resize(); };
  $('btnPanelOpen').onclick = () => { $('side').classList.remove('collapsed'); document.body.classList.remove('panel-collapsed'); $('btnPanelOpen').classList.add('hidden'); positionMini(); resize(); };
  $('btnExport').onclick = exportJudgments;
  function positionMini() {
    const collapsed = $('side').classList.contains('collapsed');
    if (window.innerWidth > 820) mini.style.right = collapsed ? '8px' : '318px';
  }
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (e.code === 'Space') { e.preventDefault(); $('btnPause').click(); }
  });
  window.addEventListener('resize', () => { resize(); positionMini(); });

  // debug hook for testing
  window.DotLab = S;

  resize();
  const params = new URLSearchParams(location.search);
  if (params.get('squads')) { S.squads = DL.clamp(+params.get('squads'), 1, 9); $('squadSlider').value = S.squads; $('squadN').textContent = S.squads; }
  if (params.get('mode')) { S.modeChoice = params.get('mode'); $('modeSel').value = S.modeChoice; }
  startBattle(params.get('seed') || DL.randomSeed(), false);
  if (window.innerWidth <= 820) { $('side').classList.add('collapsed'); document.body.classList.add('panel-collapsed'); $('btnPanelOpen').classList.remove('hidden'); resize(); fit(); }
  positionMini();
  requestAnimationFrame(frame);
})();
