// Photo set, as in V5: four shots in a row, pick one, save it as PNG. Works in projection fullscreen too.
// Pictures live in memory only; they are dropped when the next set starts or the page closes.
const LONG = 3000, COUNT = 4, GAP = 700, wait = ms => new Promise(r => setTimeout(r, ms));

// PNG encoding happens in a worker: canvas.toBlob waits for idle time, which a running animation hardly leaves.
const ENCODER = `onmessage=async({data:{id,b}})=>{try{const c=new OffscreenCanvas(b.width,b.height);c.getContext('2d').drawImage(b,0,0);b.close();postMessage({id,blob:await c.convertToBlob({type:'image/png'})})}catch(e){postMessage({id,error:String(e.message||e)})}}`;
let worker = null, serial = 0; const jobs = new Map();
function encode(b) {
  if (!worker) { worker = new Worker(URL.createObjectURL(new Blob([ENCODER], { type: 'text/javascript' }))); worker.onmessage = ({ data }) => { const j = jobs.get(data.id); jobs.delete(data.id); data.blob ? j.ok(data.blob) : j.fail(Error(data.error)); }; }
  return new Promise((ok, fail) => { const id = ++serial; jobs.set(id, { ok, fail }); worker.postMessage({ id, b }, [b]); });
}

export class PhotoSet {
  constructor({ renderer, render, gallery, capture, save, hint, overlay }) {
    Object.assign(this, { renderer, render, gallery, capture, save, hint, overlay }); this.shots = []; this.selected = -1; this.busy = false;
    capture.onclick = () => this.shoot(); save.onclick = () => this.download(); this.show();
  }
  // One frame redrawn at print size, independent of the window size; the screen is restored before the browser paints.
  grab() {
    const r = this.renderer, c = r.domElement, old = r.getPixelRatio(), css = Math.max(c.width, c.height) / old, max = Math.min(LONG, r.capabilities.maxTextureSize); let p;
    try { r.setPixelRatio(max / css); this.render(); const w = c.width, h = c.height; p = createImageBitmap(c).then(encode).then(b => ({ url: URL.createObjectURL(b), w, h })); }
    finally { r.setPixelRatio(old); this.render(); }
    return p;
  }
  async shoot(seconds = 3) {
    if (this.busy) return; this.busy = true; this.capture.disabled = this.save.disabled = true; for (const s of this.shots) URL.revokeObjectURL(s.url); this.shots = []; this.selected = -1; this.show(); const o = this.overlay;
    try {
      o.hidden = false; for (let i = seconds; i > 0; i--) { o.textContent = i; this.hint.textContent = `${i} 秒后开始拍摄`; await wait(1000); } o.textContent = ''; const taken = [];
      for (let i = 0; i < COUNT; i++) {
        this.hint.textContent = `拍摄 ${i + 1} / ${COUNT}`; if (i) await wait(GAP); taken.push(this.grab()); o.classList.remove('flash'); void o.offsetWidth; o.classList.add('flash');
      }
      await wait(350); o.hidden = true; this.hint.textContent = '正在生成照片…'; for (const p of taken) { this.shots.push(await p); this.selected = this.shots.length - 1; this.show(); }
      this.hint.textContent = '选择喜欢的画面，然后下载。';
    } catch (e) { this.hint.textContent = `拍摄失败：${e.message}`; }
    finally { o.hidden = true; o.textContent = ''; o.classList.remove('flash'); this.busy = false; this.capture.disabled = false; this.show(); }
  }
  show() {
    this.gallery.replaceChildren(...Array.from({ length: COUNT }, (_, i) => {
      const b = document.createElement('button'), s = this.shots[i]; b.className = 'shot'; b.setAttribute('aria-label', '照片 ' + (i + 1)); b.setAttribute('aria-pressed', i === this.selected);
      if (s) { const im = new Image(); im.src = s.url; im.alt = ''; b.append(im); b.onclick = () => { this.selected = i; this.show(); }; } else { b.textContent = '0' + (i + 1); b.disabled = true; } return b;
    })); this.save.disabled = this.busy || !this.shots[this.selected];
  }
  download() { const s = this.shots[this.selected]; if (!s) return; const a = document.createElement('a'); a.href = s.url; a.download = `Shumo-V6-${Date.now()}-${this.selected + 1}.png`; a.click(); }
}
