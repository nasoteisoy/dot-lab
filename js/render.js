// Canvas rendering: terrain (pre-rendered), dots, overlays, plans, minimap.
(function () {
  const DL = window.DL;
  const TEAM = ['#3b82f6', '#ef4444'];
  const TEAM_DARK = ['#1d4ed8', '#b91c1c'];
  const ROLE_ICON = () => DL.Sim.ROLE_ICON;
  const STATE_ICON = () => DL.Sim.STATE_ICON;

  function prng(seed) { return new DL.RNG(seed); }

  function buildTerrain(map) {
    const cv = document.createElement('canvas');
    cv.width = map.w; cv.height = map.h;
    const c = cv.getContext('2d');
    const T = map.T, C = map.cell;
    const rnd = prng(map.seed + '|paint');
    c.fillStyle = '#8fae62';
    c.fillRect(0, 0, map.w, map.h);
    for (let i = 0; i < 90; i++) {
      c.fillStyle = rnd.chance(0.5) ? 'rgba(160,185,100,0.35)' : 'rgba(120,150,80,0.25)';
      const x = rnd.range(0, map.w), y = rnd.range(0, map.h);
      c.fillRect(x, y, rnd.range(80, 300), rnd.range(60, 220));
    }
    const colors = {};
    colors[T.ROAD] = '#c9b58a';
    colors[T.WOODS] = '#4f7d3a';
    colors[T.HILL] = '#a3a06a';
    colors[T.WATER] = '#4a86c5';
    colors[T.BRIDGE] = '#9a7b52';
    colors[T.WALL] = '#6b6b5a';
    colors[T.BUILDING] = '#b8a48c';
    for (let r = 0; r < map.rows; r++) for (let col = 0; col < map.cols; col++) {
      const t = map.g[r * map.cols + col];
      if (t === T.OPEN) continue;
      c.fillStyle = colors[t];
      c.fillRect(col * C, r * C, C + 0.5, C + 0.5);
    }
    for (const h of map.hills) {
      c.strokeStyle = 'rgba(90,80,40,0.35)'; c.lineWidth = 2;
      for (const k of [0.9, 0.6, 0.3]) { c.beginPath(); c.ellipse(h.x, h.y, h.rx * k, h.ry * k, 0, 0, 6.283); c.stroke(); }
    }
    for (let r = 0; r < map.rows; r++) for (let col = 0; col < map.cols; col++) {
      if (map.g[r * map.cols + col] !== T.WOODS) continue;
      for (let k = 0; k < 2; k++) {
        const x = col * C + rnd.range(3, C - 3), y = r * C + rnd.range(3, C - 3);
        c.fillStyle = '#2f5a26'; c.beginPath(); c.arc(x, y, rnd.range(3.5, 5.5), 0, 6.283); c.fill();
        c.fillStyle = '#6aa04e'; c.beginPath(); c.arc(x - 1, y - 1, 2, 0, 6.283); c.fill();
      }
    }
    for (let r = 0; r < map.rows; r++) for (let col = 0; col < map.cols; col++) {
      if (map.g[r * map.cols + col] !== T.BUILDING) continue;
      c.fillStyle = '#8c4a3a';
      c.fillRect(col * C + 2, r * C + 2, C - 4, C - 4);
      c.strokeStyle = '#4a2a20'; c.lineWidth = 1.5;
      c.strokeRect(col * C + 2, r * C + 2, C - 4, C - 4);
    }
    c.fillStyle = 'rgba(0,0,0,0.15)';
    for (let r = 0; r < map.rows; r++) for (let col = 0; col < map.cols; col++) {
      if (map.g[r * map.cols + col] === T.WALL) c.fillRect(col * C, r * C + C * 0.6, C, C * 0.4);
    }
    c.strokeStyle = 'rgba(255,255,255,0.18)'; c.lineWidth = 1.5;
    for (let i = 0; i < 160; i++) {
      const x = rnd.range(0, map.w), y = rnd.range(0, map.h);
      if (map.terrainAt(x, y) !== T.WATER) continue;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + 12, y); c.stroke();
    }
    return cv;
  }

  function drawArrow(c, x0, y0, x1, y1, color, width, dashed) {
    const d = Math.hypot(x1 - x0, y1 - y0);
    if (d < 8) return;
    const a = Math.atan2(y1 - y0, x1 - x0);
    c.save();
    c.strokeStyle = color; c.fillStyle = color; c.lineWidth = width;
    c.setLineDash(dashed ? [10, 8] : []);
    c.beginPath(); c.moveTo(x0, y0); c.lineTo(x1, y1); c.stroke();
    c.setLineDash([]);
    const hs = 10 + width * 2;
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x1 - hs * Math.cos(a - 0.4), y1 - hs * Math.sin(a - 0.4));
    c.lineTo(x1 - hs * Math.cos(a + 0.4), y1 - hs * Math.sin(a + 0.4));
    c.closePath(); c.fill();
    c.restore();
  }

  function draw(ctx, B, view, opts) {
    const { cam, terrain, w, h } = view;
    ctx.save();
    ctx.fillStyle = '#1b2430';
    ctx.fillRect(0, 0, w, h);
    ctx.translate(w / 2, h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    if (terrain) ctx.drawImage(terrain, 0, 0);
    const map = B.map;
    const z = cam.zoom;
    const px = (n) => n / z; // screen px -> world

    ctx.fillStyle = 'rgba(59,130,246,0.10)'; ctx.fillRect(0, 0, map.w * 0.12, map.h);
    ctx.fillStyle = 'rgba(239,68,68,0.10)'; ctx.fillRect(map.w * 0.88, 0, map.w * 0.12, map.h);

    for (const o of map.objectives) {
      if (o.kind === 'zone') {
        const col = o.owner === 0 ? TEAM[0] : o.owner === 1 ? TEAM[1] : '#f5f5f5';
        ctx.beginPath(); ctx.arc(o.x, o.y, o.r, 0, 6.283);
        ctx.fillStyle = o.owner < 0 ? 'rgba(255,255,255,0.12)' : (o.owner === 0 ? 'rgba(59,130,246,0.22)' : 'rgba(239,68,68,0.22)');
        ctx.fill();
        ctx.lineWidth = px(3); ctx.strokeStyle = col; ctx.setLineDash([px(12), px(8)]); ctx.stroke(); ctx.setLineDash([]);
        if (o.capTeam >= 0 && o.cap > 0) {
          ctx.beginPath(); ctx.arc(o.x, o.y, o.r + px(6), -Math.PI / 2, -Math.PI / 2 + o.cap * 6.283);
          ctx.strokeStyle = TEAM[o.capTeam]; ctx.lineWidth = px(6); ctx.stroke();
        }
        ctx.font = px(26) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(o.bridge ? '🌉' : (B.mode === 'koth' ? '👑' : '🎯'), o.x, o.y);
      } else if (o.kind === 'flag') {
        ctx.beginPath(); ctx.arc(o.homeX, o.homeY, 60, 0, 6.283);
        ctx.strokeStyle = TEAM[o.team]; ctx.lineWidth = px(2); ctx.setLineDash([px(8), px(6)]); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = px(30) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(o.team === 0 ? '🔵🚩' : '🔴🚩', o.x, o.y - 6);
        if (o.carrier != null) { ctx.strokeStyle = '#fff'; ctx.lineWidth = px(2); ctx.beginPath(); ctx.arc(o.x, o.y, px(16), 0, 6.283); ctx.stroke(); }
      }
    }

    for (const t of B.tracers) {
      ctx.strokeStyle = t.hit ? '#fff7a8' : 'rgba(255,240,180,0.55)';
      ctx.lineWidth = px(1.5);
      ctx.beginPath(); ctx.moveTo(t.x0, t.y0); ctx.lineTo(t.x1, t.y1); ctx.stroke();
    }

    for (const d of B.dots) {
      if (d.alive) continue;
      ctx.strokeStyle = d.team === 0 ? 'rgba(30,58,138,0.75)' : 'rgba(127,29,29,0.75)';
      ctx.lineWidth = px(1.6);
      const s = 3.5;
      ctx.beginPath(); ctx.moveTo(d.x - s, d.y - s); ctx.lineTo(d.x + s, d.y + s); ctx.moveTo(d.x + s, d.y - s); ctx.lineTo(d.x - s, d.y + s); ctx.stroke();
    }

    if (opts.cones) {
      for (const sq of B.squads) {
        if (sq.alive <= 0) continue;
        const sight = DL.Sim.UNIT_TYPES[sq.unitType].sight;
        ctx.beginPath(); ctx.moveTo(sq.x, sq.y);
        ctx.arc(sq.x, sq.y, sight, sq.facing - Math.PI * 0.42, sq.facing + Math.PI * 0.42);
        ctx.closePath();
        ctx.fillStyle = sq.team === 0 ? 'rgba(59,130,246,0.08)' : 'rgba(239,68,68,0.08)';
        ctx.fill();
      }
    }

    for (const d of B.dots) {
      if (!d.alive) continue;
      const r = 4.6;
      if (d.cover > 0) { ctx.beginPath(); ctx.arc(d.x, d.y, r + 2.5, 0, 6.283); ctx.strokeStyle = 'rgba(255,255,255,0.55)'; ctx.lineWidth = 1.5; ctx.stroke(); }
      ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, 6.283);
      ctx.fillStyle = TEAM[d.team]; ctx.fill();
      ctx.lineWidth = 1.2; ctx.strokeStyle = TEAM_DARK[d.team]; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(d.x, d.y); ctx.lineTo(d.x + Math.cos(d.facing) * (r + 3), d.y + Math.sin(d.facing) * (r + 3));
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.lineWidth = 1.2; ctx.stroke();
    }

    const showIcons = z > 0.22;
    for (const sq of B.squads) {
      const live = sq.dots.filter(d => d.alive);
      let cx = sq.x, cy = sq.y;
      if (live.length) { cx = live.reduce((s, d) => s + d.x, 0) / live.length; cy = live.reduce((s, d) => s + d.y, 0) / live.length; }
      if (sq.alive <= 0) {
        ctx.font = px(18) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.fillText('💀', cx, cy - px(6));
        continue;
      }
      ctx.beginPath(); ctx.arc(cx, cy, 40, 0, 6.283);
      ctx.strokeStyle = sq.team === 0 ? 'rgba(59,130,246,0.45)' : 'rgba(239,68,68,0.45)';
      ctx.lineWidth = px(1.5); ctx.stroke();
      if (!showIcons) continue;
      const fs = Math.max(11, px(15));
      ctx.font = 'bold ' + fs + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const top = cy - 52;
      ctx.fillStyle = TEAM_DARK[sq.team];
      ctx.fillRect(cx - fs * 0.9, top - fs * 0.6, fs * 1.8, fs * 1.2);
      ctx.fillStyle = '#fff'; ctx.fillText(sq.label, cx, top);
      ctx.font = (fs * 1.15) + 'px sans-serif';
      ctx.fillText(ROLE_ICON()[sq.role] || '', cx - fs * 1.9, top);
      ctx.fillText(STATE_ICON()[sq.state] || '', cx + fs * 1.9, top);
      if (sq.pinned) { ctx.font = (fs * 1.3) + 'px sans-serif'; ctx.fillText('📌', cx, cy - 52 - fs * 1.4); }
      if (sq.isolated) {
        ctx.strokeStyle = '#facc15'; ctx.lineWidth = px(3); ctx.setLineDash([px(6), px(4)]);
        ctx.beginPath(); ctx.arc(cx, cy, 48, 0, 6.283); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = 'bold ' + fs + 'px sans-serif'; ctx.fillStyle = '#fde047'; ctx.fillText('3v1', cx, cy + 58);
      }
      const bw = 44, bh = Math.max(3, px(4));
      const by = cy + 46;
      ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(cx - bw / 2, by, bw, bh);
      ctx.fillStyle = '#e5e7eb'; ctx.fillRect(cx - bw / 2, by, bw * sq.alive / sq.strength0, bh);
      ctx.fillStyle = 'rgba(0,0,0,0.45)'; ctx.fillRect(cx - bw / 2, by + bh + 1, bw, bh);
      ctx.fillStyle = sq.morale > 0.5 ? '#22c55e' : sq.morale > 0.3 ? '#f59e0b' : '#ef4444';
      ctx.fillRect(cx - bw / 2, by + bh + 1, bw * sq.morale, bh);
    }

    for (const off of B.officers) {
      const s = 11;
      ctx.save();
      ctx.translate(off.x, off.y); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = TEAM[off.team]; ctx.fillRect(-s, -s, s * 2, s * 2);
      ctx.lineWidth = 2.5; ctx.strokeStyle = '#fff'; ctx.strokeRect(-s, -s, s * 2, s * 2);
      ctx.restore();
      ctx.font = Math.max(12, px(16)) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('⭐', off.x, off.y);
    }

    const decs = opts.planDecisions || [];
    for (const dec of decs) {
      const col = dec.team === 0 ? '#93c5fd' : '#fca5a5';
      const strong = dec.team === 0 ? '#2563eb' : '#dc2626';
      for (const a of dec.assigns) {
        const s0 = dec.own.find(s => s.id === a.squadId);
        if (!s0) continue;
        drawArrow(ctx, s0.x, s0.y, a.tx, a.ty, strong, px(3.5), a.role === 'reserve' || a.role === 'screen');
        ctx.font = Math.max(14, px(22)) + 'px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText(ROLE_ICON()[a.role] || '', a.tx, a.ty);
        ctx.beginPath(); ctx.arc(a.tx, a.ty, px(16), 0, 6.283); ctx.strokeStyle = col; ctx.lineWidth = px(2); ctx.stroke();
      }
      for (const e of dec.seen) {
        ctx.beginPath(); ctx.arc(e.x, e.y, 34, 0, 6.283);
        ctx.strokeStyle = dec.team === 0 ? 'rgba(239,68,68,0.9)' : 'rgba(59,130,246,0.9)';
        ctx.lineWidth = px(2.5); ctx.setLineDash([px(5), px(5)]); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = 'bold ' + Math.max(10, px(13)) + 'px sans-serif'; ctx.fillStyle = '#fff';
        ctx.fillText('👻' + e.n + (e.age > 3 ? ' ⏳' : ''), e.x, e.y);
      }
      for (const s of dec.own) {
        ctx.beginPath(); ctx.arc(s.x, s.y, 44, 0, 6.283);
        ctx.strokeStyle = col; ctx.lineWidth = px(1.5); ctx.stroke();
      }
    }

    ctx.restore();
  }

  function drawMinimap(mc, B, view) {
    const w = mc.canvas.width, h = mc.canvas.height;
    mc.clearRect(0, 0, w, h);
    if (view.terrain) mc.drawImage(view.terrain, 0, 0, w, h);
    const sx = w / B.map.w, sy = h / B.map.h;
    for (const o of B.map.objectives) {
      mc.fillStyle = '#fff';
      mc.fillRect(o.x * sx - 2, o.y * sy - 2, 4, 4);
    }
    for (const sq of B.squads) {
      if (sq.alive <= 0) continue;
      mc.fillStyle = TEAM[sq.team];
      mc.beginPath(); mc.arc(sq.x * sx, sq.y * sy, 3.5, 0, 6.283); mc.fill();
      mc.strokeStyle = '#fff'; mc.lineWidth = 1; mc.stroke();
    }
    const { cam } = view;
    const vw = view.w / cam.zoom, vh = view.h / cam.zoom;
    mc.strokeStyle = '#fde047'; mc.lineWidth = 1.5;
    mc.strokeRect((cam.x - vw / 2) * sx, (cam.y - vh / 2) * sy, vw * sx, vh * sy);
  }

  DL.Render = { buildTerrain, draw, drawMinimap, TEAM };
})();
