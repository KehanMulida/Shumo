// Person texture: every camera frame is unrolled into a "costume" atlas laid out like the character
// (one strip for head + clothes, one per arm), and the fabric samples that atlas. The atlas is fixed to the cloth,
// so folds, bulges and stretched arms carry the picture with them.
//
// Nothing leaves the GPU / this page. The atlas is erased when the customer leaves.
import * as THREE from 'three';
import { BOTTOM, EXTRA } from './sim.js';

const SIZE = 1024, BODY = [0, .625], ARMS = [[.66, .81], [.85, 1]], ROWS = 72, AROWS = 28;
const clamp = (x, a, b) => x < a ? a : x > b ? b : x, mix = (a, b, t) => a + (b - a) * t, smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
// Where things sit on the character, in pixels of the official drawing (62 = top of the head, BOTTOM = floor).
const Y = { top: 62, eyes: 160, chin: 298, shoulder: 330, hip: 530 + EXTRA / 2, end: BOTTOM }, EYE_GAP = 84, HALF = 106.5;

// Monotone cubic through (xs, ys): smooth, and never runs backwards between two anchors.
function pchip(xs, ys, x) {
  const n = xs.length, h = i => xs[i + 1] - xs[i], s = i => (ys[i + 1] - ys[i]) / h(i), m = i => { if (i === 0) return s(0); if (i === n - 1) return s(n - 2); const a = s(i - 1), b = s(i); return a * b <= 0 ? 0 : 2 * a * b / (a + b); };
  let i = 0; while (i < n - 2 && x > xs[i + 1]) i++; const t = clamp((x - xs[i]) / h(i), 0, 1), u = t * t, v = u * t;
  return (2 * v - 3 * u + 1) * ys[i] + (v - 2 * u + t) * h(i) * m(i) + (3 * u - 2 * v) * ys[i + 1] + (v - u) * h(i) * m(i + 1);
}

export class PersonSkin {
  constructor(renderer, shumo) {
    this.renderer = renderer; this.enabled = true; this.fade = 0; this.ready = false; this.visit = -1; this.cost = 0;
    this.atlas = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, anisotropy: 8 });
    this.uniforms = { uAtlas: { value: this.atlas.texture }, uSkin: { value: 0 } }; this.patch(shumo.material);

    const N = (ROWS + AROWS * 2) * 3, idx = [], pos = new Float32Array(N * 3); this.src = new Float32Array(N * 2); this.weight = new Float32Array(N); this.handed = shumo.armHand;
    let o = 0; for (const [rows, [a, b]] of [[ROWS, BODY], [AROWS, ARMS[0]], [AROWS, ARMS[1]]]) {
      for (let r = 0; r < rows; r++) for (let c = 0; c < 3; c++) { pos.set([mix(a, b, c / 2) * 2 - 1, r / (rows - 1) * 2 - 1, 0], (o + r * 3 + c) * 3); if (r < rows - 1 && c < 2) { const i = o + r * 3 + c; idx.push(i, i + 1, i + 3, i + 1, i + 4, i + 3); } } o += rows * 3;
    }
    const g = this.geo = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('src', new THREE.BufferAttribute(this.src, 2)); g.setAttribute('weight', new THREE.BufferAttribute(this.weight, 1)); g.setIndex(idx);
    this.bake = new THREE.ShaderMaterial({
      uniforms: { uCam: { value: null }, uMask: { value: null } }, depthTest: false, depthWrite: false, side: THREE.DoubleSide, transparent: true, toneMapped: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendEquation: THREE.AddEquation,
      vertexShader: 'attribute vec2 src;attribute float weight;varying vec2 q;varying float w;void main(){q=src;w=weight;gl_Position=vec4(position,1.);}',
      // Only pixels that are surely the person are written; everything else keeps what was seen before.
      fragmentShader: 'uniform sampler2D uCam,uMask;varying vec2 q;varying float w;void main(){vec2 e=smoothstep(vec2(0.),vec2(.012),q)*smoothstep(vec2(0.),vec2(.012),1.-q);float a=smoothstep(.6,.92,texture2D(uMask,q).r)*e.x*e.y*w;gl_FragColor=vec4(texture2D(uCam,q).rgb*a,a);}',
    });
    const mesh = new THREE.Mesh(g, this.bake); mesh.frustumCulled = false; this.scene = new THREE.Scene(); this.scene.add(mesh); this.cam = new THREE.Camera(); this.clear();
  }

  patch(material) {
    material.onBeforeCompile = s => {
      Object.assign(s.uniforms, this.uniforms);
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec2 skinBody,skinArm,skinMix;varying vec2 vSkinB,vSkinA,vSkinM;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkinB=skinBody;vSkinA=skinArm;vSkinM=skinMix;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>
uniform sampler2D uAtlas;uniform float uSkin;varying vec2 vSkinB,vSkinA,vSkinM;
// Colours are stored multiplied by coverage, so coarser mip levels are averages of the known pixels only:
// a hole takes the colour of its surroundings. The back of the character uses those soft colours too.
vec4 skinAt(vec2 p,float front){
  vec4 c=texture2D(uAtlas,p)*front;
  c+=(1.-c.a)*front*textureLod(uAtlas,p,3.);c+=(1.-c.a)*front*textureLod(uAtlas,p,4.5);c+=(1.-c.a)*textureLod(uAtlas,p,6.);c+=(1.-c.a)*textureLod(uAtlas,p,8.);
  return vec4(c.rgb/max(c.a,.001),smoothstep(.02,.2,c.a));
}`).replace('#include <color_fragment>', `#include <color_fragment>
if(uSkin>.001){
  vec4 k=mix(skinAt(vSkinB,vSkinM.x),skinAt(vSkinA,vSkinM.x),vSkinM.y);
  diffuseColor.rgb=mix(diffuseColor.rgb,pow(k.rgb,vec3(2.2)),k.a*uSkin);
}`);
    };
    material.needsUpdate = true;
  }

  clear() { const r = this.renderer, t = r.getRenderTarget(), c = r.getClearColor(new THREE.Color()), a = r.getClearAlpha(); r.setRenderTarget(this.atlas); r.setClearColor(0, 0); r.clear(true, false, false); r.setRenderTarget(t); r.setClearColor(c, a); this.ready = false; this.lm = null; this.ext = null; this.total = 0; this.scale = 0; }

  // One camera frame together with the landmarks and mask that were computed from that same frame.
  frame({ bitmap, mask, landmarks, driver }) {
    try {
      if (!this.enabled || !driver.present || !landmarks || !mask) return; const t0 = performance.now();
      if (driver.visit !== this.visit) { this.visit = driver.visit; this.clear(); }
      if (!this.layout(landmarks, mask, bitmap.width / bitmap.height, driver)) return;
      this.upload(bitmap, mask); const r = this.renderer, old = r.getRenderTarget(), auto = r.autoClear; r.autoClear = false; r.setRenderTarget(this.atlas); r.render(this.scene, this.cam); r.setRenderTarget(old); r.autoClear = auto;
      this.ready = true; this.cost += (performance.now() - t0 - this.cost) * .1;
    } finally { bitmap.close(); if (this.tex) this.tex.image = { width: this.tex.w, height: this.tex.h }; }
  }
  upload(bitmap, mask) {
    const u = this.bake.uniforms; let t = this.tex, m = this.maskTex;
    if (!t || t.w !== bitmap.width || t.h !== bitmap.height) { t?.dispose(); t = this.tex = new THREE.Texture(); t.w = bitmap.width; t.h = bitmap.height; t.flipY = false; t.generateMipmaps = false; t.minFilter = t.magFilter = THREE.LinearFilter; u.uCam.value = t; }
    t.image = bitmap; t.needsUpdate = true;
    if (!m || m.image.width !== mask.w || m.image.height !== mask.h) { m?.dispose(); m = this.maskTex = new THREE.DataTexture(mask.data, mask.w, mask.h, THREE.RedFormat); m.minFilter = m.magFilter = THREE.LinearFilter; m.unpackAlignment = 1; u.uMask.value = m; }
    m.image.data = mask.data; m.needsUpdate = true;
  }

  // Works in raw camera coordinates (not mirrored), x scaled by the aspect ratio so that lengths are comparable.
  // "left" is the customer's left, which is the left of the screen because the view is a mirror.
  layout(L, mask, aspect, driver) {
    const w = driver.base?.w; if (!w) return false; const first = !this.lm, P = this.lm || (this.lm = []);
    for (const i of [0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 19, 20, 23, 24]) { const x = L[i].x * aspect, y = L[i].y, p = P[i]; if (!p) P[i] = [x, y]; else { const k = clamp(.35 + Math.hypot(x - p[0], y - p[1]) / w * 7, .35, 1); p[0] += (x - p[0]) * k; p[1] += (y - p[1]) * k; } }
    const see = i => (L[i].visibility ?? 1) > .5 && L[i].x > .01 && L[i].x < .99 && L[i].y > .01 && L[i].y < .99, mid = (a, b) => [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2], unit = (a, b) => { const x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y) || 1; return [x / l, y / l, l]; }, go = (p, d, s) => [p[0] + d[0] * s, p[1] + d[1] * s];
    const at = (x, y) => { x = Math.round(x / aspect * mask.w); y = Math.round(y * mask.h); return x >= 0 && y >= 0 && x < mask.w && y < mask.h ? mask.data[y * mask.w + x] : -1; }, OK = 150, s = this.src, W = this.weight, put = (o, p) => { s[o * 2] = p[0] / aspect; s[o * 2 + 1] = p[1]; };
    const ease = first ? 1 : .15;

    // Head frame from the eyes; torso frame from shoulders and hips.
    const eye = mid(2, 5), across = unit(P[5], P[2]), headSee = see(2) && see(5), sh = mid(11, 12), hips = see(23) && see(24), shoulders = unit(P[12], P[11]);
    // Turning the head brings the eyes together on screen; that must not zoom into the face.
    const gap = Math.max(across[2], w * .17); this.scale = this.scale ? mix(this.scale, gap / w, ease) : gap / w; const d = this.scale * w;
    const hx = headSee && across[2] > w * .06 ? across : shoulders, down = [-hx[1], hx[0]]; if (down[1] < 0) { down[0] *= -1; down[1] *= -1; }
    const spine = hips ? unit(sh, mid(23, 24)) : (() => { const v = [-shoulders[1] * .5, 1]; return unit([0, 0], v); })();
    let top = .7 * d; for (let q = .7 * d; q < 2.7 * d; q += .05 * d) { const p = go(eye, down, -q); if (p[1] < .015) break; if (at(...p) > 215) top = q; } top = Math.max(.6 * d, top - .1 * d);   // ends inside the hair, or at the picture's edge, so the crown is always covered
    this.top = first ? top / d : mix(this.top, top / d, .15);
    let seen = .3 * w; for (let q = .3 * w; q < 2.5 * w; q += .05 * w) { const p = go(sh, spine, q); if (p[1] > .975) break; if ([-.25, 0, .25].some(e => at(p[0] + e * w, p[1]) > OK)) seen = q; }
    this.total = first ? seen / w : mix(this.total, seen / w, .1); 
    // Little of the torso visible (somebody close to the camera): stretch it by about 1.7 at most, then continue the
    // cloth by folding the visible part back at the picture's lower edge.
    const shown = this.total * w, total = Math.max(shown, Math.min(1.47 * w, shown * 1.9)), hipAt = Math.min(hips ? Math.hypot(mid(23, 24)[0] - sh[0], mid(23, 24)[1] - sh[1]) : 1.35 * w, total * .6);
    const knots = [[Y.top, go(eye, down, -this.top * d)], [Y.eyes, eye], [Y.chin, go(eye, down, 1.75 * d)], [Y.shoulder, sh], [Y.hip, go(sh, spine, hipAt)], [Y.end, go(sh, spine, total)]], ky = knots.map(k => k[0]), kx = knots.map(k => k[1][0]), kv = knots.map(k => k[1][1]);
    const side = [spine[1], -spine[0]], ext = this.ext || (this.ext = new Float32Array(ROWS * 2).fill(1)), raw = new Float32Array(ROWS * 2), rows = [];
    for (let r = 0; r < ROWS; r++) {
      const y = mix(BOTTOM, Y.top, r / (ROWS - 1)), c = [pchip(ky, kx, y), pchip(ky, kv, y)], q = smooth(Y.chin - 20, Y.shoulder + 15, y), v = unit([0, 0], [mix(hx[0], side[0], q), mix(hx[1], side[1], q)]), half = mix(HALF / EYE_GAP * d, .6 * w, q);
      const below = (c[0] - sh[0]) * spine[0] + (c[1] - sh[1]) * spine[1] - shown; if (below > 0) { c[0] -= spine[0] * below * 2; c[1] -= spine[1] * below * 2; }
      const cap = y < 104 ? Math.sqrt(Math.max(.12, 1 - ((104 - y) / 44) ** 2)) : 1; rows.push([c, v, half]);
      for (const e of [0, 1]) { const g = e ? -1 : 1; let last = 0; for (let k = 1; k <= 24; k++) if (at(...go(c, v, g * half * k / 24)) > OK) last = k / 24; raw[r * 2 + e] = last ? clamp((last - .03) / cap, .3, 1) : -1; }
    }
    for (let r = 0; r < ROWS; r++) for (const e of [0, 1]) {
      let sum = 0, n = 0; for (let k = -2; k <= 2; k++) { const v = raw[clamp(r + k, 0, ROWS - 1) * 2 + e]; if (v > 0) { sum += v; n++; } } if (n) ext[r * 2 + e] = first ? sum / n : mix(ext[r * 2 + e], sum / n, .3);
    }
    rows.forEach(([c, v, half], r) => { const o = r * 3; put(o, go(c, v, half * ext[r * 2])); put(o + 1, c); put(o + 2, go(c, v, -half * ext[r * 2 + 1])); W[o] = W[o + 1] = W[o + 2] = headSee || r < ROWS * .6 ? .65 : 0; });

    // Arms: along shoulder - elbow - wrist - fingertips. An arm that is out of the picture or points at the
    // camera keeps its last good picture.
    [[11, 13, 15, 19], [12, 14, 16, 20]].forEach(([a, e, h, f], i) => {
      const o = ROWS * 3 + i * AROWS * 3, A = P[a], E = P[e], H = P[h], u1 = unit(A, E), u2 = unit(E, H), tip = go(H, unit(H, P[f])[2] > .05 * w ? unit(H, P[f]) : u2, .32 * w), good = see(e) && u1[2] > .3 * w, hand = good && see(h) && u2[2] > .25 * w, t = [0, .45, .86, 1], pts = hand ? [A, E, H, tip] : [A, E, go(E, u1, .4 * w), go(E, u1, .6 * w)];
      for (let r = 0; r < AROWS; r++) {
        const y = r / (AROWS - 1), c = [pchip(t, pts.map(p => p[0]), y), pchip(t, pts.map(p => p[1]), y)], z = Math.min(1, y + .04), b = [pchip(t, pts.map(p => p[0]), z), pchip(t, pts.map(p => p[1]), z)], v = y > .96 ? unit(H, tip) : unit(c, b), n = [v[1] * this.handed[i], -v[0] * this.handed[i]], lim = (y < .45 ? mix(.17, .13, y / .45) : y < .86 ? mix(.13, .1, (y - .45) / .41) : .13) * w;
        const reach = g => { let k = 1; while (k <= 12 && at(...go(c, n, g * lim * k / 12)) > OK) k++; return Math.max(.3, (k - 1) / 12 - .04) * lim; }, w0 = good && (hand || y < .45) && at(...c) > OK ? .65 : 0;
        put(o + r * 3, go(c, n, reach(1))); put(o + r * 3 + 1, c); put(o + r * 3 + 2, go(c, n, -reach(-1))); W[o + r * 3] = W[o + r * 3 + 1] = W[o + r * 3 + 2] = w0;
      }
    });
    this.geo.attributes.src.needsUpdate = this.geo.attributes.weight.needsUpdate = true; return true;
  }

  // Dress and undress smoothly; forget the picture as soon as it is no longer shown.
  update(dt, present) {
    const on = this.enabled && present && this.ready; this.fade = clamp(this.fade + (on ? dt / .5 : -dt / .6), 0, 1); this.uniforms.uSkin.value = smooth(0, 1, this.fade);
    if (!this.fade && this.ready && !on) this.clear(); return this.uniforms.uSkin.value;
  }
}
export const LAYOUT = { BODY, ARMS, HALF };
