# Vantage — pro photo coach (personal)

A camera web-app that reads a scene like a photographer and walks you to the best shot. Everything runs **on the phone** — no API, no account, works offline after the first load.

## Install on iPhone
1. Open the GitHub Pages link in **Safari**.
2. Share → **Add to Home Screen**.
3. Open it from the home screen, tap **Open camera**, allow Camera + Motion.

## How it works
- **✦ Scan** — on-device AI (object detector, 1000-class scene/object classifier, face finder, body-pose model) plus a composition engine: attention map (colour contrast, texture contrast, light sources), lines & horizon (Hough), vanishing point, symmetry axis, exposure/clipping, sky, clutter.
- It proposes up to 6 shots — hero, detail, action, portrait (head/half/full/environmental), symmetry, leading lines, wide, negative space — each scored on rule of thirds/golden points, clean edges, no cut limbs/faces, head room, lead room, horizon placement, highlights.
- **Guide** — pick a shot; a tracker locks onto it while you move, auto-zooms, tells you where to aim, checks level and steadiness, then says **Ready** (optional auto-capture). The capture is cropped to the exact composition.
- **Poses** — 100+ mannequin poses (standing, sitting, portrait, action, couples, groups) with live match % and hints.
- **Coach** — background scans while you hold steady, live tips (tilt, keystone, blown highlights, low light).
- **Editor** — 17 looks, 17 pro adjustments (incl. portrait blur via person segmentation, auto-level), 8 frames, Recompose (finds better crops in any photo), undo/redo.

Your photos stay in the app (IndexedDB) until you share/save them to Photos. The AI library's built-in usage logging is disabled (patched URL + blocked in the service worker), so nothing about your use leaves the phone.

## What's new (round 1)
- AI + tracking run in background workers — the camera never freezes.
- **Move coaching**: step left/right to clear the background, get lower, step back for straight walls, centre the symmetry/vanishing point, fix a half-and-half horizon, hide bright edge spots, drop clutter, walk closer.
- Scans through the ultra-wide lens and switches to the longest optical lens that fits the shot (sharper captures); minimum crop size keeps shots ≥ ~760 px.
- Honest tracker: only says "Ready" when the lock clearly beats look-alikes; motion prior stops jumps to repeating windows.
- Only trusted names are shown; otherwise descriptive titles (Ornate piece, Glowing light…). Long-range face model, no faces on fruit.
- Strict pose matching per joint incl. lean, turn, head tilt; couples/groups check everyone.
- Every capture is auto-saved; delete asks first. Landscape formats (4:3, 3:2, 16:9).
- Lens detection by capability (works on any iPhone language).
