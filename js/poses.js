// Pose library: parametric mannequins + live pose matching.
// Angles are absolute screen angles from "straight down" (0) — positive = outward/up,
// person's LEFT side is drawn on screen-right (subject faces the camera).

const D = (a) => (a * Math.PI) / 180;
const LEN = { torso: 2.6, neck: 0.9, head: 0.55, sh: 0.95, hip: 0.6, ua: 1.45, fa: 1.35, th: 1.95, shin: 1.9 };

function figure(p = {}, ox = 0, oy = 0, sc = 1) {
  const q = { lean: 0, head: 0, lA: [8, 5], rA: [8, 5], lL: [4, 0], rL: [4, 0], thK: 1, shK: 1, turn: 0, ...p };
  const u = [Math.sin(D(q.lean)), -Math.cos(D(q.lean))], r = [Math.cos(D(q.lean)), Math.sin(D(q.lean))];
  const add = (a, b, k) => [a[0] + b[0] * k, a[1] + b[1] * k];
  const dirL = (a) => [Math.sin(D(a)), Math.cos(D(a))], dirR = (a) => [-Math.sin(D(a)), Math.cos(D(a))];
  const hipC = [0, 0];
  const neck = add(hipC, u, LEN.torso);
  const tw = 1 - 0.45 * q.turn;
  const lSh = add(neck, r, LEN.sh * tw), rSh = add(neck, r, -LEN.sh * tw);
  const lHip = add(hipC, r, LEN.hip * tw), rHip = add(hipC, r, -LEN.hip * tw);
  const hu = [Math.sin(D(q.lean + q.head)), -Math.cos(D(q.lean + q.head))];
  const head = add(neck, hu, LEN.neck);
  const lEl = add(lSh, dirL(q.lA[0]), LEN.ua), lWr = add(lEl, dirL(q.lA[1]), LEN.fa);
  const rEl = add(rSh, dirR(q.rA[0]), LEN.ua), rWr = add(rEl, dirR(q.rA[1]), LEN.fa);
  const lKn = add(lHip, dirL(q.lL[0]), LEN.th * q.thK), lAn = add(lKn, dirL(q.lL[1]), LEN.shin * q.shK);
  const rKn = add(rHip, dirR(q.rL[0]), LEN.th * q.thK), rAn = add(rKn, dirR(q.rL[1]), LEN.shin * q.shK);
  const T = (pt) => [ox + pt[0] * sc, oy + pt[1] * sc];
  const k = { head, neck, lSh, rSh, lHip, rHip, lEl, lWr, rEl, rWr, lKn, lAn, rKn, rAn };
  for (const n in k) k[n] = T(k[n]);
  k.sc = sc; k.q = q;
  return k;
}

// ---- library ----
const S = (name, cat, tip, p) => ({ name, cat, tip, figs: [{ p }] });
const C = (name, cat, tip, a, b, gap = 1.1, extra = {}) => ({ name, cat, tip, figs: [{ p: a, dx: gap, ...(extra.a || {}) }, { p: b, dx: -gap, ...(extra.b || {}) }] });
const BASE = [
  S('Natural stand', 'Standing', 'Relax the shoulders, weight on one leg.', { lA: [8, 5], rA: [8, 5] }),
  S('Hand on hip', 'Standing', 'Make a triangle with the arm — it slims the waist.', { lA: [42, -55], rA: [8, 4], lean: 3, rL: [2, 0], lL: [8, 0] }),
  S('Both hands on hips', 'Standing', 'Chin slightly down, confident stance.', { lA: [42, -55], rA: [42, -55], lL: [9, 0], rL: [9, 0] }),
  S('Arms crossed', 'Standing', 'Relax the face so it reads confident, not closed.', { lA: [14, -98], rA: [14, -92] }),
  S('Hands in pockets', 'Standing', 'Thumbs out, shoulders loose.', { lA: [18, -14], rA: [18, -14] }),
  S('Contrapposto', 'Standing', 'Shift weight to one hip — the classic sculpture pose.', { lean: 4, head: -5, lA: [10, 4], rA: [25, -48], lL: [9, 0], rL: [-3, 6] }),
  S('Crossed ankles', 'Standing', 'Cross one foot in front; very relaxed.', { lL: [-7, 2], rL: [5, -3], lA: [8, 5], rA: [18, -14] }),
  S('Hand in hair', 'Standing', 'Lift the elbow high; look slightly away.', { rA: [140, -168], lA: [10, 5], head: 6 }),
  S('Thinking', 'Standing', 'Hand to chin, eyes away from the lens.', { rA: [14, -158], lA: [22, -88], head: 4 }),
  S('Wave', 'Standing', 'Open palm, real smile.', { rA: [98, 172], lA: [8, 5] }),
  S('Victory', 'Standing', 'Arms high, chin up — big energy.', { lA: [152, 168], rA: [152, 168], lL: [10, 0], rL: [10, 0] }),
  S('Over the shoulder', 'Standing', 'Turn the body away, face back to the camera.', { turn: 0.8, head: 14, lA: [6, 3], rA: [6, 3] }),
  S('Jacket on shoulder', 'Standing', 'Hook the jacket on two fingers behind you.', { rA: [125, -150], lA: [18, -14] }),
  S('Hands clasped', 'Standing', 'Soft hands in front, shoulders down.', { lA: [12, -42], rA: [12, -42] }),
  S('One hand pocket', 'Standing', 'Casual and easy — the default good pose.', { lA: [18, -14], rA: [8, 4], lean: -2 }),
  S('Power stance', 'Standing', 'Feet wide, hands on hips — strong and tall.', { lA: [42, -55], rA: [42, -55], lL: [16, 0], rL: [16, 0] }),
  S('Fashion step', 'Standing', 'Cross one foot over, hip out, chin down.', { lean: 3, head: 8, lA: [44, -58], rA: [8, 5], lL: [-3, -2], rL: [11, 3] }),
  S('Peace sign', 'Standing', 'Hand near the face, playful.', { rA: [30, -150], lA: [8, 5], head: -6 }),
  S('Pointing', 'Standing', 'Point at something in the scene — look at it.', { rA: [88, 88], lA: [8, 5], head: -8 }),
  S('Coffee in hand', 'Standing', 'Cup at chest height, look off-camera.', { lA: [10, -122], rA: [18, -14] }),
  S('Selfie arm', 'Standing', 'Phone arm up and out — angle from above.', { rA: [118, 128], lA: [8, 5], head: -6 }),
  S('Cozy hug', 'Standing', 'Arms wrapped across the chest, soft smile.', { lA: [25, -112], rA: [25, -112] }),
  S('Lean on wall', 'Standing', 'Shoulder against the wall, cross the outer leg.', { lean: -8, rA: [34, -38], lA: [18, -14], lL: [-5, 0], rL: [12, -6] }),
  S('Walking', 'Action', 'Walk slowly toward the camera, shoot many.', { lA: [4, -10], rA: [20, 12], lL: [6, 0], rL: [2, 18], head: 3 }),
  S('Running', 'Action', 'Arms bent at 90°, mid-stride.', { lA: [15, -95], rA: [-12, -78], lL: [10, -8], rL: [-4, 32], lean: 2 }),
  S('Jump', 'Action', 'Tuck the knees, shoot burst at the top.', { lA: [150, 165], rA: [150, 165], lL: [40, -48], rL: [40, -48], thK: 0.85 }),
  S('Twirl', 'Action', 'Arms out and spin — the dress/coat moves.', { lA: [98, 92], rA: [98, 92], head: 8 }),
  S('Dance', 'Action', 'One arm high, one low, hip pushed out.', { lA: [150, 160], rA: [60, 30], lean: 6, lL: [10, 0], rL: [-2, 10] }),
  S('Kick', 'Action', 'Lean back as the leg kicks out.', { lL: [62, 58], rL: [-3, 0], lean: -8, lA: [60, 40], rA: [40, 30] }),
  S('Side stretch', 'Action', 'Reach long over the head.', { lean: 14, lA: [160, 175], rA: [150, 172], lL: [8, 0], rL: [8, 0] }),
  S('Tree pose', 'Action', 'Foot on the inner thigh, hands up together.', { rL: [68, -130], lA: [170, 182], rA: [170, 182] }),
  S('Warrior II', 'Action', 'Wide stance, arms long, gaze over the front hand.', { lL: [36, 0], rL: [40, -4], lA: [90, 90], rA: [90, 90], head: -10 }),
  S('Chair sit', 'Sitting', 'Sit tall on the front of the chair, hands on lap.', { lL: [12, 0], rL: [12, 0], thK: 0.35, lA: [10, -30], rA: [10, -30] }),
  S('Legs crossed', 'Sitting', 'Cross the knees toward the camera side.', { lL: [-18, 8], rL: [12, 0], thK: 0.45, lA: [10, -32], rA: [14, -38] }),
  S('Elbows on knees', 'Sitting', 'Lean forward, hands together — intimate.', { lA: [4, -70], rA: [4, -70], lL: [18, 0], rL: [18, 0], thK: 0.32, head: 4 }),
  S('Cross-legged floor', 'Sitting', 'Sit on the floor, hands on knees.', { lL: [75, -72], rL: [75, -72], thK: 0.8, shK: 0.8, lA: [24, -18], rA: [24, -18] }),
  S('Knees hugged', 'Sitting', 'Pull the knees in, chin on them.', { lL: [160, 182], rL: [160, 182], thK: 0.6, shK: 0.8, lA: [30, -72], rA: [30, -72] }),
  S('Side sit', 'Sitting', 'Fold the legs to one side, lean on a hand.', { lL: [60, -20], rL: [70, -10], thK: 0.7, rA: [30, 10], lA: [20, -40], lean: -6 }),
  S('Step sit', 'Sitting', 'One leg long, one bent — relaxed on stairs.', { lL: [30, 10], rL: [20, 0], thK: 0.5, lean: 4, lA: [20, -10], rA: [14, -40] }),
  S('Chin on hand', 'Sitting', 'Elbow on the table, hand under the chin.', { rA: [5, -166], lA: [22, -88], thK: 0.35, lL: [12, 0], rL: [12, 0], head: 5 }),
  S('Sofa lounge', 'Sitting', 'Arms along the backrest, legs crossed.', { lean: -10, lA: [62, 12], rA: [62, 12], lL: [-18, 8], rL: [12, 0], thK: 0.45 }),
  S('Head tilt', 'Portrait', 'Tilt the head slightly, relax the jaw.', { head: 12 }),
  S('Framing the face', 'Portrait', 'Hands softly at the jawline — don\'t press.', { lA: [28, -160], rA: [28, -160] }),
  S('Both hands in hair', 'Portrait', 'Elbows wide and high, eyes to the lens.', { lA: [140, -170], rA: [140, -170] }),
  S('Chin rest', 'Portrait', 'Both hands under the chin, lean in.', { lA: [10, -170], rA: [10, -170] }),
  S('Collar touch', 'Portrait', 'Fingers on the collar — natural hand placement.', { rA: [25, -145], lA: [8, 5] }),
  S('Hat / glasses', 'Portrait', 'Adjust the hat or glasses mid-moment.', { rA: [130, -176], lA: [8, 5], head: -5 }),
  S('Look up', 'Portrait', 'Chin up, eyes to the sky — dreamy.', { lA: [8, 5], rA: [8, 5], lookUp: true }),
  S('Shoulder turn', 'Portrait', 'Turn the shoulders 45°, face to the camera.', { turn: 0.6, head: -6, lA: [10, 4], rA: [16, -20] }),
];
const COUPLES = [
  C('Side by side', 'Couples', 'Shoulders close, slight lean in.', { lean: -3 }, { lean: 3 }, 1.15),
  C('Arm around', 'Couples', 'Arm over the shoulder, other hand at the waist.', { rA: [76, -72], lean: -3 }, { lA: [40, -82], lean: 4 }, 1.05),
  C('Holding hands', 'Couples', 'Arms relaxed, hands joined between you.', { rA: [26, 10] }, { lA: [26, 10] }, 1.25),
  C('Forehead touch', 'Couples', 'Eyes closed, foreheads together.', { lean: -9, head: -12, rA: [30, -60] }, { lean: 9, head: 12, lA: [30, -60] }, 0.9),
  C('Back to back', 'Couples', 'Arms crossed, both looking to the camera.', { lA: [14, -98], rA: [14, -92], turn: 0.7 }, { lA: [14, -98], rA: [14, -92], turn: 0.7 }, 0.85),
  C('Cheek kiss', 'Couples', 'One kisses the cheek, the other smiles at the lens.', { head: -16, lean: -6, rA: [40, -70] }, { head: 8, lA: [12, 5] }, 0.82),
  C('Hug', 'Couples', 'Arms around each other, faces to the camera.', { rA: [52, -92], lean: -5 }, { lA: [52, -92], lean: 5 }, 0.72),
  C('Walk together', 'Couples', 'Walk toward the camera hand in hand.', { rA: [24, 10], lL: [6, 0], rL: [2, 18] }, { lA: [24, 10], lL: [2, 18], rL: [6, 0] }, 1.2),
  C('Sit together', 'Couples', 'Sit close, arm around the shoulders.', { rA: [72, -60], thK: 0.35, lL: [12, 0], rL: [12, 0] }, { thK: 0.35, lL: [12, 0], rL: [12, 0], lA: [10, -30], rA: [10, -30] }, 1.1),
  C('Twirl', 'Couples', 'One spins the other under the arm.', { rA: [150, 172] }, { lean: 12, lA: [150, 172], rA: [90, 80] }, 1.2),
  C('Piggyback', 'Couples', 'Hold the legs; rider hugs from behind.', { lA: [30, -62], rA: [30, -62] }, { lL: [62, 20], rL: [62, 20], lA: [30, -112], rA: [30, -112], thK: 0.8 }, 0, { b: { dy: -1.4 } }),
  C('Dip', 'Couples', 'Lead dips the partner back, both laughing.', { lean: 12, rA: [80, 40] }, { lean: 35, lA: [130, 160], rA: [60, 20] }, 0.9),
];
const GROUPS = [
  { name: 'Group line-up', cat: 'Groups', tip: 'Stagger heights, shoulders overlapping slightly.', figs: [{ p: { lean: -3 }, dx: 1.9 }, { p: {}, dx: 0, dy: -0.15 }, { p: { lean: 3 }, dx: -1.9 }] },
  { name: 'Arms around', 'cat': 'Groups', tip: 'Everyone arms around each other — real laughs.', figs: [{ p: { rA: [76, -72], lean: -4 }, dx: 1.7 }, { p: { lA: [76, -72], rA: [76, -72] }, dx: 0 }, { p: { lA: [76, -72], lean: 4 }, dx: -1.7 }] },
  { name: 'Jump together', cat: 'Groups', tip: 'Count to three, shoot burst.', figs: [{ p: { lA: [150, 165], rA: [150, 165], lL: [40, -48], rL: [40, -48], thK: 0.85 }, dx: 1.9, dy: -0.4 }, { p: { lA: [150, 165], rA: [150, 165], lL: [40, -48], rL: [40, -48], thK: 0.85 }, dx: 0, dy: -0.6 }, { p: { lA: [150, 165], rA: [150, 165], lL: [40, -48], rL: [40, -48], thK: 0.85 }, dx: -1.9, dy: -0.3 }] },
  { name: 'Sit & stand', cat: 'Groups', tip: 'Front row sits, back row stands — layered.', figs: [{ p: {}, dx: 1.2, dy: -0.4 }, { p: {}, dx: -1.2, dy: -0.4 }, { p: { thK: 0.35, lL: [12, 0], rL: [12, 0], lA: [10, -30], rA: [10, -30] }, dx: 0, dy: 0.9 }] },
];
function mirrorP(p) {
  const m = { ...p };
  m.lean = -(p.lean || 0); m.head = -(p.head || 0);
  m.lA = p.rA; m.rA = p.lA; m.lL = p.rL; m.rL = p.lL;
  for (const k of ['lA', 'rA', 'lL', 'rL']) if (m[k] === undefined) delete m[k];
  return m;
}
const isAsym = (p) => (p.lean || p.head || JSON.stringify(p.lA) !== JSON.stringify(p.rA) || JSON.stringify(p.lL) !== JSON.stringify(p.rL));
export const POSES = [];
for (const b of [...BASE, ...COUPLES, ...GROUPS]) {
  POSES.push(b);
  if (b.figs.some((f) => isAsym(f.p))) POSES.push({ ...b, name: b.name + ' · flipped', figs: b.figs.map((f) => ({ ...f, p: mirrorP(f.p), dx: -(f.dx || 0) })) });
}
POSES.forEach((p, i) => (p.id = i));
export const POSE_CATS = ['Standing', 'Sitting', 'Portrait', 'Action', 'Couples', 'Groups'];

// figures for a pose, placed in an arbitrary unit space, returns list of joint maps
export function poseFigures(pose, ox, oy, sc) {
  return pose.figs.map((f) => figure(f.p, ox + (f.dx || 0) * sc, oy + (f.dy || 0) * sc, sc));
}
function bounds(figs) {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const k of figs) for (const n of ['head', 'lWr', 'rWr', 'lAn', 'rAn', 'lEl', 'rEl', 'lKn', 'rKn', 'lSh', 'rSh']) {
    const [x, y] = k[n], r = n === 'head' ? LEN.head * k.sc : 0.3 * k.sc;
    x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r);
  }
  return { x0, y0, x1, y1 };
}
// fit pose into a box (px): returns figures in px
export function fitPose(pose, box) {
  const f0 = poseFigures(pose, 0, 0, 1), b = bounds(f0);
  const sc = Math.min(box.w / (b.x1 - b.x0), box.h / (b.y1 - b.y0));
  const ox = box.x + box.w / 2 - ((b.x0 + b.x1) / 2) * sc, oy = box.y + box.h - b.y1 * sc;
  return poseFigures(pose, ox, oy, sc);
}
export function figureSVG(k, opts = {}) {
  const s = k.sc, P = (n) => `${k[n][0].toFixed(1)},${k[n][1].toFixed(1)}`;
  const seg = (a, b, w) => `<path d="M${P(a)}L${P(b)}" stroke-width="${(w * s).toFixed(1)}"/>`;
  const torso = `<path d="M${P('lSh')}L${P('rSh')}L${P('rHip')}L${P('lHip')}Z" stroke-width="${(0.55 * s).toFixed(1)}"/>`;
  return `<g class="fig" stroke-linecap="round" stroke-linejoin="round">${seg('lHip', 'lKn', 0.82)}${seg('lKn', 'lAn', 0.62)}${seg('rHip', 'rKn', 0.82)}${seg('rKn', 'rAn', 0.62)}${torso}${seg('neck', 'head', 0.42)}${seg('lSh', 'lEl', 0.6)}${seg('lEl', 'lWr', 0.5)}${seg('rSh', 'rEl', 0.6)}${seg('rEl', 'rWr', 0.5)}<circle cx="${k.head[0].toFixed(1)}" cy="${k.head[1].toFixed(1)}" r="${(LEN.head * s).toFixed(1)}"/></g>`;
}
export function poseThumb(pose, size = 84) {
  const figs = fitPose(pose, { x: 6, y: 6, w: size - 12, h: size - 12 });
  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">${figs.map((f) => figureSVG(f)).join('')}</svg>`;
}

// ---- live matching (strict) ----
const SEGS = [
  { k: 'lA0', a: 11, b: 13, side: 'L', part: 'arm' }, { k: 'lA1', a: 13, b: 15, side: 'L', part: 'forearm' },
  { k: 'rA0', a: 12, b: 14, side: 'R', part: 'arm' }, { k: 'rA1', a: 14, b: 16, side: 'R', part: 'forearm' },
  { k: 'lL0', a: 23, b: 25, side: 'L', part: 'leg' }, { k: 'lL1', a: 25, b: 27, side: 'L', part: 'shin' },
  { k: 'rL0', a: 24, b: 26, side: 'R', part: 'leg' }, { k: 'rL1', a: 26, b: 28, side: 'R', part: 'shin' },
];
const MIRROR = [0, 4, 5, 6, 1, 2, 3, 8, 7, 10, 9, ...Array.from({ length: 22 }, (_, k) => { const i = k + 11; return i % 2 ? i + 1 : i - 1; })];
const NEUTRAL = { lA0: 8, lA1: 5, rA0: 8, rA1: 5, lL0: 4, lL1: 0, rL0: 4, rL1: 0 };
const tgtOf = (q) => ({ lA0: q.lA[0], lA1: q.lA[1], rA0: q.rA[0], rA1: q.rA[1], lL0: q.lL[0], lL1: q.lL[1], rL0: q.rL[0], rL1: q.rL[1] });
const vis = (p) => p && (p.visibility ?? 1) > 0.45;
const wrap = (d) => ((d + 540) % 360) - 180;

function matchFigure(q, lm, aspect, mirrored) {
  const T = tgtOf(q);
  const P = (i) => { // landmark in screen space, with sides swapped when the preview is mirrored
    const j = mirrored ? MIRROR[i] : i;
    const p = lm[j]; if (!p) return null;
    return { x: (mirrored ? 1 - p.x : p.x) * aspect, y: p.y, visibility: p.visibility };
  };
  let tot = 0, wsum = 0, worst = null, failed = false, seen = 0;
  for (const s of SEGS) {
    if ((s.part === 'leg' || s.part === 'shin') && q.thK < 0.6) continue; // seated legs are foreshortened
    const A = P(s.a), B = P(s.b);
    const wt = 1 + Math.min(2, Math.abs(T[s.k] - NEUTRAL[s.k]) / 35) + (s.part === 'arm' || s.part === 'forearm' ? 0.3 : 0);
    if (!vis(A) || !vis(B)) { if (wt > 1.6) failed = true; continue; }
    seen++;
    const dx = B.x - A.x, dy = B.y - A.y;
    const cur = (Math.atan2(s.side === 'L' ? dx : -dx, dy) * 180) / Math.PI;
    const diff = wrap(T[s.k] - cur);
    const sc = Math.max(0, Math.min(1, 1 - (Math.abs(diff) - 12) / 30));
    tot += sc * wt; wsum += wt;
    if (wt > 1.4 && Math.abs(diff) > 20) failed = true;
    if (!worst || Math.abs(diff) * wt > Math.abs(worst.diff) * worst.wt) worst = { ...s, diff, wt };
  }
  // torso lean & turn
  const ls = P(11), rs = P(12), lh = P(23), rh = P(24);
  if (vis(ls) && vis(rs) && vis(lh) && vis(rh)) {
    const sx = (ls.x + rs.x) / 2, sy = (ls.y + rs.y) / 2, hx = (lh.x + rh.x) / 2, hy = (lh.y + rh.y) / 2;
    const lean = (Math.atan2(sx - hx, hy - sy) * 180) / Math.PI, ld = lean - (q.lean || 0);
    const lw = 1 + Math.abs(q.lean || 0) / 8;
    const lsc = Math.max(0, Math.min(1, 1 - (Math.abs(ld) - 6) / 18));
    tot += lsc * lw; wsum += lw;
    if (Math.abs(q.lean || 0) > 6 && Math.abs(ld) > 12) failed = true;
    if (!worst || Math.abs(ld) * lw > Math.abs(worst.diff) * worst.wt) worst = { part: 'lean', diff: ld, wt: lw };
    const torso = Math.hypot(sx - hx, sy - hy) || 1, ratio = Math.abs(ls.x - rs.x) / torso, tgt = 0.73 * (1 - 0.45 * (q.turn || 0));
    if ((q.turn || 0) > 0.3) { const tsc = Math.max(0, Math.min(1, 1 - Math.abs(ratio - tgt) / 0.3)); tot += tsc * 1.5; wsum += 1.5; if (ratio > tgt + 0.25) { failed = true; worst = { part: 'turn', diff: 1, wt: 9 }; } }
  }
  // head tilt from the ear line (only when the pose asks for one)
  const e7 = P(7), e8 = P(8);
  if (Math.abs(q.head || 0) > 5 && vis(e7) && vis(e8) && Math.hypot(e7.x - e8.x, e7.y - e8.y) > 0.01) {
    const tilt = (Math.atan2(e7.y - e8.y, e7.x - e8.x) * 180) / Math.PI, hd = wrap(tilt - ((q.lean || 0) + q.head));
    const hw = 1.5, hsc = Math.max(0, Math.min(1, 1 - (Math.abs(hd) - 4) / 12));
    tot += hsc * hw; wsum += hw;
    if (Math.abs(hd) > 8) { failed = true; if (!worst || worst.wt < 3) worst = { part: 'head', diff: hd, wt: 3 }; }
  }
  // chin up: the nose rises toward/above the ear line
  if (q.lookUp) {
    const n = P(0);
    if (vis(n) && vis(e7) && vis(e8)) { const ed = Math.hypot(e7.x - e8.x, e7.y - e8.y) || 0.05, up = ((e7.y + e8.y) / 2 - n.y) / ed; const lsc = Math.max(0, Math.min(1, (up + 0.05) / 0.25)); tot += lsc * 2; wsum += 2; if (up < 0.05) { failed = true; worst = { part: 'chin', diff: 1, wt: 9 }; } }
  }
  // seated poses: thighs point at the camera, so they look short — a standing person fails this
  if (q.thK < 0.6 && vis(lh) && vis(rh)) {
    const K1 = P(25), K2 = P(26);
    if (vis(K1) && vis(K2)) {
      const hx = (lh.x + rh.x) / 2, hy = (lh.y + rh.y) / 2, sx = (ls && rs) ? (ls.x + rs.x) / 2 : hx, sy = (ls && rs) ? (ls.y + rs.y) / 2 : hy - 0.2;
      const torso = Math.hypot(sx - hx, sy - hy) || 1, thigh = (Math.hypot(K1.x - lh.x, K1.y - lh.y) + Math.hypot(K2.x - rh.x, K2.y - rh.y)) / 2 / torso;
      const ssc = Math.max(0, Math.min(1, 1 - (thigh - 0.45) / 0.25)); tot += ssc * 2; wsum += 2;
      if (thigh > 0.62) { failed = true; worst = { part: 'sit', diff: 1, wt: 9 }; }
    }
  }
  if (seen < 3) return { score: 0, ok: false, hint: 'Show the whole body in the frame' };
  const score = wsum ? tot / wsum : 0;
  const ok = score >= 0.86 && !failed;
  let hint = 'Hold it — that\'s the pose!';
  if (!ok && worst) {
    const side = worst.side === 'L' ? 'left' : 'right'; // their own left/right — how photographers direct a model
    const up = worst.diff > 0;
    hint = {
      arm: `${up ? 'Raise' : 'Lower'} your ${side} arm`,
      forearm: `${up ? 'Bend' : 'Straighten'} your ${side} elbow`,
      leg: `${up ? 'Move out' : 'Bring in'} your ${side} leg`,
      shin: `${up ? 'Bend' : 'Straighten'} your ${side} knee`,
      lean: `Lean ${worst.diff > 0 ? 'left' : 'right'} a little`,
      turn: 'Turn the shoulders away from the camera',
      sit: 'Sit down for this pose',
      chin: 'Lift the chin and look up',
      head: `Tilt the head ${worst.diff < 0 ? 'to the right' : 'to the left'} a little`,
    }[worst.part] || hint;
  }
  return { score, ok, hint };
}
// lms: all detected people; matches every figure of the pose
export function matchPose(pose, lms, aspect, mirrored) {
  if (!lms || !lms.length) return null;
  const people = (Array.isArray(lms[0]) ? lms : [lms]).filter((l) => l && l.length >= 29);
  if (!people.length) return null;
  const figs = pose.figs.map((f) => ({ q: figure(f.p).q, dx: f.dx || 0 })).sort((a, b) => a.dx - b.dx);
  const sx = (l) => { const x = ((l[23].x + l[24].x) / 2); return mirrored ? 1 - x : x; };
  const hgt = (l) => Math.max(...[0, 27, 28].map((i) => l[i].y)) - Math.min(...[0, 11, 12].map((i) => l[i].y));
  const ppl = people.slice().sort((a, b) => hgt(b) - hgt(a)).slice(0, pose.figs.length).sort((a, b) => sx(a) - sx(b)); // the main people, not bystanders
  if (ppl.length < figs.length) {
    const r = matchFigure(figs[Math.min(figs.length - 1, Math.floor(figs.length / 2))].q, ppl[0], aspect, mirrored);
    return { score: r.score * (ppl.length / figs.length), ok: false, hint: `This pose needs ${figs.length} people in the frame` };
  }
  const use = ppl.length === figs.length ? ppl : ppl.slice(0, figs.length);
  const res = figs.map((f, i) => matchFigure(f.q, use[i], aspect, mirrored));
  const score = res.reduce((a, r) => a + r.score, 0) / res.length;
  const ok = res.every((r) => r.ok);
  const bad = res.findIndex((r) => !r.ok);
  const who = figs.length > 1 && bad >= 0 ? ['Left person: ', 'Middle person: ', 'Right person: '][figs.length === 2 && bad === 1 ? 2 : bad] : '';
  return { score, ok, hint: ok ? 'Hold it — that\'s the pose!' : who + res[bad].hint };
}
