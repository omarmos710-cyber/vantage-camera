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

## Round 2
- Correct sensor physics: pitch sign and level arrows verified with simulated gravity; overhead food check now works.
- Vanishing-point advice says *turn* (orientation moves the vanishing point), then step onto the centre line.
- Zoom model supports both WebKit conventions (zoom = displayed factor with min 0.5, and the older 1 = ultra-wide).
- Story subjects (boat, kite, dog…) beat anonymous textures; dog/cat/squirrel/butterfly family fixed by the classifier; groups of people become one subject; one-point perspective scenes lead with Leading lines; food and pets get the whole subject first.
- Tracker: needs 3 trusted frames + context match before "Ready", ignores sudden jumps, widens the lens automatically when a shot is too tight, and survives a worker crash.
- Capture keeps the full frame; the guided composition is a reversible crop. Saving never overwrites the original, adds EXIF date, and opens the share sheet in the same tap (one tap → "Save Image").
- Shot sheet floats above the shutter with its own ✕; shutter click sound on iPhone; seated poses check the legs; up to 6 people for pose matching.

## Round 3
- **Pro quality capture** (Pro tools → toggle): when a guided shot is Ready, the shutter opens the real iPhone camera (HDR, full resolution); Vantage finds the guided framing inside that photo and crops it automatically (tested: within 0.2% of the frame).
- Faceless groups / people seen from behind form a group shot; headshots only with a real face; weak or back-of-head "faces" vetoed; "turn sideways / 16:9" when a group is wider than the frame.
- Interiors no longer lead with postage-stamp details (details ≥ 25% of frame); unnamed regions inherit names of detected objects (whole pizza).
- More viewpoint coaching: camera height for people (sensor-checked), lens vs walking closer, landscape foreground, simplify busy backgrounds, harsh backlight; before/after score after a move.
- Front-camera poses fixed (eyes/ears mirrored): 112/112 poses self-match on both cameras; chin-up check; mannequin stands where the person is.
- Level ignored when the phone is flat (overhead food); roll averaged correctly; coach mode scans every 8 s and old boxes no longer steal taps; analysed frame is frozen while you pick shots; distinct Ready chime, audio unlocked on first tap.
- Done button after capture; EXIF uses capture time; Save shares a pre-built full-res JPEG instantly; offline loading never waits more than 2.5 s; persistent storage requested.

## Round 4
- Guidance always reaches **Ready** (simulated user: 7/7 sessions in 1.5–3.3 s; was 1/7) — readiness now uses the zoom that's actually reachable.
- Lens chosen by containment (longest lens whose view holds the whole shot); out-of-view shots always get a direction; "tap ✦ to re-scan" when lost.
- **Pro quality capture on by default**: native photo scale from its EXIF 35 mm focal length, two-stage alignment (≤1.4 % of frame even when re-aimed/zoomed ±8 %), shape-preserving crop, front/back camera respected, lens hint ("in the iPhone camera, tap 0.5×/2×").
- Couples & groups: per-person pose detection (2 people in Zidane/bus, 4 in the group; was 1/1/0).
- Leading lines only for confident man-made scenes (no more on fur, renders, cartoons); animal vocabulary (baboon → animal); action shots never reduced to head-and-shoulders; plant+pot as one subject; hero shots keep a little air around the subject; name inheritance fixed (no "Wine glass" pancakes).
- Front camera: left/right words and arrows flipped to match the mirrored preview; no "use 0.5×" when already at 0.5×.
- Grain identical in preview and export; WebGL context loss recovers; updates install atomically (no mixed versions) and apply when idle.

## Round 5
- Tracker: big shots stay locked when panning (context check skipped when it would fall off-frame); lost shots are re-found with a widening search; stale directions expire (simulated user: corridor, living room and mis-aimed lake shots all reach Ready, ≈1 % framing error).
- Pro quality native capture now for every shot (Photo and Poses modes too), with the exact chosen aspect ratio and a lens-independent focal reference.
- Pinch zoom drives the real lens zoom on multi-lens iPhones (digital only beyond its range).
- No more fake-exposure advice: blown highlights → re-angle suggestions.
- Moving people keep the whole action (no half-body that cuts the kick); people ranked by face, size and centrality; moves that need the tilt sensor only fire with sensor data.
- Poses: match the main people (not bystanders); hints in the model's own terms ("raise your left arm").
- Updates install fresh files (HTTP cache bypassed); EXIF placed after JFIF; big canvases released when leaving the editor; camera revived after the iPhone camera closes.
