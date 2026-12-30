// Shǔmo V6 — inflatable physics. No rendering dependency: can be stepped headlessly in tests.
//
//  Rod    guide centreline. Bends elastically up to a pressure-dependent moment, then yields at one
//         joint, so the kink position comes out of load and motion instead of being prescribed.
//  Sim    one pressure value per body segment (a kink loses pressure locally and above, then
//         refills), and an XPBD cloth shell loosely attached to the guide.
//
// Units: the official drawing is 3.0 high; the body is EXTRA pixels longer. y is up, +x is screen right, +z faces the viewer.

export const PX = 3 / 655;                 // regions.png pixel -> world unit
export const EXTRA = 80;                   // body made longer than the drawing, below the shoulders only: head and arms keep their size
export const MID = 169.5, BOTTOM = 717 + EXTRA, HEIGHT = (BOTTOM - 62) * PX;
const TALL = HEIGHT / 3, up = q => 1 - (1 - q) / TALL;   // up: same distance from the top of the head as q on the original body
// Official front silhouette measured from regions.png: [y, left, right] in pixels.
const OUTLINE = [[BOTTOM,69,273],[BOTTOM-33,69,273],[612,67,274],[516,65,274],[420,64,275],[324,63,275],[228,63,275],[204,64,276],[180,65,278],[156,67,278],
  [132,71,277],[120,74,277],[112,77,275],[104,81,273],[96,87,269],[88,94,264],[80,103,256],[72,118,243],[68,131,234],[64,151,222],[63,157,215]];

export const DEFAULTS = {
  follow: 1, gain: 1, softness: .5, bending: .6, pressure: 1, volume: .5, damping: .35, gravity: 1, rebound: .5,
  armL: 1, armR: 1, armMax: 5, armGrow: .25, armRetract: 2, armFollow: .7, substeps: 10,
};

const WAIST = up(.72);                        // how far up the tube the waist reaches
const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };

export class Rod {
  constructor(n, length, bend) {
    this.n = n; this.length = length; this.L = length / (n - 1);
    this.x = new Float64Array(n * 3); this.v = new Float64Array(n * 3); this.f = new Float64Array(n * 3);
    this.K = new Float64Array(n - 1); this.M = new Float64Array(n - 1); this.p = new Float64Array(n - 1).fill(1);
    this.theta = new Float64Array(n - 1);
    this.bend = bend || new Float64Array(n - 1);      // rest rotation at each joint, from T towards N
    this.back = null;                                  // optional second rest rotation, from T towards N x T
    this.base = { o: [0, 0, 0], T: [0, 1, 0], N: [1, 0, 0] };
    this.T = new Float64Array((n - 1) * 3); this.N = new Float64Array((n - 1) * 3);
        this.damp = 1; this.internal = 60; this.g = 9.8;
  }
  reset() {
    const { n, x, L, base } = this; let T = [...base.T], N = [...base.N];
    this.v.fill(0); this.theta.fill(0); this.p.fill(1); for (let k = 0; k < 3; k++) x[k] = base.o[k];
    for (let i = 0; i < n - 1; i++) {
      const c = Math.cos(this.bend[i]), s = Math.sin(this.bend[i]), t = T.map((a, k) => a * c + N[k] * s), m = N.map((a, k) => a * c - T[k] * s);
      T = t; N = m; for (let k = 0; k < 3; k++) { x[i * 3 + 3 + k] = x[i * 3 + k] + T[k] * L; this.T[i * 3 + k] = T[k]; this.N[i * 3 + k] = N[k]; }
    }
  }
  step(h) {
    const { n, x, v, f, L, base, T, N } = this;
    for (let i = 1; i < n; i++) f[i * 3 + 1] -= this.g;
    let ax = base.T[0], ay = base.T[1], az = base.T[2], nx = base.N[0], ny = base.N[1], nz = base.N[2];
    for (let i = 0; i < n - 1; i++) {
      const a = i * 3, b = a + 3;
      let dx = x[b] - x[a], dy = x[b + 1] - x[a + 1], dz = x[b + 2] - x[a + 2]; const l = Math.hypot(dx, dy, dz) || 1e-9; dx /= l; dy /= l; dz /= l;
      const c = Math.cos(this.bend[i]), s = Math.sin(this.bend[i]); let rx = ax * c + nx * s, ry = ay * c + ny * s, rz = az * c + nz * s;
      let mx = nx * c - ax * s, my = ny * c - ay * s, mz = nz * c - az * s;
      if (this.back) { const u = this.back[i], cu = Math.cos(u), su = Math.sin(u), bx = ny * az - nz * ay, by = nz * ax - nx * az, bz = nx * ay - ny * ax; rx = rx * cu + bx * su; ry = ry * cu + by * su; rz = rz * cu + bz * su; }
      const cos = clamp(rx * dx + ry * dy + rz * dz, -1, 1), th = Math.acos(cos); this.theta[i] = th;
      if (th > 1e-6) {
        let ex = rx - dx * cos, ey = ry - dy * cos, ez = rz - dz * cos; const el = Math.hypot(ex, ey, ez) || 1e-9; ex /= el; ey /= el; ez /= el;
        // Elastic, then a plateau (an inflated tube cannot carry more moment than its pressure gives),
        // and a hard stop where fabric is folded onto fabric.
        const lim = .11 * l * l / (h * h), k = Math.min(this.K[i] * this.p[i], lim);      // explicit-integration stability bound
        const m = Math.min(k * th, this.M[i] * this.p[i]) + Math.max(0, th - 1.45) * k * .5, F = m / l;
        f[b] += ex * F; f[b + 1] += ey * F; f[b + 2] += ez * F; f[a] -= ex * F; f[a + 1] -= ey * F; f[a + 2] -= ez * F;
        if (i > 0) {                                   // equal and opposite couple on the previous segment
          const tx = -(dy * ez - dz * ey) * m, ty = -(dz * ex - dx * ez) * m, tz = -(dx * ey - dy * ex) * m;
          const qx = (ty * az - tz * ay) / L, qy = (tz * ax - tx * az) / L, qz = (tx * ay - ty * ax) / L, z = a - 3;
          f[a] += qx; f[a + 1] += qy; f[a + 2] += qz; f[z] -= qx; f[z + 1] -= qy; f[z + 2] -= qz;
        }
      }
      const k = mx * dx + my * dy + mz * dz; mx -= dx * k; my -= dy * k; mz -= dz * k; const ml = Math.hypot(mx, my, mz) || 1e-9;
      ax = dx; ay = dy; az = dz; nx = mx / ml; ny = my / ml; nz = mz / ml;
      T[a] = ax; T[a + 1] = ay; T[a + 2] = az; N[a] = nx; N[a + 1] = ny; N[a + 2] = nz;
    }
    const q = Math.exp(-this.damp * h), ci = Math.min(.45, this.internal * h);
    for (let i = 1; i < n; i++) for (let k = 0; k < 3; k++) {
      const j = i * 3 + k, nb = i < n - 1 ? (v[j - 3] + v[j + 3]) * .5 : v[j - 3];
      v[j] = clamp((v[j] + f[j] * h + (nb - v[j]) * ci) * q, -25, 25);
    }
    f.fill(0);
    const p = this._p || (this._p = new Float64Array(n * 3));
    for (let j = 0; j < 3; j++) p[j] = base.o[j];
    for (let j = 3; j < n * 3; j++) p[j] = x[j] + v[j] * h;
    for (let it = 0; it < 4; it++) for (let i = 0; i < n - 1; i++) {
      const a = i * 3, b = a + 3, dx = p[b] - p[a], dy = p[b + 1] - p[a + 1], dz = p[b + 2] - p[a + 2], d = Math.hypot(dx, dy, dz) || 1e-9, wa = i ? 1 : 0, z = (d - L) / d / (1 + wa);
      if (wa) { p[a] += dx * z; p[a + 1] += dy * z; p[a + 2] += dz * z; } p[b] -= dx * z; p[b + 1] -= dy * z; p[b + 2] -= dz * z;
    }
    for (let j = 0; j < n * 3; j++) { v[j] = (p[j] - x[j]) / h; x[j] = p[j]; }
  }
  // Smooth frame at parameter s in 0..1 -> out: o(3) T(3) N(3) B(3)
  frame(s, out, x = this.x) {
    const n = this.n, u = clamp(s, 0, 1) * (n - 1), i = Math.min(n - 2, Math.floor(u)), t = u - i, a = Math.max(0, i - 1) * 3, b = i * 3, c = b + 3, d = Math.min(n - 1, i + 2) * 3;
    for (let k = 0; k < 3; k++) {
      const p0 = x[a + k], p1 = x[b + k], p2 = x[c + k], p3 = x[d + k];
      out[k] = .5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t * t * t);
    }
    // Segment frames live at segment midpoints.
    const w = clamp(u - .5, 0, n - 2), j = Math.min(n - 3, Math.floor(w)), r = w - j, A = j * 3, B = A + 3, T = this.T, N = this.N;
    let tx = T[A] + (T[B] - T[A]) * r, ty = T[A + 1] + (T[B + 1] - T[A + 1]) * r, tz = T[A + 2] + (T[B + 2] - T[A + 2]) * r; let l = Math.hypot(tx, ty, tz) || 1e-9; tx /= l; ty /= l; tz /= l;
    let nx = N[A] + (N[B] - N[A]) * r, ny = N[A + 1] + (N[B + 1] - N[A + 1]) * r, nz = N[A + 2] + (N[B + 2] - N[A + 2]) * r; const k = nx * tx + ny * ty + nz * tz; nx -= k * tx; ny -= k * ty; nz -= k * tz; l = Math.hypot(nx, ny, nz) || 1e-9; nx /= l; ny /= l; nz /= l;
    out[3] = tx; out[4] = ty; out[5] = tz; out[6] = nx; out[7] = ny; out[8] = nz;
    out[9] = ny * tz - nz * ty; out[10] = nz * tx - nx * tz; out[11] = nx * ty - ny * tx;      // B = N x T
    return out;
  }
}

export class Sim {
  constructor(params = {}, C = 36, R = Math.round(63 * TALL) + 1) {
    this.P = { ...DEFAULTS, ...params }; this.C = C; this.R = R; this.time = 0;
    const nb = 20, body = this.body = new Rod(nb, HEIGHT);
    this.K0 = new Float64Array(nb - 1); this.M0 = new Float64Array(nb - 1);
    for (let i = 0; i < nb - 1; i++) {
      const q = i / (nb - 2), head = smooth(up(.64), up(.74), q), k = TALL * TALL;            // head stays firm so the face remains readable
      this.K0[i] = 3600 * k * (1 + head * 1.5) * (i < 2 ? 2 : 1); this.M0[i] = 330 * k * (.13 + .87 * (1 - q) ** 1.35) * (1 + head * 9) * (i < 2 ? 3 : 1);   // the bottom two joints are the blower collar
    }
    body.back = new Float64Array(nb - 1); body.reset(); this.surge = 0; this.shut = new Float64Array(nb - 1);
    this.input = { lean: 0, torso: 0, head: 0, fwd: 0, hip: 0, crouch: 0, armL: 0, armR: 0, leak: 0, active: 0, upL: 0, foL: 0, poL: 0, upR: 0, foR: 0, poR: 0, rear: 0, scL: 0, scR: 0, scY: 0, yaw: 0 };
    this.soft = { ...this.input };
    const na = 14, len = .47; this.armLen0 = len; this.arms = [-1, 1].map(side => {
      const bend = new Float64Array(na - 1); for (let i = 1; i < na - 1; i++) bend[i] = 1.4 / (na - 2) * (i < 8 ? 1.25 : .5);
      const r = new Rod(na, len, bend); r.side = side; r.scale = 1; r.curl = Float64Array.from(bend); r.goal = new Float64Array(na * 3); r.gv = new Float64Array(na * 3); r.K.fill(420); r.M.fill(120); r.damp = 3; r.internal = 90; return r;
    });
    this.buildCloth(); this.reset();
  }

  buildCloth() {
    const { C, R } = this, n = this.count = C * R + 1, pts = OUTLINE.map(([y, l, r]) => [(BOTTOM - y) * PX, ((l + r) / 2 - MID) * PX, (r - l) / 2 * PX]);
    const arc = [0]; for (let i = 1; i < pts.length; i++) arc[i] = arc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]);
    this.ringS = new Float64Array(R + 1); this.ringH = new Float64Array(R + 1); this.local = new Float32Array(n * 2); this.rest = new Float32Array(n * 3);
    for (let r = 0, k = 1; r < R; r++) {
      const a = arc.at(-1) * r / (R - 1); while (k < arc.length - 1 && arc[k] < a) k++;
      const t = clamp((a - arc[k - 1]) / (arc[k] - arc[k - 1]), 0, 1), v = pts[k - 1].map((q, i) => q + (pts[k][i] - q) * t);
      this.ringH[r] = v[0]; this.ringS[r] = v[0] / HEIGHT;
      for (let c = 0; c < C; c++) {
        const i = r * C + c, w = c / C * Math.PI * 2, lx = v[1] + Math.cos(w) * v[2], lz = Math.sin(w) * v[2] * .94;
        this.local[i * 2] = lx; this.local[i * 2 + 1] = lz; this.rest.set([lx, v[0], lz], i * 3);
      }
    }
    const top = C * R; this.ringH[R] = HEIGHT; this.ringS[R] = 1; this.local[top * 2] = pts.at(-1)[1]; this.rest.set([pts.at(-1)[1], HEIGHT + .002, 0], top * 3);
    const A = [], B = [], L = [], K = [], x = this.rest, id = (c, r) => r * C + (c + C) % C;
    const add = (a, b, k) => { A.push(a); B.push(b); K.push(k); L.push(Math.hypot(x[a * 3] - x[b * 3], x[a * 3 + 1] - x[b * 3 + 1], x[a * 3 + 2] - x[b * 3 + 2])); };
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      add(id(c, r), id(c + 1, r), 0); if (r < R - 1) { add(id(c, r), id(c, r + 1), 0); add(id(c, r), id(c + 1, r + 1), 1); add(id(c + 1, r), id(c, r + 1), 1); }
      add(id(c, r), id(c + 2, r), 2); if (r < R - 2) add(id(c, r), id(c, r + 2), 2);
    }
    for (let c = 0; c < C; c++) add(id(c, R - 1), top, 0);
    // Fixed pseudo-random solve order: an ordered sweep leaves a spiral bias in the wrinkles.
    let seed = 7; for (let i = A.length - 1; i > 0; i--) { seed = (seed * 1103515245 + 12345) % 2147483648; const j = seed % (i + 1); for (const l of [A, B, K, L]) { const t = l[i]; l[i] = l[j]; l[j] = t; } }
    this.ca = Int32Array.from(A); this.cb = Int32Array.from(B); this.cl = Float32Array.from(L); this.ck = Uint8Array.from(K);
    this.x = new Float32Array(n * 3); this.prev = new Float32Array(n * 3); this.p = new Float32Array(n * 3); this.v = new Float32Array(n * 3); this.nrm = new Float32Array(n * 3);
    this.goal = new Float32Array(n * 3); this.ringP = new Float64Array(R + 1).fill(1); this.flat = new Float64Array(R).fill(1);
    this.hold = new Float64Array(R + 1); for (let r = 0; r <= R; r++) this.hold[r] = smooth(up(.7), up(.82), this.ringS[r]);
    this.hashHead = new Int32Array(16384); this.hashNext = new Int32Array(n); this.pairs = new Int32Array(120000); this.pairN = 0;
    this.armRow = this.ringH.findIndex(h => h > (BOTTOM - 222) * PX); this.F = new Float64Array(12);
    this.x.set(this.rest); this.V0 = this.volume();
  }

  addSwing(i, strength = 1) { this.grown[i] = Math.min(this.P.armMax, this.grown[i] + this.P.armGrow * strength); }
  clearGrowth() { this.grown.fill(1); }

  reset() {
    this.grown = [1, 1]; this.body.L = HEIGHT / (this.body.n - 1); this.body.bend.fill(0); this.body.back.fill(0); this.body.reset(); this.x.set(this.rest); this.prev.set(this.rest); this.v.fill(0); this.shut.fill(0); this.surge = 0; this.ringP.fill(1); this.time = 0;
    for (const k in this.soft) this.soft[k] = 0;
    for (const a of this.arms) { a.scale = 1; a.sv = 0; a.L = this.armLen0 / (a.n - 1); this.seatArm(a); a.reset(); }
    this.savePrev();
  }
  savePrev() { this.prev.set(this.x); for (const r of [this.body, ...this.arms]) (r.xp || (r.xp = new Float64Array(r.x.length))).set(r.x); }

  volume() {                                        // signed volume; base disc lies on y = 0
    const { C, R, x } = this; let V = 0; const tri = (a, b, c) => { a *= 3; b *= 3; c *= 3; V += x[a] * (x[b + 1] * x[c + 2] - x[b + 2] * x[c + 1]) + x[a + 1] * (x[b + 2] * x[c] - x[b] * x[c + 2]) + x[a + 2] * (x[b] * x[c + 1] - x[b + 1] * x[c]); };
    for (let r = 0; r < R - 1; r++) for (let c = 0; c < C; c++) { const a = r * C + c, b = r * C + (c + 1) % C; tri(a, a + C, b); tri(b, a + C, b + C); }
    for (let c = 0; c < C; c++) tri((R - 1) * C + c, C * R, (R - 1) * C + (c + 1) % C); return V / 6;
  }

  seatArm(a) {                                      // arm root rides on the simulated cloth
    const { C, x } = this, c = a.side > 0 ? 0 : C / 2, i = this.armRow * C + c, j = i * 3, up = j + C * 12, dn = j - C * 12, l = (this.armRow * C + (c + 3) % C) * 3, r = (this.armRow * C + (c + C - 3) % C) * 3;   // wide stencil: ignore wrinkles
    let u = [0, 1, 2].map(k => x[up + k] - x[dn + k]), t = [0, 1, 2].map(k => x[l + k] - x[r + k]); const nl = Math.hypot(...u); u = u.map(k => k / nl);
    let o = [u[1] * t[2] - u[2] * t[1], u[2] * t[0] - u[0] * t[2], u[0] * t[1] - u[1] * t[0]]; const ol = Math.hypot(...o) || 1; o = o.map(k => k / ol);
    // Tracked: root and first joints take the upper arm, the middle joints take the elbow. Otherwise: the IP curve.
    const s = this.soft, L = a.side < 0, m = clamp(L ? s.poL : s.poR, 0, 1), lift = L ? s.upL : s.upR, fold = L ? s.foL : s.foR;
    const sc = smooth(0, 1, L ? s.scL : s.scR);
    for (let k = 1; k < a.n - 1; k++) a.bend[k] = a.curl[k] * (1 - .88 * m) + m * ((k < 4 ? lift * .3 / 3 : 0) + (k > 4 && k < 9 ? fold / 4 : 0));
    const w = clamp(L ? s.armL : s.armR, -1.2, 1.2) * .95 * (1 - m) + lift * .7 * m, co = Math.cos(w), si = Math.sin(w);
    a.base.o = [x[j], x[j + 1], x[j + 2]]; a.base.T = o.map((k, q) => k * co + u[q] * si); a.base.N = u.map((k, q) => k * co - o[q] * si);
    if (sc > .001) this.reachBack(a, sc, o); else a.reach = 0;
    // Where the arm would be if it copied the customer exactly.
    let T = a.base.T, N = a.base.N; const g = a.goal, px = this._g || (this._g = new Float64Array(g.length)); px.set(g); for (let k = 0; k < 3; k++) g[k] = a.base.o[k];
    for (let q = 0; q < a.n - 1; q++) { const c = Math.cos(a.bend[q]), z = Math.sin(a.bend[q]), t2 = T.map((v, k) => v * c + N[k] * z), n2 = N.map((v, k) => v * c - T[k] * z); T = t2; N = n2; for (let k = 0; k < 3; k++) g[q * 3 + 3 + k] = g[q * 3 + k] + T[k] * a.L; }
    for (let q = 0; q < g.length; q++) a.gv[q] = clamp((g[q] - px[q]) * 60, -30, 30);
  }

  // Scratching: the arm grows until the hand is tucked behind the back, with the elbow sticking out at the side.
  reachBack(a, sc, out) {
    const { C, x } = this, r = this.ringS.findIndex(q => q > .3), col = C * 3 / 4 + a.side * 5, i = (r * C + col) * 3, m = (r * C + (col + C / 2) % C) * 3, d = Math.hypot(x[i] - x[m], x[i + 2] - x[m + 2]) || 1, bx = (x[i] - x[m]) / d, bz = (x[i + 2] - x[m + 2]) / d;
    const stroke = this.soft.scY;
    const q = [x[i] + bx * .07, x[i + 1] + stroke * .24, x[i + 2] + bz * .07], b = a.base; let D = q.map((v, k) => v - b.o[k]); const l = Math.hypot(...D); D = D.map(v => v / l);
    const p = out[0] * D[0] + out[1] * D[1] + out[2] * D[2]; let X = out.map((v, k) => v - D[k] * p); const xl = Math.hypot(...X) || 1; X = X.map(v => v / xl);
    // Most of the bend sits in the middle, as an elbow. The shape is laid out flat first, then turned so that it ends at the hand.
    const n = a.n, bend = new Float64Array(n - 1); let sum = 0, th = 0, ex = 0, ey = 0; for (let k = 1; k < n - 1; k++) sum += bend[k] = .25 + Math.exp(-(((k / (n - 1) - .52) / .13) ** 2)) * 2; for (let k = 0; k < n - 1; k++) { th += bend[k] *= 1.6 / sum; ex += Math.cos(th); ey += Math.sin(th); }
    const f = Math.atan2(ey, ex), c = Math.cos(f), s = Math.sin(f); let T = b.T.map((v, k) => v * (1 - sc) + (D[k] * c + X[k] * s) * sc); const tl = Math.hypot(...T) || 1; T = T.map(v => v / tl);
    let N = b.N.map((v, k) => v * (1 - sc) + (D[k] * s - X[k] * c) * sc); const e = N[0] * T[0] + N[1] * T[1] + N[2] * T[2]; N = N.map((v, k) => v - T[k] * e); const nl = Math.hypot(...N) || 1;
    b.T = T; b.N = N.map(v => v / nl); for (let k = 1; k < n - 1; k++) a.bend[k] = a.bend[k] * (1 - sc) + bend[k] * sc; a.reach = l * (n - 1) / Math.hypot(ex, ey) / this.armLen0; a.sc = sc;
  }

  updatePressure(dt) {
    const { body: b, P, shut } = this, m = b.n - 1; let worst = 0, open = 1;
    const base = P.pressure * (1 - this.soft.leak) * (1 - .35 * this.soft.crouch);
    for (let i = 0; i < m; i++) { shut[i] = smooth(.16, .75, b.theta[i]); worst = Math.max(worst, shut[i]); }
    // While a fold blocks the tube, pressure builds behind it until the fold is pushed open again.
    this.surge = clamp(this.surge + dt * (worst > .25 ? worst * (.35 + P.rebound * 1.5) : -1.1), 0, 1);
    for (let i = 0; i < m; i++) {
      const target = base * (1 - .72 * shut[i] * (1 - .8 * this.surge)) * open * (1 + .3 * this.surge); open *= 1 - .3 * shut[i] * (1 - this.surge);
      b.p[i] += (target - b.p[i]) * (1 - Math.exp(-dt * (target < b.p[i] ? 9 : 2 + P.rebound * 5)));
    }
    const stiff = 1.5 - P.softness; for (let i = 0; i < m; i++) { b.K[i] = this.K0[i] * stiff; b.M[i] = this.M0[i] * stiff; }
  }

  // Waist: the lower part of the tube itself takes the shape of a pushed-out hip (out and back, upright at the floor
  // and under the chest). Close to the floor the tube is far too stiff to be pushed there from outside.
  bulge(q) { return q < WAIST ? this.soft.hip * this.P.gain * .24 * (1 - Math.cos(q / WAIST * Math.PI * 2)) : 0; }
  stickOut(q) { return q < WAIST ? -this.soft.rear * .3 * (1 - Math.cos(q / WAIST * Math.PI * 2)) : 0; }      // the same, backwards
  bendWaist() {
    const b = this.body, m = b.n - 1; let last = 0;
    for (let i = 0; i < m; i++) { const a = Math.atan2(this.stickOut((i + 1) / m) - this.stickOut(i / m), HEIGHT / m); b.back[i] = a - last; last = a; } last = 0;
    for (let i = 0; i < m; i++) { const a = Math.atan2(this.bulge((i + 1) / m) - this.bulge(i / m), HEIGHT / m); b.bend[i] = a - last; last = a; }
  }

  drive(sub) {                                      // customer = where to go; physics = how to get there
    const { body: b, P, soft: s } = this, n = b.n, g = P.gain, act = s.active;
    const aT = (s.lean + s.torso) * .55 * g, aH = (s.lean * 1.0 + s.head) * .95 * g, k = 95 * P.follow * (1 - .97 * s.leak), c = 7 + P.damping * 12;
    for (let i = 3; i < n; i++) {
      const q = i / (n - 1), y0 = q * HEIGHT, wh = smooth(up(.62), up(.85), q), wt = Math.exp(-(((q - .42) / .14) ** 2)) * 1.1 * (1 - .9 * s.crouch), w = wh + wt; if (w < .02) continue;
      const a = (aH * wh + aT * wt) / w, j = i * 3, tx = Math.sin(a) * y0 * .82 + this.bulge(q), tz = Math.sin(s.fwd * .8) * y0 * .7 + this.stickOut(q), ty = Math.cos(a) * y0 * Math.cos(s.fwd * .8) - s.crouch * 1.25 * TALL * q;
      const on = w * (.3 + .7 * act) * k;
      b.f[j] += (tx - b.x[j]) * on - b.v[j] * c * w * .5; b.f[j + 2] += (tz - b.x[j + 2]) * on - b.v[j + 2] * c * w * .5;
      b.f[j + 1] += clamp(ty - b.x[j + 1], -1.2, .5) * on * (.6 + 2.6 * s.crouch);
    }
    // Keep a folded tube from passing through itself or the floor.
    for (let i = 3; i < n; i++) {
      const j = i * 3, floor = .22; if (b.x[j + 1] < floor) b.f[j + 1] += (floor - b.x[j + 1]) * 2500 - Math.min(0, b.v[j + 1]) * 40;
      let arc = 0; for (let o = i - 1; o >= 0; o--) { arc += b.L; if (o > i - 6) continue; const min = Math.min(.65, arc * .685), z = o * 3, dx = b.x[j] - b.x[z], dy = b.x[j + 1] - b.x[z + 1], dz = b.x[j + 2] - b.x[z + 2], d2 = dx * dx + dy * dy + dz * dz; if (d2 < min * min) { const d = Math.sqrt(d2) || 1e-6, F = (min - d) / d * 900; b.f[j] += dx * F; b.f[j + 1] += dy * F; b.f[j + 2] += dz * F; b.f[z] -= dx * F; b.f[z + 1] -= dy * F; b.f[z + 2] -= dz * F; } }
    }
  }

  step(dt = 1 / 60) {
    this.savePrev(); this.time += dt; const { P, body, soft, input, arms } = this, t = this.time;
    const e = 1 - Math.exp(-dt * 16); for (const k in soft) soft[k] += ((input[k] ?? 0) - soft[k]) * (k === 'active' ? 1 - Math.exp(-dt * 4) : k[0] === 'u' || k.startsWith('fo') ? 1 - Math.exp(-dt * 45) : k.startsWith('po') ? 1 - Math.exp(-dt * 9) : e);
    const idle = 1 - soft.active, breath = -.007 + .017 * Math.sin(t * 2.1) + .006 * Math.sin(t * 3.7), slump = .3 * soft.leak + .14 * soft.crouch;   // fabric gathers along the axis when it loses air or is pushed down
    body.L = HEIGHT / (body.n - 1) * (1 + breath * (.35 + .65 * idle)) * (1 - slump); body.g = 9.8 * P.gravity; body.damp = .3 + P.damping * 3;
    this.bendWaist();
    this.updatePressure(dt);
    arms.forEach((a, i) => {
      if (!input.active) this.grown[i] = Math.max(1, this.grown[i] - P.armRetract * dt);   // customer left
      const want = clamp((i ? P.armR : P.armL) + this.grown[i] - 1, 1, P.armMax);
      const aim = a.reach ? want + (clamp(a.reach, 1, 5.5) - want) * a.sc : want;
      // The length springs out and settles.
      a.sv = (a.sv + (aim - a.scale) * 130 * dt) * Math.exp(-13 * dt); a.scale = clamp(a.scale + a.sv * dt, .9, Math.max(P.armMax * 1.15, a.reach ? 5.6 : 0));
      a.L = this.armLen0 * a.scale / (a.n - 1); a.g = 9.8 * P.gravity; const long = clamp((a.scale - 1) / 2, 0, 1); a.damp = 3 - 1.9 * long; a.internal = 90 - 72 * long; this.seatArm(a);   // long arms whip
    });
    const N = Math.max(4, P.substeps | 0), h = dt / N, rs = Math.ceil(40 / N), hr = h / rs;
    this.volScale = clamp(1 + P.volume * 4 * (this.V0 / Math.max(.05, this.volume()) - 1), .4, 2.2);
    const last = body.p.length - 1; for (let r = 0; r <= this.R; r++) { const u = clamp(this.ringS[r] * (body.n - 1) - .5, 0, last), i = Math.min(last - 1, Math.floor(u)); this.ringP[r] = body.p[i] + (body.p[i + 1] - body.p[i]) * (u - i); }
    for (let s = 0; s < N; s++) {
      for (let q = 0; q < rs; q++) {
        this.drive(); for (let i = 4; i < body.n; i++) { const w = i / body.n; body.f[i * 3] += idle * Math.sin(t * 1.4 - w * 4) * 9 * w; body.f[i * 3 + 2] += idle * Math.sin(t * .9 + 1 - w * 3) * 4 * w; body.f[i * 3] += soft.leak * 9 * w; }
        body.step(hr);
      }
      this.clothStep(h, s);
      arms.forEach((a, i) => {
        const pull = 1100 * P.armFollow * soft.active, drag = .75 * Math.sqrt(pull);   // weaker towards the hand, so the tip trails and whips
        for (let q = 0; q < rs; q++) {
          if (pull > 1) for (let k = 1; k < a.n; k++) { const w = 1 - .72 * k / (a.n - 1); for (let j = k * 3; j < k * 3 + 3; j++) a.f[j] += (a.goal[j] - a.x[j]) * pull * w + (a.gv[j] - a.v[j]) * drag * w; }
          for (let k = 2; k < a.n; k++) { const j = k * 3, w = k / a.n; a.f[j] += Math.sin(t * 3 + i * 2.8 - w * 3) * 5 * w; a.f[j + 2] += Math.sin(t * 2.3 + i * 1.6 - w * 2) * 4 * w; if (a.x[j + 1] < .04) a.f[j + 1] += (.04 - a.x[j + 1]) * 3000; }
          a.step(hr); if (q === rs - 1) for (let k = 3; k < a.n; k++) this.clearBody(a, k * 3);
        }
      });
    }
    this.measure();
  }

  clearBody(a, j) {                                 // push an arm node out of the body and drop its inward speed
    const b = this.body, x = a.x, v = a.v, R = .5; let best = R * R, nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < b.n - 1; i++) {
      const z = i * 3, ux = b.x[z + 3] - b.x[z], uy = b.x[z + 4] - b.x[z + 1], uz = b.x[z + 5] - b.x[z + 2], px = x[j] - b.x[z], py = x[j + 1] - b.x[z + 1], pz = x[j + 2] - b.x[z + 2], t = clamp((px * ux + py * uy + pz * uz) / (ux * ux + uy * uy + uz * uz), 0, 1), dx = px - ux * t, dy = py - uy * t, dz = pz - uz * t, d = dx * dx + dy * dy + dz * dz;
      if (d < best) { best = d; nx = dx; ny = dy; nz = dz; }
    }
    if (best >= R * R) return; const d = Math.sqrt(best) || 1e-6; nx /= d; ny /= d; nz /= d; const k = (R - d) * .35, vn = v[j] * nx + v[j + 1] * ny + v[j + 2] * nz;
    x[j] += nx * k; x[j + 1] += ny * k; x[j + 2] += nz * k; if (vn < 0) { v[j] -= nx * vn; v[j + 1] -= ny * vn; v[j + 2] -= nz * vn; }
  }

  clothStep(h, s) {
    const { C, R, P, x, p, v, F, goal, body, local, ca, cb, cl, ck } = this, n = this.count, top = C * R, press = 58 * this.volScale, damp = Math.exp(-(1.2 + P.damping * 7) * h), g = 9.8 * .35 * P.gravity;
    for (let r = 0; r <= R; r++) {
      body.frame(this.ringS[r], F); const e = r < R ? C : 1, y = this.soft.yaw * this.hold[r], cy = Math.cos(y), sy = Math.sin(y);      // yaw: the head turns about the body's own axis (radians, + = towards screen right)
      for (let c = 0; c < e; c++) { const i = r * C + c, j = i * 3, la = local[i * 2], lb = local[i * 2 + 1], a = la * cy + lb * sy, b = lb * cy - la * sy; for (let k = 0; k < 3; k++) goal[j + k] = F[k] + F[6 + k] * a + F[9 + k] * b; }
    }
    // Pressure acts along the current surface normal, on the rest area: stretching cannot feed back into more force.
    for (let r = 0; r < R; r++) {
      const pr = press * this.ringP[r] * (.35 + .65 * this.ringP[r]), up = r < R - 1 ? C * 3 : 0, dn = r ? C * 3 : 0;
      for (let c = 0; c < C; c++) {
        const i = r * C + c, j = i * 3; if (!r) { p[j] = this.rest[j]; p[j + 1] = 0; p[j + 2] = this.rest[j + 2]; continue; }
        const l = (r * C + (c + 1) % C) * 3, m = (r * C + (c + C - 1) % C) * 3, ux = x[j + up] - x[j - dn], uy = x[j + up + 1] - x[j - dn + 1], uz = x[j + up + 2] - x[j - dn + 2], tx = x[l] - x[m], ty = x[l + 1] - x[m + 1], tz = x[l + 2] - x[m + 2];
        const nx = uy * tz - uz * ty, ny = uz * tx - ux * tz, nz = ux * ty - uy * tx, q = pr / (Math.hypot(nx, ny, nz) || 1e-9);
        p[j] = x[j] + (v[j] = (v[j] + nx * q * h) * damp) * h; p[j + 1] = x[j + 1] + (v[j + 1] = (v[j + 1] + (ny * q - g) * h) * damp) * h; p[j + 2] = x[j + 2] + (v[j + 2] = (v[j + 2] + nz * q * h) * damp) * h;
      }
    }
    for (let k = 0; k < 3; k++) p[top * 3 + k] = x[top * 3 + k] + (v[top * 3 + k] *= damp) * h;
    // Loose attachment: ring centroids follow the guide, walls stay free to buckle and flatten.
    for (let r = 1; r < R; r++) {
      let ax = 0, ay = 0, az = 0; const a0 = r * C * 3, a1 = a0 + C * 3; for (let j = a0; j < a1; j += 3) { ax += goal[j] - p[j]; ay += goal[j + 1] - p[j + 1]; az += goal[j + 2] - p[j + 2]; }
      const ho = this.hold[r], q = .3 / C * Math.min(1, r / 8), w = .004 + .14 * ho; ax *= q; ay *= q; az *= q;
      for (let j = a0; j < a1; j += 3) { p[j] += ax + (goal[j] - p[j]) * w; p[j + 1] += ay + (goal[j + 1] - p[j + 1]) * w; p[j + 2] += az + (goal[j + 2] - p[j + 2]) * w; }
    }
    for (let k = 0; k < 3; k++) p[top * 3 + k] += (goal[top * 3 + k] - p[top * 3 + k]) * .1;
    const inv = 1 / (h * h), comp = [0, 3e-5 * inv, 10 ** (-3.4 - P.bending * 3) * inv], fixed = C;
    const m = ca.length;                              // one sweep direction only: alternating it excites a zigzag mode
    for (let z = 0; z < m; z++) {
      const q = z, ia = ca[q], ib = cb[q], wa = ia < fixed ? 0 : 1, wb = ib < fixed ? 0 : 1; if (!(wa + wb)) continue;
      const a = ia * 3, b = ib * 3, dx = p[a] - p[b], dy = p[a + 1] - p[b + 1], dz = p[a + 2] - p[b + 2], d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-9, k = (d - cl[q]) / (d * (wa + wb + comp[ck[q]]));
      if (wa) { p[a] -= dx * k; p[a + 1] -= dy * k; p[a + 2] -= dz * k; } if (wb) { p[b] += dx * k; p[b + 1] += dy * k; p[b + 2] += dz * k; }
    }
    if (s % 2 === 0) this.selfCollide(s === 0);
    const iv = 1 / h; for (let j = 0; j < n * 3; j++) { v[j] = clamp((p[j] - x[j]) * iv, -14, 14); x[j] = p[j]; }
  }

  selfCollide(rebuild) {                            // candidate pairs once per step, resolved on alternate substeps
    const { p, rest, count: n, hashHead: H, hashNext: X, C } = this, cs = .13, D = .085, D2 = D * D, key = (a, b, c) => ((a * 73856093) ^ (b * 19349663) ^ (c * 83492791)) & 16383;
    for (let i = C; i < n; i++) if (p[i * 3 + 1] < .004) p[i * 3 + 1] = .004;
    if (rebuild) {
      const L = this.pairs; let m = 0; H.fill(-1);
      for (let i = C; i < n; i++) {
        const j = i * 3, a = Math.floor(p[j] / cs), b = Math.floor(p[j + 1] / cs), c = Math.floor(p[j + 2] / cs);
        for (let u = -1; u < 2; u++) for (let w = -1; w < 2; w++) for (let q = -1; q < 2; q++) for (let o = H[key(a + u, b + w, c + q)]; o >= 0; o = X[o]) {
          const z = o * 3, dx = p[j] - p[z], dy = p[j + 1] - p[z + 1], dz = p[j + 2] - p[z + 2]; if (dx * dx + dy * dy + dz * dz > cs * cs) continue;
          const rx = rest[j] - rest[z], ry = rest[j + 1] - rest[z + 1], rz = rest[j + 2] - rest[z + 2]; if (rx * rx + ry * ry + rz * rz < .04) continue;   // neighbours on the sheet may fold freely
          if (m < L.length) { L[m++] = i; L[m++] = o; }
        }
        const k = key(a, b, c); X[i] = H[k]; H[k] = i;
      }
      this.pairN = m;
    }
    for (let e = 0; e < this.pairN; e += 2) {
      const j = this.pairs[e] * 3, z = this.pairs[e + 1] * 3, dx = p[j] - p[z], dy = p[j + 1] - p[z + 1], dz = p[j + 2] - p[z + 2], d2 = dx * dx + dy * dy + dz * dz; if (d2 >= D2 || d2 < 1e-12) continue;
      const d = Math.sqrt(d2), k = (D - d) / d * .5; p[j] += dx * k; p[j + 1] += dy * k; p[j + 2] += dz * k; p[z] -= dx * k; p[z + 1] -= dy * k; p[z + 2] -= dz * k;
    }
  }

  measure() {                                       // what the HUD and the tests read
    const { body: b, x, C, R, ca, cb, cl, ck } = this; let k = 0; for (let i = 1; i < b.theta.length; i++) if (b.theta[i] > b.theta[k]) k = i;
    // Flatness: opposite-wall distance, smallest over largest direction in each ring (1 = round).
    let min = 1, at = 0; for (let r = 1; r < R; r++) { let lo = 9, hi = 0; for (let c = 0; c < C / 2; c++) { const a = (r * C + c) * 3, z = (r * C + c + C / 2) * 3, d = Math.hypot(x[a] - x[z], x[a + 1] - x[z + 1], x[a + 2] - x[z + 2]); if (d < lo) lo = d; if (d > hi) hi = d; } this.flat[r] = lo / hi; if (this.ringS[r] < up(.8) && this.flat[r] < min) { min = this.flat[r]; at = this.ringS[r]; } }
    let st = 0; for (let q = 0; q < ca.length; q += 3) if (!ck[q]) { const a = ca[q] * 3, c = cb[q] * 3; st = Math.max(st, Math.hypot(x[a] - x[c], x[a + 1] - x[c + 1], x[a + 2] - x[c + 2]) / cl[q]); }
    this.stats = { kink: b.theta[k], kinkAt: (k + .5) / b.theta.length, flat: min, flatAt: at, stretch: st, volume: this.volume() / this.V0, minP: Math.min(...b.p), surge: this.surge, tip: [b.x[b.n * 3 - 3], b.x[b.n * 3 - 2]] };
  }
}
