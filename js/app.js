import { liveMetrics } from './engine.js';
import { AI, Track } from './bridge.js';
import { POSES, POSE_CATS, fitPose, poseThumb, matchPose } from './poses.js';
import { Editor, LOOKS, SLIDERS, FRAMES, composeFrame } from './editor.js';
import * as store from './store.js';
import { addExif, dataURLBytes, readFocal35 } from './exif.js';
import { Tracker } from './tracker.js';

const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dpr = Math.min(2, window.devicePixelRatio || 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- state ----------------
const ASPECTS = [['3:4', 3 / 4], ['4:5', 4 / 5], ['1:1', 1], ['2:3', 2 / 3], ['9:16', 9 / 16], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9]];
const GRIDS = ['Off', 'Rule of thirds', 'Golden ratio', 'Diagonals', 'Golden spiral', 'Center square'];
const SET_KEY = 'vantage.settings.v1';
const set = Object.assign({ nativeCapture: true, shareOnSave: true, level: true, hist: false, zebra: false, peak: false, coach: true, autoshoot: false, fullres: false, sound: true, grid: 1, aspect: 0, timer: 0 }, (() => { try { return JSON.parse(localStorage.getItem(SET_KEY)) || {}; } catch (e) { return {}; } })());
const saveSet = () => { try { localStorage.setItem(SET_KEY, JSON.stringify(set)); } catch (e) {} };
const st = {
  screen: 'start', cam: 'photo', mode: 'live', // live | scanning | pick | guide
  ar: ASPECTS[set.aspect][1], dz: 1, ev: 0, roll: null, pitch: null, steady: 1, gsign: null,
  mirror: false, box: { w: 1, h: 1 }, scan: null, target: null, tr: null, readySince: 0, pose: null, match: null, lm: null, fx: null,
};
const ai = new AI(), track = new Track();
const aiReady = () => !!ai.ready;
const cloneImg = (d) => new ImageData(new Uint8ClampedArray(d.data), d.width, d.height);

// ---------------- ui helpers ----------------
function show(id) { for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id; st.screen = id; }
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), ms); }
function loader(msg) { $('#loader').hidden = !msg; $('#loader span').textContent = msg || ''; }
function tip(text, warn = false) { const t = $('#tip'); if (t.textContent !== text) t.textContent = text; t.classList.toggle('warn', warn); }
function pill(html, ready = false) { const p = $('#pill'); if (!html) { p.hidden = true; return; } p.hidden = false; if (p.innerHTML !== html) p.innerHTML = html; p.classList.toggle('ready', ready); }
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function ask(text, yes = 'Delete') {
  return new Promise((res) => {
    const m = $('#modal'); m.querySelector('p').textContent = text; m.querySelector('[data-v="1"]').textContent = yes; m.hidden = false;
    m.onclick = (e) => { const b = e.target.closest('button'); if (!b) return; m.hidden = true; res(b.dataset.v === '1'); };
  });
}
let actx = null;
// iOS only allows audio after a tap: unlock the audio context on the first touch
document.addEventListener('pointerdown', () => { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch (e) {} }, { capture: true });
function readyChime() {
  if (!set.sound || !actx || actx.state !== 'running') return;
  try { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = 1320; g.gain.setValueAtTime(0.0001, actx.currentTime); g.gain.exponentialRampToValueAtTime(0.12, actx.currentTime + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + 0.18); o.connect(g); g.connect(actx.destination); o.start(); o.stop(actx.currentTime + 0.2); } catch (e) {}
}
function haptic() {
  if (!set.sound) return;
  try { navigator.vibrate?.(12); } catch (e) {}
  try { // iPhone has no web vibration — give a soft shutter click instead
    if (!actx || actx.state !== 'running') return;
    const n = actx.sampleRate * 0.05, buf = actx.createBuffer(1, n, actx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (n / 6)) * 0.35;
    const src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination); src.start();
  } catch (e) {}
}

// ---------------- camera ----------------
const video = $('#video'), vf = $('#vf'), ov = $('#ov'), octx = ov.getContext('2d');
let stream = null, camTrack = null, caps = {}, lenses = { list: [], virtual: null }, hw = { mode: 'digital', zoom: 1, disp: 1 };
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
  camTrack = stream.getVideoTracks()[0];
  caps = (camTrack.getCapabilities && camTrack.getCapabilities()) || {};
  st.mirror = facing === 'user';
  $('#btnTorch').hidden = !caps.torch;
  layout();
}
const LENS_KEY = 'vantage.lenses.v3';
async function discoverLenses() {
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    let cache = {}; try { cache = JSON.parse(localStorage.getItem(LENS_KEY)) || {}; } catch (e) {}
    const need = devs.filter((d) => d.deviceId && !cache[d.deviceId]);
    if (need.length && need.length <= 8) {
      loader('Setting up your lenses (first time only)…');
      const wasOpen = !!stream; stopStream();
      for (const d of need) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: d.deviceId } }, audio: false });
          const t = s.getVideoTracks()[0], c = (t.getCapabilities && t.getCapabilities()) || {}, se = (t.getSettings && t.getSettings()) || {};
          cache[d.deviceId] = { zoom: c.zoom ? { min: c.zoom.min, max: c.zoom.max } : null, facing: se.facingMode || (c.facingMode || [])[0] || null };
          t.stop();
        } catch (e) { cache[d.deviceId] = { err: 1 }; }
      }
      try { localStorage.setItem(LENS_KEY, JSON.stringify(cache)); } catch (e) {}
      if (wasOpen) await openCamera();
    }
    const isBack = (l) => (l.facing ? l.facing === 'environment' : !/front|user|facetime|avant|vorder|أمام/i.test(l.label));
    lenses.list = devs.map((d) => ({ id: d.deviceId, label: d.label, ...(cache[d.deviceId] || {}) })).filter(isBack).map((l) => {
      // Two conventions exist. Current WebKit: zoom value = displayed factor, multi-lens cameras report min 0.5.
      // Older WebKit: multi-lens cameras report min 1 where 1 = ultra-wide (factor = zoom / 2).
      const z = l.zoom, multi = /triple|dual wide/i.test(l.label);
      let kind = /ultra/i.test(l.label) ? 'ultra' : /tele/i.test(l.label) ? 'tele' : 'wide', k = 1;
      if (z && z.min < 0.9) { kind = 'virtual'; k = 1; }
      else if (z && multi && z.min <= 1.01 && z.max >= 2) { kind = 'virtual'; k = 0.5; }
      return { ...l, kind, k };
    });
    const v = lenses.list.filter((l) => l.kind === 'virtual').sort((a, b) => (a.zoom.min * a.k) - (b.zoom.min * b.k) || b.zoom.max - a.zoom.max);
    lenses.virtual = v[0] || null;
  } catch (e) { console.warn(e); }
  loader('');
}
async function setupLenses() {
  hw = { mode: 'digital', zoom: 1, disp: 1, k: 1 };
  if (facing === 'environment' && lenses.virtual) {
    try {
      await openCamera(lenses.virtual.id);
      const k = lenses.virtual.k;
      if (caps.zoom && caps.zoom.min * k < 0.9) {
        hw = { mode: 'virtual', k, zoom: 1 / k, disp: 1, min: caps.zoom.min * k, max: caps.zoom.max * k };
        await applyHw(1);
      }
    } catch (e) { console.warn('virtual lens failed', e); await openCamera(); }
  }
  curLens = 'wide';
  buildZoomBar();
}
// d = displayed zoom factor (0.5 = ultra-wide, 1 = main, 2/3/5 = tele or sensor crop)
async function applyHw(d) {
  hw.disp = d; hw.zoom = d / (hw.k || 1);
  try { await streamTrack().applyConstraints({ advanced: [{ zoom: hw.zoom }] }); } catch (e) { console.warn('zoom', e); }
}
function opticalStops() { return [0.5, 1, 2, 3, 5].filter((d) => d >= (hw.min ?? 1) - 0.01 && d <= (hw.max ?? 1) + 0.01); }
function streamTrack() { return stream && stream.getVideoTracks()[0]; }
function zoomOptions() {
  if (facing === 'user') return [{ d: 1 }, { d: 2, dig: true }];
  if (hw.mode === 'virtual') return opticalStops().map((d) => ({ d }));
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
  if (st.mode !== 'live' && st.mode !== 'move') { toast('Finish or cancel the current shot first', 1500); return; }
  if (hw.mode === 'virtual' && !o.dig) { st.dz = 1; await applyHw(o.d); }
  else if (o.lens && o.lens !== curLens) {
    const l = lenses.list.find((x) => x.kind === o.lens);
    if (l) { try { await openCamera(l.id); curLens = o.lens; hw.disp = o.d; hw.lensId = l.id; st.dz = 1; } catch (e) { toast('Could not switch lens'); } }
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
  const iw = st.ar < 1 ? 16 * st.ar : 16, ih = st.ar < 1 ? 16 : 16 / st.ar, R = $('#btnAspect rect');
  R.setAttribute('width', iw.toFixed(1)); R.setAttribute('height', ih.toFixed(1)); R.setAttribute('x', (12 - iw / 2).toFixed(1)); R.setAttribute('y', (12 - ih / 2).toFixed(1));
  drawGrid(); positionVideo();
}
function positionVideo() {
  if (!video.videoWidth) return;
  const vr = viewRect(), W = st.box.w / vr.w, H = st.box.h / vr.h, x = st.mirror ? 1 - vr.x - vr.w : vr.x;
  video.style.width = W + 'px'; video.style.height = H + 'px';
  video.style.left = -x * W + 'px'; video.style.top = -vr.y * H + 'px';
  video.classList.toggle('mirror', st.mirror);
  for (const k of ['width', 'height', 'left', 'top']) still.style[k] = video.style[k];
  still.classList.toggle('mirror', st.mirror);
  video.style.filter = st.ev && !caps.exposureCompensation ? `brightness(${2 ** st.ev})` : '';
}
const still = $('#still');
function freeze(c) { if (!c) return; still.src = c.toDataURL('image/jpeg', 0.85); still.hidden = false; positionVideo(); }
function unfreeze() { still.hidden = true; still.removeAttribute('src'); }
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
  const roll = (Math.atan2(x, y) * 180) / Math.PI, pitch = -(Math.asin(clamp(z / 9.81, -1, 1)) * 180) / Math.PI; // pitch > 0: camera aimed up
  const rs = Math.sin(roll * Math.PI / 180), rc = Math.cos(roll * Math.PI / 180);
  st.rs = st.rs == null ? rs : st.rs * 0.8 + rs * 0.2; st.rc = st.rc == null ? rc : st.rc * 0.8 + rc * 0.2;
  st.roll = Math.atan2(st.rs, st.rc) * 180 / Math.PI;
  st.pitch = st.pitch == null ? pitch : st.pitch * 0.8 + pitch * 0.2;
  const r = e.rotationRate; if (r && r.alpha != null) st.steady = st.steady * 0.85 + 0.15 * Math.hypot(r.alpha, r.beta, r.gamma);
}
// roll is meaningless when the phone is held flat (overhead food, documents) — no level warnings then
const rollRel = () => (st.roll == null || (st.pitch != null && Math.abs(st.pitch) > 55) ? null : st.roll - Math.round(st.roll / 90) * 90);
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
function warmAI(visible) {
  if (visible && !ai.ready) loader('Loading on-device AI (first time only)…');
  return ai.init().finally(() => visible && loader(''));
}
// ---------------- scanning ----------------
function minCropW() {
  // keep every suggested shot sharp: at least ~760 px wide after using the best optical lens available
  const sw = Math.min(video.videoWidth, video.videoHeight) || 1080;
  const boost = hw.mode === 'virtual' ? Math.min(hw.max, 3) / hw.disp : 1;
  return clamp(760 / (sw * boost) * (st.ar >= 1 ? fa() : 1), 0.12, 0.6);
}
async function scan({ silent = false } = {}) {
  if (st.busy) { if (!silent) { st.pendingScan = true; pill('Finding your shot…'); } return; }
  st.busy = true;
  try {
    if (!silent) {
      exitGuide(true); st.mode = 'scanning'; st.dz = 1; positionVideo();
      $('#scanFx').hidden = false; $('#btnScan').classList.add('busy'); pill('Finding your shot…'); $('#shotSheet').hidden = true;
      // look through the widest lens so shots can go beyond your current view
      st.prevView = null;
      if (hw.mode === 'virtual' && hw.disp > hw.min + 0.01) { const v = baseView(), k = hw.min / hw.disp; st.prevView = { x: 0.5 - (v.w * k) / 2, y: 0.5 - (v.h * k) / 2, w: v.w * k, h: v.h * k }; st.restoreZoom = hw.disp; await applyHw(hw.min); await sleep(450); }
      markZoom();
    }
    await warmAI(!silent);
    const thumbC = silent ? null : grab(480);
    const big = imgData(grab(640)), small = imgData(grab(320)), trackImg = imgData(grab(360, undefined, gc3));
    const view = (!silent && st.prevView) || viewRect();
    const r = await ai.scan({ big, small, ar: st.ar, minCropW: minCropW(), sensors: { pitch: st.pitch, roll: rollRel(), atWidest: hw.mode !== 'virtual' || hw.disp <= hw.min + 0.01 }, mirror: st.mirror, max: 6 });
    st.scan = { ...r, trackImg, t: performance.now(), hwZoom: hw.zoom, view, thumb: thumbC };
    if (!silent) freeze(thumbC);
    if (!silent && st.prevBest != null && st.lastMoveAt && performance.now() - st.lastMoveAt < 120000 && r.shots[0]) { const a = Math.round(st.prevBest * 100), b2 = Math.round(r.shots[0].final * 100); toast(b2 > a ? `Better! Best-shot score ${a} → ${b2}` : `Best-shot score ${a} → ${b2} — try the move a bit more`, 3500); st.lastMoveAt = 0; }
    if (!silent && r.shots[0]) st.prevBest = r.shots[0].final;
    if (silent) return;
    $('#scanFx').hidden = true;
    if (!r.shots.length && !r.moves.length) { exitGuide(); toast('No clear subject — step back or point at something interesting.'); return; }
    st.mode = 'pick'; pill(`${esc(SCENE_NAMES[r.sceneType] || 'Scene')} · ${r.shots.length} shots${r.moves.length ? ' · ' + r.moves.length + ' moves' : ''}`);
    renderShotSheet();
    $('#btnScan').hidden = true; $('#btnCancel').hidden = false;
  } catch (e) {
    console.error(e); toast('Scan failed: ' + (e.message || e)); exitGuide(); $('#scanFx').hidden = true; loader('');
  } finally { st.busy = false; $('#btnScan').classList.remove('busy'); if (st.pendingScan) { st.pendingScan = false; setTimeout(() => scan(), 0); } }
}
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const SCENE_NAMES = { interior: 'Interior', architecture: 'Architecture', food: 'Food', portrait: 'People', landscape: 'Landscape', street: 'Street', animal: 'Animal', night: 'Night', still: 'Still life' };
const ARROWS = { left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', back: 'M12 19V5M6 11l6-6 6 6', forward: 'M12 5v14M6 13l6 6 6-6', around: 'M4 12a8 8 0 1 0 3-6.3M4 4v4h4' };
function renderShotSheet() {
  const { shots, thumb, advice, moves, sceneType, indoor } = st.scan;
  $('#sceneTag').textContent = `${SCENE_NAMES[sceneType] || 'Scene'} · ${indoor ? 'indoor' : 'outdoor'}`;
  const list = $('#shotList'); list.innerHTML = '';
  for (const m of moves.filter((m) => m.pri >= 0.6).slice(0, 2)) {
    const b = document.createElement('button'); b.className = 'shot move';
    b.innerHTML = `<i><svg viewBox="0 0 24 24"><path d="${ARROWS[m.icon] || ARROWS.around}"/></svg></i><div><b>Move first</b><small>${esc(m.text)}</small></div>`;
    b.onclick = () => startMove(m);
    list.appendChild(b);
  }
  shots.forEach((s, i) => {
    const b = document.createElement('button'); b.className = 'shot';
    const c = document.createElement('canvas'); const cw = 300, ch = Math.round(cw / st.ar);
    c.width = cw; c.height = ch; c.style.aspectRatio = `${st.ar}`;
    const cx = c.getContext('2d'); if (st.mirror) { cx.translate(cw, 0); cx.scale(-1, 1); }
    cx.drawImage(thumb, s.crop.x * thumb.width, s.crop.y * thumb.height, s.crop.w * thumb.width, s.crop.h * thumb.height, 0, 0, cw, ch);
    const pct = Math.round(clamp(s.final, 0, 1) * 100);
    const V = st.scan.view, outside = s.crop.x < V.x - 0.01 || s.crop.y < V.y - 0.01 || s.crop.x + s.crop.w > V.x + V.w + 0.01 || s.crop.y + s.crop.h > V.y + V.h + 0.01;
    b.appendChild(c);
    const d = document.createElement('div');
    d.innerHTML = `<b>${i + 1}. ${esc(s.title)}</b><small>${esc(s.tip)}${outside ? ' (wider than your view — uses 0.5×)' : ''}</small><div class="meter"><i style="width:${pct}%"></i></div>`;
    b.appendChild(d);
    b.onclick = () => startGuide(i);
    list.appendChild(b);
  });
  const rest = [...moves.filter((m) => m.pri < 0.6).map((m) => m.text), ...advice.map((a) => a.text)];
  $('#adviceList').innerHTML = rest.slice(0, 4).map((t) => `<p>${esc(t)}</p>`).join('');
  $('#shotSheet').hidden = false;
}
function startMove(m) {
  st.mode = 'move'; st.move = m; st.lastMoveAt = performance.now(); $('#shotSheet').hidden = true; unfreeze();
  pill(`Move<b>${esc(m.icon === 'back' ? 'step back' : m.icon === 'forward' ? 'go closer' : m.icon === 'down' ? 'go lower' : m.icon === 'up' ? 'tilt up' : m.icon)}</b>`);
  tip(m.text + ' Then tap ✦ to re-scan.', true);
  $('#btnScan').hidden = false; $('#btnCancel').hidden = false;
}
// ---------------- guidance ----------------
async function startGuide(i) {
  const s = st.scan.shots[i];
  unfreeze();
  let start = { ...s.crop };
  $('#shotSheet').hidden = true;
  if (hw.mode === 'virtual') {
    // switch to the longest optical lens that still contains the whole shot → sharper capture
    const b = baseView();
    const fits = (d) => { const zr = d / hw.disp, c = { x: (s.crop.x - 0.5) * zr + 0.5, y: (s.crop.y - 0.5) * zr + 0.5, w: s.crop.w * zr, h: s.crop.h * zr }; return c.x >= b.x + 0.02 && c.y >= b.y + 0.02 && c.x + c.w <= b.x + b.w - 0.02 && c.y + c.h <= b.y + b.h - 0.02; };
    let pick = hw.disp; for (const d of opticalStops()) if (d > pick && fits(d)) pick = d;
    if (pick !== hw.disp) {
      const zr = pick / hw.disp;
      start = { x: (s.crop.x - 0.5) * zr + 0.5, y: (s.crop.y - 0.5) * zr + 0.5, w: s.crop.w * zr, h: s.crop.h * zr };
      pill('Switching lens…'); await applyHw(pick); await sleep(450); markZoom();
    }
  }
  st.restoreZoom = null;
  st.target = s; st.mode = 'guide'; st.lostSince = 0;
  // small shots get a sharper tracking image (≈40 px across the shot)
  st.trackRes = Math.round(clamp(40 / start.w, 200, 360));
  await track.init(cloneImg(st.scan.trackImg), s.crop, start); // reference = the exact frame the shot was chosen from
  st.zf = 1;
  st.tr = { region: { ...start }, conf: 1, trusted: true, lost: false };
  st.lastGood = { ...start }; st.lastGoodAt = performance.now(); // so an out-of-view shot still gets a direction from the very first frame
  $('#btnScan').hidden = true; $('#btnCancel').hidden = false;
  tip(s.tip);
  if (set.nativeCapture) {
    const w1 = start.w / (hw.disp || 1); // width the shot will have in the native 1× photo
    const lens = w1 > 0.92 ? '0.5×' : w1 < 0.3 && (hw.max || 1) >= 2 ? (w1 < 0.2 && hw.max >= 3 ? '3×' : '2×') : null;
    if (lens) tip(`${s.tip} In the iPhone camera, tap ${lens}.`);
  }
}
function exitGuide(keepZoom) {
  unfreeze(); st.lastGood = null;
  st.mode = 'live'; st.target = null; st.tr = null; st.readySince = 0; st.move = null; st.dzT = null;
  $('#btnShutter').classList.remove('ready'); $('#btnScan').hidden = false; $('#btnCancel').hidden = true; $('#shotSheet').hidden = true;
  if (!keepZoom && st.restoreZoom && hw.mode === 'virtual') { applyHw(st.restoreZoom).then(markZoom); }
  st.restoreZoom = null;
  st.dz = 1; positionVideo(); markZoom(); pill('');
}
let trackBusy = false;
async function trackStep() {
  if (trackBusy) return; trackBusy = true;
  try {
    const zf = st.zf || 1; st.zf = 1;
    const res = await track.update(imgData(grab(st.trackRes || 200, undefined, gc3)), 1, zf);
    if (!res.region) return;
    if (st.mode !== 'guide') return;
    st.tr = res;
    guideStatus(res);
  } catch (e) { console.warn(e); } finally { trackBusy = false; }
}
function guideStatus(res) {
  const r = res.region, b = baseView();
  const rcx = r.x + r.w / 2, rcy = r.y + r.h / 2;
  const desired = b.w / r.w;
  const maxX = b.w / (2 * Math.abs(rcx - 0.5) + r.w), maxY = b.h / (2 * Math.abs(rcy - 0.5) + r.h);
  st.dzT = res.lost ? 1 : clamp(Math.min(desired, maxX, maxY) * 0.985, 1, 10);
  const vr = viewRect();
  let ndx = (rcx - (vr.x + vr.w / 2)) / vr.w, ndy = (rcy - (vr.y + vr.h / 2)) / vr.h;
  if (st.mirror) ndx = -ndx;
  const rr = rollRel();
  let status, ready = false;
  if (res.trusted) { st.lastGood = { ...r }; st.lastGoodAt = performance.now(); }
  const lg = st.lastGood, edgeDir = lg ? (() => { const cx = lg.x + lg.w / 2, cy = lg.y + lg.h / 2; let dx = cx - (vr.x + vr.w / 2); if (st.mirror) dx = -dx; const dy = cy - (vr.y + vr.h / 2); const hh = Math.abs(dx) > vr.w * 0.3 ? (dx > 0 ? 'right' : 'left') : '', vv = Math.abs(dy) > vr.h * 0.3 ? (dy > 0 ? 'down' : 'up') : ''; return [vv, hh].filter(Boolean).join(' & '); })() : '';
  const fresh = st.lastGoodAt && performance.now() - st.lastGoodAt < 1500; // never repeat a stale direction
  if ((res.lost || !res.trusted) && edgeDir && fresh) status = `Aim ${edgeDir}`;
  else if (res.lost) { status = 'Lost it — point back, or tap ✦ to re-scan'; $('#btnScan').hidden = false; }
  else if (!res.trusted || !res.steady) status = 'Finding the shot…';
  else if (r.w > b.w * 1.03) {
    const wider = hw.mode === 'virtual' ? opticalStops().filter((d) => d < hw.disp - 0.01).pop() : null;
    if (wider && !st.widening) { st.widening = true; const zr = wider / hw.disp; status = 'Widening lens…'; applyHw(wider).then(() => { st.zf = zr; st.widening = false; markZoom(); }); }
    else status = wider ? 'Widening lens…' : 'Step back a little';
  }
  else if (Math.abs(ndx) > 0.05 || Math.abs(ndy) > 0.05) {
    const h = Math.abs(ndx) > 0.05 ? (ndx > 0 ? 'right' : 'left') : '', v = Math.abs(ndy) > 0.05 ? (ndy > 0 ? 'down' : 'up') : '';
    status = 'Aim ' + [v, h].filter(Boolean).join(' & ');
  } else if (st.dzT && Math.abs(st.dz - st.dzT) / st.dzT > 0.07) status = 'Hold — framing…';
  else if (rr != null && Math.abs(rr) > 2 && set.level) status = `Level it (${rr < 0 ? '↺' : '↻'} ${Math.abs(rr).toFixed(0)}°)`;
  else if (st.steady > 25) status = 'Hold steady';
  else if (res.weak) { status = 'Ready (low-detail area)'; ready = true; }
  else { status = set.nativeCapture ? 'Ready — tap to shoot' : 'Ready'; ready = true; }
  pill(`${esc(st.target.title)}<b>${esc(status)}</b>`, ready);
  $('#btnShutter').classList.toggle('ready', ready);
  if (ready) { if (!st.readySince) { st.readySince = performance.now(); readyChime(); } if (set.autoshoot && !set.nativeCapture && performance.now() - st.readySince > 700) { st.readySince = Infinity; capture(); } }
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
    const multi = st.pose.figs.length > 1;
    const d = imgData(grab(multi ? 448 : 288, viewRect(), gc2)), aspect = d.width / d.height;
    const lms = multi ? await ai.poses(d, st.pose.figs.length + 1) : await ai.pose(d);
    st.lm = lms[0] || null; st.lms = lms;
    const m = lms.length ? matchPose(st.pose, lms, aspect, st.mirror) : null;
    st.match = m;
    if (m) {
      const pct = Math.round(m.score * 100);
      pill(`${esc(st.pose.name)}<b>${m.ok ? '✓ ' : ''}${pct}%</b>`, m.ok);
      tip(m.hint, !m.ok && pct < 60);
      if (m.ok && set.autoshoot) { if (!st.readySince) st.readySince = performance.now(); else if (performance.now() - st.readySince > 800) { st.readySince = Infinity; capture(); } }
      else if (!m.ok) st.readySince = 0;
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
  const scene = st.scan && performance.now() - st.scan.t < 20000 ? st.scan.sceneType : null;
  if (rr != null && set.level && Math.abs(rr) > 3) return tip(`Tilted ${Math.abs(rr).toFixed(0)}° — level the phone`, true);
  if (st.pitch != null && (scene === 'interior' || scene === 'architecture') && Math.abs(st.pitch) > 7) return tip(`Phone tipped ${st.pitch > 0 ? 'up' : 'down'} ${Math.abs(st.pitch).toFixed(0)}° — hold it vertical so walls stay straight`, true);
  if (m.clipHi > 0.08) return tip('Highlights are blowing out — turn so the brightest area leaves the frame, or put it behind your subject', true);
  if (m.mean < 32) return tip('Low light — hold steady or use the timer', true);
  if (st.cam === 'coach' && st.scan && st.scan.moves && st.scan.moves[0] && st.scan.moves[0].pri >= 0.7) return tip(st.scan.moves[0].text, true);
  if (st.cam === 'coach' && st.scan && st.scan.shots[0]) return tip(`Best here: ${st.scan.shots[0].title} — tap the box to be guided`);
  tip(st.scan && st.scan.advice && st.scan.advice[0] && performance.now() - st.scan.t < 20000 ? st.scan.advice[st.scan.advice.length - 1].text : 'Tap ✦ and I\'ll find the best shot in this scene');
}
// coach mode: quiet background scans when the phone is steady
let lastCoach = 0;
async function coachStep(t) {
  if (st.cam !== 'coach' || st.mode !== 'live' || st.busy || !aiReady() || t - lastCoach < 8000 || st.steady > 30) return;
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
    let box = multi ? { x: W * 0.04, y: H * 0.1, w: W * 0.92, h: H * 0.84 } : { x: W * 0.14, y: H * 0.07, w: W * 0.72, h: H * 0.88 };
    if (!multi && st.lm) { // stand the mannequin where the person is, at their size
      const vs = st.lm.filter((p, i) => i >= 11 && (p.visibility ?? 1) > 0.5); 
      if (vs.length > 6) { const xs = vs.map((p) => (st.mirror ? 1 - p.x : p.x) * W), ys = vs.map((p) => p.y * H); const top = st.lm[0].y * H - (Math.max(...ys) - Math.min(...ys)) * 0.15, bot = Math.max(...ys), hgt = Math.max(60, bot - top) * 1.12; const cx = (Math.min(...xs) + Math.max(...xs)) / 2; const nb = { x: cx - hgt * 0.4, y: bot - hgt, w: hgt * 0.8, h: hgt }; st.pbox = st.pbox ? { x: st.pbox.x * 0.7 + nb.x * 0.3, y: st.pbox.y * 0.7 + nb.y * 0.3, w: st.pbox.w * 0.7 + nb.w * 0.3, h: st.pbox.h * 0.7 + nb.h * 0.3 } : nb; box = st.pbox; }
    }
    const sc = st.match ? st.match.score : 0;
    const col = sc >= 0.9 ? 'rgba(124,224,163,.7)' : 'rgba(255,255,255,.45)', fill = sc >= 0.9 ? 'rgba(124,224,163,.22)' : 'rgba(255,255,255,.14)';
    for (const k of fitPose(st.pose, box)) drawFig(k, col, fill);
    for (const lm of st.lms || []) {
      octx.strokeStyle = 'rgba(240,199,94,.9)'; octx.lineWidth = 2.5; octx.lineCap = 'round';
      const P = (i) => { let x = lm[i].x; if (st.mirror) x = 1 - x; return [x * W, lm[i].y * H]; };
      for (const [a, b] of [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28]]) {
        if ((lm[a].visibility ?? 1) < 0.4 || (lm[b].visibility ?? 1) < 0.4) continue;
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

function moveCheck() {
  const m = st.move, p = st.pitch;
  if (p == null) return;
  if (m.check === 'level') { const ok = Math.abs(p) < 8; pill(ok ? 'Eye level ✓<b>tap ✦ to re-scan</b>' : `${p < 0 ? 'Lower the phone & level it' : 'Raise the phone & level it'}<b>${Math.abs(p).toFixed(0)}°</b>`, ok); }
  if (m.check === 'vertical') { const ok = Math.abs(p) < 2; pill(ok ? 'Straight ✓<b>tap ✦ to re-scan</b>' : `Tilt ${p > 0 ? 'down' : 'up'}<b>${Math.abs(p).toFixed(0)}°</b>`, ok); }
  if (m.check === 'overhead') { const ok = p < -75; pill(ok ? 'Overhead ✓<b>tap ✦ or shoot</b>' : `Point down<b>${Math.round(90 + p)}° to go</b>`, ok); }
}
// ---------------- main loop ----------------
let tLive = 0, tTrack = 0, tPose = 0;
function loop(t) {
  requestAnimationFrame(loop);
  if (st.screen !== 'cam' || !video.videoWidth) return;
  if (st.mode === 'guide' && t - tTrack > 75) { tTrack = t; trackStep(); }
  if (st.mode === 'guide') autoZoomStep();
  if (st.mode === 'move' && st.move && st.move.check && t - tLive > 140) moveCheck();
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
    // keep the whole visible frame; the guided composition becomes a reversible crop
    const vr = viewRect(), guided = st.mode === 'guide' && st.tr && st.tr.trusted && !st.tr.lost && !set.fullres;
    const c = captureRegion(vr);
    let crop = null;
    if (guided) {
      const r = st.tr.region; let x = (r.x - vr.x) / vr.w; const w = r.w / vr.w;
      if (st.mirror) x = 1 - x - w;
      crop = { x: clamp(x, 0, 1 - Math.min(1, w)), y: clamp((r.y - vr.y) / vr.h, 0, 1 - Math.min(1, r.h / vr.h)), w: Math.min(1, w), h: Math.min(1, r.h / vr.h), i: 'guided' };
      if (crop.w > 0.97 && crop.h > 0.97) crop = null;
    }
    const ev = caps.exposureCompensation ? 0 : st.ev;
    exitGuide();
    let recId = null;
    try { const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.94)); recId = await store.add({ blob, thumb: scaledThumb(c), t: Date.now(), w: c.width, h: c.height, original: true }); $('#lastThumb').src = scaledThumb(c); $('#lastThumb').hidden = false; } catch (e) { console.warn('autosave failed', e); }
    openEditor(c, { exposure: ev, recId, saved: false, crop, t: Date.now() });
  } finally { st.capturing = false; }
}

function scaledThumb(c) { const k = 300 / Math.max(c.width, c.height), t = document.createElement('canvas'); t.width = Math.round(c.width * k); t.height = Math.round(c.height * k); t.getContext('2d').drawImage(c, 0, 0, t.width, t.height); return t.toDataURL('image/jpeg', 0.8); }
// ---------------- gestures on viewfinder ----------------
const ptrs = new Map(); let g0 = null;
vf.addEventListener('pointerdown', (e) => { vf.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY }); g0 = { dz: st.dz, ev: st.ev, d: ptrDist(), moved: false }; });
vf.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId); if (!p) return; p.x = e.clientX; p.y = e.clientY;
  if (ptrs.size === 2 && st.mode !== 'guide') {
    const d = ptrDist(); if (!g0.d) return; g0.moved = true;
    if (hw.mode === 'virtual') {
      g0.hw = g0.hw ?? hw.disp; const want = g0.hw * g0.dz * d / g0.d;
      const hz = clamp(want, hw.min, hw.max); st.dz = clamp(want / hz, 1, 10);
      if (Math.abs(hz - hw.disp) > 0.02 && !st.pinchBusy) { st.pinchBusy = true; applyHw(hz).finally(() => { st.pinchBusy = false; markZoom(); }); }
    } else st.dz = clamp(g0.dz * d / g0.d, 1, 10);
    positionVideo(); markZoom();
  }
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
  if (st.cam === 'coach' && st.mode === 'live' && st.scan?.shots[0] && performance.now() - st.scan.t < 6000 && st.scan.hwZoom === hw.zoom && st.dz === 1) { const q = rectB(st.scan.shots[0].crop); if (bx >= q.x && bx <= q.x + q.w && by >= q.y && by <= q.y + q.h) return startGuide(0); }
  if (caps.pointsOfInterest || (caps.focusMode && caps.focusMode.includes('single-shot'))) st.focus = { x: bx, y: by, t: performance.now() };
  const [fx, fy] = b2f(bx, by);
  if (caps.pointsOfInterest || caps.focusMode) camTrack.applyConstraints({ advanced: [{ pointsOfInterest: [{ x: fx, y: fy }], focusMode: 'single-shot', exposureMode: 'continuous' }] }).catch(() => {});
});
vf.addEventListener('pointercancel', (e) => ptrs.delete(e.pointerId));
function ptrDist() { const a = [...ptrs.values()]; return a.length === 2 ? Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y) : 0; }
let evT;
function applyEV() {
  positionVideo();
  if (caps.exposureCompensation) { clearTimeout(evT); evT = setTimeout(() => camTrack.applyConstraints({ advanced: [{ exposureCompensation: clamp(st.ev, caps.exposureCompensation.min, caps.exposureCompensation.max) }] }).catch(() => {}), 60); }
}

// ---------------- camera controls ----------------
$('#btnStart').onclick = async () => {
  await askMotion();
  if (!navigator.mediaDevices?.getUserMedia) { $('#startNote').textContent = 'Camera needs HTTPS. Open this app from its https:// address in Safari.'; return; }
  try {
    loader('Starting camera…');
    await openCamera(); show('cam'); layout();
    await discoverLenses(); await setupLenses(); if (!stream) await openCamera(); layout();
    loader('');
    warmAI(false).catch((e) => console.warn(e));
    refreshThumb();
  } catch (e) { loader(''); $('#startNote').textContent = 'Camera blocked: ' + (e.message || e) + '. Allow camera access in Settings › Safari › Camera.'; }
};
$('#btnShutter').onclick = () => {
  if (set.nativeCapture && (st.mode === 'live' || (st.mode === 'guide' && st.tr && st.tr.trusted))) {
    const region = st.mode === 'guide' ? { ...st.tr.region } : viewRect();
    st.native = { ar: st.ar, guided: st.mode === 'guide', ref: imgData(grab(360, undefined, document.createElement('canvas'))), region, disp: hw.disp, mirror: st.mirror, ev: caps.exposureCompensation ? 0 : st.ev, title: st.target?.title };
    $('#nativeIn').setAttribute('capture', st.mirror ? 'user' : 'environment');
    $('#nativeIn').click(); return;
  }
  capture();
};
window.addEventListener('focus', () => setTimeout(async () => { const t = stream && stream.getVideoTracks()[0]; if (st.screen === 'cam' && (!t || t.muted || t.readyState === 'ended')) { try { await openCamera(hw.mode === 'virtual' ? lenses.virtual?.id : hw.lensId); if (hw.mode === 'virtual') await applyHw(hw.disp); } catch (err) {} } }, 500));
$('#nativeIn').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || !st.native) return;
  const N = st.native; st.native = null;
  loader('Applying your framing to the iPhone photo…');
  try {
    const c = await blobToCanvas(f);
    // find the guided framing inside the native photo (the native camera opens at 1×)
    const t = new Tracker(); t.init(N.ref, N.region);
    // scale between the live view and the native photo from their focal lengths (iPhone main lens ≈ 26 mm)
    let f35 = null; try { f35 = readFocal35(new Uint8Array(await f.slice(0, 131072).arrayBuffer())); } catch (err) {}
    const ref = f35 && f35 >= 21 && f35 <= 29 ? f35 : 26; // native 1× = the live main lens
    const s = (f35 || ref) / (ref * (N.disp || 1)), r = N.region, cx = (r.x + r.w / 2 - 0.5) * s + 0.5, cy = (r.y + r.h / 2 - 0.5) * s + 0.5;
    const small = imgData(scaled(c, 480));
    const res = t.locate(small, { x: cx - (r.w * s) / 2, y: cy - (r.h * s) / 2, w: r.w * s, h: r.h * s });
    let crop = null;
    if (res && res.conf > 0.5) {
      // keep the shape: if the framing pokes outside the photo, shrink both sides together around its centre
      const q = res.region, qcx = q.x + q.w / 2, qcy = q.y + q.h / 2;
      const qh = (q.w * c.width) / (c.height * (N.ar || 0.75)); // exact chosen aspect in the native photo
      const k = Math.min(1, 1 / q.w, 1 / qh, (2 * Math.min(qcx, 1 - qcx)) / q.w, (2 * Math.min(qcy, 1 - qcy)) / qh);
      const w = q.w * k, h = qh * k;
      if (k > 0.6) crop = { x: clamp(qcx - w / 2, 0, 1 - w), y: clamp(qcy - h / 2, 0, 1 - h), w, h, i: N.guided ? 'guided' : 'view' };
    }
    const blob = f; let recId = null;
    try { recId = await store.add({ blob, thumb: scaledThumb(c), t: Date.now(), w: c.width, h: c.height, original: true }); } catch (err) {}
    exitGuide(); loader('');
    if (!crop) toast('Could not match the framing — the full photo is open; try Recompose.', 3500);
    openEditor(c, { recId, crop, exposure: N.ev, t: Date.now() });
  } catch (err) { loader(''); toast('Could not open the iPhone photo'); }
};
$('#btnScan').onclick = () => scan();
$('#btnCancel').onclick = () => exitGuide();
$('#btnAspect').onclick = () => { set.aspect = (set.aspect + 1) % ASPECTS.length; st.ar = ASPECTS[set.aspect][1]; saveSet(); exitGuide(); layout(); toast(ASPECTS[set.aspect][0], 900); };
$('#btnGrid').onclick = () => { set.grid = (set.grid + 1) % GRIDS.length; saveSet(); drawGrid(); toast(GRIDS[set.grid], 900); };
$('#btnTorch').onclick = async () => { st.torch = !st.torch; $('#btnTorch').classList.toggle('on', st.torch); await camTrack.applyConstraints({ advanced: [{ torch: st.torch }] }).catch(() => toast('Torch not available')); };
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
$('#shotClose').onclick = () => exitGuide();
$('#pill').onclick = () => { if (st.cam === 'pose') openPoseSheet(); };
$('#pill').style.pointerEvents = 'auto';
document.addEventListener('click', (e) => { // close sheets when tapping outside
  for (const id of ['#toolSheet']) { const s = $(id); if (!s.hidden && !s.contains(e.target) && !e.target.closest('#btnTools')) s.hidden = true; }
}, true);
$('#btnTimer em').textContent = set.timer ? set.timer + 's' : ''; $('#btnTimer').classList.toggle('on', !!set.timer);
window.addEventListener('resize', () => { if (st.screen === 'cam') layout(); });
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || st.screen !== 'cam') return;
  await sleep(600);
  const t = stream && stream.getVideoTracks()[0];
  if (!t || t.readyState === 'ended' || t.muted) {
    try {
      await openCamera(hw.mode === 'virtual' ? lenses.virtual?.id : hw.lensId);
      if (hw.mode === 'virtual') await applyHw(hw.disp);
      markZoom();
    } catch (e) {}
  }
});

// ---------------- editor ----------------
let ed = null, E = null;
const edCanvas = $('#edCanvas'), glc = document.createElement('canvas');
glc.addEventListener('webglcontextlost', (e) => e.preventDefault());
glc.addEventListener('webglcontextrestored', () => { try { const src = ed && ed.src; ed = new Editor(glc); if (src) ed.setImage(src); if (E) renderPreview(); } catch (err) { toast('Editor restarted'); } });
async function openEditor(canvas, init = {}) {
  show('edit');
  if (!ed) ed = new Editor(glc);
  E = { orig: canvas, ev: init.exposure || 0, params: { ...(init.params || {}) }, look: init.look || 'Natural', frame: init.frame || 'None', caption: init.caption || '', hist: [], fut: [], tab: init.tab || 'looks', rec: null, crop: init.crop || null, recId: init.recId ?? null, editId: init.editId ?? null, saved: !!init.saved, t: init.t || Date.now(), cache: null };
  E.guided = init.crop && init.crop.i === 'guided' ? init.crop : null;
  if (E.crop) applyCrop(); else ed.setImage(canvas);
  for (const x of $('#edTabs').children) x.classList.toggle('on', x.dataset.tab === E.tab);
  renderPreview(); renderTab(E.tab);
}
const P_ = () => ({ ...E.params, exposure: (E.params.exposure || 0) + E.ev }); // capture EV is kept separately from looks
function previewSize() {
  const s = $('#edStage').getBoundingClientRect();
  const k = Math.min((s.width - 28) / ed.w, (s.height - 16) / ed.h);
  return { w: Math.max(1, Math.round(ed.w * k * dpr)), h: Math.max(1, Math.round(ed.h * k * dpr)) };
}
function showOut(out) {
  edCanvas.width = out.width; edCanvas.height = out.height;
  edCanvas.getContext('2d').drawImage(out, 0, 0);
  const s = $('#edStage').getBoundingClientRect(), fit = Math.min((s.width - 28) / out.width, (s.height - 16) / out.height);
  edCanvas.style.width = out.width * fit + 'px'; edCanvas.style.height = out.height * fit + 'px';
}
let rq = 0;
function renderPreview() {
  cancelAnimationFrame(rq);
  rq = requestAnimationFrame(() => { const p = previewSize(); ed.render(P_(), p.w, p.h); showOut(E.frame === 'None' ? glc : composeFrame(glc, E.frame, E.caption)); scheduleCache(); });
}
// build the full-resolution JPEG quietly while the user looks, so Save can open the share sheet instantly
let cacheT = 0;
const cacheKey = () => JSON.stringify({ p: P_(), f: E.frame, c: E.caption, k: E.crop, w: ed.w, h: ed.h });
function scheduleCache() {
  clearTimeout(cacheT);
  cacheT = setTimeout(() => {
    if (!E || st.screen !== 'edit') return;
    const key = cacheKey(); if (E.cache && E.cache.key === key) return;
    try {
      const out = ed.export(P_(), E.frame, E.caption, 4096), w = out.width, h = out.height;
      out.toBlob(async (b) => { if (!b || !E || cacheKey() !== key) return; const bytes = addExif(new Uint8Array(await b.arrayBuffer()), w, h, new Date(E.t)); E.cache = { key, blob: new Blob([bytes], { type: 'image/jpeg' }), w, h, thumb: scaledThumb(out) }; }, 'image/jpeg', 0.93);
    } catch (e) { console.warn(e); }
  }, 900);
}
const snap = () => JSON.stringify({ p: E.params, l: E.look, f: E.frame, c: E.crop });
function pushHist() { E.hist.push(snap()); if (E.hist.length > 60) E.hist.shift(); E.fut = []; }
function restore(str) {
  const o = JSON.parse(str), cropChanged = JSON.stringify(o.c) !== JSON.stringify(E.crop);
  E.params = o.p; E.look = o.l; E.frame = o.f; E.crop = o.c;
  if (cropChanged) applyCrop(false); else renderPreview();
  renderTab(E.tab);
}
$('#edUndo').onclick = () => { if (!E.hist.length) return; E.fut.push(snap()); restore(E.hist.pop()); };
$('#edRedo').onclick = () => { if (!E.fut.length) return; E.hist.push(snap()); restore(E.fut.pop()); };
$('#edTabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; for (const x of $('#edTabs').children) x.classList.toggle('on', x === b); renderTab(b.dataset.tab); };
// press & hold to compare with the original (same frame, same size)
edCanvas.addEventListener('pointerdown', () => { $('#cmp').hidden = false; const p = previewSize(); ed.render({ rot: E.params.rot || 0 }, p.w, p.h); showOut(E.frame === 'None' ? glc : composeFrame(glc, E.frame, E.caption)); });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) edCanvas.addEventListener(ev, () => { if (!$('#cmp').hidden) { $('#cmp').hidden = true; renderPreview(); } });

let activeAdj = 'exposure';
function renderTab(tab) {
  E.tab = tab;
  const P = $('#edPanel');
  if (tab === 'looks') {
    P.innerHTML = '<div class="looks" id="looks"></div>';
    const box = $('#looks');
    const tw = 66 * dpr, th = Math.max(1, Math.round(tw * ed.h / ed.w));
    const auto = ed.auto();
    for (const [name, prm] of LOOKS) {
      const b = document.createElement('button'); if (E.look === name) b.className = 'on';
      const lp = prm || auto;
      ed.render({ ...lp, exposure: (lp.exposure || 0) + E.ev }, Math.round(tw), th);
      b.innerHTML = `<img src="${glc.toDataURL('image/jpeg', 0.7)}" alt=""><span>${name}</span>`;
      b.onclick = () => { pushHist(); E.look = name; E.params = { ...(prm || auto), rot: E.params.rot || 0, blur: E.params.blur || 0 }; renderPreview(); for (const x of box.children) x.classList.toggle('on', x === b); };
      box.appendChild(b);
    }
    renderPreview();
  } else if (tab === 'adjust') {
    P.innerHTML = `<div class="chips" id="adjChips">${SLIDERS.map(([k, n]) => `<button data-k="${k}" class="${k === activeAdj ? 'on' : ''}">${n}</button>`).join('')}</div><div class="adj"><div class="row"><input type="range" id="adjR" step="0.01"><output id="adjO"></output></div><button id="lvlBtn" class="ghost" style="margin-top:6px">Auto-level horizon</button></div>`;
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
function scaled(src, L) { const k = L / Math.max(src.width, src.height), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(src.width * k)); c.height = Math.max(1, Math.round(src.height * k)); c.getContext('2d').drawImage(src, 0, 0, c.width, c.height); return c; }
async function makeMask() {
  try {
    $('#edBusy').hidden = false;
    await warmAI(true);
    const m = await ai.mask(imgData(scaled(ed.src, 512)));
    let s = 0; if (m) for (const v of m.data) s += v;
    if (!m || s / m.data.length < 0.02) toast('Portrait blur works when there is a person in the photo.');
    else ed.setMask(m);
  } catch (e) { toast('Portrait blur unavailable'); }
  $('#edBusy').hidden = true;
}
async function analyzePhoto(src, ars) {
  await warmAI(true);
  return ai.scan({ big: imgData(scaled(src, 640)), small: imgData(scaled(src, 320)), ars, max: 8, minCropW: clamp(700 / Math.min(src.width, src.height), 0.15, 0.7), sensors: {} });
}
async function recompose() {
  const P = $('#edPanel');
  try {
    if (!E.rec) {
      $('#edBusy').hidden = false;
      const pa = E.orig.width / E.orig.height;
      const r = await analyzePhoto(E.orig, [pa < 1 ? 3 / 4 : 4 / 3, 4 / 5, 1, pa < 1 ? 9 / 16 : 16 / 9]);
      E.rec = { ...r, big: scaled(E.orig, 480) };
      $('#edBusy').hidden = true;
    }
    if (E.tab !== 'recompose') return;
    const { shots, big, advice, moves, tilt } = E.rec;
    const note = [moves[0]?.text, advice.slice(-1)[0]?.text, tilt && Math.abs(tilt.deg) > 0.7 && tilt.conf > 0.4 ? `Tilted ${Math.abs(tilt.deg).toFixed(1)}° — try Auto-level in Adjust.` : ''].filter(Boolean).join(' ');
    P.innerHTML = `<div class="looks" id="recList"></div><p class="rec" style="margin-top:8px">${esc(note)}</p>`;
    const box = $('#recList');
    const add = (name, crop, i) => {
      const b = document.createElement('button'); if ((!E.crop && !crop) || (E.crop && crop && E.crop.i === i)) b.className = 'on';
      const c = document.createElement('canvas'); const r = crop || { x: 0, y: 0, w: 1, h: 1 }; const k = 132 / Math.max(r.w * big.width, r.h * big.height);
      c.width = Math.max(1, Math.round(r.w * big.width * k)); c.height = Math.max(1, Math.round(r.h * big.height * k));
      c.getContext('2d').drawImage(big, r.x * big.width, r.y * big.height, r.w * big.width, r.h * big.height, 0, 0, c.width, c.height);
      b.innerHTML = `<img src="${c.toDataURL('image/jpeg', 0.75)}" alt="" style="height:86px;width:auto;max-width:120px"><span>${esc(name)}</span>`;
      b.onclick = () => { pushHist(); E.crop = crop ? { ...crop, i } : null; applyCrop(true); for (const x of box.children) x.classList.toggle('on', x === b); };
      box.appendChild(b);
    };
    add('Original', null, -1);
    if (E.guided) add('Your guided shot', E.guided, 'guided');
    shots.forEach((s, i) => add(`${s.title} · ${arName(s.ar)}`, s.crop, i));
  } catch (e) { console.error(e); P.innerHTML = '<p class="rec">Could not analyze this photo.</p>'; $('#edBusy').hidden = true; }
}
const arName = (a) => ({ 0.75: '3:4', 1.3333: '4:3', 0.8: '4:5', 1: '1:1', 0.5625: '9:16', 1.7778: '16:9', 1.5: '3:2', 0.6667: '2:3' })[Math.round(a * 10000) / 10000] || '';
function applyCrop() {
  const o = E.orig, r = E.crop;
  if (!r) ed.setImage(o);
  else {
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(r.w * o.width)); c.height = Math.max(1, Math.round(r.h * o.height));
    c.getContext('2d').drawImage(o, r.x * o.width, r.y * o.height, c.width, c.height, 0, 0, c.width, c.height);
    ed.setImage(c);
  }
  E.maskTried = false; if (E.params.blur) makeMask().then(renderPreview);
  renderPreview();
}
async function autoLevel() {
  $('#edBusy').hidden = false;
  try {
    const r = E.rec || await analyzePhoto(ed.src, [ed.w / ed.h]);
    const t = r.tilt;
    if (t && t.conf > 0.3 && Math.abs(t.deg) > 0.3 && Math.abs(t.deg) < 15) { pushHist(); E.params.rot = (-t.deg * Math.PI) / 180; renderPreview(); renderTab('adjust'); toast(`Straightened ${Math.abs(t.deg).toFixed(1)}°`); }
    else toast('Already level — no strong horizon or verticals found.');
  } catch (e) { toast('Could not level'); }
  $('#edBusy').hidden = true;
}
$('#edClose').onclick = async () => {
  const msg = E.saved ? 'Delete this photo (and its original) from Your shots?' : 'Delete this capture? It will be removed from Your shots.';
  if (!(await ask(msg))) return;
  for (const id of [E.recId, E.editId]) if (id != null) { try { await store.del(id); } catch (e) {} }
  refreshThumb();
  backToCam();
};
$('#edKeep').onclick = () => backToCam();
function releaseEditor() { try { if (E && E.orig) { E.orig.width = 0; E.orig.height = 0; } if (E) E.cache = null; } catch (e) {} }
function backToCam() {
  releaseEditor(); if (stream) { show('cam'); layout(); } else show('start'); }

// save (replaces the auto-saved original with the edited photo)
async function toJpeg(canvas, q = 0.93) { return new Promise((r) => canvas.toBlob(r, 'image/jpeg', q)); }
function thumbOf(c) { return scaled(c, 300).toDataURL('image/jpeg', 0.8); }
// Save: everything up to the share sheet runs synchronously inside the tap, so iOS allows it —
// one tap on Save → "Save Image". The untouched original stays in the app; the edit is a separate photo.
$('#edSave').onclick = () => {
  let out, blob, W, H, thumb;
  const key = cacheKey();
  if (E.cache && E.cache.key === key) { blob = E.cache.blob; W = E.cache.w; H = E.cache.h; thumb = E.cache.thumb; }
  else try {
    out = ed.export(P_(), E.frame, E.caption, 4096); W = out.width; H = out.height; thumb = scaledThumb(out);
    blob = new Blob([addExif(dataURLBytes(out.toDataURL('image/jpeg', 0.93)), W, H, new Date(E.t))], { type: 'image/jpeg' });
  } catch (e) { console.error(e); toast('Save failed: ' + e.message); return; }
  const file = new File([blob], `vantage-${Date.now()}.jpg`, { type: 'image/jpeg' });
  let shared = false;
  if (set.shareOnSave !== false && navigator.canShare && navigator.canShare({ files: [file] })) { shared = true; navigator.share({ files: [file] }).catch(() => {}); }
  const rec = { blob, thumb, t: E.t || Date.now(), w: W, h: H, edited: true, sourceId: E.recId, crop: E.crop, params: E.params, look: E.look, frame: E.frame, caption: E.caption, ev: E.ev };
  if (E.editId != null) rec.id = E.editId;
  store.put(rec).then(async (id) => {
    E.editId = id; E.saved = true;
    if (E.recId != null) { try { const o = await store.get(E.recId); if (o && !o.hidden) { o.hidden = true; await store.put(o); } } catch (e) {} }
    $('#lastThumb').src = thumb; $('#lastThumb').hidden = false;
  }).catch((e) => toast('Could not store in the app: ' + e.message));
  renderPreview();
  savedSheet(blob, shared);
};
function savedSheet(blob, shared) {
  const P = $('#edPanel');
  P.innerHTML = `<div class="adj" style="text-align:center"><p style="margin:6px 0 12px">Saved in Vantage ✓${shared ? ' — choose “Save Image” to add it to Photos' : ''}</p><div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap"><button id="shareBtn" class="primary">Save to Photos / Share</button><button id="doneBtn" class="ghost">Back to camera</button></div><p class="fine" style="margin:10px auto 0">In the share sheet choose “Save Image”.</p></div>`;
  $('#shareBtn').onclick = () => shareBlob(blob);
  $('#doneBtn').onclick = backToCam;
}
async function shareBlob(blob) {
  const file = new File([blob], `vantage-${Date.now()}.jpg`, { type: 'image/jpeg' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file] }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  // fallback: show the image full screen so it can be long-pressed → "Save to Photos"
  const url = URL.createObjectURL(blob);
  const v = $('#galView'); $('#galImg').src = url; v.hidden = false; show('gallery'); v.dataset.url = url;
  toast('Long-press the photo and choose “Save to Photos”', 4000);
}

// ---------------- gallery ----------------
async function refreshThumb() { try { const a = (await store.all()).filter((x) => !x.hidden); $('#lastThumb').src = a[0] ? a[0].thumb : ''; $('#lastThumb').hidden = !a[0]; } catch (e) {} }
let galCur = null;
function setGalImg(blob) { const v = $('#galView'); if (v.dataset.url) URL.revokeObjectURL(v.dataset.url); const u = blob ? URL.createObjectURL(blob) : ''; v.dataset.url = u; $('#galImg').src = u; }
async function openGallery() {
  show('gallery');
  const g = $('#galGrid'); g.innerHTML = '';
  let items = [];
  try { items = await store.all(); } catch (e) {}
  items = items.filter((it) => !it.hidden);
  if (!items.length) { g.innerHTML = '<p>No shots yet. Take one!</p>'; return; }
  for (const it of items) {
    const b = document.createElement('button'); b.innerHTML = `<img src="${it.thumb}" alt="">`;
    b.onclick = () => { galCur = it; setGalImg(it.blob); $('#galView').hidden = false; };
    g.appendChild(b);
  }
}
$('#btnGallery').onclick = openGallery;
$('#btnGalleryStart').onclick = openGallery;
$('#galBack').onclick = () => backToCam();
$('#galClose').onclick = () => { setGalImg(null); $('#galView').hidden = true; };
$('#galShare').onclick = () => galCur && shareBlob(galCur.blob);
$('#galDel').onclick = async () => {
  if (!galCur || !(await ask(galCur.sourceId != null ? 'Delete this photo and its original?' : 'Delete this photo?'))) return;
  await store.del(galCur.id); if (galCur.sourceId != null) { try { await store.del(galCur.sourceId); } catch (e) {} }
  setGalImg(null); $('#galView').hidden = true; openGallery(); refreshThumb();
};
async function blobToCanvas(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 4096 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}
$('#galEdit').onclick = async () => {
  if (!galCur) return;
  const it = galCur; let src = null;
  if (it.sourceId != null) { try { src = await store.get(it.sourceId); } catch (e) {} }
  setGalImg(null); $('#galView').hidden = true;
  if (src) openEditor(await blobToCanvas(src.blob), { recId: src.id, editId: it.id, saved: true, crop: it.crop, params: it.params, look: it.look, frame: it.frame, caption: it.caption, exposure: it.ev });
  else openEditor(await blobToCanvas(it.blob), { recId: it.id, saved: true });
};

// ---------------- import a photo ----------------
$('#fileIn').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  loader('Opening photo…');
  try { const c = await blobToCanvas(f); loader(''); openEditor(c, { tab: 'recompose' }); }
  catch (err) { loader(''); toast('Could not open that photo'); }
  e.target.value = '';
};

// ---------------- boot ----------------
requestAnimationFrame(loop);
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((r) => r.update()).catch(() => {});
  // a new version finished installing → reload into it, but only when not in the middle of something
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (reloaded) return; if (st.screen === 'start') { reloaded = true; location.reload(); } else st.updateReady = true; });
}
document.addEventListener('visibilitychange', () => { if (document.hidden && st.updateReady && st.screen !== 'edit') location.reload(); });
try { navigator.storage?.persist?.(); } catch (e) {}
if (!window.isSecureContext) $('#startNote').textContent = 'Open this app over https:// for camera access.';
window.__vantage = { st, set, scan, startGuide, capture, openEditor, ai, get E() { return E; } };
