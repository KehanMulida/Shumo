// Pose detection off the main thread (classic worker: MediaPipe loads its WASM with importScripts).
let detector = null, stamp = 0;                     // MediaPipe needs strictly increasing timestamps

// The landmark stage is compiled when it first sees a person, which would cost the first customer about
// 2.5 s. A drawn figure triggers that during loading instead.
function warmUp() {
  const c = new OffscreenCanvas(640, 480), g = c.getContext('2d'), line = (p, col, w) => { g.beginPath(); g.moveTo(...p[0]); for (const q of p.slice(1)) g.lineTo(...q); g.lineWidth = w; g.strokeStyle = col; g.stroke(); }, oval = (x, y, a, b, col) => { g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); g.fillStyle = col; g.fill(); };
  g.fillStyle = '#d8d8d2'; g.fillRect(0, 0, 640, 480); g.translate(160, 20); g.lineJoin = g.lineCap = 'round';
  line([[136, 215], [132, 300], [128, 400]], '#3f5f8c', 34); line([[184, 215], [188, 300], [193, 400]], '#3f5f8c', 34); oval(122, 412, 24, 11, '#292a2b'); oval(200, 412, 24, 11, '#292a2b');
  line([[118, 118], [88, 170], [80, 225]], '#b8443c', 27); line([[202, 118], [232, 170], [240, 225]], '#b8443c', 27); oval(79, 238, 12, 15, '#c98f6b'); oval(241, 238, 12, 15, '#c98f6b');
  g.fillStyle = '#b8443c'; g.beginPath(); g.moveTo(112, 104); g.lineTo(208, 104); g.lineTo(204, 225); g.lineTo(116, 225); g.fill(); oval(160, 98, 14, 20, '#b97f5c'); oval(160, 52, 36, 42, '#4a2f22'); oval(160, 62, 29, 36, '#d19a74');
  for (const x of [148, 172]) { oval(x, 57, 5.5, 3.2, '#fff'); oval(x, 57, 2.6, 3, '#2b1b14'); line([[x - 7, 49], [x + 7, 49]], '#3a241a', 2.5); } line([[160, 60], [157, 72], [162, 73]], '#a8714f', 2); line([[150, 83], [160, 86], [170, 83]], '#9c4a3e', 3.5);
  const free = r => { r.segmentationMasks?.forEach(m => m.close()); r.close?.(); }; let seen = false; for (let i = 0; i < 4; i++) { const r = detector.detectForVideo(c, stamp += 33); seen = seen || !!r.landmarks?.length; r.segmentationMasks?.[0]?.getAsFloat32Array(); free(r); } g.reset(); g.fillRect(0, 0, 640, 480); for (let i = 0; i < 3; i++) free(detector.detectForVideo(c, stamp += 33)); return seen;
}
self.onmessage = async ({ data }) => {
  if (data.type === 'init') {
    try {
      self.exports = {}; importScripts(data.base + 'vision_bundle.js'); const { PoseLandmarker } = self.exports;
      const files = { wasmLoaderPath: data.base + 'vision_wasm_internal.js', wasmBinaryPath: data.base + 'vision_wasm_internal.wasm' };
      const make = delegate => PoseLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: data.base + 'pose_landmarker_lite.task', delegate }, runningMode: 'VIDEO', numPoses: 1, minPoseDetectionConfidence: .5, minPosePresenceConfidence: .5, minTrackingConfidence: .5, outputSegmentationMasks: true });
      let delegate = 'GPU'; try { detector = await make('GPU'); } catch (e) { delegate = 'CPU'; detector = await make('CPU'); }
      let warm = false; try { warm = warmUp(); } catch { } postMessage({ type: 'ready', delegate, warm });
    } catch (e) { postMessage({ type: 'fatal', message: String(e?.message || e) }); }
  } else if (data.type === 'frame') {
    const a = performance.now();
    try { const r = detector.detectForVideo(data.bitmap, stamp = Math.max(stamp + 1, performance.now())); const m = data.skin && r.landmarks?.length ? r.segmentationMasks?.[0] : null; let mask = null;
      if (m) { const f = m.getAsFloat32Array(), d = new Uint8Array(f.length); for (let i = 0; i < f.length; i++) d[i] = f[i] * 255; mask = { w: m.width, h: m.height, data: d }; }
      r.segmentationMasks?.forEach(q => q.close()); postMessage({ type: 'pose', landmarks: r.landmarks?.[0] || null, mask, t: data.t, aspect: data.bitmap.width / data.bitmap.height, cost: performance.now() - a }, mask ? [mask.data.buffer] : []); r.close?.(); }
    catch (e) { postMessage({ type: 'error', message: String(e?.message || e) }); }
    finally { data.bitmap.close(); }
  }
};
