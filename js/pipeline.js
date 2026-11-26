// The full "photographer" pipeline: perception → analysis → shots + moves.
// Runs in a Web Worker (preferred) or on the main thread as a fallback.
import { initAI, perceive, classifyRegion, aiReady, poseOf, personMask, personPoses } from './ai.js';
import { analyze, compose, sceneAdvice, labelSubjects, suggestMoves } from './engine.js';
export { initAI, aiReady, poseOf, personMask, personPoses };

const slim = (s) => ({ crop: s.crop, title: s.title, tip: s.tip, kind: s.kind, final: s.final, point: s.point, ar: s.ar });
const same = (a, b) => Math.abs(a.x - b.x) < 0.04 && Math.abs(a.y - b.y) < 0.04 && Math.abs(a.w - b.w) < 0.05;

// a = { big: ImageData(~640), small: ImageData(~320), ar | ars, minCropW, sensors, max }
export async function scanFrame(a) {
  const t0 = Date.now();
  const ai = await perceive(a.big);
  const A = analyze(a.small, ai);
  labelSubjects(A, (b) => classifyRegion(a.big, b));
  const ars = a.ars || [a.ar || 3 / 4];
  let shots = [];
  for (const ar of ars) shots.push(...compose(A, { ar, max: a.max || 6, minCropW: a.minCropW || 0 }).map((s) => ({ ...s, ar })));
  shots.sort((x, y) => y.final - x.final);
  const out = [];
  for (const s of shots) { if (out.some((o) => same(o.crop, s.crop))) continue; out.push(slim(s)); if (out.length >= (a.max || 6)) break; }
  const moves = suggestMoves(A, a.sensors || {}, out);
  const ids = new Set(moves.map((m) => m.id));
  const advice = sceneAdvice(A, a.sensors || {}).filter((x) => !ids.has(x.k) && !(x.k === 'level' && ids.has('keystone')));
  // front camera: the preview is a mirror, so every left/right word must flip
  if (a.mirror) {
    const flip = (t) => t.replace(/\b(left|right)\b/g, (m) => (m === 'left' ? 'right' : 'left'));
    for (const x of out) { x.title = flip(x.title); x.tip = flip(x.tip); }
    for (const m of moves) { m.text = flip(m.text); if (m.icon === 'left' || m.icon === 'right') m.icon = m.icon === 'left' ? 'right' : 'left'; }
    for (const x of advice) x.text = flip(x.text);
  }
  return {
    shots: out, moves, advice, sceneType: A.sceneType, indoor: A.indoor,
    tilt: A.tilt, faces: ai.faces.length, people: A.persons.length, ms: Date.now() - t0,
  };
}
