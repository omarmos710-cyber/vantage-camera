import { initAI, perceive, classifyRegion, poseOf, personMask, aiReady } from './ai.js';
import { analyze, compose, sceneAdvice, liveMetrics, labelSubjects } from './engine.js';
import { Tracker } from './tracker.js';
import { POSES, POSE_CATS, fitPose, poseThumb, matchPose } from './poses.js';
import { Editor, LOOKS, SLIDERS, FRAMES, composeFrame } from './editor.js';
import * as store from './store.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dpr = Math.min(2, window.devicePixelRatio || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- state ----------------
const ASPECTS = [['3:4', 3 / 4], ['4:5', 4 / 5], ['1:1', 1], ['2:3', 2 / 3], ['9:16', 9 / 16]];
const GRIDS = ['Off', 'Rule of thirds', 'Golden ratio', 'Diagonals', 'Golden spiral', 'Center square'];
const SET_KEY = 'vantage.settings.v1';
const set = Object.assign({ level: true, hist: false, zebra: false, peak: false, coach: true, autoshoot: false, fullres: false, sound: true, grid: 1, aspect: 0, timer: 0 }, (() => { try { return JSON.parse(localStorage.getItem(SET_KEY)) || {}; } catch (e) { return {}; } })());
const saveSet = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(set)); } catch (e) {} };
const st = {
  screen: 'start', cam: 'photo', mode: 'live', // live | scanning | pick | guide
  ar: ASPECTS[set.aspect][1], dz: 1, ev: 0, roll: null, pitch: null, steady: 1, gsign: null,
  mirror: false, box: { w: 1, h: 1 }, scan: null, target: null, tr: null, readySince: 0, pose: null, match: null, lm: null, fx: null,
};
const tracker = new Tracker();

// ---------------- ui helpers ----------------
function show(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; st.screen = id; }
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
function loader(msg) { $('#loader').hidden = !msg; $('#loader span').textContent = msg || ''; }
function tip(text, warn = false) { const t = $('#tip'); if (t.textContent !== text) t.textContent = text; t.classList.toggle('warn', warn); }
function pill(html, ready = false) { const p = $('#pill'); if (!html) { p.hidden = true; return; } p.hidden = false; if (p.innerHTML !== html) p.innerHTML = html; p.classList.toggle('ready', ready); }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function haptic() { if (set.sound) try { navigator.vibrate?.(12); } catch (e) {} }

// ---------------- camera ----------------
const video = $('#video'), vf = $('#vf'), ov = $('#ov'), octx = ov.getContext('2d');
let stream = null, track = null, caps = {}, lenses = { list: [], virtual: null }, hw = { mode: 'digital', zoom: 1, disp: 1 };
let facing = 'environment';

function stopStream() { if (stream) for (const t of stream.getTracks()) t.stop(); stream = null; }
async function getStream(v) {
  try { return await navigator.mediaDevices.getUserMedia({ video: v, audio: false }); }
  catch (e) {
    const { width, height, frameRate, ...rest } = v;
    return await navigator.mediaDevices.getUserMedia({ video: Object.keys(rest).length ? rest : true, audio: false });
  }
}
async function openCamera(deviceId) {
  stopStream();
  const base = { width: { ideal: 4032 }, height: { ideal: 3024 }, frameRate: { ideal: 30 } };
  stream = await getStream(deviceId ? { ...base, deviceId: { exact: deviceId } } : { ...base, facingMode: { ideal: facing } });
  video.srcObject = stream;
  await video.play().catch(() => {});
  for (let i = 0; i < 100 && !video.videoWidth; i++) await sleep(30);
  track = stream.getVideoTracks()[0];
  caps = (track.getCapabilities && track.getCapabilities()) || {};
  st.mirror = facing === 'user';
  $('#btnTorch').hidden = !caps.torch;
  layout();
}
async function discoverLenses() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const back = devs.filter((d) => !/front|user|facetime/i.test(d.label));
    lenses.list = back.map((d) => ({ id: d.deviceId, label: d.label, kind: /ultra/i.test(d.label) ? 'ultra' : /tele/i.test(d.label) ? 'tele' : /dual|triple/i.test(d.label) ? 'virtual' : 'wide' }));
    lenses.virtual = lenses.list.find((l) => /triple/i.test(l.label)) || lenses.list.find((l) => /dual wide/i.test(l.label)) || null;
  } catch (e) {}
}
async function setupLenses() {
  hw = { mode: 'digital', zoom: 1, disp: 1 };
  if (facing === 'environment' && lenses.virtual) {
    try {
      await openCamera(lenses.virtual.id);
      if (caps.zoom && caps.zoom.min <= 1.01 && caps.zoom.max >= 2) {
        // Multi-lens virtual camera: zoom 1 = ultra-wide (0.5×), 2 = main (1×)
        hw = { mode: 'virtual', zoom: 2, disp: 1, max: caps.zoom.max };
        await track.applyConstraints({ advanced: [{ zoom: 2 }] }).catch(() => {});
      }
    } catch (e) { console.warn('virtual lens failed', e); await openCamera(); }
  }
  buildZoomBar();
}
function zoomOptions() {
  if (facing === 'user') return [{ d: 1 }, { d: 2, dig: true }];
  if (hw.mode === 'virtual') {
    const o = [{ d: 0.5 }, { d: 1 }, { d: 2 }];
    if (hw.max >= 6) o.push({ d: 3 }); if (hw.max >= 10) o.push({ d: 5 });
    return o;
  }
  const o = [];
  if (lenses.list.some((l) => l.kind === 'ultra')) o.push({ d: 0.5, lens: 'ultra' });
  o.push({ d: 1, lens: 'wide' });
  if (lenses.list.some((l) => l.kind === 'tele')) o.push({ d: 3, lens: 'tele' }); else o.push({ d: 2, dig: true });
  o.push({ d: 4, dig: true });
  return o;
}
function totalZoom() { return hw.disp * st.dz; }
function buildZoomBar() {
  const bar = $('#zoomBar'); bar.innerHTML = '';
  for (const o of zoomOptions()) {
    const b = document.createElement('button');
    b.dataset.d = o.d; b.textContent = (o.d < 1 ? '.5' : o.d) + '×';
    b.onclick = () => setZoom(o);
    bar.appendChild(b);
  }
  markZoom();
}
function markZoom() {
  const z = totalZoom();
  let best = null;
  for (const b of $('#zoomBar').children) { const d = +b.dataset.d; if (z >= d - 0.01 && (!best || d > +best.dataset.d)) best = b; }
  for (const b of $('#zoomBar').children) { b.classList.toggle('on', b === best); b.textContent = (b === best ? (Math.round(z * 10) / 10).toString().replace(/^0\./, '.') : (+b.dataset.d < 1 ? '.5' : b.dataset.d)) + '×'; }
}
let curLens = 'wide';
async function setZoom(o) {
  if (st.mode === 'guide') return;
  if (hw.mode === 'virtual' && !o.dig) {
    hw.zoom = o.d * 2; hw.disp = o.d; st.dz = 1;
    await track.applyConstraints({ advanced: [{ zoom: hw.zoom }] }).catch(() => toast('This lens is not available'));
  } else if (o.lens && o.lens !== curLens) {
    const l = lenses.list.find((x) => x.kind === o.lens);
    if (l) { await openCamera(l.id).catch(() => toast('Could not switch lens')); curLens = o.lens; hw.disp = o.d; st.dz = 1; }
  } else if (o.lens) { st.dz = 1; }
  else { st.dz = o.d / hw.disp; }
  positionVideo(); markZoom();
}

// ---------------- geometry ----------------
function fa() { return (video.videoWidth || 3) / (video.videoHeight || 4); }
function baseView() { const a = fa(), ar = st.ar; let w = 1, h = 1; if (ar < a) w = ar / a; else h = a / ar; return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }; }
function viewRect() { const b = baseView(), w = b.w / st.dz, h = b.h / st.dz; return { x: clamp(0.5 - w / 2, 0, 1 - w), y: clamp(0.5 - h / 2, 0, 1 - h), w, h }; }
function layout() {
  const wr = $('#vfWrap').getBoundingClientRect();
  let bw = wr.width, bh = bw / st.ar;
  if (bh > wr.height) { bh = wr.height; bw = bh * st.ar; }
  vf.style.width = bw + 'px'; vf.style.height = bh + 'px';
  st.box = { w: bw, h: bh };
  ov.width = Math.round(bw * dpr); ov.height = Math.round(bh * dpr);
  $('#btnAspect span').textContent = ASPECTS[set.aspect][0];
  $('#btnAspect rect').setAttribute('height', 16); $('#btnAspect rect').setAttribute('width', Math.round(16 * st.ar)); $('#btnAspect rect').setAttribute('x', 12 - Math.round(8 * st.ar));
  drawGrid(); positionVideo();
}
function positionVideo() {
  if (!video.videoWidth) return;
  const vr = viewRect(), W = st.box.w / vr.w, H = st.box.h / vr.h, x = st.mirror ? 1 - vr.x - vr.w : vr.x;
  video.style.width = W + 'px'; video.style.height = H + 'px';
  video.style.left = -x * W + 'px'; video.style.top = -vr.y * H + 'px';
  video.classList.toggle('mirror', st.mirror);
  video.style.filter = st.ev && !caps.exposureCompensation ? `brightness(${2 ** st.ev})` : '';
}
function f2b(x, y) { const vr = viewRect(); let u = (x - vr.x) / vr.w; if (st.mirror) u = 1 - u; return [u * st.box.w, ((y - vr.y) / vr.h) * st.box.h]; }
function b2f(px, py) { const vr = viewRect(); let u = px / st.box.w; if (st.mirror) u = 1 - u; return [vr.x + u * vr.w, vr.y + (py / st.box.h) * vr.h]; }

function drawGrid() {
  const g = $('#grid'); const W = 100, H = 100; g.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const L = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  let s = '';
  switch (GRIDS[set.grid]) {
    case 'Rule of thirds': s = L(33.33, 0, 33.33, H) + L(66.67, 0, 66.67, H) + L(0, 33.33, W, 33.33) + L(0, 66.67, W, 66.67); break;
    case 'Golden ratio': s = L(38.2, 0, 38.2, H) + L(61.8, 0, 61.8, H) + L(0, 38.2, W, 38.2) + L(0, 61.8, W, 61.8); break;
    case 'Diagonals': s = L(0, 0, W, H) + L(W, 0, 0, H) + L(0, 0, 50, 50 * st.ar) + L(W, H, 50, 100 - 50 * st.ar); break;
    case 'Golden spiral': {
      // approximate Fibonacci spiral as quarter arcs inside successive golden rectangles
      let x = 0, y = 0, w = W, h = H, d = '', dir = 0;
      for (let i = 0; i < 8; i++) {
        if (dir === 0) { const s2 = Math.min(w, h * 0.618 / 0.618 * 0.618 + h * 0); const sq = Math.min(w, h * 0.618); d += `M${x} ${y + sq}A${sq} ${sq} 0 0 1 ${x + sq} ${y}`; s += L(x + sq, y, x + sq, y + h); x += sq; w -= sq; }
        else if (dir === 1) { const sq = Math.min(h, w * 0.618 / 0.618); d += `M${x} ${y}A${sq} ${sq} 0 0 1 ${x + w} ${y + sq}`; s += L(x, y + sq, x + w, y + sq); y += sq; h -= sq; }
        else if (dir === 2) { const sq = Math.min(w, h); d += `M${x + w} ${y}A${sq} ${sq} 0 0 1 ${x + w - sq} ${y + h}`; s += L(x + w - sq, y, x + w - sq, y + h); w -= sq; }
        else { const sq = Math.min(h, w); d += `M${x + w} ${y + h}A${sq} ${sq} 0 0 1 ${x} ${y + h - sq}`; s += L(x, y + h - sq, x + w, y + h - sq); h -= sq; }
        dir = (dir + 1) % 4; if (w < 1 || h < 1) break;
      }
      s += `<path d="${d}"/>`; break;
    }
    case 'Center square': { const sq = Math.min(W, H) * 0.34; s = `<path d="M${50 - sq / 2} ${50 - sq / 2}h${sq}v${sq}h${-sq}z"/>` + L(48, 50, 52, 50) + L(50, 48, 50, 52); break; }
  }
  g.innerHTML = s;
}

// ---------------- sensors ----------------
function onMotion(e) {
  const a = e.accelerationIncludingGravity; if (!a || a.x == null) return;
  let { x, y, z } = a;
  if (st.gsign == null) { if (Math.abs(y) > 6) st.gsign = y > 0 ? 1 : -1; else return; }
  x *= st.gsign; y *= st.gsign; z *= st.gsign;
  const roll = (Math.atan2(x, y) * 180) / Math.PI, pitch = (Math.asin(clamp(z / 9.81, -1, 1)) * 180) / Math.PI;
  st.roll = st.roll == null ? roll : st.roll * 0.8 + roll * 0.2;
  st.pitch = st.pitch == null ? pitch : st.pitch * 0.8 + pitch * 0.2;
  const r = e.rotationRate; if (r && r.alpha != null) st.steady = st.steady * 0.85 + 0.15 * Math.hypot(r.alpha, r.beta, r.gamma);
}
const rollRel = () => (st.roll == null ? null : st.roll - Math.round(st.roll / 90) * 90);
async function askMotion() {
  try { if (typeof DeviceMotionEvent !== 'undefined' && DeviceMotionEvent.requestPermission) await DeviceMotionEvent.requestPermission(); } catch (e) {}
  window.addEventListener('devicemotion', onMotion);
}

// ---------------- frame grabbing ----------------
function grab(long, region = { x: 0, y: 0, w: 1, h: 1 }, canvas = document.createElement('canvas')) {
  const vw = video.videoWidth, vh = video.videoHeight, sw = region.w * vw, sh = region.h * vh;
  const s = long / Math.max(sw, sh);
  canvas.width = Math.max(1, Math.round(sw * s)); canvas.height = Math.max(1, Math.round(sh * s));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, region.x * vw, region.y * vh, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}
const gc1 = document.createElement('canvas'), gc2 = document.createElement('canvas'), gc3 = document.createElement('canvas');
const imgData = (c) => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
function captureRegion(r) {
  const vw = video.videoWidth, vh = video.videoHeight, sw = r.w * vw, sh = r.h * vh, k = Math.min(1, 4096 / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.round(sw * k); c.height = Math.round(sh * k);
  const x = c.getContext('2d');
  if (st.mirror) { x.translate(c.width, 0); x.scale(-1, 1); }
  x.drawImage(video, r.x * vw, r.y * vh, sw, sh, 0, 0, c.width, c.height);
  return c;
}

// ---------------- AI warm-up ----------------
let aiP = null;
function warmAI(visible) {
  if (!aiP) aiP = initAI((m) => visible && m && loader(m)).catch((e) => { aiP = null; throw e; });
  return aiP;
}

// ---------------- scanning ----------------
async function scan({ silent = false } = {}) {
  if (st.busy) return; st.busy = true;
  try {
    if (!silent) {
      exitGuide(); st.mode = 'scanning'; st.dz = 1; positionVideo(); markZoom();
      $('#scanFx').hidden = false; $('#btnScan').classList.add('busy'); pill('Finding your shot…'); $('#shotSheet').hidden = true;
    }
    if (!aiReady()) { if (!silent) loader('Loading on-device AI (first time only)…'); await warmAI(!silent); loader(''); }
    const big = grab(640), small = grab(320), trackImg = imgData(grab(200, undefined, gc3));
    const ai = await perceive(big);
    const A = analyze(imgData(small), ai);
    labelSubjects(A, (b) => classifyRegion(big, b));
    const shots = compose(A, { ar: st.ar, max: 6 });
    const advice = sceneAdvice(A, { pitch: st.pitch, roll: rollRel() });
    st.scan = { A, shots, big, trackImg, advice, t: performance.now() };
    if (silent) return;
    $('#scanFx').hidden = true;
    if (!shots.length) { st.mode = 'live'; pill(''); toast('No clear subject — step back or point at something interesting.'); return; }
    st.mode = 'pick'; pill(`${esc(cap(A.sceneType))} · ${shots.length} shots found`);
    renderShotSheet();
    $('#btnScan').hidden = true; $('#btnCancel').hidden = false;
  } catch (e) {
    console.error(e); toast('Scan failed: ' + (e.message || e)); st.mode = 'live'; pill(''); $('#scanFx').hidden = true; loader('');
  } finally { st.busy = false; $('#btnScan').classList.remove('busy'); }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const SCENE_NAMES = { interior: 'Interior', architecture: 'Architecture', food: 'Food', portrait: 'People', landscape: 'Landscape', street: 'Street', animal: 'Animal', night: 'Night', still: 'Still life' };
function renderShotSheet() {
  const { shots, big, advice, A } = st.scan;
  $('#sceneTag').textContent = `${SCENE_NAMES[A.sceneType] || 'Scene'} · ${A.indoor ? 'indoor' : 'outdoor'}`;
  const list = $('#shotList'); list.innerHTML = '';
  shots.forEach((s, i) => {
    const b = document.createElement('button'); b.className = 'shot';
    const c = document.createElement('canvas'); const cw = 360, ch = Math.round(cw / st.ar);
    c.width = cw; c.height = ch; c.style.aspectRatio = `${st.ar}`;
    let cx = c.getContext('2d'); if (st.mirror) { cx.translate(cw, 0); cx.scale(-1, 1); }
    cx.drawImage(big, s.crop.x * big.width, s.crop.y * big.height, s.crop.w * big.width, s.crop.h * big.height, 0, 0, cw, ch);
    const pct = Math.round(clamp(s.final, 0, 1) * 100);
    b.appendChild(c);
    const d = document.createElement('div');
    d.innerHTML = `<b>${i + 1}. ${esc(s.title)}</b><small>${esc(s.tip)}</small><div class="meter"><i style="width:${pct}%"></i></div>`;
    b.appendChild(d);
    b.onclick = () => startGuide(i);
    list.appendChild(b);
  });
  $('#adviceList').innerHTML = advice.map((a) => `<p>${esc(a.text)}</p>`).join('');
  $('#shotSheet').hidden = false;
}

// ---------------- guidance ----------------
function startGuide(i) {
  const s = st.scan.shots[i];
  st.target = s; st.mode = 'guide';
  tracker.init(st.scan.trackImg, s.crop);
  st.tr = { region: { ...s.crop }, conf: 1, lost: false };
  $('#shotSheet').hidden = true; $('#btnScan').hidden = true; $('#btnCancel').hidden = false;
  tip(s.tip);
}
function exitGuide() {
  st.mode = 'live'; st.target = null; st.tr = null; st.readySince = 0;
  $('#btnShutter').classList.remove('ready'); $('#btnScan').hidden = false; $('#btnCancel').hidden = true; $('#shotSheet').hidden = true;
  st.dz = 1; positionVideo(); markZoom(); pill('');
}
function trackStep() {
  const res = tracker.update(imgData(grab(200, undefined, gc3)), 1);
  st.tr = res;
  const r = res.region, b = baseView();
  // auto-zoom: fill the view with the shot while keeping it visible
  const rcx = r.x + r.w / 2, rcy = r.y + r.h / 2;
  const desired = b.w / r.w;
  const maxX = b.w / (2 * Math.abs(rcx - 0.5) + r.w), maxY = b.h / (2 * Math.abs(rcy - 0.5) + r.h);
  const zt = clamp(Math.min(desired, maxX, maxY) * 0.985, 1, 10);
  st.dzT = res.lost ? 1 : zt;
  // status
  const vr = viewRect();
  let ndx = (rcx - (vr.x + vr.w / 2)) / vr.w, ndy = (rcy - (vr.y + vr.h / 2)) / vr.h;
  if (st.mirror) ndx = -ndx;
  const rr = rollRel();
  let status, ready = false;
  if (res.lost) status = 'Lost it — point back at the scene';
  else if (r.w > b.w * 1.03) status = 'Step back a little';
  else if (Math.abs(ndx) > 0.05 || Math.abs(ndy) > 0.05) {
    const h = Math.abs(ndx) > 0.05 ? (ndx > 0 ? 'right' : 'left') : '', v = Math.abs(ndy) > 0.05 ? (ndy > 0 ? 'down' : 'up') : '';
    status = 'Aim ' + [v, h].filter(Boolean).join(' & ');
  } else if (Math.abs(st.dz - desired) / desired > 0.07 && desired <= 10) status = 'Hold — framing…';
  else if (rr != null && Math.abs(rr) > 2 && set.level) status = `Level it (${rr > 0 ? '↺' : '↻'} ${Math.abs(rr).toFixed(0)}°)`;
  else if (st.steady > 25) status = 'Hold steady';
  else { status = 'Ready'; ready = true; }
  pill(`${esc(st.target.title)}<b>${esc(status)}</b>`, ready);
  $('#btnShutter').classList.toggle('ready', ready);
  if (ready) { if (!st.readySince) { st.readySince = performance.now(); haptic(); } if (set.autoshoot && performance.now() - st.readySince > 700) { st.readySince = Infinity; capture(); } }
  else st.readySince = 0;
}
function autoZoomStep() {
  if (st.dzT == null) return;
  const nz = st.dz + (st.dzT - st.dz) * 0.18;
  if (Math.abs(nz - st.dz) > 0.002) { st.dz = nz; positionVideo(); markZoom(); }
}

// ---------------- poses ----------------
let poseCat = 'Standing';
function openPoseSheet() {
  const cats = $('#poseCats');
  cats.innerHTML = POSE_CATS.map((c) => `<button data-c="${c}" class="${c === poseCat ? 'on' : ''}">${c}</button>`).join('');
  cats.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; poseCat = b.dataset.c; openPoseSheet(); };
  $('#poseCount').textContent = `${POSES.length} poses`;
  const grid = $('#poseGrid');
  grid.innerHTML = POSES.filter((p) => p.cat === poseCat).map((p) => `<button data-id="${p.id}" class="${st.pose && st.pose.id === p.id ? 'on' : ''}">${poseThumb(p)}<small>${esc(p.name)}</small></button>`).join('');
  grid.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; st.pose = POSES[+b.dataset.id]; $('#poseSheet').hidden = true; tip(st.pose.tip); pill(esc(st.pose.name)); ensurePoseAI(); };
  $('#poseSheet').hidden = false;
}
async function ensurePoseAI() { try { await warmAI(false); } catch (e) {} }
let poseBusy = false;
async function poseStep() {
  if (poseBusy || !st.pose) return; poseBusy = true;
  try {
    const c = grab(256, viewRect(), gc2);
    const lms = await poseOf(c);
    st.lm = lms[0] || null;
    const m = st.lm ? matchPose(st.pose, st.lm, c.width / c.height, st.mirror) : null;
    st.match = m;
    if (m) {
      const pct = Math.round(m.score * 100);
      pill(`${esc(st.pose.name)}<b>${pct}%</b>`, pct >= 90);
      tip(pct >= 90 ? 'Hold it — that\'s the pose!' : m.hint);
      if (pct >= 90 && set.autoshoot) { if (!st.readySince) st.readySince = performance.now(); else if (performance.now() - st.readySince > 800) { st.readySince = Infinity; capture(); } }
      else if (pct < 90) st.readySince = 0;
    } else { pill(esc(st.pose.name)); tip(st.pose.tip + ' (step into the frame)'); }
  } catch (e) { console.warn(e); }
  poseBusy = false;
}

// ---------------- live metrics / overlays ----------------
const fxc = document.createElement('canvas'), hist = $('#hist');
function liveStep() {
  const need = set.hist || set.zebra || set.peak || (set.coach && st.mode === 'live');
  if (!need) { st.fx = null; return; }
  const c = grab(set.peak ? 220 : 120, viewRect(), gc1);
  const d = imgData(c);
  const m = liveMetrics(d);
  st.metrics = m;
  if (set.hist) {
    const x = hist.getContext('2d'); x.clearRect(0, 0, 96, 40);
    let mx = 1; for (const v of m.hist) mx = Math.max(mx, v);
    x.fillStyle = 'rgba(255,255,255,.75)';
    for (let i = 0; i < 64; i++) { const h = (m.hist[i] / mx) * 36; x.fillRect(i * 1.5, 40 - h, 1.5, h); }
  }
  if (set.zebra || set.peak) {
    fxc.width = c.width; fxc.height = c.height;
    const out = new ImageData(c.width, c.height), w = c.width, h = c.height, p = d.data, o = out.data;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x, q = i * 4, Y = 0.299 * p[q] + 0.587 * p[q + 1] + 0.114 * p[q + 2];
      if (set.zebra && Y >= 247 && ((x + y) & 4)) { o[q] = 255; o[q + 1] = 40; o[q + 2] = 160; o[q + 3] = 200; continue; }
      if (set.peak) {
        const g = (k) => 0.299 * p[k * 4] + 0.587 * p[k * 4 + 1] + 0.114 * p[k * 4 + 2];
        const gx = g(i + 1) - g(i - 1), gy = g(i + w) - g(i - w);
        if (gx * gx + gy * gy > 3600) { o[q] = 90; o[q + 1] = 255; o[q + 2] = 140; o[q + 3] = 230; }
      }
    }
    fxc.getContext('2d').putImageData(out, 0, 0);
    st.fx = fxc;
  } else st.fx = null;
  if (set.coach && st.mode === 'live' && st.cam !== 'pose') coachTip(m);
}
function coachTip(m) {
  const rr = rollRel();
  const scene = st.scan && performance.now() - st.scan.t < 20000 ? st.scan.A.sceneType : null;
  if (rr != null && set.level && Math.abs(rr) > 3) return tip(`Tilted ${Math.abs(rr).toFixed(0)}° — level the phone`, true);
  if (st.pitch != null && (scene === 'interior' || scene === 'architecture') && Math.abs(st.pitch) > 7) return tip(`Phone tipped ${st.pitch > 0 ? 'up' : 'down'} ${Math.abs(st.pitch).toFixed(0)}° — hold it vertical so walls stay straight`, true);
  if (m.clipHi > 0.08) return tip('Highlights are blowing out — swipe down to lower exposure', true);
  if (m.mean < 32) return tip('Low light — hold steady or use the timer', true);
  if (st.cam === 'coach' && st.scan && st.scan.shots[0]) return tip(`Best here: ${st.scan.shots[0].title} — tap ✦ to be guided`);
  tip(st.scan && st.scan.advice[0] && performance.now() - st.scan.t < 20000 ? st.scan.advice[st.scan.advice.length - 1].text : 'Tap ✦ and I\'ll find the best shot in this scene');
}
// coach mode: quiet background scans when the phone is steady
let lastCoach = 0;
async function coachStep(t) {
  if (st.cam !== 'coach' || st.mode !== 'live' || st.busy || t - lastCoach < 3500 || st.steady > 30) return;
  lastCoach = t;
  await scan({ silent: true });
}

// ---------------- drawing ----------------
function corners(x, y, w, h, col, lw = 3) {
  const k = Math.min(w, h) * 0.18;
  octx.strokeStyle = col; octx.lineWidth = lw; octx.lineCap = 'round';
  octx.beginPath();
  octx.moveTo(x, y + k); octx.lineTo(x, y); octx.lineTo(x + k, y);
  octx.moveTo(x + w - k, y); octx.lineTo(x + w, y); octx.lineTo(x + w, y + k);
  octx.moveTo(x + w, y + h - k); octx.lineTo(x + w, y + h); octx.lineTo(x + w - k, y + h);
  octx.moveTo(x + k, y + h); octx.lineTo(x, y + h); octx.lineTo(x, y + h - k);
  octx.stroke();
}
function rectB(r) { const [x1, y1] = f2b(r.x, r.y), [x2, y2] = f2b(r.x + r.w, r.y + r.h); return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }; }
function drawFig(k, col, fill) {
  const s = k.sc * 0.78, seg = (a, b, w) => { octx.lineWidth = w * s; octx.beginPath(); octx.moveTo(...k[a]); octx.lineTo(...k[b]); octx.stroke(); };
  octx.strokeStyle = col; octx.fillStyle = fill; octx.lineCap = 'round'; octx.lineJoin = 'round';
  seg('lHip', 'lKn', 0.82); seg('lKn', 'lAn', 0.62); seg('rHip', 'rKn', 0.82); seg('rKn', 'rAn', 0.62);
  octx.lineWidth = 0.55 * s; octx.beginPath(); octx.moveTo(...k.lSh); octx.lineTo(...k.rSh); octx.lineTo(...k.rHip); octx.lineTo(...k.lHip); octx.closePath(); octx.stroke(); octx.fill();
  seg('neck', 'head', 0.42); seg('lSh', 'lEl', 0.6); seg('lEl', 'lWr', 0.5); seg('rSh', 'rEl', 0.6); seg('rEl', 'rWr', 0.5);
  octx.beginPath(); octx.arc(k.head[0], k.head[1], 0.55 * k.sc, 0, 7); octx.fill(); octx.lineWidth = 0.1 * s; octx.stroke();
}
function draw() {
  const W = st.box.w, H = st.box.h;
  octx.setTransform(dpr, 0, 0, dpr, 0, 0); octx.clearRect(0, 0, W, H);
  if (st.fx) { octx.save(); octx.imageSmoothingEnabled = true; if (st.mirror) { octx.translate(W, 0); octx.scale(-1, 1); } octx.drawImage(st.fx, 0, 0, W, H); octx.restore(); }
  if (st.mode === 'pick' && st.scan) {
    st.scan.shots.forEach((s, i) => {
      const r = rectB(s.crop);
      octx.setLineDash(i ? [6, 6] : []); octx.strokeStyle = i ? 'rgba(255,255,255,.6)' : '#f0c75e'; octx.lineWidth = i ? 1.5 : 2.5; octx.strokeRect(r.x, r.y, r.w, r.h); octx.setLineDash([]);
      octx.fillStyle = i ? 'rgba(20,18,16,.8)' : '#f0c75e'; octx.beginPath(); octx.arc(r.x + 14, r.y + 14, 11, 0, 7); octx.fill();
      octx.fillStyle = i ? '#fff' : '#1b1608'; octx.font = '700 12px system-ui'; octx.textAlign = 'center'; octx.textBaseline = 'middle'; octx.fillText(i + 1, r.x + 14, r.y + 14.5);
    });
  }
  if (st.cam === 'coach' && st.mode === 'live' && st.scan && st.scan.shots[0] && performance.now() - st.scan.t < 6000) {
    const r = rectB(st.scan.shots[0].crop); corners(r.x, r.y, r.w, r.h, 'rgba(240,199,94,.85)', 2);
  }
  if (st.mode === 'guide' && st.tr) {
    const r = rectB(st.tr.region), ready = $('#btnShutter').classList.contains('ready');
    corners(r.x, r.y, r.w, r.h, ready ? '#7ce0a3' : '#f0c75e', 3);
    // crosshair at view centre
    octx.strokeStyle = 'rgba(255,255,255,.7)'; octx.lineWidth = 1.5; octx.beginPath(); octx.moveTo(W / 2 - 9, H / 2); octx.lineTo(W / 2 + 9, H / 2); octx.moveTo(W / 2, H / 2 - 9); octx.lineTo(W / 2, H / 2 + 9); octx.stroke();
    // arrow from centre toward target centre
    const tx = r.x + r.w / 2, ty = r.y + r.h / 2, dx = tx - W / 2, dy = ty - H / 2, d = Math.hypot(dx, dy);
    if (d > 30) {
      const L = Math.min(d - 12, 70), ux = dx / d, uy = dy / d, ex = W / 2 + ux * L, ey = H / 2 + uy * L;
      octx.strokeStyle = '#f0c75e'; octx.lineWidth = 3; octx.beginPath(); octx.moveTo(W / 2 + ux * 16, H / 2 + uy * 16); octx.lineTo(ex, ey); octx.stroke();
      octx.beginPath(); octx.moveTo(ex, ey); octx.lineTo(ex - ux * 10 - uy * 7, ey - uy * 10 + ux * 7); octx.lineTo(ex - ux * 10 + uy * 7, ey - uy * 10 - ux * 7); octx.closePath(); octx.fillStyle = '#f0c75e'; octx.fill();
    }
  }
  if (st.cam === 'pose' && st.pose) {
    const multi = st.pose.figs.length > 1;
    const box = multi ? { x: W * 0.04, y: H * 0.1, w: W * 0.92, h: H * 0.84 } : { x: W * 0.14, y: H * 0.07, w: W * 0.72, h: H * 0.88 };
    const sc = st.match ? st.match.score : 0;
    const col = sc >= 0.9 ? 'rgba(124,224,163,.7)' : 'rgba(255,255,255,.45)', fill = sc >= 0.9 ? 'rgba(124,224,163,.22)' : 'rgba(255,255,255,.14)';
    for (const k of fitPose(st.pose, box)) drawFig(k, col, fill);
    if (st.lm) {
      octx.strokeStyle = 'rgba(240,199,94,.9)'; octx.lineWidth = 2.5; octx.lineCap = 'round';
      const P = (i) => { let x = st.lm[i].x; if (st.mirror) x = 1 - x; return [x * W, st.lm[i].y * H]; };
      for (const [a, b] of [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]) {
        if ((st.lm[a].visibility ?? 1) < 0.4 || (st.lm[b].visibility ?? 1) < 0.4) continue;
        octx.beginPath(); octx.moveTo(...P(a)); octx.lineTo(...P(b)); octx.stroke();
      }
    }
  }
  if (st.focus && performance.now() - st.focus.t < 900) { const { x, y } = st.focus; corners(x - 34, y - 34, 68, 68, '#f0c75e', 1.5); }
  // level
  const lv = $('#level'), rr = rollRel();
  lv.hidden = !set.level || rr == null || st.cam === 'pose';
  if (!lv.hidden) { lv.style.transform = `translate(-50%,-50%) rotate(${clamp(rr, -45, 45)}deg)`; lv.classList.toggle('ok', Math.abs(rr) < 1); }
  $('#hist').hidden = !set.hist;
  const ev = $('#ev'); ev.hidden = !st.ev; if (st.ev) ev.textContent = (st.ev > 0 ? '+' : '') + st.ev.toFixed(1) + ' EV';
}

// ---------------- main loop ----------------
let tLive = 0, tTrack = 0, tPose = 0;
function loop(t) {
  requestAnimationFrame(loop);
  if (st.screen !== 'cam' || !video.videoWidth) return;
  if (st.mode === 'guide' && t - tTrack > 75) { tTrack = t; trackStep(); }
  if (st.mode === 'guide') autoZoomStep();
  if (st.cam === 'pose' && t - tPose > 200 && aiReady()) { tPose = t; poseStep(); }
  if (t - tLive > 150) { tLive = t; liveStep(); coachStep(t); }
  draw();
}

// ---------------- capture ----------------
async function capture() {
  if (st.capturing) return; st.capturing = true;
  try {
    if (set.timer) {
      const cd = $('#countdown'); cd.hidden = false;
      for (let i = set.timer; i > 0; i--) { cd.textContent = i; await sleep(1000); }
      cd.hidden = true;
    }
    const f = $('#flash'); f.classList.remove('go'); void f.offsetWidth; f.classList.add('go'); haptic();
    const region = st.mode === 'guide' && st.tr && !set.fullres && !st.tr.lost ? st.tr.region : viewRect();
    const c = captureRegion(region);
    const ev = caps.exposureCompensation ? 0 : st.ev;
    exitGuide();
    openEditor(c, { exposure: ev });
  } finally { st.capturing = false; }
}

// ---------------- gestures on viewfinder ----------------
const ptrs = new Map(); let g0 = null;
vf.addEventListener('pointerdown', (e) => { vf.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY }); g0 = { dz: st.dz, ev: st.ev, d: ptrDist(), moved: false }; });
vf.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId); if (!p) return; p.x = e.clientX; p.y = e.clientY;
  if (ptrs.size === 2 && st.mode !== 'guide') { const d = ptrDist(); if (g0.d) { st.dz = clamp(g0.dz * d / g0.d, 1, 10); positionVideo(); markZoom(); g0.moved = true; } }
  else if (ptrs.size === 1) {
    const dy = p.y - p.sy;
    if (Math.abs(dy) > 14 && Math.abs(dy) > Math.abs(p.x - p.sx)) { g0.moved = true; st.ev = clamp(Math.round((g0.ev - dy / 120) * 10) / 10, -2, 2); applyEV(); }
  }
});
vf.addEventListener('pointerup', (e) => {
  const p = ptrs.get(e.pointerId); ptrs.delete(e.pointerId);
  if (!p || g0?.moved || ptrs.size) return;
  const r = vf.getBoundingClientRect(), bx = p.x - r.left, by = p.y - r.top;
  if (st.mode === 'pick' && st.scan) {
    const i = st.scan.shots.findIndex((s) => { const q = rectB(s.crop); return bx >= q.x && bx <= q.x + q.w && by >= q.y && by <= q.y + q.h; });
    if (i >= 0) return startGuide(i);
  }
  if (st.cam === 'coach' && st.mode === 'live' && st.scan?.shots[0]) { const q = rectB(st.scan.shots[0].crop); if (bx >= q.x && bx <= q.x + q.w && by >= q.y && by <= q.y + q.h) return startGuide(0); }
  st.focus = { x: bx, y: by, t: performance.now() };
  const [fx, fy] = b2f(bx, by);
  if (caps.pointsOfInterest || caps.focusMode) track.applyConstraints({ advanced: [{ pointsOfInterest: [{ x: fx, y: fy }], focusMode: 'single-shot', exposureMode: 'continuous' }] }).catch(() => {});
});
vf.addEventListener('pointercancel', (e) => ptrs.delete(e.pointerId));
function ptrDist() { const a = [...ptrs.values()]; return a.length === 2 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0; }
let evT;
function applyEV() {
  positionVideo();
  if (caps.exposureCompensation) { clearTimeout(evT); evT = setTimeout(() => track.applyConstraints({ advanced: [{ exposureCompensation: clamp(st.ev, caps.exposureCompensation.min, caps.exposureCompensation.max) }] }).catch(() => {}), 60); }
}

// ---------------- camera controls ----------------
$('#btnStart').onclick = async () => {
  await askMotion();
  if (!navigator.mediaDevices?.getUserMedia) { $('#startNote').textContent = 'Camera needs HTTPS. Open this app from its https:// address in Safari.'; return; }
  try {
    loader('Starting camera…');
    await openCamera(); show('cam'); layout();
    await discoverLenses(); await setupLenses(); layout();
    loader('');
    warmAI(false).catch((e) => console.warn(e));
    refreshThumb();
  } catch (e) { loader(''); $('#startNote').textContent = 'Camera blocked: ' + (e.message || e) + '. Allow camera access in Settings › Safari › Camera.'; }
};
$('#btnShutter').onclick = () => capture();
$('#btnScan').onclick = () => scan();
$('#btnCancel').onclick = () => { exitGuide(); st.scan && st.mode !== 'live' ? 0 : 0; };
$('#btnAspect').onclick = () => { set.aspect = (set.aspect + 1) % ASPECTS.length; st.ar = ASPECTS[set.aspect][1]; saveSet(); exitGuide(); layout(); toast(ASPECTS[set.aspect][0], 900); };
$('#btnGrid').onclick = () => { set.grid = (set.grid + 1) % GRIDS.length; saveSet(); drawGrid(); toast(GRIDS[set.grid], 900); };
$('#btnTorch').onclick = async () => { st.torch = !st.torch; $('#btnTorch').classList.toggle('on', st.torch); await track.applyConstraints({ advanced: [{ torch: st.torch }] }).catch(() => toast('Torch not available')); };
$('#btnTimer').onclick = () => { set.timer = set.timer === 0 ? 3 : set.timer === 3 ? 10 : 0; saveSet(); $('#btnTimer em').textContent = set.timer ? set.timer + 's' : ''; $('#btnTimer').classList.toggle('on', !!set.timer); };
$('#btnFlip').onclick = async () => { facing = facing === 'environment' ? 'user' : 'environment'; exitGuide(); curLens = 'wide'; try { if (facing === 'user') { await openCamera(); hw = { mode: 'digital', zoom: 1, disp: 1 }; buildZoomBar(); } else { await setupLenses(); if (hw.mode !== 'virtual') await openCamera(); } } catch (e) { toast('Could not switch camera'); } };
$('#btnTools').onclick = () => { const s = $('#toolSheet'); s.hidden = !s.hidden; };
for (const i of document.querySelectorAll('#toolSheet input')) { i.checked = !!set[i.dataset.t]; i.onchange = () => { set[i.dataset.t] = i.checked; saveSet(); }; }
document.querySelector('.modes').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  for (const x of document.querySelectorAll('.modes button')) x.classList.toggle('on', x === b);
  st.cam = b.dataset.mode; exitGuide(); $('#poseSheet').hidden = true; st.lm = null; st.match = null;
  if (st.cam === 'pose') { openPoseSheet(); ensurePoseAI(); }
  else if (st.cam === 'coach') { tip('Coach mode — hold steady, I\'ll keep finding the best frame.'); warmAI(false); }
  else tip('');
};
$('#poseClose').onclick = () => ($('#poseSheet').hidden = true);
$('#pill').onclick = () => { if (st.cam === 'pose') openPoseSheet(); };
$('#pill').style.pointerEvents = 'auto';
document.addEventListener('click', (e) => { // close sheets when tapping outside
  for (const id of ['#toolSheet']) { const s = $(id); if (!s.hidden && !s.contains(e.target) && !e.target.closest('#btnTools')) s.hidden = true; }
}, true);
$('#btnTimer em').textContent = set.timer ? set.timer + 's' : ''; $('#btnTimer').classList.toggle('on', !!set.timer);
window.addEventListener('resize', () => { if (st.screen === 'cam') layout(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.screen === 'cam' && (!stream || stream.getVideoTracks()[0]?.readyState === 'ended')) openCamera(hw.mode === 'virtual' ? lenses.virtual?.id : undefined).catch(() => {}); });

// ---------------- editor ----------------
let ed = null, E = null;
const edCanvas = $('#edCanvas'), glc = document.createElement('canvas');
function openEditor(canvas, init = {}) {
  show('edit');
  if (!ed) ed = new Editor(glc);
  E = { orig: canvas, params: { ...init }, look: 'Natural', frame: 'None', caption: '', hist: [], fut: [], tab: 'looks', rec: null, crop: null };
  ed.setImage(canvas);
  renderPreview(); renderTab(E.tab);
}
function previewSize() {
  const s = $('#edStage').getBoundingClientRect();
  const k = Math.min((s.width - 28) / ed.w, (s.height - 16) / ed.h);
  return { w: Math.max(1, Math.round(ed.w * k * dpr)), h: Math.max(1, Math.round(ed.h * k * dpr)), cw: ed.w * k, ch: ed.h * k };
}
let rq = 0;
function renderPreview() {
  cancelAnimationFrame(rq);
  rq = requestAnimationFrame(() => {
    const p = previewSize();
    ed.render(E.params, p.w, p.h);
    const out = E.frame === 'None' ? glc : composeFrame(glc, E.frame, E.caption);
    edCanvas.width = out.width; edCanvas.height = out.height;
    edCanvas.getContext('2d').drawImage(out, 0, 0);
    const k = Math.min(p.cw / glc.width * out.width, 1e9) / out.width;
    const s = $('#edStage').getBoundingClientRect(), fit = Math.min((s.width - 28) / out.width, (s.height - 16) / out.height);
    edCanvas.style.width = out.width * fit + 'px'; edCanvas.style.height = out.height * fit + 'px';
  });
}
function pushHist() { E.hist.push(JSON.stringify({ p: E.params, l: E.look, f: E.frame })); if (E.hist.length > 60) E.hist.shift(); E.fut = []; }
function restore(s) { const o = JSON.parse(s); E.params = o.p; E.look = o.l; E.frame = o.f; renderPreview(); renderTab(E.tab); }
$('#edUndo').onclick = () => { if (!E.hist.length) return; E.fut.push(JSON.stringify({ p: E.params, l: E.look, f: E.frame })); restore(E.hist.pop()); };
$('#edRedo').onclick = () => { if (!E.fut.length) return; E.hist.push(JSON.stringify({ p: E.params, l: E.look, f: E.frame })); restore(E.fut.pop()); };
$('#edTabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $('#edTabs').children) x.classList.toggle('on', x === b); renderTab(b.dataset.tab); };
// press & hold to compare with original
edCanvas.addEventListener('pointerdown', () => { $('#cmp').hidden = false; ed.render({}, glc.width, glc.height); const x = edCanvas.getContext('2d'); edCanvas.width = glc.width; edCanvas.height = glc.height; x.drawImage(glc, 0, 0); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) edCanvas.addEventListener(ev, () => { if (!$('#cmp').hidden) { $('#cmp').hidden = true; renderPreview(); } });

let activeAdj = 'exposure';
function renderTab(tab) {
  E.tab = tab;
  const P = $('#edPanel');
  if (tab === 'looks') {
    P.innerHTML = '<div class="looks" id="looks"></div>';
    const box = $('#looks');
    const tw = 66 * dpr, th = Math.round(tw * ed.h / ed.w);
    for (const [name, prm] of LOOKS) {
      const b = document.createElement('button'); if (E.look === name) b.className = 'on';
      ed.render(prm || ed.auto(), Math.round(tw), Math.max(1, Math.round(th)));
      b.innerHTML = `<img src="${glc.toDataURL('image/jpeg', 0.7)}" alt=""><span>${name}</span>`;
      b.onclick = () => { pushHist(); E.look = name; const base = { exposure: E.params.exposure || 0, rot: E.params.rot || 0, blur: E.params.blur || 0 }; E.params = { ...(prm || ed.auto()), ...base, ...(prm ? {} : {}) }; if (!prm) Object.assign(E.params, ed.auto()); renderPreview(); for (const x of box.children) x.classList.toggle('on', x === b); };
      box.appendChild(b);
    }
    renderPreview();
  } else if (tab === 'adjust') {
    P.innerHTML = `<div class="chips" id="adjChips">${SLIDERS.map(([k, n]) => `<button data-k="${k}" class="${k === activeAdj ? 'on' : ''}">${n}</button>`).join('')}</div><div class="adj"><div class="row"><input type="range" id="adjR" step="0.01"><output id="adjO"></output></div>${'<button id="lvlBtn" class="ghost" style="margin-top:6px">Auto-level horizon</button>'}</div>`;
    const sync = () => {
      const [k, , mn, mx] = SLIDERS.find((s) => s[0] === activeAdj);
      const r = $('#adjR'); r.min = mn; r.max = mx; r.value = E.params[k] || 0;
      $('#adjO').textContent = fmt(k, +r.value);
    };
    $('#adjChips').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; activeAdj = b.dataset.k; for (const x of $('#adjChips').children) x.classList.toggle('on', x === b); sync(); };
    let pushed = false;
    $('#adjR').oninput = async (e) => {
      if (!pushed) { pushHist(); pushed = true; }
      const v = +e.target.value; E.params[activeAdj] = v; $('#adjO').textContent = fmt(activeAdj, v);
      if (activeAdj === 'blur' && v > 0 && !ed.hasMask && !E.maskTried) { E.maskTried = true; await makeMask(); }
      renderPreview();
    };
    $('#adjR').onchange = () => (pushed = false);
    $('#lvlBtn').onclick = autoLevel;
    sync();
  } else if (tab === 'frames') {
    P.innerHTML = `<div class="chips" id="frChips">${FRAMES.map((f) => `<button class="${f === E.frame ? 'on' : ''}">${f}</button>`).join('')}</div><div class="capt"><input id="capIn" placeholder="Caption for the Instant frame" value="${esc(E.caption)}" maxlength="40"></div>`;
    $('#frChips').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; pushHist(); E.frame = b.textContent; for (const x of $('#frChips').children) x.classList.toggle('on', x === b); renderPreview(); };
    $('#capIn').oninput = (e) => { E.caption = e.target.value; renderPreview(); };
  } else if (tab === 'recompose') {
    P.innerHTML = '<p class="rec">Finding better crops in this photo…</p>';
    recompose();
  }
}
const fmt = (k, v) => (k === 'rot' ? (v * 180 / Math.PI).toFixed(1) + '°' : k === 'exposure' ? (v > 0 ? '+' : '') + v.toFixed(1) : Math.round(v * 100));
async function makeMask() {
  try {
    $('#edBusy').hidden = false;
    const c = document.createElement('canvas'), k = 512 / Math.max(ed.w, ed.h); c.width = Math.round(ed.w * k); c.height = Math.round(ed.h * k);
    c.getContext('2d').drawImage(ed.src, 0, 0, c.width, c.height);
    const m = await personMask(c);
    let s = 0; if (m) for (const v of m.data) s += v;
    if (!m || s / m.data.length < 0.02) toast('Portrait blur works when there is a person in the photo.');
    else ed.setMask(m);
  } catch (e) { toast('Portrait blur unavailable'); }
  $('#edBusy').hidden = true;
}
async function analyzePhoto(src) {
  await warmAI(true); loader('');
  const mk = (L) => { const k = L / Math.max(src.width, src.height), c = document.createElement('canvas'); c.width = Math.round(src.width * k); c.height = Math.round(src.height * k); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; };
  const big = mk(640), small = mk(320);
  const ai = await perceive(big);
  const A = analyze(imgData(small), ai);
  labelSubjects(A, (b) => classifyRegion(big, b));
  return { A, big };
}
async function recompose() {
  const P = $('#edPanel');
  try {
    if (!E.rec) {
      $('#edBusy').hidden = false;
      const { A, big } = await analyzePhoto(E.orig);
      const pa = E.orig.width / E.orig.height;
      const ars = [...new Set([pa < 1 ? 3 / 4 : 4 / 3, 4 / 5, 1, pa < 1 ? 9 / 16 : 16 / 9])];
      let shots = [];
      for (const ar of ars) shots.push(...compose(A, { ar, max: 4 }).map((s) => ({ ...s, ar })));
      shots.sort((a, b) => b.final - a.final);
      const out = [];
      for (const s of shots) { if (out.some((o) => Math.abs(o.crop.x - s.crop.x) < 0.04 && Math.abs(o.crop.y - s.crop.y) < 0.04 && Math.abs(o.crop.w - s.crop.w) < 0.05)) continue; out.push(s); if (out.length >= 8) break; }
      E.rec = { shots: out, A, big, advice: sceneAdvice(A, {}) };
      $('#edBusy').hidden = true;
    }
    if (E.tab !== 'recompose') return;
    const { shots, big, advice, A } = E.rec;
    P.innerHTML = `<div class="looks" id="recList"></div><p class="rec" style="margin-top:8px">${esc(advice.slice(-1)[0]?.text || '')}${A.tilt && Math.abs(A.tilt.deg) > 0.7 && A.tilt.conf > 0.4 ? ' · Tilted ' + Math.abs(A.tilt.deg).toFixed(1) + '° — try Auto-level in Adjust.' : ''}</p>`;
    const box = $('#recList');
    const add = (name, crop, i) => {
      const b = document.createElement('button'); if ((E.crop === null && crop === null) || (E.crop && crop && E.crop.i === i)) b.className = 'on';
      const c = document.createElement('canvas'); const r = crop || { x: 0, y: 0, w: 1, h: 1 }; const k = 132 / Math.max(r.w * big.width, r.h * big.height);
      c.width = Math.round(r.w * big.width * k); c.height = Math.round(r.h * big.height * k);
      c.getContext('2d').drawImage(big, r.x * big.width, r.y * big.height, r.w * big.width, r.h * big.height, 0, 0, c.width, c.height);
      b.innerHTML = `<img src="${c.toDataURL('image/jpeg', 0.75)}" alt="" style="height:86px;width:auto;max-width:120px"><span>${esc(name)}</span>`;
      b.onclick = () => { E.crop = crop ? { ...crop, i } : null; applyCrop(); for (const x of box.children) x.classList.toggle('on', x === b); };
      box.appendChild(b);
    };
    add('Original', null, -1);
    shots.forEach((s, i) => add(`${s.title} · ${arName(s.ar)}`, s.crop, i));
  } catch (e) { console.error(e); P.innerHTML = '<p class="rec">Could not analyze this photo.</p>'; $('#edBusy').hidden = true; }
}
const arName = (a) => ({ 0.75: '3:4', 1.3333: '4:3', 0.8: '4:5', 1: '1:1', 0.5625: '9:16', 1.7778: '16:9' })[Math.round(a * 10000) / 10000] || '';
function applyCrop() {
  const o = E.orig, r = E.crop;
  if (!r) { ed.setImage(o); }
  else {
    const c = document.createElement('canvas'); c.width = Math.round(r.w * o.width); c.height = Math.round(r.h * o.height);
    c.getContext('2d').drawImage(o, r.x * o.width, r.y * o.height, c.width, c.height, 0, 0, c.width, c.height);
    ed.setImage(c);
  }
  E.maskTried = false; if (E.params.blur) makeMask().then(renderPreview);
  renderPreview();
}
async function autoLevel() {
  $('#edBusy').hidden = false;
  try {
    if (!E.rec) { const { A, big } = await analyzePhoto(ed.src); E.rec = E.rec || null; E.tilt = A.tilt; } else E.tilt = E.rec.A.tilt;
    const t = E.tilt;
    if (t && t.conf > 0.3 && Math.abs(t.deg) > 0.3 && Math.abs(t.deg) < 15) { pushHist(); E.params.rot = (-t.deg * Math.PI) / 180; renderPreview(); renderTab('adjust'); toast(`Straightened ${Math.abs(t.deg).toFixed(1)}°`); }
    else toast('Already level — no strong horizon or verticals found.');
  } catch (e) { toast('Could not level'); }
  $('#edBusy').hidden = true;
}
$('#edClose').onclick = () => { if (E.hist.length && !confirmDiscard()) return; backToCam(); };
function confirmDiscard() { return true; }
function backToCam() { if (stream) { show('cam'); layout(); } else show('start'); }

// save
let pendingShare = null;
$('#edSave').onclick = async () => {
  $('#edBusy').hidden = false;
  await sleep(30);
  try {
    const out = ed.export(E.params, E.frame, E.caption, 4096);
    const blob = await new Promise((r) => out.toBlob(r, 'image/jpeg', 0.93));
    const tc = document.createElement('canvas'), k = 300 / Math.max(out.width, out.height); tc.width = Math.round(out.width * k); tc.height = Math.round(out.height * k);
    tc.getContext('2d').drawImage(out, 0, 0, tc.width, tc.height);
    const thumb = tc.toDataURL('image/jpeg', 0.8);
    await store.add({ blob, thumb, t: Date.now(), w: out.width, h: out.height });
    pendingShare = blob;
    $('#lastThumb').src = thumb;
    renderPreview();
    $('#edBusy').hidden = true;
    savedSheet(blob);
  } catch (e) { console.error(e); $('#edBusy').hidden = true; toast('Save failed: ' + e.message); }
};
function savedSheet(blob) {
  const P = $('#edPanel');
  P.innerHTML = `<div class="adj" style="text-align:center"><p style="margin:6px 0 12px">Saved in Vantage ✓</p><div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><button id="shareBtn" class="primary">Save to Photos / Share</button><button id="doneBtn" class="ghost">Back to camera</button></div><p class="fine" style="margin:10px auto 0">In the share sheet choose “Save Image”.</p></div>`;
  $('#shareBtn').onclick = () => shareBlob(blob);
  $('#doneBtn').onclick = backToCam;
}
async function shareBlob(blob) {
  const file = new File([blob], `vantage-${Date.now()}.jpg`, { type: 'image/jpeg' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------------- gallery ----------------
async function refreshThumb() { try { const a = await store.all(); if (a[0]) $('#lastThumb').src = a[0].thumb; } catch (e) {} }
let galCur = null;
async function openGallery() {
  show('gallery');
  const g = $('#galGrid'); g.innerHTML = '';
  let items = [];
  try { items = await store.all(); } catch (e) {}
  if (!items.length) { g.innerHTML = '<p>No shots yet. Take one!</p>'; return; }
  for (const it of items) {
    const b = document.createElement('button'); b.innerHTML = `<img src="${it.thumb}" alt="">`;
    b.onclick = () => { galCur = it; $('#galImg').src = URL.createObjectURL(it.blob); $('#galView').hidden = false; };
    g.appendChild(b);
  }
}
$('#btnGallery').onclick = openGallery;
$('#btnGalleryStart').onclick = openGallery;
$('#galBack').onclick = () => backToCam();
$('#galClose').onclick = () => ($('#galView').hidden = true);
$('#galShare').onclick = () => galCur && shareBlob(galCur.blob);
$('#galDel').onclick = async () => { if (!galCur) return; await store.del(galCur.id); $('#galView').hidden = true; openGallery(); refreshThumb(); };
$('#galEdit').onclick = async () => {
  if (!galCur) return;
  const img = new Image(); img.src = URL.createObjectURL(galCur.blob); await img.decode();
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0);
  $('#galView').hidden = true; openEditor(c);
};

// ---------------- import a photo ----------------
$('#fileIn').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  loader('Opening photo…');
  try {
    const img = new Image(); img.src = URL.createObjectURL(f); await img.decode();
    const k = Math.min(1, 4096 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    loader(''); openEditor(c);
    for (const x of $('#edTabs').children) x.classList.toggle('on', x.dataset.tab === 'recompose');
    renderTab('recompose');
  } catch (err) { loader(''); toast('Could not open that photo'); }
  e.target.value = '';
};

// ---------------- boot ----------------
requestAnimationFrame(loop);
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
if (!window.isSecureContext) $('#startNote').textContent = 'Open this app over https:// for camera access.';
window.__vantage = { st, set, scan, startGuide, capture, openEditor };
