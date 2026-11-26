// Offline support. App code: network-first (so updates arrive), AI models: cache-first.
// Also swallows the AI library's usage-logging calls so nothing leaves the phone.
const V = 'vantage-v5';
const CORE = ['./', 'index.html', 'manifest.json', 'css/app.css', 'js/app.js', 'js/ai.js', 'js/engine.js', 'js/tracker.js', 'js/poses.js', 'js/editor.js', 'js/store.js', 'js/bridge.js', 'js/pipeline.js', 'js/aiworker.js', 'js/trackworker.js', 'js/exif.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
const HEAVY = ['vendor/vision_bundle.mjs', 'vendor/vision_wasm_internal.js', 'vendor/vision_wasm_internal.wasm',
  'models/efficientdet_lite0.tflite', 'models/efficientnet_lite0.tflite', 'models/blaze_face_full_range.tflite', 'models/blaze_face_short_range.tflite', 'models/pose_landmarker_lite.task', 'models/selfie_segmenter.tflite'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(V).then((c) => c.addAll([...CORE, ...HEAVY])).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== V).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (u.hostname.endsWith('googleapis.com') || u.pathname.endsWith('/_nolog')) { e.respondWith(new Response(null, { status: 204 })); return; }
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  const heavy = /\/(models|vendor)\//.test(u.pathname);
  if (heavy) {
    e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request).then((res) => { if (res.ok) { const cl = res.clone(); caches.open(V).then((c) => c.put(e.request, cl)); } return res; })));
  } else {
    // network-first so updates arrive, but never wait more than 2.5 s on a weak signal
    const net = fetch(e.request).then((res) => { if (res.ok) { const cl = res.clone(); caches.open(V).then((c) => c.put(e.request, cl)); } return res; });
    const cached = () => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'));
    e.respondWith(new Promise((resolve) => {
      let done = false;
      const t = setTimeout(() => cached().then((r) => { if (!done && r) { done = true; resolve(r); } }), 2500);
      net.then((r) => { if (!done) { done = true; clearTimeout(t); resolve(r); } }).catch(() => cached().then((r) => { if (!done) { done = true; clearTimeout(t); resolve(r || Response.error()); } }));
    }));
  }
});
