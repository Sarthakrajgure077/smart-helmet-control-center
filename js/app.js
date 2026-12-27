(function(){
  'use strict';

  /* ---------- helpers ---------- */
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
  const pad2 = (n) => String(n).padStart(2, '0');
  const now = () => Date.now();
  const timeStr = (d) => pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  const TZ_SHORT = (function(){
    try {
      const parts = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(new Date());
      const f = parts.find(x => x.type === 'timeZoneName');
      return f ? f.value : 'Local';
    } catch (e) { return 'Local'; }
  })();
  const dateStr = (d) => new Intl.DateTimeFormat(undefined, { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' }).format(d);

  const COL = { gas:'#F5A524', temp:'#FF8A5B', hum:'#5CC8FF', ok:'#3FD68B', warn:'#F5B83D', crit:'#FF5E52', axis:'#7C929A', grid:'rgba(151,171,179,.14)' };

  /* ---------- thresholds ---------- */
  const DEFAULT_THRESHOLDS = { gasWarn: 1000, gasDanger: 2500, tempWarn: 40, distMax: 2, battLow: 3.5, o2Warn: 19.5 };
  const STORE_KEY = 'shcc.thresholds.v1';
  let thresholds = Object.assign({}, DEFAULT_THRESHOLDS);
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(DEFAULT_THRESHOLDS)) {
        if (Number.isFinite(Number(saved[k]))) thresholds[k] = Number(saved[k]);
      }
    }
  } catch (e) { /* storage unavailable */ }

  /* ---------- geography (simulated survey site) ---------- */
  const BASE = { lat: 16.64752, lng: 74.46813 };
  const M_PER_DEG = 110574;
  const toLatLng = (x, y) => ({
    lat: BASE.lat + y / M_PER_DEG,
    lng: BASE.lng + x / (M_PER_DEG * Math.cos(BASE.lat * Math.PI / 180))
  });
  const toMeters = (lat, lng) => ({
    x: (lng - BASE.lng) * M_PER_DEG * Math.cos(BASE.lat * Math.PI / 180),
    y: (lat - BASE.lat) * M_PER_DEG
  });
  const MAP_SCALE = 4.5;
  const gridRef = (x, y) => {
    const col = clamp(Math.floor((x + 80) / 10), 0, 16);
    const row = clamp(Math.floor((50 - y) / 10), 0, 9);
    return String.fromCharCode(65 + col) + (row + 1);
  };

  /* ---------- simulator scenarios ---------- */
  const SCEN = {
    normal:   { gas: 470,  gasVar: 130, o2: 20.8, temp: 28.4, hum: 57, dist: 1.4, sos: false, linkLost: false, batt: 4.05, rssi: -68 },
    gas:      { gas: 3500, gasVar: 450, o2: 20.1, temp: 30.2, hum: 60, dist: 1.5, sos: false, linkLost: false, batt: 4.03, rssi: -69 },
    co:       { gas: 1850, gasVar: 260, o2: 19.1, temp: 29.2, hum: 59, dist: 1.4, sos: false, linkLost: false, batt: 4.02, rssi: -70 },
    lowo2:    { gas: 720,  gasVar: 110, o2: 16.8, temp: 28.8, hum: 60, dist: 1.4, sos: false, linkLost: false, batt: 4.04, rssi: -69 },
    heat:     { gas: 560,  gasVar: 110, o2: 20.5, temp: 42.3, hum: 84, dist: 1.5, sos: false, linkLost: false, batt: 4.00, rssi: -71 },
    removed:  { gas: 520,  gasVar: 110, o2: 20.7, temp: 29.0, hum: 58, dist: 7.6, sos: false, linkLost: false, batt: 4.02, rssi: -68 },
    sos:      { gas: 500,  gasVar: 110, o2: 20.6, temp: 29.4, hum: 59, dist: 1.4, sos: true,  linkLost: false, batt: 4.01, rssi: -70 },
    lost:     { gas: 520,  gasVar: 110, o2: 20.6, temp: 29.0, hum: 58, dist: 1.4, sos: false, linkLost: true,  batt: 4.00, rssi: -96 },
    lowbatt:  { gas: 500,  gasVar: 110, o2: 20.7, temp: 29.0, hum: 58, dist: 1.4, sos: false, linkLost: false, batt: 3.36, rssi: -76 }
  };
  const SCEN_LABELS = {
    normal: 'Normal Operation', gas: 'Gas Leak Spike', removed: 'Helmet Removed', heat: 'Heat Stress > 40 °C', sos: 'Manual SOS Panic',
    co: 'CO Leak', lowo2: 'Low Oxygen', lowbatt: 'Low Battery', lost: 'Signal Lost'
  };
  const RESOLVE_MSG = {
    sos: 'SOS cleared — panic button released',
    gas: 'Gas concentration back within limits',
    o2: 'Oxygen level recovered',
    temp: 'Temperature back below the heat-stress limit',
    comp: 'Helmet compliance restored — worn',
    link: 'Wireless link restored',
    batt: 'Battery voltage recovered above the low limit',
    hum: 'Humidity back inside the comfort band'
  };

  /* ---------- helmets ---------- */
  const HELMET_DEFS = [
    { id: 'HELMET-01', zone: 'Working face A', x: 2, y: 1, heading: 0.5 },
    { id: 'HELMET-02', zone: 'Haulage drift B', x: -22, y: 8, heading: 2.4 },
    { id: 'HELMET-03', zone: 'Ventilation crosscut C', x: 30, y: -9, heading: 4.6 }
  ];

  function initHelmet(def) {
    const ll = toLatLng(def.x, def.y);
    const t = now();
    const h = {
      id: def.id, zone: def.zone, x: def.x, y: def.y, heading: def.heading,
      gasPpm: 470, o2Pct: 20.8, tempC: 28.3, humidity: 57, distanceCm: 1.4,
      sats: 9, batteryV: 4.06, rssi: -68,
      sos: false, linkLost: false, warmupS: 24, scenario: 'normal',
      acked: false, lcdMsg: null,
      lat: ll.lat, lng: ll.lng,
      lastKnown: { lat: ll.lat, lng: ll.lng, x: def.x, y: def.y, at: t },
      trail: [], history: [], lastPacket: t, lastHistAt: 0,
      prevAlarmMap: null
    };
    for (let i = 23; i >= 0; i--) {
      h.history.push({
        t: t - i * 2000,
        gas: 470 + Math.sin(i / 2.6) * 70 + (Math.random() - 0.5) * 34,
        o2: 20.8, temp: 28.3 + Math.sin(i / 4) * 0.5,
        hum: 57 + Math.sin(i / 5) * 2.5, worn: true,
        dist: 1.4, lat: ll.lat, lng: ll.lng, batt: 4.06, rssi: -68
      });
    }
    for (let i = 10; i >= 1; i--) {
      h.trail.push({ x: def.x - Math.cos(def.heading) * i * 0.45, y: def.y - Math.sin(def.heading) * i * 0.45 });
    }
    h.trail.push({ x: def.x, y: def.y });
    return h;
  }

  const helmets = HELMET_DEFS.map(initHelmet);
  const app = {
    activeId: 'HELMET-01',
    simRunning: true,
    soundOn: false,
    refreshS: 1,
    lastSimAt: 0,
    lastCommand: null,
    autoAlarm: true,
    lastRelay: null,
    lastLcd: null,
    scope: 'single',
    dispatches: {},
    logFilter: { sev: 'all', helmet: 'all', ack: 'all', q: '' },
    live: { mode: 'sim', cfg: null, token: 0, timer: null, ws: null, mqtt: null, pingTimer: null, lastPacket: 0, lastError: '' }
  };
  const active = () => helmets.find(h => h.id === app.activeId) || helmets[0];
  const MODE_LABEL = { sim: 'Simulator', http: 'HTTP polling', ws: 'WebSocket', mqtt: 'MQTT', thingspeak: 'ThingSpeak' };

  /* ---------- events ---------- */
  let events = [];
  let evSeq = 1;
  function logEvent(h, kind, text) {
    const needsAck = kind === 'crit' || kind === 'warn';
    events.unshift({
      id: evSeq++, t: new Date(), helmet: h ? h.id : '', kind: kind, text: text,
      acked: needsAck ? false : null, ackAt: null
    });
    if (events.length > 200) events.pop();
    renderEvents();
  }
  const KIND_LABEL = { crit: 'Critical', warn: 'Warning', ok: 'Resolved', info: 'Info' };
  const SHORT_DATE = new Intl.DateTimeFormat(undefined, { day: '2-digit', month: 'short' });
  function renderEvents() {
    const tbody = $('eventLog');
    tbody.textContent = '';
    const f = app.logFilter;
    const q = f.q.trim().toLowerCase();
    const rows = events.filter(ev => {
      if (f.sev !== 'all' && ev.kind !== f.sev) return false;
      if (f.helmet !== 'all' && ev.helmet !== f.helmet) return false;
      if (f.ack === 'unacked' && ev.acked !== false) return false;
      if (f.ack === 'acked' && ev.acked !== true) return false;
      if (q && ev.text.toLowerCase().indexOf(q) === -1 && String(ev.helmet).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });
    for (const ev of rows) {
      const tr = document.createElement('tr');

      const tdTime = document.createElement('td');
      tdTime.className = 'ev-time';
      tdTime.dataset.label = 'Time';
      const tm = document.createElement('time');
      tm.dateTime = ev.t.toISOString();
      tm.textContent = timeStr(ev.t);
      const dt = document.createElement('span');
      dt.className = 'ev-date';
      dt.textContent = SHORT_DATE.format(ev.t);
      tdTime.appendChild(tm);
      tdTime.appendChild(dt);

      const tdSev = document.createElement('td');
      tdSev.dataset.label = 'Severity';
      const badge = document.createElement('span');
      badge.className = 'badge ' + (ev.kind === 'info' ? 'info' : ev.kind);
      badge.textContent = KIND_LABEL[ev.kind] || 'Info';
      tdSev.appendChild(badge);

      const tdHelmet = document.createElement('td');
      tdHelmet.className = 'ev-helmet';
      tdHelmet.dataset.label = 'Helmet';
      tdHelmet.textContent = ev.helmet || '—';

      const tdText = document.createElement('td');
      tdText.dataset.label = 'Event';
      tdText.textContent = ev.text;

      const tdAck = document.createElement('td');
      tdAck.className = 'ev-ack-cell';
      tdAck.dataset.label = 'Acknowledgment';
      if (ev.acked === null) {
        const span = document.createElement('span');
        span.className = 'ev-ack-tag';
        span.textContent = '—';
        tdAck.appendChild(span);
      } else if (ev.acked) {
        const span = document.createElement('span');
        span.className = 'ev-ack-tag acked';
        span.textContent = 'Acked ' + (ev.ackAt ? timeStr(ev.ackAt) : '');
        tdAck.appendChild(span);
      } else {
        const span = document.createElement('span');
        span.className = 'ev-ack-tag pending';
        span.textContent = 'Unacknowledged';
        tdAck.appendChild(span);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn xs';
        b.style.marginLeft = '8px';
        b.dataset.ackId = String(ev.id);
        b.textContent = 'Acknowledge';
        tdAck.appendChild(b);
      }

      tr.appendChild(tdTime);
      tr.appendChild(tdSev);
      tr.appendChild(tdHelmet);
      tr.appendChild(tdText);
      tr.appendChild(tdAck);
      tbody.appendChild(tr);
    }
    $('logEmpty').hidden = rows.length > 0;
    const total = events.length;
    $('logCount').textContent = rows.length === total
      ? total + (total === 1 ? ' event' : ' events')
      : rows.length + ' of ' + total + ' events';
  }
  function ackEvent(id) {
    const ev = events.find(e => e.id === id);
    if (!ev || ev.acked !== false) return;
    ev.acked = true;
    ev.ackAt = new Date();
    renderEvents();
    toast('Alert acknowledged');
  }
  function checkAlarmTransitions(h) {
    const ev = evaluate(h);
    const map = {};
    for (const a of ev.alarms) map[a.key] = a;
    if (!h.prevAlarmMap) { h.prevAlarmMap = map; if (!ev.alarms.length) h.acked = false; return; }
    const newly = [];
    for (const k of Object.keys(map)) {
      if (!h.prevAlarmMap[k]) { logEvent(h, map[k].sev, map[k].text); newly.push(map[k]); }
    }
    let cleared = false;
    for (const k of Object.keys(h.prevAlarmMap)) {
      if (!map[k]) { logEvent(h, 'ok', RESOLVE_MSG[k] || 'Condition cleared'); cleared = true; }
    }
    const hadAlarms = Object.keys(h.prevAlarmMap).length > 0;
    if (newly.length || !ev.alarms.length) h.acked = false;
    h.prevAlarmMap = map;
    if (newly.length) {
      relayAlarm(h, newly, ev);
    } else if (cleared && hadAlarms && !ev.alarms.length) {
      clearAlarmRelay(h);
    }
  }

  /* ---------- status evaluation ---------- */
  function evaluate(h) {
    const T = thresholds;
    const alarms = [];
    const add = (sev, key, text) => alarms.push({ sev: sev, key: key, text: text });
    const gasReady = h.warmupS <= 0;
    const worn = h.distanceCm <= T.distMax;

    // SOS has first priority
    let sosSt = 'ok';
    if (h.sos) { sosSt = 'crit'; add('crit', 'sos', 'Manual SOS panic button pressed'); }

    // gas
    let gasSt = 'ok';
    if (!gasReady) gasSt = 'wait';
    else if (h.gasPpm >= T.gasDanger) { gasSt = 'crit'; add('crit', 'gas', 'Methane/CO at ' + fmtInt(h.gasPpm) + ' ppm — danger threshold ' + fmtInt(T.gasDanger) + ' ppm'); }
    else if (h.gasPpm >= T.gasWarn) { gasSt = 'warn'; add('warn', 'gas', 'Methane/CO at ' + fmtInt(h.gasPpm) + ' ppm — above warning threshold ' + fmtInt(T.gasWarn) + ' ppm'); }

    // oxygen (estimated)
    let o2St = 'ok';
    if (h.o2Pct <= 18) { o2St = 'crit'; add('crit', 'o2', 'Oxygen depleted to ' + h.o2Pct.toFixed(1) + '% — below 18%'); }
    else if (h.o2Pct <= T.o2Warn) { o2St = 'warn'; add('warn', 'o2', 'Oxygen low at ' + h.o2Pct.toFixed(1) + '%'); }

    // temperature & humidity
    let tempSt = 'ok';
    if (h.tempC > T.tempWarn) { tempSt = 'crit'; add('crit', 'temp', 'Heat-stress risk — ' + h.tempC.toFixed(1) + ' °C above ' + T.tempWarn + ' °C'); }
    else if (h.tempC >= T.tempWarn - 2) { tempSt = 'warn'; add('warn', 'temp', 'Temperature rising — ' + h.tempC.toFixed(1) + ' °C'); }
    let humSt = 'ok';
    if (h.humidity >= 85 || h.humidity <= 20) { humSt = 'warn'; add('warn', 'hum', 'Humidity ' + Math.round(h.humidity) + '% RH outside the 20–90% band'); }

    // helmet compliance
    let compSt = 'ok';
    if (!worn) { compSt = 'crit'; add('crit', 'comp', 'Helmet removed — ultrasonic gap ' + h.distanceCm.toFixed(1) + ' cm (limit ' + T.distMax + ' cm)'); }

    // link
    let linkSt = 'ok';
    if (h.linkLost) { linkSt = 'crit'; add('crit', 'link', 'Wireless link lost — holding last known position'); }
    else if (h.rssi < -85) { linkSt = 'warn'; add('warn', 'link', 'Weak wireless link — ' + Math.round(h.rssi) + ' dBm'); }

    // battery
    let battSt = 'ok';
    if (h.batteryV < 3.3) { battSt = 'crit'; add('crit', 'batt', 'Battery critically low — ' + h.batteryV.toFixed(2) + ' V'); }
    else if (h.batteryV < T.battLow) { battSt = 'warn'; add('warn', 'batt', 'Battery low — ' + h.batteryV.toFixed(2) + ' V'); }

    // gps
    let gpsSt = 'ok';
    if (h.linkLost) gpsSt = 'off';
    else if (h.sats < 4) { gpsSt = 'warn'; add('warn', 'gps', 'GPS fix lost — ' + h.sats + ' satellites in view'); }

    let overall = 'ok';
    for (const a of alarms) { if (a.sev === 'crit') { overall = 'crit'; break; } if (a.sev === 'warn') overall = 'warn'; }

    return {
      overall: overall, alarms: alarms, worn: worn,
      gas: { state: gasSt }, o2: { state: o2St }, temp: { state: tempSt }, hum: { state: humSt },
      comp: { state: compSt }, link: { state: linkSt }, batt: { state: battSt }, gps: { state: gpsSt }, sos: { state: sosSt }
    };
  }
  const worst = (a, b) => {
    const rank = { ok: 0, off: 0, wait: 0, warn: 1, crit: 2 };
    return (rank[b] || 0) > (rank[a] || 0) ? b : a;
  };

  /* ---------- simulator ---------- */
  let tickCount = 0;
  function simHelmet(h) {
    const s = SCEN[h.scenario] || SCEN.normal;
    const k = 0.16;
    h.gasPpm = clamp(lerp(h.gasPpm, s.gas + (Math.random() - 0.5) * s.gasVar, k), 300, 10000);
    h.o2Pct = clamp(lerp(h.o2Pct, s.o2 + (Math.random() - 0.5) * 0.08, k), 14, 21);
    h.tempC = clamp(lerp(h.tempC, s.temp + (Math.random() - 0.5) * 0.4, k), 0, 50);
    h.humidity = clamp(lerp(h.humidity, s.hum + (Math.random() - 0.5) * 2.4, k), 20, 90);
    h.distanceCm = clamp(lerp(h.distanceCm, s.dist + (Math.random() - 0.5) * 0.16, k * 1.3), 0.4, 9.8);
    h.rssi = Math.round(clamp(lerp(h.rssi, s.rssi + (Math.random() - 0.5) * 6, 0.2), -100, -45));
    h.batteryV = clamp(lerp(h.batteryV, s.batt, 0.08), 3.25, 4.2);
    h.sos = s.sos;
    h.linkLost = s.linkLost;
    if (h.warmupS > 0) h.warmupS = Math.max(0, h.warmupS - 1);
    h.sats = h.linkLost ? 0 : 7 + Math.round(Math.random() * 4);

    h.heading += (Math.random() - 0.5) * 0.55;
    const step = 0.42;
    const nx = h.x + Math.cos(h.heading) * step;
    const ny = h.y + Math.sin(h.heading) * step;
    if (nx > 58 || nx < -58) h.heading = Math.PI - h.heading;
    if (ny > 30 || ny < -30) h.heading = -h.heading;
    h.x = clamp(h.x + Math.cos(h.heading) * step, -66, 66);
    h.y = clamp(h.y + Math.sin(h.heading) * step, -36, 36);
    const ll = toLatLng(h.x, h.y);
    h.lat = ll.lat;
    h.lng = ll.lng;
    if (!h.linkLost) {
      h.lastKnown = { lat: ll.lat, lng: ll.lng, x: h.x, y: h.y, at: now() };
      h.trail.push({ x: h.x, y: h.y });
      if (h.trail.length > 160) h.trail.shift();
      h.lastPacket = now();
    }
  }
  function pushHistory(h) {
    const ev = evaluate(h);
    h.history.push({
      t: now(), gas: h.gasPpm, o2: h.o2Pct, temp: h.tempC, hum: h.humidity,
      worn: ev.worn, dist: h.distanceCm, lat: h.lat, lng: h.lng,
      batt: h.batteryV, rssi: h.rssi
    });
    if (h.history.length > 90) h.history.shift();
    h.lastHistAt = now();
  }
  function simTick() {
    for (const h of helmets) simHelmet(h);
    tickCount++;
    if (tickCount % 2 === 0 || app.refreshS >= 2) { for (const h of helmets) pushHistory(h); }
    checkAlarmTransitions(active());
    if (app.live.mode === 'sim') app.live.lastPacket = now();
  }

  /* ---------- chart helpers ---------- */
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }
  function niceStep(raw) {
    const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    const m = raw / p;
    const n = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return n * p;
  }
  function prepCanvas(canvas) {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '10px "IBM Plex Mono", ui-monospace, monospace';
    return { ctx: ctx, w: w, h: h, L: 46, R: 12, T: 10, B: 22 };
  }
  function placeholder(c, text) {
    const ctx = c.ctx;
    ctx.fillStyle = COL.axis; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, c.L + (c.w - c.L - c.R) / 2, c.T + (c.h - c.T - c.B) / 2);
  }
  function drawLineChart(canvas, hist, key, opt) {
    if (!canvas) return;
    const c = prepCanvas(canvas);
    if (!c) return;
    const ctx = c.ctx, L = c.L, R = c.R, T = c.T, B = c.B;
    const pw = c.w - L - R, ph = c.h - T - B;
    const pts = hist.map(p => ({ t: p.t, v: Number(p[key]) })).filter(p => Number.isFinite(p.v));
    if (pts.length < 2) { placeholder(c, 'Collecting telemetry…'); return; }

    let lo, hi;
    if (opt.domain) {
      lo = opt.domain[0]; hi = opt.domain[1];
    } else {
      const vals = pts.map(p => p.v);
      lo = Math.min.apply(null, vals); hi = Math.max.apply(null, vals);
      for (const th of (opt.thresholds || [])) { lo = Math.min(lo, th.v); hi = Math.max(hi, th.v); }
      const span = Math.max(hi - lo, opt.minSpan || 1);
      lo = lo - span * 0.14; hi = hi + span * 0.14;
      if (opt.floor !== undefined) lo = Math.max(opt.floor, lo);
    }
    if (hi <= lo) hi = lo + 1;
    const X = i => L + (i / (pts.length - 1)) * pw;
    const Y = v => T + ph - ((v - lo) / (hi - lo)) * ph;

    // y grid & labels
    const step = niceStep((hi - lo) / 4);
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 0.001; v += step) {
      const y = Y(v);
      ctx.strokeStyle = COL.grid; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
      ctx.fillStyle = COL.axis;
      ctx.fillText(opt.fmt ? opt.fmt(v) : String(Math.round(v)), L - 6, y);
    }

    // x labels
    ctx.fillStyle = COL.axis; ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText(timeStr(new Date(pts[0].t)), L, c.h - 6);
    ctx.textAlign = 'right';
    ctx.fillText(timeStr(new Date(pts[pts.length - 1].t)), L + pw, c.h - 6);
    if (c.w > 330) {
      ctx.textAlign = 'center';
      ctx.fillText(timeStr(new Date(pts[Math.floor((pts.length - 1) / 2)].t)), L + pw / 2, c.h - 6);
    }

    // threshold lines
    for (const th of (opt.thresholds || [])) {
      if (th.v < lo || th.v > hi) continue;
      const y = Y(th.v);
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = th.color; ctx.globalAlpha = 0.85; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = th.color; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
      ctx.fillText(th.label, L + pw - 2, y - 3);
    }

    // area fill
    const grad = ctx.createLinearGradient(0, T, 0, T + ph);
    grad.addColorStop(0, hexA(opt.color, 0.26));
    grad.addColorStop(1, hexA(opt.color, 0));
    ctx.beginPath();
    pts.forEach((p, i) => { const x = X(i), y = Y(p.v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.lineTo(X(pts.length - 1), T + ph);
    ctx.lineTo(X(0), T + ph);
    ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();

    // line
    ctx.beginPath();
    pts.forEach((p, i) => { const x = X(i), y = Y(p.v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = opt.color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.stroke();

    // last point
    const lastX = X(pts.length - 1), lastY = Y(pts[pts.length - 1].v);
    ctx.beginPath(); ctx.arc(lastX, lastY, 3.4, 0, Math.PI * 2);
    ctx.fillStyle = opt.color; ctx.fill();
    ctx.strokeStyle = '#0F191E'; ctx.lineWidth = 1.5; ctx.stroke();
  }

  function drawComplianceChart(canvas, hist) {
    if (!canvas) return;
    const c = prepCanvas(canvas);
    if (!c) return;
    const ctx = c.ctx, L = c.L, R = c.R, T = c.T, B = c.B;
    const pw = c.w - L - R, ph = c.h - T - B;
    const pts = hist.slice();
    if (pts.length < 2) { placeholder(c, 'Collecting compliance samples…'); return; }
    const baseY = T + ph;
    const yWorn = baseY - ph * 0.68;
    const yOff = baseY - ph * 0.94;

    // guides
    const guides = [{ y: yWorn, label: 'Worn', color: COL.ok }, { y: yOff, label: 'Off', color: COL.crit }];
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (const g of guides) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = hexA(g.color, 0.45); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, g.y); ctx.lineTo(L + pw, g.y); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = g.color;
      ctx.fillText(g.label, L - 6, g.y);
    }
    ctx.strokeStyle = COL.grid; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(L, baseY); ctx.lineTo(L + pw, baseY); ctx.stroke();

    // bars
    const n = pts.length;
    const slot = pw / (n - 1);
    const barW = Math.max(1.6, slot * 0.64);
    for (let i = 0; i < n; i++) {
      const x = L + (i / (n - 1)) * pw;
      const top = pts[i].worn ? yWorn : yOff;
      ctx.fillStyle = pts[i].worn ? hexA(COL.ok, 0.78) : COL.crit;
      ctx.fillRect(x - barW / 2, top, barW, baseY - top);
    }
    // x labels
    ctx.fillStyle = COL.axis; ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left'; ctx.fillText(timeStr(new Date(pts[0].t)), L, c.h - 6);
    ctx.textAlign = 'right'; ctx.fillText(timeStr(new Date(pts[pts.length - 1].t)), L + pw, c.h - 6);
  }

  function setHtml(el, html) {
    if (el && el._html !== html) { el.innerHTML = html; el._html = html; }
  }

  function drawAllCharts(h) {
    const hist = h.history;
    drawLineChart($('chartGas'), hist, 'gas', {
      color: COL.gas, floor: 0, minSpan: 1200,
      fmt: v => fmtInt(v),
      thresholds: [
        { v: thresholds.gasWarn, label: 'warn ' + fmtInt(thresholds.gasWarn), color: COL.warn },
        { v: thresholds.gasDanger, label: 'danger ' + fmtInt(thresholds.gasDanger), color: COL.crit }
      ]
    });
    drawLineChart($('chartTemp'), hist, 'temp', {
      color: COL.temp, floor: 20, minSpan: 10,
      fmt: v => v.toFixed(0) + '°',
      thresholds: [{ v: thresholds.tempWarn, label: 'limit ' + thresholds.tempWarn + '°C', color: COL.crit }]
    });
    drawLineChart($('chartHum'), hist, 'hum', {
      color: COL.hum, floor: 20, minSpan: 20,
      fmt: v => v.toFixed(0) + '%',
      thresholds: [{ v: 85, label: 'high 85%', color: COL.warn }]
    });
    drawComplianceChart($('chartComp'), hist);

    const gasVals = hist.map(p => p.gas);
    const temps = hist.map(p => p.temp);
    const hums = hist.map(p => p.hum);
    const wornCount = hist.filter(p => p.worn).length;
    setHtml($('sumGas'), 'Now <b>' + fmtInt(h.gasPpm) + ' ppm</b> · peak <b>' + fmtInt(Math.max.apply(null, gasVals)) + ' ppm</b> · warning ' + fmtInt(thresholds.gasWarn) + ' / danger ' + fmtInt(thresholds.gasDanger) + ' ppm');
    setHtml($('sumTemp'), 'Now <b>' + h.tempC.toFixed(1) + ' °C</b> · max <b>' + Math.max.apply(null, temps).toFixed(1) + ' °C</b> · heat-stress limit ' + thresholds.tempWarn + ' °C');
    setHtml($('sumHum'), 'Now <b>' + Math.round(h.humidity) + ' % RH</b> · min <b>' + Math.round(Math.min.apply(null, hums)) + '</b> · max <b>' + Math.round(Math.max.apply(null, hums)) + '</b> · sensor range 20–90 % RH');
    setHtml($('sumComp'), 'Worn in <b>' + wornCount + ' of ' + hist.length + '</b> samples · <b>' + (hist.length - wornCount) + '</b> removal samples · worn when gap ≤ ' + thresholds.distMax + ' cm');
  }

  /* ---------- map labels ---------- */
  function buildMapLabels() {
    let html = '';
    for (let i = 0; i < 17; i++) {
      const x = 22.5 + i * 45;
      html += '<text x="' + x + '" y="14" text-anchor="middle">' + String.fromCharCode(65 + i) + '</text>';
    }
    for (let j = 0; j < 10; j++) {
      const y = 22.5 + j * 45 + 4;
      html += '<text x="12" y="' + y + '" text-anchor="middle">' + (j + 1) + '</text>';
    }
    $('mapLabels').innerHTML = html;
  }

  /* ---------- demo clock ---------- */
  function updateClock() {
    const d = new Date();
    $('clockTime').textContent = timeStr(d);
    $('clockZone').textContent = TZ_SHORT;
    $('clockDate').textContent = dateStr(d);
  }

  /* ---------- number helpers ---------- */
  const GAS_MIN = 300, GAS_MAX = 10000;
  const gasPos = v => clamp((Math.log(clamp(v, GAS_MIN, GAS_MAX)) - Math.log(GAS_MIN)) / (Math.log(GAS_MAX) - Math.log(GAS_MIN)), 0, 1);
  const estRange = rssi => clamp(10 + (Math.abs(rssi) - 55) * 3.5, 5, 170);
  const battPct = v => clamp((v - 3.3) / (4.2 - 3.3), 0, 1) * 100;

  function setBadge(el, cls, text) {
    const key = cls + '|' + text;
    if (el && el._key !== key) {
      el.className = 'badge ' + cls;
      el.textContent = text;
      el._key = key;
    }
  }
  function setStateWord(el, cls, text) {
    const key = cls + '|' + text;
    if (el && el._key !== key) { el.className = 'state-word ' + cls; el.textContent = text; el._key = key; }
  }
  function setCard(id, state) {
    const el = $(id);
    if (el && el.dataset.state !== state) el.dataset.state = state;
  }
  function setFill(el, pct, cls) {
    if (!el) return;
    el.style.width = clamp(pct, 0, 100).toFixed(1) + '%';
    if (cls !== undefined && el._cls !== cls) { el.className = (el.classList.contains('mini-fill') ? 'mini-fill ' : 'scale-fill ') + cls; el._cls = cls; }
  }

  /* ---------- LCD lines ---------- */
  function lcdLines(h, ev) {
    if (h.lcdMsg && now() < h.lcdMsg.until) {
      const fixMsg = s => String(s || '').padEnd(16, ' ').slice(0, 16);
      return [fixMsg(h.lcdMsg.line1), fixMsg(h.lcdMsg.line2)];
    }
    let line1;
    if (h.warmupS > 0) {
      line1 = 'MQ WARM-UP ' + pad2(Math.floor(h.warmupS / 60)) + ':' + pad2(h.warmupS % 60);
    } else {
      line1 = 'GAS ' + String(Math.round(h.gasPpm)).padStart(4, '0') + 'ppm ' + Math.round(h.tempC) + 'C';
    }
    let line2;
    if (h.sos) line2 = '!! SOS ALARM !!';
    else if (h.linkLost) line2 = '!! NO SIGNAL !!';
    else if (ev.gas.state === 'crit') line2 = '!! GAS DANGER !!';
    else if (ev.o2.state === 'crit') line2 = '!! LOW OXYGEN !!';
    else if (ev.temp.state === 'crit') line2 = '!! HEAT STRESS !!';
    else if (ev.comp.state === 'crit') line2 = '!! HELMET OFF !!';
    else if (ev.batt.state === 'crit') line2 = '!! LOW BATT !!';
    else if (ev.gas.state === 'warn') line2 = 'GAS WARNING';
    else if (ev.o2.state === 'warn') line2 = 'OXYGEN LOW';
    else if (ev.temp.state === 'warn') line2 = 'TEMP HIGH';
    else if (ev.link.state === 'warn') line2 = 'LINK WEAK';
    else if (ev.batt.state === 'warn') line2 = 'BATTERY LOW';
    else if (ev.gas.state === 'wait') line2 = 'SENSOR WARMING';
    else line2 = 'HELMET ON - OK';
    const fix = s => s.padEnd(16, ' ').slice(0, 16);
    return [fix(line1), fix(line2)];
  }

  /* ---------- main render ---------- */
  function render() {
    const h = active();
    const ev = evaluate(h);
    h._ev = ev;
    const t = now();
    const T = thresholds;

    /* ribbon */
    const level = ev.overall;
    const levelText = level === 'crit' ? (h.sos ? 'SOS' : 'Critical') : level === 'warn' ? 'Warning' : 'Normal';
    let msg;
    if (ev.alarms.length) {
      msg = ev.alarms[0].text + (ev.alarms.length > 1 ? ' · +' + (ev.alarms.length - 1) + ' more' : '');
      if (h.acked) msg += ' · acknowledged — buzzer & strobe silenced';
    } else {
      msg = h.id + ' · ' + h.zone + ' · helmet worn · gas ' + fmtInt(h.gasPpm) + ' ppm · ' + h.tempC.toFixed(1) + ' °C · link nominal';
    }
    const rKey = level + '|' + levelText + '|' + msg;
    if (render._rKey !== rKey) {
      render._rKey = rKey;
      $('ribbon').dataset.level = level;
      $('ribbonLevel').textContent = levelText;
      $('ribbonMsg').textContent = msg;
    }
    $('alarmCount').textContent = String(ev.alarms.length);

    /* packet age */
    let ageText;
    if (h.linkLost) ageText = 'no signal';
    else {
      const secs = Math.max(0, Math.round((t - h.lastPacket) / 1000));
      ageText = secs <= 1 ? 'just now' : secs + ' s ago';
    }
    if ($('packetAge')._v !== ageText) { $('packetAge').textContent = ageText; $('packetAge')._v = ageText; }

    /* top link cluster */
    const dot = $('linkDot');
    const linkClass = app.live.mode === 'sim' ? (h.linkLost ? 'crit' : ev.link.state === 'warn' ? 'warn' : 'ok') : (h.linkLost ? 'crit' : ev.link.state === 'warn' ? 'warn' : 'ok');
    const dotKey = 'dot ' + linkClass;
    if (dot.className !== dotKey) dot.className = dotKey;
    $('linkType').textContent = app.live.mode === 'sim' ? 'ESP-NOW (sim)' : MODE_LABEL[app.live.mode];

    if (h.linkLost) {
      $('rangeVal').textContent = '—';
      $('rangeFill').style.width = '0%';
    } else {
      const est = estRange(h.rssi);
      $('rangeVal').textContent = Math.round(est) + ' m';
      $('rangeFill').style.width = (clamp(est / 160, 0, 1) * 100).toFixed(0) + '%';
      const rc = est > 150 ? 'crit' : est > 100 ? 'warn' : '';
      if ($('rangeFill')._c !== rc) { $('rangeFill').className = rc; $('rangeFill')._c = rc; }
    }
    $('rssiVal').textContent = h.linkLost ? '—' : Math.round(h.rssi) + ' dBm';
    $('battVal').textContent = h.batteryV.toFixed(2) + ' V · ' + Math.round(battPct(h.batteryV)) + '%';
    $('battFill').style.width = battPct(h.batteryV).toFixed(0) + '%';
    if ($('battFill')._c !== ev.batt.state) { $('battFill').className = ev.batt.state === 'ok' ? '' : ev.batt.state; $('battFill')._c = ev.batt.state; }

    /* section heading */
    $('telemetrySub').textContent = h.id + ' · ' + h.zone + ' · updated ' + ageText;

    /* chip */
    const chip = $('sourceChip');
    const chipText = app.live.mode === 'sim' ? 'Simulated telemetry' : 'Live · ' + MODE_LABEL[app.live.mode];
    if (chip._v !== chipText) { chip.textContent = chipText; chip._v = chipText; chip.className = 'chip' + (app.live.mode === 'sim' ? '' : ' live'); }

    /* --- gas card --- */
    const gasWait = h.warmupS > 0;
    const gasCardState = gasWait ? 'wait' : ev.gas.state;
    setCard('cardGas', gasCardState);
    $('gasVal').textContent = gasWait ? '—' : fmtInt(h.gasPpm);
    if (gasWait) setBadge($('gasBadge'), 'wait', 'Warm-up ' + pad2(Math.floor(h.warmupS / 60)) + ':' + pad2(h.warmupS % 60));
    else if (ev.gas.state === 'crit') setBadge($('gasBadge'), 'crit', 'Critical');
    else if (ev.gas.state === 'warn') setBadge($('gasBadge'), 'warn', 'Warning');
    else setBadge($('gasBadge'), 'ok', 'Normal');
    setFill($('gasFill'), gasWait ? 0 : gasPos(h.gasPpm) * 100, gasWait ? 'wait' : ev.gas.state);
    $('gasWarnMark').style.left = (gasPos(T.gasWarn) * 100).toFixed(1) + '%';
    $('gasDangerMark').style.left = (gasPos(T.gasDanger) * 100).toFixed(1) + '%';
    const gasNote = gasWait
      ? 'MQ heater warming up — readings held for ' + h.warmupS + ' s until the sensor stabilises.'
      : 'CH₄ / CO equivalent on a log scale · warning ' + fmtInt(T.gasWarn) + ' ppm · danger ' + fmtInt(T.gasDanger) + ' ppm · sensor range 300–10,000 ppm.';
    if ($('gasNote')._v !== gasNote) { $('gasNote').textContent = gasNote; $('gasNote')._v = gasNote; }

    /* --- oxygen card --- */
    setCard('cardO2', ev.o2.state);
    $('o2Val').textContent = h.o2Pct.toFixed(1);
    setBadge($('o2Badge'), ev.o2.state === 'crit' ? 'crit' : ev.o2.state === 'warn' ? 'warn' : 'ok',
      ev.o2.state === 'crit' ? 'Depleted' : ev.o2.state === 'warn' ? 'Low' : 'Normal');
    setFill($('o2Fill'), ((h.o2Pct - 15) / 6) * 100, ev.o2.state === 'ok' ? 'info' : ev.o2.state);
    const o2Note = 'Estimated from gas load — the current build has no dedicated O₂ cell. Warning ' + T.o2Warn + '% · danger 18.0%.';
    if ($('o2Note')._v !== o2Note) { $('o2Note').textContent = o2Note; $('o2Note')._v = o2Note; }

    /* --- climate card --- */
    const climateState = worst(ev.temp.state, ev.hum.state === 'ok' ? 'ok' : 'warn');
    setCard('cardClimate', climateState);
    const climateBadge = climateState === 'crit' ? 'crit' : climateState === 'warn' ? 'warn' : 'ok';
    setBadge($('climateBadge'), climateBadge, climateState === 'crit' ? 'Critical' : climateState === 'warn' ? 'Warning' : 'Normal');
    $('tempVal').textContent = h.tempC.toFixed(1);
    $('humVal').textContent = Math.round(h.humidity);
    setStateWord($('tempState'), ev.temp.state, ev.temp.state === 'crit' ? 'Critical' : ev.temp.state === 'warn' ? 'Warning' : 'Normal');
    setStateWord($('humState'), ev.hum.state, ev.hum.state === 'warn' ? 'Warning' : 'Normal');
    setFill($('tempFill'), (h.tempC / 50) * 100, ev.temp.state);
    setFill($('humFill'), ((h.humidity - 20) / 70) * 100, ev.hum.state);
    $('tempMark').style.left = (T.tempWarn / 50 * 100).toFixed(1) + '%';
    const tempNote = 'Heat-stress limit ' + T.tempWarn + ' °C' + (h.tempC > T.tempWarn ? ' — above limit' : '');
    if ($('tempNote')._v !== tempNote) { $('tempNote').textContent = tempNote; $('tempNote')._v = tempNote; }
    const humNote = ev.hum.state === 'warn' ? 'Outside 20–90 % RH band' : 'Range 20–90 % RH';
    if ($('humNote')._v !== humNote) { $('humNote').textContent = humNote; $('humNote')._v = humNote; }

    /* --- compliance card --- */
    setCard('cardComp', ev.comp.state);
    $('compDist').textContent = h.distanceCm.toFixed(1);
    setBadge($('compBadge'), ev.worn ? 'ok' : 'crit', ev.worn ? 'Worn' : 'Not worn');
    setFill($('compFill'), (h.distanceCm / 10) * 100, ev.worn ? 'ok' : 'crit');
    $('compMark').style.left = (T.distMax / 10 * 100).toFixed(1) + '%';
    $('compLimitLabel').textContent = T.distMax + ' cm worn limit';
    const compNote = 'HC-SR04 front gap ' + h.distanceCm.toFixed(1) + ' cm — ' + (ev.worn ? 'within' : 'above') + ' the ' + T.distMax + ' cm wearing threshold.';
    if ($('compNote')._v !== compNote) { $('compNote').textContent = compNote; $('compNote')._v = compNote; }

    /* --- GPS card --- */
    const pos = h.linkLost ? h.lastKnown : { lat: h.lat, lng: h.lng, x: h.x, y: h.y };
    const posLl = h.linkLost ? { lat: h.lastKnown.lat, lng: h.lastKnown.lng } : { lat: h.lat, lng: h.lng };
    const latStr = posLl.lat.toFixed(5), lngStr = posLl.lng.toFixed(5);
    $('gpsLat').textContent = latStr;
    $('gpsLng').textContent = lngStr;
    if (h.linkLost) { setCard('cardGps', 'off'); setBadge($('gpsBadge'), 'off', 'Last known'); }
    else if (h.sats >= 4) { setCard('cardGps', 'ok'); setBadge($('gpsBadge'), 'ok', '3D fix'); }
    else { setCard('cardGps', 'warn'); setBadge($('gpsBadge'), 'warn', 'No fix'); }
    const gpsNote = h.linkLost
      ? 'Signal lost — holding the last known fix from ' + timeStr(new Date(h.lastKnown.at)) + ' · ±2.5 m accuracy · GY-NEO6MV2.'
      : '±2.5 m accuracy · ' + h.sats + ' satellites · GY-NEO6MV2 fix updated ' + timeStr(new Date(h.lastPacket)) + '.';
    if ($('gpsNote')._v !== gpsNote) { $('gpsNote').textContent = gpsNote; $('gpsNote')._v = gpsNote; }

    /* --- hardware card --- */
    setCard('cardHw', ev.overall);
    const lcd = lcdLines(h, ev);
    if ($('lcd1').textContent !== lcd[0]) $('lcd1').textContent = lcd[0];
    if ($('lcd2').textContent !== lcd[1]) $('lcd2').textContent = lcd[1];
    $('lcdFrame').dataset.level = ev.overall;
    if (h.linkLost) setBadge($('hwBadge'), 'off', 'Mirror stale');
    else if (ev.overall === 'crit') setBadge($('hwBadge'), 'crit', 'Alarm active');
    else if (ev.overall === 'warn') setBadge($('hwBadge'), 'warn', 'Alert');
    else setBadge($('hwBadge'), 'ok', 'Mirror live');

    const silenced = ev.overall !== 'ok' && h.acked;
    let buzzer = ev.overall === 'crit' ? 'Continuous' : ev.overall === 'warn' ? 'Pulsing' : 'Silent';
    if (silenced) buzzer = 'Silenced (ACK)';
    const bz = $('buzzerVal');
    bz.textContent = buzzer;
    const bzTone = silenced ? 'muted' : ev.overall === 'crit' ? 'crit' : ev.overall === 'warn' ? 'warn' : 'muted';
    if (bz.dataset.tone !== bzTone) bz.dataset.tone = bzTone;
    let strobe = ev.overall === 'crit' ? 'Strobe' : ev.overall === 'warn' ? 'Blink' : 'Off';
    if (silenced) strobe = 'Off (ACK)';
    const st = $('strobeVal');
    st.textContent = strobe;
    const stTone = silenced ? 'muted' : ev.overall === 'crit' ? 'crit' : ev.overall === 'warn' ? 'warn' : 'muted';
    if (st.dataset.tone !== stTone) st.dataset.tone = stTone;
    const so = $('sosVal');
    so.textContent = h.sos ? 'PRESSED' : 'Armed';
    const soTone = h.sos ? 'crit' : 'ok';
    if (so.dataset.tone !== soTone) so.dataset.tone = soTone;

    /* --- command panel state --- */
    updateScopeUI();
    const scopeAll = app.scope === 'all';
    const targets = scopeAll ? helmets : [h];
    const anyUnacked = targets.some(x => { const e = evaluate(x); return e.overall !== 'ok' && !x.acked; });
    const anySos = targets.some(x => x.sos);
    $('ackBtn').disabled = !anyUnacked;
    $('sosResetBtn').disabled = !anySos;
    const otherAlarms = scopeAll ? targets.filter(x => { const e = evaluate(x); return e.overall !== 'ok' && !x.acked; }).length : 0;
    const ackNote = silenced
      ? 'Alarm acknowledged — buzzer and LED strobe silenced. They re-arm automatically if a new alarm starts.'
      : scopeAll && otherAlarms > 0
        ? otherAlarms + ' helmet' + (otherAlarms === 1 ? ' has' : 's have') + ' an unacknowledged alarm — acknowledge to silence every one of them at once.'
        : ev.overall === 'ok'
          ? 'No active alarm — buzzer and LED strobe are silent.'
          : (scopeAll
              ? 'Alarm active — acknowledge to silence the buzzer and LED strobe on every helmet with an active alarm.'
              : 'Alarm active — acknowledge to silence the buzzer and LED strobe on ' + h.id + '.');
    if ($('ackNote')._v !== ackNote) { $('ackNote').textContent = ackNote; $('ackNote')._v = ackNote; }
    const wsOpen = app.live.ws && app.live.ws.readyState === 1;
    const cmdLink = 'Command link: ' + (wsOpen ? 'WebSocket ' + ((app.live.cfg && app.live.cfg.url) || '') : 'simulator') +
      (app.lastCommand ? ' · last: ' + app.lastCommand.label + ' at ' + timeStr(new Date(app.lastCommand.at)) + ' (' + app.lastCommand.transport + ')' : '');
    if ($('cmdTransport')._v !== cmdLink) { $('cmdTransport').textContent = cmdLink; $('cmdTransport')._v = cmdLink; }
    const lr = app.lastRelay;
    let relayNote;
    if (!app.autoAlarm) {
      relayNote = 'Auto-alarm relay is off — limit crossings are still logged, but no alarm frame is sent from the center to ' + h.id + '.';
    } else if (lr && lr.helmet === h.id && lr.state === 'sent') {
      relayNote = 'Alarm sent ' + timeStr(new Date(lr.at)) + ' · ' + lr.reason + ' (' + lr.level + ') via ' + lr.transport +
        ' — helmet buzzer + strobe ON' + (h.acked ? ' · acknowledged' : ' · sounding until acknowledged or cleared');
    } else if (lr && lr.helmet === h.id && lr.state === 'acked') {
      relayNote = 'Acknowledged ' + timeStr(new Date(lr.at)) + ' — helmet buzzer + strobe silenced; the alarm stays active on the dashboard.';
    } else if (lr && lr.helmet === h.id && lr.state === 'clear') {
      relayNote = 'Alarm cleared ' + timeStr(new Date(lr.at)) + ' — helmet buzzer + strobe off, back to monitoring.';
    } else if (ev.alarms.length && h.acked) {
      relayNote = 'Alarm acknowledged — helmet buzzer + strobe silenced until a new limit crossing.';
    } else {
      relayNote = 'Armed — a gas, O₂, heat, compliance, battery or SOS limit crossing sends an alarm frame to ' + h.id + ' and turns its buzzer and LED strobe on.';
    }
    if ($('relayNote')._v !== relayNote) { $('relayNote').textContent = relayNote; $('relayNote')._v = relayNote; }
    const refreshNote = 'Current: every ' + app.refreshS + ' s — drives the simulator tick and live poll interval.';
    if ($('refreshNote')._v !== refreshNote) { $('refreshNote').textContent = refreshNote; $('refreshNote')._v = refreshNote; }
    const lcdActive = h.lcdMsg && now() < h.lcdMsg.until;
    const lcdScopePrefix = app.scope === 'all' ? 'Target: ALL ' + helmets.length + ' helmets — ' : '';
    const lcdNote = lcdActive
      ? lcdScopePrefix + 'LCD message active — showing for ' + Math.max(1, Math.ceil((h.lcdMsg.until - now()) / 1000)) + ' more s, then live readings return.'
      : lcdScopePrefix + 'Shows on the helmet\'s 16×2 LCD mirror for 15 seconds, then the live readings return.';
    if ($('lcdNote')._v !== lcdNote) { $('lcdNote').textContent = lcdNote; $('lcdNote')._v = lcdNote; }

    /* --- helmet screen section (big LCD) --- */
    if ($('bigLcd1').textContent !== lcd[0]) $('bigLcd1').textContent = lcd[0];
    if ($('bigLcd2').textContent !== lcd[1]) $('bigLcd2').textContent = lcd[1];
    $('bigLcdFrame').dataset.level = ev.overall;
    if (lcdActive) setBadge($('bigLcdBadge'), 'wait', 'Operator message');
    else if (h.linkLost) setBadge($('bigLcdBadge'), 'off', 'Mirror stale');
    else if (ev.overall === 'crit') setBadge($('bigLcdBadge'), 'crit', 'Alarm message');
    else if (ev.overall === 'warn') setBadge($('bigLcdBadge'), 'warn', 'Alert message');
    else setBadge($('bigLcdBadge'), 'ok', 'Mirror live');
    const lcdRemain = lcdActive ? Math.max(1, Math.ceil((h.lcdMsg.until - now()) / 1000)) : 0;
    let screenMode, screenChipText, screenChipClass;
    if (lcdActive) {
      screenMode = 'Showing operator message — ' + lcdRemain + ' s left';
      screenChipText = 'Operator message'; screenChipClass = 'chip live';
    } else if (h.sos) {
      screenMode = 'Showing alarm — SOS panic'; screenChipText = 'Alarm message'; screenChipClass = 'chip';
    } else if (h.linkLost) {
      screenMode = 'Showing no-signal warning'; screenChipText = 'Alarm message'; screenChipClass = 'chip';
    } else if (ev.gas.state === 'wait') {
      screenMode = 'Showing MQ sensor warm-up'; screenChipText = 'Warm-up'; screenChipClass = 'chip';
    } else if (ev.overall !== 'ok') {
      screenMode = 'Showing alarm — ' + (ev.overall === 'crit' ? 'critical' : 'warning'); screenChipText = 'Alarm message'; screenChipClass = 'chip';
    } else {
      screenMode = 'Showing live readings'; screenChipText = 'Live readings'; screenChipClass = 'chip';
    }
    if ($('screenMode')._v !== screenMode) { $('screenMode').textContent = screenMode; $('screenMode')._v = screenMode; }
    if ($('screenChip')._v !== screenChipText) { $('screenChip').textContent = screenChipText; $('screenChip').className = screenChipClass; $('screenChip')._v = screenChipText; }
    const screenMeta = h.id + ' · updated ' + ageText;
    if ($('screenMeta')._v !== screenMeta) { $('screenMeta').textContent = screenMeta; $('screenMeta')._v = screenMeta; }
    const lastL = app.lastLcd;
    let lastLcdNote;
    if (lastL && (lastL.helmet === h.id || (lastL.helmets && lastL.helmets.indexOf(h.id) >= 0))) {
      lastLcdNote = 'Last sent ' + timeStr(new Date(lastL.at)) + ': "' + lastL.line1 + (lastL.line2 ? ' / ' + lastL.line2 : '') + '"' +
        (lastL.helmets && lastL.helmets.length > 1 ? ' — broadcast to all ' + lastL.helmets.length + ' helmets' : '') +
        (lcdActive ? ' — visible on the helmet screen now' : '');
    } else {
      lastLcdNote = 'No message sent yet for ' + h.id + '.';
    }
    if ($('lastLcdNote')._v !== lastLcdNote) { $('lastLcdNote').textContent = lastLcdNote; $('lastLcdNote')._v = lastLcdNote; }

    /* --- map & rescue --- */
    const px = 360 + clamp(pos.x, -80, 80) * MAP_SCALE;
    const py = 225 - clamp(pos.y, -50, 50) * MAP_SCALE;
    $('helmetG').setAttribute('transform', 'translate(' + px.toFixed(1) + ' ' + py.toFixed(1) + ')');
    $('markerLabel').textContent = h.id;
    $('markerLabel').style.display = h.linkLost ? 'none' : '';
    const markerColor = ev.overall === 'crit' ? COL.crit : ev.overall === 'warn' ? COL.warn : COL.gas;
    $('markerCore').setAttribute('fill', markerColor);
    $('markerRing').setAttribute('stroke', ev.overall === 'crit' ? 'rgba(255,94,82,.75)' : ev.overall === 'warn' ? 'rgba(245,184,61,.75)' : 'rgba(245,165,36,.6)');
    $('markerRing').setAttribute('fill', ev.overall === 'crit' ? 'rgba(255,94,82,.14)' : ev.overall === 'warn' ? 'rgba(245,184,61,.14)' : 'rgba(245,165,36,.15)');
    const trailPts = h.trail.map(p => (360 + clamp(p.x, -80, 80) * MAP_SCALE).toFixed(1) + ',' + (225 - clamp(p.y, -50, 50) * MAP_SCALE).toFixed(1)).join(' ');
    $('trailPath').setAttribute('points', trailPts);

    const lk = $('lastKnownG');
    if (h.linkLost) {
      const lkx = 360 + clamp(h.lastKnown.x, -80, 80) * MAP_SCALE;
      const lky = 225 - clamp(h.lastKnown.y, -50, 50) * MAP_SCALE;
      lk.setAttribute('transform', 'translate(' + lkx.toFixed(1) + ' ' + lky.toFixed(1) + ')');
      lk.style.display = '';
      lk.style.opacity = '0.95';
    } else {
      lk.style.display = 'none';
    }
    $('mapGrid').textContent = gridRef(pos.x, pos.y);
    const mapStatus = h.linkLost
      ? 'Signal lost — last known position held at ' + timeStr(new Date(h.lastKnown.at))
      : 'Tracking ' + h.id + ' · ' + h.zone;
    if ($('mapStatus')._v !== mapStatus) { $('mapStatus').textContent = mapStatus; $('mapStatus')._v = mapStatus; }

    $('rescueLat').textContent = latStr;
    $('rescueLng').textContent = lngStr;
    $('rescueSats').textContent = h.linkLost ? 'last known fix' : (h.sats + ' sats');
    $('rescueFix').textContent = h.linkLost ? 'Signal lost' : (h.sats >= 4 ? '3D fix' : 'No fix');
    $('osmLink').href = 'https://www.openstreetmap.org/?mlat=' + latStr + '&mlon=' + lngStr + '#map=17/' + latStr + '/' + lngStr;

    /* dispatch box + button */
    const disp = app.dispatches[h.id];
    const dBtn = $('dispatchBtn');
    const dBox = $('dispatchBox');
    if (disp) {
      dBtn.textContent = 'Cancel dispatch';
      dBtn.className = 'btn danger';
      dBox.hidden = false;
      const html = '<b>Rescue dispatched</b>' + timeStr(new Date(disp.at)) + ' · grid ' + disp.grid + ' · ' + disp.lat.toFixed(5) + ', ' + disp.lng.toFixed(5);
      if (dBox._html !== html) { dBox.innerHTML = html; dBox._html = html; }
    } else {
      dBtn.textContent = 'Dispatch rescue';
      dBtn.className = 'btn primary';
      dBox.hidden = true;
    }

    /* charts */
    drawAllCharts(h);

    /* helmet selector labels */
    const sel = $('helmetSelect');
    for (const hh of helmets) {
      const hev = hh._ev || evaluate(hh);
      const label = hh.id + ' — ' + (hev.overall === 'crit' ? (hh.sos ? 'SOS' : 'Critical') : hev.overall === 'warn' ? 'Warning' : 'Normal');
      const opt = sel.querySelector('option[value="' + hh.id + '"]');
      if (opt && opt.textContent !== label) opt.textContent = label;
    }
    if (sel.value !== app.activeId) sel.value = app.activeId;

    /* sound */
    updateAlarmAudio(ev.overall, silenced);
  }

  /* ---------- toast ---------- */
  let toastTimer = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  /* ---------- audio alarms ---------- */
  let audioCtx = null, alarmTimer = null;
  function ensureAudio() {
    try {
      if (!audioCtx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) audioCtx = new AC();
      }
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    } catch (e) {}
  }
  function beep(freq, dur, vol) {
    if (!audioCtx) return;
    try {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'square'; o.frequency.value = freq;
      g.gain.value = vol || 0.04;
      o.connect(g); g.connect(audioCtx.destination);
      const t0 = audioCtx.currentTime;
      o.start(t0); o.stop(t0 + (dur || 0.1));
    } catch (e) {}
  }
  function updateAlarmAudio(level, silenced) {
    if (!app.soundOn || level !== 'crit' || silenced) {
      if (alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; }
      return;
    }
    if (!alarmTimer) {
      alarmTimer = setInterval(() => {
        beep(1046, 0.09, 0.045);
        setTimeout(() => beep(784, 0.09, 0.045), 130);
      }, 900);
    }
  }

  /* ---------- thresholds UI ---------- */
  function updateThresholdUI() {
    $('thGasWarn').value = thresholds.gasWarn;
    $('thGasDanger').value = thresholds.gasDanger;
    $('thTempWarn').value = thresholds.tempWarn;
    $('thDistMax').value = thresholds.distMax;
    $('thBattLow').value = thresholds.battLow;
    $('thO2Warn').value = thresholds.o2Warn;
    $('tempMark').style.left = (thresholds.tempWarn / 50 * 100).toFixed(1) + '%';
    $('compMark').style.left = (thresholds.distMax / 10 * 100).toFixed(1) + '%';
    $('compLimitLabel').textContent = thresholds.distMax + ' cm worn limit';
  }
  function validateThresholds(v) {
    if (!Number.isFinite(v.gasWarn) || !Number.isFinite(v.gasDanger)) return 'Enter numeric gas thresholds.';
    if (v.gasWarn < 300 || v.gasWarn > 9999) return 'Gas warning must be between 300 and 9,999 ppm.';
    if (v.gasDanger <= v.gasWarn) return 'Gas danger must be higher than the warning threshold.';
    if (v.gasDanger > 10000) return 'Gas danger cannot exceed the 10,000 ppm sensor range.';
    if (!(v.tempWarn >= 35 && v.tempWarn <= 50)) return 'Heat-stress limit must be between 35 and 50 °C.';
    if (!(v.distMax >= 0.5 && v.distMax <= 10)) return 'Helmet distance limit must be between 0.5 and 10 cm.';
    if (!(v.battLow >= 3 && v.battLow <= 4)) return 'Low battery limit must be between 3.00 and 4.00 V.';
    if (!(v.o2Warn >= 16 && v.o2Warn <= 20.5)) return 'O₂ warning must be between 16 and 20.5%.';
    return '';
  }

  /* ---------- scenarios ---------- */
  function buildScenarioButtons() {
    const wrap = $('scenarioButtons');
    for (const key of Object.keys(SCEN_LABELS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'scen-btn';
      b.dataset.scenario = key;
      b.textContent = SCEN_LABELS[key];
      b.setAttribute('aria-pressed', key === 'normal' ? 'true' : 'false');
      b.addEventListener('click', () => setScenario(key));
      wrap.appendChild(b);
    }
  }
  function updateScenarioButtons() {
    const sc = active().scenario;
    document.querySelectorAll('.scen-btn').forEach(b => {
      b.setAttribute('aria-pressed', b.dataset.scenario === sc ? 'true' : 'false');
    });
  }
  function applyScenario(h, key) {
    const s = SCEN[key];
    if (!s) return;
    if (!h.prevAlarmMap) h.prevAlarmMap = {};
    h.scenario = key;
    h.sos = s.sos;
    h.linkLost = s.linkLost;
    h.warmupS = 0;
    h.acked = false;
    h.lcdMsg = null;
    h.gasPpm = clamp(s.gas + (Math.random() - 0.5) * s.gasVar, 300, 10000);
    h.o2Pct = s.o2;
    h.tempC = s.temp;
    h.humidity = s.hum;
    h.distanceCm = key === 'removed' ? Math.max(s.dist, 6.5) : s.dist;
    h.batteryV = s.batt;
    h.rssi = s.rssi;
    if (key === 'lost') h.lastKnown = { lat: h.lat, lng: h.lng, x: h.x, y: h.y, at: now() };
    checkAlarmTransitions(h);
    logEvent(h, 'info', 'Scenario set: ' + SCEN_LABELS[key] + (app.scope === 'all' ? ' (all helmets)' : ''));
  }
  function setScenario(key) {
    if (!SCEN[key]) return;
    const targets = scopeTargets();
    for (const h of targets) applyScenario(h, key);
    updateScenarioButtons();
    render();
    if (targets.length > 1) toast('Scenario "' + SCEN_LABELS[key] + '" applied to all ' + targets.length + ' helmets');
  }

  /* ---------- ESP32 command panel ---------- */
  // Scope: 'single' = only the active helmet, 'all' = every helmet at once.
  function scopeTargets() {
    return app.scope === 'all' ? helmets.slice() : [active()];
  }
  function updateScopeUI() {
    const h = active();
    for (const name of ['scopeLcd', 'scopeCmd']) {
      document.querySelectorAll('input[name="' + name + '"]').forEach(r => { r.checked = (r.value === app.scope); });
    }
    document.querySelectorAll('[data-scope-single]').forEach(el => { el.textContent = h.id + ' only'; });
    document.querySelectorAll('[data-scope-all]').forEach(el => { el.textContent = 'All ' + helmets.length + ' helmets'; });
    const chip = $('cmdTarget');
    const txt = app.scope === 'all' ? 'ALL HELMETS' : h.id;
    if (chip.textContent !== txt) chip.textContent = txt;
    const cls = 'chip' + (app.scope === 'all' ? ' live' : '');
    if (chip.className !== cls) chip.className = cls;
  }
  function dispatchCommand(h, cmd, label) {
    const payload = Object.assign({ type: 'command', helmet: h.id, ts: new Date().toISOString() }, cmd);
    let transport = 'simulator';
    if (app.live.ws && app.live.ws.readyState === 1) {
      try { app.live.ws.send(JSON.stringify(payload)); transport = 'WebSocket'; } catch (e) { transport = 'simulator'; }
    }
    app.lastCommand = { at: now(), label: label, transport: transport };
    return transport;
  }
  // Send one command frame per helmet in the current scope.
  function dispatchScope(cmd, label) {
    const targets = scopeTargets();
    let transport = 'simulator';
    for (const h of targets) transport = dispatchCommand(h, cmd, label);
    return { targets: targets, transport: transport };
  }
  function relayAlarm(h, alarms, ev) {
    if (!app.autoAlarm) return;
    const primary = alarms[0];
    const transport = dispatchCommand(h, {
      cmd: 'sound_alarm', level: ev.overall, reason: primary.key,
      reasons: alarms.map(a => a.key), buzzer: true, strobe: true, auto: true
    }, 'sound_alarm (' + primary.key + ' ' + ev.overall + ')');
    app.lastRelay = { at: now(), state: 'sent', helmet: h.id, reason: primary.key, level: ev.overall, transport: transport };
    logEvent(h, 'info', 'Center → helmet alarm sent (' + primary.key + ' · ' + ev.overall + ')' +
      (alarms.length > 1 ? ' +' + (alarms.length - 1) + ' more' : '') + ' — buzzer + strobe ON · ' + transport);
  }
  function clearAlarmRelay(h) {
    if (!app.autoAlarm && !(app.lastRelay && app.lastRelay.state === 'sent')) return;
    const transport = dispatchCommand(h, { cmd: 'clear_alarm' }, 'clear_alarm');
    app.lastRelay = { at: now(), state: 'clear', helmet: h.id, transport: transport };
    logEvent(h, 'info', 'Center → helmet alarm cleared — buzzer + strobe off · ' + transport);
  }
  function acknowledgeAlarm() {
    const targets = scopeTargets().filter(x => { const e = evaluate(x); return e.overall !== 'ok' && !x.acked; });
    if (!targets.length) {
      toast(app.scope === 'all' ? 'No active alarms on any helmet' : 'No active alarm to acknowledge');
      return;
    }
    const t = new Date();
    let count = 0;
    let transport = 'simulator';
    for (const h of targets) {
      const ev = evaluate(h);
      h.acked = true;
      for (const e of events) {
        if ((e.kind === 'crit' || e.kind === 'warn') && e.acked === false && (!e.helmet || e.helmet === h.id)) {
          e.acked = true;
          e.ackAt = t;
          count++;
        }
      }
      transport = dispatchCommand(h, { cmd: 'ack_alarm', level: ev.overall }, 'ack_alarm');
      app.lastRelay = { at: now(), state: 'acked', helmet: h.id, level: ev.overall, transport: transport };
      logEvent(h, 'info', 'Alarm acknowledged — buzzer and LED strobe silenced · ' + transport);
    }
    if (targets.length > 1) logEvent(null, 'info', 'Acknowledged ' + targets.length + ' helmets at once: ' + targets.map(x => x.id).join(', '));
    render();
    toast('Alarm acknowledged on ' + (targets.length > 1 ? targets.length + ' helmets' : targets[0].id) +
      (count ? ' · ' + count + ' open alert' + (count === 1 ? '' : 's') + ' marked acknowledged' : '') + ' · ' + transport);
  }
  function resetSos() {
    const targets = scopeTargets().filter(x => x.sos);
    if (!targets.length) {
      toast(app.scope === 'all' ? 'No active SOS on any helmet' : 'No active SOS incident');
      return;
    }
    let transport = 'simulator';
    for (const h of targets) {
      h.sos = false;
      if (h.scenario === 'sos') h.scenario = 'normal';
      h.acked = false;
      transport = dispatchCommand(h, { cmd: 'reset_sos' }, 'reset_sos');
      logEvent(h, 'info', 'SOS incident reset by operator · ' + transport);
    }
    if (targets.length > 1) logEvent(null, 'info', 'SOS reset on all ' + targets.length + ' helmets: ' + targets.map(x => x.id).join(', '));
    updateScenarioButtons();
    render();
    toast('SOS incident reset on ' + (targets.length > 1 ? targets.length + ' helmets' : targets[0].id) + ' · ' + transport);
  }
  function applyRefreshInterval(seconds) {
    const raw = Number(seconds);
    if (!Number.isFinite(raw)) { toast('Enter an interval in seconds'); return; }
    const s = clamp(Math.round(raw), 1, 60);
    app.refreshS = s;
    if (app.live.cfg && (app.live.mode === 'http' || app.live.mode === 'thingspeak')) app.live.cfg.interval = s;
    $('refreshS').value = s;
    const r = dispatchScope({ cmd: 'set_interval', interval_s: s }, 'set_interval ' + s + ' s');
    if (r.targets.length > 1) {
      logEvent(null, 'info', 'Telemetry refresh interval set to ' + s + ' s on all ' + r.targets.length + ' helmets · ' + r.transport);
    } else {
      logEvent(r.targets[0], 'info', 'Telemetry refresh interval set to ' + s + ' s · ' + r.transport);
    }
    render();
    toast('Refresh interval: ' + s + ' s' + (r.targets.length > 1 ? ' (all ' + r.targets.length + ' helmets)' : '') + ' · ' + r.transport);
  }
  function sendLcdMessage() {
    const l1 = ($('lcdMsg1').value || '').trim().slice(0, 16);
    const l2 = ($('lcdMsg2').value || '').trim().slice(0, 16);
    if (!l1 && !l2) { toast('Type a short message first'); $('lcdMsg1').focus(); return; }
    const targets = scopeTargets();
    const until = now() + 15000;
    const ids = [];
    let transport = 'simulator';
    for (const h of targets) {
      h.lcdMsg = { line1: l1, line2: l2, until: until };
      transport = dispatchCommand(h, { cmd: 'lcd_message', line1: l1, line2: l2 }, 'lcd_message');
      ids.push(h.id);
    }
    app.lastLcd = { at: now(), helmet: ids[0], helmets: ids, line1: l1, line2: l2 };
    const msg = '"' + l1 + (l2 ? ' / ' + l2 : '') + '"';
    if (ids.length > 1) {
      logEvent(null, 'info', 'LCD message broadcast to all ' + ids.length + ' helmets (' + ids.join(', ') + '): ' + msg + ' · ' + transport);
    } else {
      logEvent(targets[0], 'info', 'LCD message sent to ' + ids[0] + ': ' + msg + ' · ' + transport);
    }
    render();
    toast(ids.length > 1 ? 'LCD message sent to all ' + ids.length + ' helmets · ' + transport : 'LCD message sent · ' + transport);
  }

  /* ---------- simulation lifecycle ---------- */
  function updatePauseBtn() {
    const b = $('pauseBtn');
    if (app.live.mode === 'sim') {
      b.disabled = false;
      b.textContent = app.simRunning ? 'Pause simulation' : 'Resume simulation';
    } else {
      b.disabled = true;
      b.textContent = 'Simulator paused (live source)';
    }
  }
  function resetSimulation() {
    stopLive();
    for (const def of HELMET_DEFS) {
      const h = helmets.find(x => x.id === def.id);
      if (h) Object.assign(h, initHelmet(def));
    }
    app.dispatches = {};
    app.live.mode = 'sim';
    app.live.cfg = null;
    app.live.lastError = '';
    app.live.lastPacket = now();
    app.simRunning = true;
    app.refreshS = 1;
    app.lastSimAt = now();
    app.lastCommand = null;
    app.lastRelay = null;
    app.lastLcd = null;
    app.scope = 'single';
    $('refreshS').value = 1;
    events = [];
    logEvent(null, 'info', 'Simulation reset — all helmets back to normal');
    updatePauseBtn();
    updateScenarioButtons();
    updateThresholdUI();
    updateClock();
    render();
    toast('Simulation reset');
  }

  /* ---------- CSV export ---------- */
  function exportCsv() {
    const h = active();
    const cols = ['timestamp_iso', 'helmet_id', 'gas_ppm', 'o2_pct_est', 'temp_c', 'humidity_pct', 'distance_cm', 'helmet_worn', 'lat', 'lng', 'battery_v', 'rssi_dbm', 'sample_status'];
    const rows = [cols.join(',')];
    for (const p of h.history) {
      rows.push([
        new Date(p.t).toISOString(), h.id,
        p.gas.toFixed(1), p.o2.toFixed(2), p.temp.toFixed(1), p.hum.toFixed(1),
        p.dist !== undefined ? p.dist.toFixed(1) : '',
        p.worn ? 'worn' : 'not_worn',
        p.lat !== undefined ? p.lat.toFixed(6) : '',
        p.lng !== undefined ? p.lng.toFixed(6) : '',
        p.batt !== undefined ? p.batt.toFixed(2) : '',
        p.rssi !== undefined ? p.rssi : '',
        p.worn ? 'ok' : 'compliance_break'
      ].join(','));
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const d = new Date();
    const stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
    a.href = url;
    a.download = 'smart-helmet-' + h.id + '-log-' + stamp + '.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    logEvent(h, 'info', 'CSV log exported (' + h.history.length + ' samples)');
    toast('CSV exported: ' + h.history.length + ' samples');
  }

  /* ---------- clipboard ---------- */
  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(() => true).catch(() => fallbackCopy(text));
    }
    return Promise.resolve(fallbackCopy(text));
  }
  function currentPos(h) {
    return h.linkLost ? h.lastKnown : { lat: h.lat, lng: h.lng, x: h.x, y: h.y };
  }

  /* ---------- live ingestion ---------- */
  function boolVal(v) {
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'ON' || v === 'on' || v === 'pressed';
  }
  function ingest(msg, source) {
    if (!msg || typeof msg !== 'object') return;
    const rawId = msg.helmet || msg.helmet_id || msg.id || msg.device;
    const h = (rawId && helmets.find(x => String(x.id).toLowerCase() === String(rawId).toLowerCase())) || active();
    const num = (v) => {
      if (v === undefined || v === null || v === '') return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const pick = (...keys) => {
      for (const k of keys) { if (msg[k] !== undefined && msg[k] !== null && msg[k] !== '') return msg[k]; }
      return undefined;
    };
    let v;
    v = num(pick('gas_ppm', 'gas', 'ch4_ppm', 'ppm', 'ch4')); if (v !== null) h.gasPpm = clamp(v, 0, 10000);
    v = num(pick('o2_pct', 'o2', 'oxygen', 'o2_percent')); if (v !== null) h.o2Pct = clamp(v, 0, 21);
    v = num(pick('temp_c', 'temp', 'temperature')); if (v !== null) h.tempC = clamp(v, -20, 80);
    v = num(pick('humidity_pct', 'humidity', 'hum', 'rh')); if (v !== null) h.humidity = clamp(v, 0, 100);
    v = num(pick('distance_cm', 'distance', 'dist_cm', 'dist')); if (v !== null) h.distanceCm = clamp(v, 0, 400);
    const wornRaw = pick('worn', 'helmet_worn', 'wearing');
    if (v === null && wornRaw !== undefined) h.distanceCm = boolVal(wornRaw) ? 1.2 : 6.0;
    const lat = num(pick('lat', 'latitude'));
    const lng = num(pick('lng', 'lon', 'longitude'));
    if (lat !== null && lng !== null) {
      h.lat = lat; h.lng = lng;
      const m = toMeters(lat, lng);
      h.x = clamp(m.x, -79, 79); h.y = clamp(m.y, -49, 49);
    }
    v = num(pick('sats', 'satellites')); if (v !== null) h.sats = Math.round(v);
    const fixRaw = pick('fix', 'gps_fix');
    if (fixRaw !== undefined && !boolVal(fixRaw)) h.sats = 0;
    v = num(pick('battery_v', 'battery', 'batt_v', 'voltage')); if (v !== null) h.batteryV = clamp(v, 0, 5);
    v = num(pick('rssi', 'rssi_dbm')); if (v !== null) h.rssi = clamp(v, -120, -20);
    if (pick('sos') !== undefined) h.sos = boolVal(pick('sos'));
    v = num(pick('warmup_s', 'warmup')); if (v !== null) h.warmupS = Math.max(0, Math.round(v));

    h.linkLost = false;
    h.lastPacket = now();
    h.lastKnown = { lat: h.lat, lng: h.lng, x: h.x, y: h.y, at: now() };
    h.trail.push({ x: h.x, y: h.y });
    if (h.trail.length > 160) h.trail.shift();
    app.live.lastPacket = now();
    app.live.lastError = '';

    if (now() - (h.lastHistAt || 0) >= 1500) {
      const ev = evaluate(h);
      h.history.push({
        t: now(), gas: h.gasPpm, o2: h.o2Pct, temp: h.tempC, hum: h.humidity,
        worn: ev.worn, dist: h.distanceCm, lat: h.lat, lng: h.lng, batt: h.batteryV, rssi: h.rssi
      });
      if (h.history.length > 90) h.history.shift();
      h.lastHistAt = now();
    }
    checkAlarmTransitions(h);
    if (h.id === app.activeId) render();
  }
  function reportLiveError(msg) {
    const key = app.live.mode + '|' + msg;
    if (app.live.lastError !== key) {
      app.live.lastError = key;
      logEvent(active(), 'warn', MODE_LABEL[app.live.mode] + ': ' + msg);
    }
    const h = active();
    if (!h.linkLost) h.linkLost = true;
    render();
  }
  function stopLive() {
    app.live.token++;
    if (app.live.timer) { clearTimeout(app.live.timer); app.live.timer = null; }
    if (app.live.pingTimer) { clearInterval(app.live.pingTimer); app.live.pingTimer = null; }
    if (app.live.ws) {
      const ws = app.live.ws; app.live.ws = null;
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try { ws.close(); } catch (e) {}
    }
    if (app.live.mqtt) {
      const m = app.live.mqtt; app.live.mqtt = null;
      m.onopen = m.onmessage = m.onclose = m.onerror = null;
      try { m.close(); } catch (e) {}
    }
  }

  /* ---------- HTTP polling ---------- */
  function pollHttp(token) {
    const cfg = app.live.cfg;
    const run = async () => {
      if (app.live.token !== token || app.live.mode !== 'http') return;
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 6000);
        const opts = { cache: 'no-store', signal: ctrl.signal };
        if (cfg.method === 'POST') {
          opts.method = 'POST';
          opts.headers = { 'Content-Type': 'application/json' };
          opts.body = '{}';
        }
        const res = await fetch(cfg.url, opts);
        clearTimeout(to);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        ingest(data, 'http');
      } catch (err) {
        const m = err && err.name === 'AbortError' ? 'Request timed out after 6 s'
          : err instanceof TypeError ? 'Could not reach the endpoint — check the URL, network or CORS on the device'
          : (err && err.message) || 'Request failed';
        reportLiveError(m);
      }
      if (app.live.token === token && app.live.mode === 'http') app.live.timer = setTimeout(run, cfg.interval * 1000);
    };
    run();
  }

  /* ---------- ThingSpeak ---------- */
  function thingSpeakUrl(cfg) {
    return 'https://api.thingspeak.com/channels/' + encodeURIComponent(cfg.channel) + '/feeds/last.json' + (cfg.key ? '?api_key=' + encodeURIComponent(cfg.key) : '');
  }
  function mapThingSpeak(j) {
    const n = (v) => {
      if (v === undefined || v === null || v === '') return undefined;
      const x = Number(v);
      return Number.isFinite(x) ? x : undefined;
    };
    const out = {};
    const put = (k, v) => { if (v !== undefined) out[k] = v; };
    put('gas_ppm', n(j.field1));
    put('temp_c', n(j.field2));
    put('humidity_pct', n(j.field3));
    put('distance_cm', n(j.field4));
    put('lat', n(j.field5));
    put('lng', n(j.field6));
    put('battery_v', n(j.field7));
    put('o2_pct', n(j.field8));
    put('rssi', n(j.field9));
    return out;
  }
  function pollThingSpeak(token) {
    const cfg = app.live.cfg;
    const run = async () => {
      if (app.live.token !== token || app.live.mode !== 'thingspeak') return;
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(thingSpeakUrl(cfg), { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(to);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        const mapped = mapThingSpeak(j);
        if (!Object.keys(mapped).length) throw new Error('ThingSpeak returned no mapped fields yet');
        ingest(mapped, 'thingspeak');
      } catch (err) {
        const m = err && err.name === 'AbortError' ? 'Request timed out after 6 s'
          : err instanceof TypeError ? 'Could not reach ThingSpeak — check the channel ID, key or network'
          : (err && err.message) || 'Request failed';
        reportLiveError(m);
      }
      if (app.live.token === token && app.live.mode === 'thingspeak') app.live.timer = setTimeout(run, cfg.interval * 1000);
    };
    run();
  }

  /* ---------- WebSocket ---------- */
  function connectWs(token, cfg) {
    let ws;
    try { ws = new WebSocket(cfg.url); } catch (err) { reportLiveError('Invalid WebSocket URL'); return; }
    app.live.ws = ws;
    ws.onopen = () => {
      if (app.live.token !== token) return;
      app.live.lastError = '';
      logEvent(active(), 'info', 'WebSocket connected');
      render();
    };
    ws.onmessage = (ev) => {
      if (app.live.token !== token) return;
      if (typeof ev.data !== 'string') return;
      try { const obj = JSON.parse(ev.data); ingest(obj, 'ws'); } catch (e) { /* ignore malformed frame */ }
    };
    ws.onerror = () => {
      if (app.live.token === token) reportLiveError('WebSocket error');
    };
    ws.onclose = () => {
      if (app.live.token !== token) return;
      reportLiveError('WebSocket closed — retrying every 3 s');
      setTimeout(() => {
        if (app.live.token === token && app.live.mode === 'ws') connectWs(token, cfg);
      }, 3000);
    };
  }

  /* ---------- MQTT 3.1.1 over WebSocket ---------- */
  function mqttStr(s) {
    const b = new TextEncoder().encode(String(s));
    return [b.length >> 8, b.length & 255].concat(Array.from(b));
  }
  function mqttBuild(type, body) {
    let len = body.length;
    const rl = [];
    do {
      let d = len % 128;
      len = Math.floor(len / 128);
      if (len > 0) d |= 128;
      rl.push(d);
    } while (len > 0);
    return new Uint8Array([type].concat(rl, body));
  }
  function mqttParse(buf) {
    const packets = [];
    let pos = 0;
    while (pos + 1 < buf.length) {
      const type = buf[pos] >> 4;
      let mult = 1, len = 0, i = pos + 1, byte, complete = true;
      do {
        if (i >= buf.length) { complete = false; break; }
        byte = buf[i++];
        len += (byte & 127) * mult;
        mult *= 128;
      } while (byte & 128);
      if (!complete || i + len > buf.length) break;
      packets.push({ type: type, body: buf.slice(i, i + len) });
      pos = i + len;
    }
    return { packets: packets, rest: buf.slice(pos) };
  }
  function mqttConnectPacket(cfg, clientId) {
    const flags = 0x02 | (cfg.user ? 0x80 : 0) | (cfg.pass ? 0x40 : 0);
    const body = mqttStr('MQTT').concat([4, flags, 0, 60], mqttStr(clientId));
    if (cfg.user) body.push.apply(body, mqttStr(cfg.user));
    if (cfg.pass) body.push.apply(body, mqttStr(cfg.pass));
    return mqttBuild(0x10, body);
  }
  function connectMqtt(token, cfg) {
    let ws;
    try { ws = new WebSocket(cfg.url, 'mqtt'); } catch (err) { reportLiveError('Invalid MQTT WebSocket URL'); return; }
    ws.binaryType = 'arraybuffer';
    app.live.mqtt = ws;
    let buf = new Uint8Array(0);
    ws.onopen = () => {
      if (app.live.token !== token) return;
      try { ws.send(mqttConnectPacket(cfg, 'shcc-' + Math.random().toString(16).slice(2, 10))); } catch (e) {}
      app.live.pingTimer = setInterval(() => {
        try { if (ws.readyState === 1) ws.send(new Uint8Array([0xC0, 0x00])); } catch (e) {}
      }, 25000);
    };
    ws.onmessage = (ev) => {
      if (app.live.token !== token) return;
      if (typeof ev.data === 'string') return;
      const chunk = new Uint8Array(ev.data);
      const merged = new Uint8Array(buf.length + chunk.length);
      merged.set(buf); merged.set(chunk, buf.length);
      buf = merged;
      const parsed = mqttParse(buf);
      buf = parsed.rest;
      for (const pkt of parsed.packets) {
        if (pkt.type === 2) {
          const rc = pkt.body[1];
          if (rc === 0) {
            app.live.lastError = '';
            try { ws.send(mqttBuild(0x82, [0, 1].concat(mqttStr(cfg.topic), [0]))); } catch (e) {}
            logEvent(active(), 'info', 'MQTT subscribed to ' + cfg.topic);
            render();
          } else {
            reportLiveError('MQTT broker refused the connection (return code ' + rc + ')');
          }
        } else if (pkt.type === 3) {
          const qos = (pkt.body[0] >> 1) & 3;
          const tlen = (pkt.body[1] << 8) | pkt.body[2];
          let off = 3 + tlen;
          if (qos > 0) off += 2;
          const payload = new TextDecoder().decode(pkt.body.subarray(off));
          try { ingest(JSON.parse(payload), 'mqtt'); } catch (e) {}
        }
      }
    };
    ws.onerror = () => {
      if (app.live.token === token) reportLiveError('MQTT connection failed');
    };
    ws.onclose = () => {
      if (app.live.token !== token) return;
      if (app.live.pingTimer) { clearInterval(app.live.pingTimer); app.live.pingTimer = null; }
      reportLiveError('MQTT connection closed — retrying every 4 s');
      setTimeout(() => {
        if (app.live.token === token && app.live.mode === 'mqtt') connectMqtt(token, cfg);
      }, 4000);
    };
  }

  /* ---------- connection dialog ---------- */
  function showModePanel(mode) {
    document.querySelectorAll('.mode-panel').forEach(p => { p.hidden = p.dataset.mode !== mode; });
  }
  function setConnStatus(text, tone) {
    const el = $('connStatus');
    el.textContent = text;
    el.className = 'conn-status' + (tone ? ' ' + tone : '');
  }
  function openConnDialog() {
    const mode = app.live.mode || 'sim';
    const r = document.querySelector('input[name="connMode"][value="' + mode + '"]');
    if (r) r.checked = true;
    showModePanel(mode);
    setConnStatus('', '');
    const dlg = $('connDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
  }
  function readConnForm() {
    const sel = document.querySelector('input[name="connMode"]:checked');
    const mode = sel ? sel.value : 'sim';
    const cfg = { mode: mode };
    let error = '';
    if (mode === 'http') {
      cfg.url = ($('httpUrl').value || '').trim();
      cfg.method = $('httpMethod').value === 'POST' ? 'POST' : 'GET';
      cfg.interval = clamp(parseFloat($('httpInterval').value) || 2, 0.5, 300);
      if (!/^https?:\/\//i.test(cfg.url)) error = 'Enter a full HTTP(S) URL, for example http://192.168.4.1/telemetry';
    } else if (mode === 'ws') {
      cfg.url = ($('wsUrl').value || '').trim();
      if (!/^wss?:\/\//i.test(cfg.url)) error = 'Enter a full WebSocket URL, for example ws://192.168.4.1:81/';
    } else if (mode === 'mqtt') {
      cfg.url = ($('mqttUrl').value || '').trim();
      cfg.topic = ($('mqttTopic').value || '').trim();
      cfg.user = ($('mqttUser').value || '').trim();
      cfg.pass = $('mqttPass').value || '';
      if (!/^wss?:\/\//i.test(cfg.url)) error = 'Enter the broker WebSocket URL, for example ws://broker.local:8083/mqtt';
      else if (!cfg.topic) error = 'Enter a topic to subscribe to, for example helmet/01/telemetry';
    } else if (mode === 'thingspeak') {
      cfg.channel = ($('tsChannel').value || '').trim();
      cfg.key = ($('tsKey').value || '').trim();
      cfg.interval = clamp(parseFloat($('tsInterval').value) || 15, 5, 300);
      if (!/^\d+$/.test(cfg.channel)) error = 'Enter a numeric ThingSpeak channel ID';
    }
    return { mode: mode, cfg: cfg, error: error };
  }
  function applyConnection(mode, cfg) {
    stopLive();
    app.live.mode = mode;
    app.live.cfg = cfg || null;
    app.live.lastError = '';
    const h = active();
    if (mode === 'sim') {
      app.simRunning = true;
      app.lastSimAt = now();
      for (const x of helmets) { x.linkLost = false; x.lastPacket = now(); }
      app.live.lastPacket = now();
      logEvent(h, 'info', 'Telemetry source: built-in simulator (ESP-NOW / Wi-Fi)');
    } else {
      app.simRunning = false;
      if ((mode === 'http' || mode === 'thingspeak') && cfg && cfg.interval) {
        app.refreshS = clamp(Math.round(cfg.interval), 1, 60);
        $('refreshS').value = app.refreshS;
      }
      for (const x of helmets) { x.linkLost = false; x.warmupS = 0; x.lastPacket = now(); }
      app.live.lastPacket = now();
      logEvent(h, 'info', 'Telemetry source: ' + MODE_LABEL[mode]);
      const token = app.live.token;
      if (mode === 'http') pollHttp(token);
      else if (mode === 'thingspeak') pollThingSpeak(token);
      else if (mode === 'ws') connectWs(token, cfg);
      else if (mode === 'mqtt') connectMqtt(token, cfg);
    }
    updatePauseBtn();
    render();
    toast(mode === 'sim' ? 'Simulator connected' : 'Connecting via ' + MODE_LABEL[mode] + '…');
  }
  async function testConnection() {
    const r = readConnForm();
    if (r.error) { setConnStatus(r.error, 'crit'); return; }
    const mode = r.mode, cfg = r.cfg;
    if (mode === 'sim') { setConnStatus('Simulator ready — three helmets ticking every second.', 'ok'); return; }
    setConnStatus('Testing ' + MODE_LABEL[mode] + '…', 'info');
    if (mode === 'http') {
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 6000);
        const opts = { cache: 'no-store', signal: ctrl.signal };
        if (cfg.method === 'POST') {
          opts.method = 'POST';
          opts.headers = { 'Content-Type': 'application/json' };
          opts.body = '{}';
        }
        const res = await fetch(cfg.url, opts);
        clearTimeout(to);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const text = await res.text();
        let isJson = false;
        try { const o = JSON.parse(text); isJson = !!(o && typeof o === 'object'); } catch (e) {}
        setConnStatus(isJson ? 'Reachable — JSON payload received.' : 'Reachable, but the response is not a JSON object.', isJson ? 'ok' : 'warn');
      } catch (err) {
        const m = err && err.name === 'AbortError' ? 'Timed out after 6 seconds'
          : err instanceof TypeError ? 'Could not reach the endpoint — check URL, network or CORS'
          : (err && err.message) || 'Request failed';
        setConnStatus(m + '.', 'crit');
      }
      return;
    }
    if (mode === 'thingspeak') {
      try {
        const ctrl = new AbortController();
        const to = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch(thingSpeakUrl(cfg), { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(to);
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const j = await res.json();
        const mapped = mapThingSpeak(j);
        const keys = Object.keys(mapped).length;
        setConnStatus(keys ? 'Channel reachable — ' + keys + ' fields mapped from the latest entry.' : 'Reachable, but the latest entry has no mapped fields yet.', keys ? 'ok' : 'warn');
      } catch (err) {
        const m = err && err.name === 'AbortError' ? 'Timed out after 6 seconds'
          : err instanceof TypeError ? 'Could not reach ThingSpeak — check the channel ID, key or network'
          : (err && err.message) || 'Request failed';
        setConnStatus(m + '.', 'crit');
      }
      return;
    }
    if (mode === 'ws') {
      await new Promise(resolve => {
        let ws, done = false;
        const finish = (ok, text) => {
          if (done) return;
          done = true;
          setConnStatus(text, ok ? 'ok' : 'crit');
          try { if (ws) ws.close(); } catch (e) {}
          resolve();
        };
        try { ws = new WebSocket(cfg.url); } catch (e) { finish(false, 'Invalid WebSocket URL.'); return; }
        const to = setTimeout(() => finish(false, 'Timed out — no WebSocket handshake within 6 s.'), 6000);
        ws.onopen = () => { clearTimeout(to); finish(true, 'WebSocket handshake succeeded.'); };
        ws.onerror = () => { clearTimeout(to); finish(false, 'Could not open the WebSocket — check URL, port and ws:// vs wss://.'); };
      });
      return;
    }
    if (mode === 'mqtt') {
      await new Promise(resolve => {
        let ws, done = false;
        const finish = (ok, text) => {
          if (done) return;
          done = true;
          setConnStatus(text, ok ? 'ok' : 'crit');
          try { if (ws) ws.close(); } catch (e) {}
          resolve();
        };
        try { ws = new WebSocket(cfg.url, 'mqtt'); } catch (e) { finish(false, 'Invalid MQTT WebSocket URL.'); return; }
        ws.binaryType = 'arraybuffer';
        const to = setTimeout(() => finish(false, 'Timed out — no MQTT CONNACK within 6 s.'), 6000);
        ws.onopen = () => {
          try { ws.send(mqttConnectPacket(cfg, 'shcc-test-' + Math.random().toString(16).slice(2, 8))); } catch (e) {}
        };
        ws.onmessage = (ev) => {
          if (typeof ev.data === 'string') return;
          const parsed = mqttParse(new Uint8Array(ev.data));
          for (const pkt of parsed.packets) {
            if (pkt.type === 2) {
              clearTimeout(to);
              const rc = pkt.body[1];
              finish(rc === 0, rc === 0 ? 'MQTT broker accepted the connection.' : 'MQTT broker refused the connection (return code ' + rc + ').');
            }
          }
        };
        ws.onerror = () => { clearTimeout(to); finish(false, 'Could not open the MQTT WebSocket — check the broker URL and port.'); };
      });
    }
  }

  /* ---------- heartbeat ---------- */
  function heartbeat() {
    if (app.live.mode === 'sim') {
      const every = Math.max(1, app.refreshS) * 1000;
      if (app.simRunning && now() - app.lastSimAt >= every) {
        app.lastSimAt = now();
        simTick();
      }
    } else {
      const h = active();
      const iv = app.live.cfg && app.live.cfg.interval ? app.live.cfg.interval * 1000 : 3000;
      const staleAfter = Math.max(6000, iv * 3);
      if (!h.linkLost && app.live.lastPacket && now() - app.live.lastPacket > staleAfter) {
        h.linkLost = true;
        logEvent(h, 'crit', 'Telemetry stream timed out — holding last known position');
      }
    }
    updateClock();
    render();
  }

  /* ---------- wire up ---------- */
  function wire() {
    $('helmetSelect').addEventListener('change', (e) => {
      app.activeId = e.target.value;
      app.lastCommand = null;
      updateScenarioButtons();
      render();
    });

    $('openConn').addEventListener('click', openConnDialog);
    $('connClose').addEventListener('click', () => $('connDialog').close());
    $('connCancel').addEventListener('click', () => $('connDialog').close());
    $('connDialog').addEventListener('click', (e) => { if (e.target === $('connDialog')) $('connDialog').close(); });
    document.querySelectorAll('input[name="connMode"]').forEach(r => {
      r.addEventListener('change', () => {
        if (r.checked) { showModePanel(r.value); setConnStatus('', ''); }
      });
    });
    $('connForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const r = readConnForm();
      if (r.error) { setConnStatus(r.error, 'crit'); return; }
      applyConnection(r.mode, r.cfg);
      $('connDialog').close();
    });
    $('connTest').addEventListener('click', testConnection);

    $('pauseBtn').addEventListener('click', () => {
      if (app.live.mode !== 'sim') { toast('Simulator is paused while a live source is connected'); return; }
      app.simRunning = !app.simRunning;
      updatePauseBtn();
      logEvent(active(), 'info', app.simRunning ? 'Simulation resumed' : 'Simulation paused');
      render();
    });
    $('resetSimBtn').addEventListener('click', resetSimulation);
    $('clearHistBtn').addEventListener('click', () => {
      const h = active();
      h.history = [];
      h.lastHistAt = 0;
      logEvent(h, 'info', 'Chart history cleared');
      render();
      toast('Chart data cleared');
    });
    $('soundToggle').addEventListener('change', (e) => {
      app.soundOn = e.target.checked;
      if (app.soundOn) ensureAudio();
      if (!app.soundOn && alarmTimer) { clearInterval(alarmTimer); alarmTimer = null; }
      logEvent(active(), 'info', 'Alarm audio ' + (app.soundOn ? 'on' : 'off'));
      render();
    });
    $('testToneBtn').addEventListener('click', () => {
      ensureAudio();
      beep(1046, 0.12, 0.05);
      setTimeout(() => beep(784, 0.14, 0.05), 160);
    });

    $('autoAlarmToggle').addEventListener('change', (e) => {
      app.autoAlarm = e.target.checked;
      const h = active();
      logEvent(h, 'info', 'Auto-alarm relay to helmet ' + (app.autoAlarm ? 'on' : 'off'));
      if (app.autoAlarm) {
        const ev = evaluate(h);
        if (ev.alarms.length && !h.acked) relayAlarm(h, ev.alarms, ev);
      }
      render();
      toast('Auto-alarm to helmet ' + (app.autoAlarm ? 'on' : 'off'));
    });
    $('ackBtn').addEventListener('click', acknowledgeAlarm);
    $('sosResetBtn').addEventListener('click', resetSos);
    document.querySelectorAll('input[name="scopeLcd"], input[name="scopeCmd"]').forEach(r => {
      r.addEventListener('change', () => {
        if (!r.checked) return;
        app.scope = r.value === 'all' ? 'all' : 'single';
        const h = active();
        logEvent(h, 'info', app.scope === 'all'
          ? 'Target set to ALL ' + helmets.length + ' helmets — messages and commands now go to every helmet'
          : 'Target set to ' + h.id + ' only');
        render();
        toast(app.scope === 'all' ? 'Target: all ' + helmets.length + ' helmets' : 'Target: ' + h.id + ' only');
      });
    });
    $('refreshBtn').addEventListener('click', () => applyRefreshInterval($('refreshS').value));
    $('refreshS').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); applyRefreshInterval($('refreshS').value); }
    });
    $('lcdSendBtn').addEventListener('click', sendLcdMessage);
    document.querySelectorAll('.btn.quick').forEach(b => {
      b.addEventListener('click', () => {
        $('lcdMsg1').value = b.dataset.l1 || '';
        $('lcdMsg2').value = b.dataset.l2 || '';
        sendLcdMessage();
      });
    });
    for (const id of ['lcdMsg1', 'lcdMsg2']) {
      $(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); sendLcdMessage(); }
      });
    }

    const bindFilter = (id, key) => {
      $(id).addEventListener(key === 'q' ? 'input' : 'change', (e) => {
        app.logFilter[key] = e.target.value;
        renderEvents();
      });
    };
    bindFilter('logSev', 'sev');
    bindFilter('logHelmet', 'helmet');
    bindFilter('logAck', 'ack');
    bindFilter('logSearch', 'q');
    $('eventLog').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-ack-id]');
      if (b) ackEvent(Number(b.dataset.ackId));
    });

    $('thresholdsForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = {
        gasWarn: Number($('thGasWarn').value),
        gasDanger: Number($('thGasDanger').value),
        tempWarn: Number($('thTempWarn').value),
        distMax: Number($('thDistMax').value),
        battLow: Number($('thBattLow').value),
        o2Warn: Number($('thO2Warn').value)
      };
      const err = validateThresholds(v);
      const errEl = $('thError');
      if (err) { errEl.textContent = err; errEl.hidden = false; return; }
      errEl.hidden = true;
      thresholds = v;
      try { localStorage.setItem(STORE_KEY, JSON.stringify(thresholds)); } catch (e2) {}
      updateThresholdUI();
      logEvent(active(), 'info', 'Alert thresholds saved');
      toast('Thresholds saved');
      render();
    });
    $('thDefaults').addEventListener('click', () => {
      thresholds = Object.assign({}, DEFAULT_THRESHOLDS);
      try { localStorage.setItem(STORE_KEY, JSON.stringify(thresholds)); } catch (e2) {}
      $('thError').hidden = true;
      updateThresholdUI();
      logEvent(active(), 'info', 'Thresholds restored to defaults');
      toast('Defaults restored');
      render();
    });

    $('exportBtn').addEventListener('click', exportCsv);

    $('copyBtn').addEventListener('click', () => {
      const h = active();
      const pos = currentPos(h);
      const text = pos.lat.toFixed(5) + ', ' + pos.lng.toFixed(5);
      Promise.resolve(copyText(text)).then(ok => {
        toast(ok ? 'Coordinates copied: ' + text : 'Copy blocked — select the coordinates to copy');
      });
    });

    $('dispatchBtn').addEventListener('click', () => {
      const h = active();
      const pos = currentPos(h);
      if (app.dispatches[h.id]) {
        delete app.dispatches[h.id];
        logEvent(h, 'info', 'Rescue dispatch cancelled');
        toast('Dispatch cancelled');
      } else {
        const grid = gridRef(pos.x, pos.y);
        app.dispatches[h.id] = { at: now(), lat: pos.lat, lng: pos.lng, grid: grid };
        logEvent(h, 'crit', 'Rescue dispatched to ' + h.id + ' — grid ' + grid);
        copyText(pos.lat.toFixed(5) + ', ' + pos.lng.toFixed(5));
        toast('Rescue dispatched · grid ' + grid);
      }
      render();
    });

    window.addEventListener('resize', () => { render(); });
  }

  /* ---------- init ---------- */
  function init() {
    buildMapLabels();
    buildScenarioButtons();
    const sel = $('helmetSelect');
    for (const h of helmets) {
      const o = document.createElement('option');
      o.value = h.id;
      o.textContent = h.id;
      sel.appendChild(o);
    }
    sel.value = app.activeId;
    const logHelmetSel = $('logHelmet');
    for (const h of helmets) {
      const o = document.createElement('option');
      o.value = h.id;
      o.textContent = h.id;
      logHelmetSel.appendChild(o);
    }
    wire();
    updateThresholdUI();
    updatePauseBtn();
    updateScenarioButtons();
    updateClock();
    $('refreshS').value = app.refreshS;
    $('autoAlarmToggle').checked = app.autoAlarm;
    app.live.lastPacket = now();
    app.lastSimAt = now();
    logEvent(null, 'info', 'Control center started in simulated telemetry mode');
    render();
    setInterval(heartbeat, 1000);
  }
  init();
})();
