// Camera + detector lifecycle: start, stop, and recover on its own when either one fails.
import { PoseDriver, PARTS } from './pose.js';

const COLORS = { torso: '#ffffff', waist: '#d9fa32', head: '#ffd23f', armL: '#4cc9f0', armR: '#ff6b9a' };
const LINKS = [['torso', 11, 12], ['torso', 11, 23], ['torso', 12, 24], ['waist', 23, 24], ['head', 7, 2], ['head', 2, 0], ['head', 0, 5], ['head', 5, 8], ['armL', 11, 13], ['armL', 13, 15], ['armR', 12, 14], ['armR', 14, 16]];

export class CameraInput {
  constructor(video, preview, onStatus) {
    this.video = video; this.preview = preview; this.onStatus = onStatus; this.driver = new PoseDriver(); this.wanted = false; this.busy = false; this.run = 0; this.errors = 0;
    this.stats = { hz: 0, cost: 0, latency: 0, delegate: '', results: 0 }; this.landmarks = null; this.stamp = 0; this.wantSkin = null; this.onFrame = null; this.still = null;
    setInterval(() => this.watch(), 1000);
  }
  say(text, kind = 'info') { this.status = text; this.onStatus(text, kind); }

  async start(deviceId) {
    this.wanted = true; this.deviceId = deviceId; const run = ++this.run; this.halt();
    try {
      this.say('正在请求摄像头权限…');
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: 'user' }) } });
      if (run !== this.run) return s.getTracks().forEach(t => t.stop());
      this.stream = s; this.video.srcObject = s; await this.video.play(); this.say('正在加载人体识别模型…'); await this.loadWorker(); if (run !== this.run) return;
      this.live = true; this.beat = performance.now(); this.say('等待顾客进入画面'); this.pump(run);
    } catch (e) {
      if (run !== this.run) return; this.halt(); const denied = e.name === 'NotAllowedError';
      if (denied) this.wanted = false; else this.retryAt = performance.now() + 3000;
      this.say(denied ? '摄像头权限被拒绝。请在浏览器地址栏左侧允许摄像头，再点“开启摄像头”。' : e.name === 'NotFoundError' ? '没有找到摄像头，每 3 秒重试一次。' : e.name === 'NotReadableError' ? '摄像头正被其他程序占用，每 3 秒重试一次。' : `启动失败，3 秒后重试：${e.message}`, 'error');
    }
  }
  stop() { this.wanted = false; this.run++; this.halt(); this.say('摄像头已关闭'); }
  halt() { this.live = false; this.stream?.getTracks().forEach(t => t.stop()); this.stream = null; this.video.srcObject = null; this.driver.reset(); this.landmarks = null; this.busy = false; this.still?.close(); this.still = null; this.draw(); }

  loadWorker() {
    if (this.worker) return Promise.resolve();
    return new Promise((ok, fail) => {
      const w = new Worker(new URL('./pose-worker.js', import.meta.url)); const timer = setTimeout(() => { w.terminate(); fail(Error('模型加载超时')); }, 30000);
      w.onmessage = ({ data }) => {
        if (data.type === 'ready') { clearTimeout(timer); this.worker = w; this.stats.delegate = data.delegate; this.stats.warm = data.warm; ok(); }
        else if (data.type === 'fatal') { clearTimeout(timer); w.terminate(); fail(Error(data.message)); }
        else if (w === this.worker) this.receive(data);
      };
      w.onerror = e => { clearTimeout(timer); w.terminate(); if (this.worker === w) this.worker = null; fail(Error(e.message || '识别线程出错')); };
      w.postMessage({ type: 'init', base: new URL('../lib/mediapipe/', import.meta.url).href });
    });
  }

  pump(run) {                                       // one frame in flight at a time: never queue up latency
    if (run !== this.run || !this.live) return; const v = this.video, next = () => v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => this.pump(run)) : requestAnimationFrame(() => this.pump(run)); next();
    if (this.busy || v.readyState < 2) return; this.busy = true; const t = performance.now();
    // The full-size picture is kept until its landmarks are back, so texture and pose always belong to the same moment.
    const skin = !!this.wantSkin?.(); this.still?.close(); this.still = null; if (skin) createImageBitmap(v).then(b => { if (run === this.run && this.busy) this.still = b; else b.close(); }).catch(() => {});
    createImageBitmap(v, { resizeWidth: 640, resizeHeight: Math.round(640 * v.videoHeight / v.videoWidth) }).then(bitmap => { if (run === this.run && this.worker) this.worker.postMessage({ type: 'frame', bitmap, t, skin }, [bitmap]); else { bitmap.close(); this.busy = false; } }).catch(() => { this.busy = false; });
  }
  receive(m) {
    this.busy = false; if (!this.live) return; const now = performance.now();
    if (m.type === 'error') { if (++this.errors > 10) { this.errors = 0; this.dropWorker(); } return; }
    this.errors = 0; const s = this.stats, gap = now - this.beat; this.beat = now; s.hz += (1000 / Math.max(1, gap) - s.hz) * .08; s.cost += (m.cost - s.cost) * .1; s.latency += (now - m.t - s.latency) * .1; s.results++;
    const was = this.driver.present; this.landmarks = m.landmarks; this.driver.push(m.landmarks, m.aspect, m.t / 1000); const still = this.still; this.still = null; if (still) { if (this.onFrame && m.mask) this.onFrame({ bitmap: still, mask: m.mask, landmarks: m.landmarks, driver: this.driver }); else still.close(); } this.draw();
    const d = this.driver; if (d.present) { const p = d.parts, miss = [!p.head && '头部', !p.hips && '腰部', !p.armL && '左臂', !p.armR && '右臂'].filter(Boolean); this.sayOnce((p.hips ? '正在跟随（半身或全身）' : '正在跟随（上半身）') + (miss.length ? `，暂时看不到：${miss.join('、')}` : '')); } else if (was || this.status !== '等待顾客进入画面') this.sayOnce('等待顾客进入画面');
  }
  sayOnce(t) { if (t !== this.status) this.say(t); }
  dropWorker() { this.worker?.terminate(); this.worker = null; const id = this.deviceId; if (this.wanted) this.start(id); }
  watch() {                                         // unplugged camera, frozen video or hung detector
    if (!this.wanted) return; const now = performance.now();
    if (!this.live) { if (this.retryAt && now > this.retryAt) { this.retryAt = 0; this.start(this.deviceId); } return; }
    if (this.stream?.getVideoTracks()[0]?.readyState === 'ended') { this.say('摄像头断开，正在重新连接…', 'error'); this.start(this.deviceId); }
    else if (!document.hidden && now - this.beat > 5000) { this.say('识别没有响应，正在重启…', 'error'); this.dropWorker(); }
  }

  draw() {
    const c = this.preview, g = c.getContext('2d'), v = this.video; g.clearRect(0, 0, c.width, c.height); if (!this.live || !v.videoWidth) return;
    const h = Math.round(c.width * v.videoHeight / v.videoWidth); if (c.height !== h) c.height = h;
    g.save(); g.translate(c.width, 0); g.scale(-1, 1); g.drawImage(v, 0, 0, c.width, c.height); g.restore(); const L = this.landmarks; if (!L) return;
    const xy = i => [(1 - L[i].x) * c.width, L[i].y * c.height], see = i => (L[i].visibility ?? 1) > .5; g.lineWidth = 3; g.lineCap = 'round';
    for (const [p, a, b] of LINKS) if (see(a) && see(b)) { g.strokeStyle = COLORS[p]; g.beginPath(); g.moveTo(...xy(a)); g.lineTo(...xy(b)); g.stroke(); }
    for (const p in PARTS) for (const i of PARTS[p]) if (see(i)) { g.fillStyle = COLORS[p]; g.beginPath(); g.arc(...xy(i), 3.5, 0, 7); g.fill(); }
  }
}
