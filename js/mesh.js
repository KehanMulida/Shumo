// Turns simulation state into one smooth, welded body + arms mesh, plus ears, fingers and the face decal.
import * as THREE from 'three';
import { PX, MID, BOTTOM, EXTRA } from './sim.js';
import { LAYOUT } from './skin.js';

const SIDES = 16, RINGS = 46, LOFT = 6, ARM_R = .03;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class ShumoMesh {
  constructor(sim, color = '#d9fa32') {
    this.sim = sim; this.group = new THREE.Group();
    this.material = new THREE.MeshPhysicalMaterial({ color, roughness: .5, sheen: .35, sheenRoughness: .5, sheenColor: new THREE.Color('#ffffff'), clearcoat: .12, clearcoatRoughness: .55, side: THREE.DoubleSide });
    const { C, R } = sim, fc = this.fc = C * 2, fr = this.fr = R * 2 - 1, bodyN = fc * fr + 1, armN = SIDES * RINGS + 1; this.bodyN = bodyN;
    this.cx = new Float32Array(sim.count * 3); this.half = new Float32Array(fc * R * 3);
    this.pos = new Float32Array((bodyN + armN * 2) * 3); const idx = [], holes = this.holes = [], skip = new Set();
    for (const side of [-1, 1]) {                     // 4 x 4 quads removed at each shoulder; the arm reuses the 16 rim vertices
      const c0 = side > 0 ? 0 : fc / 2, r0 = sim.armRow * 2, rim = []; for (let a = -2; a < 2; a++) for (let b = -2; b < 2; b++) skip.add((r0 + b) * fc + (c0 + a + fc) % fc);
      const at = (a, b) => (r0 + b) * fc + (c0 + a + fc) % fc; for (let k = -2; k < 2; k++) rim.push([at(k, -2), k, -2]); for (let k = -2; k < 2; k++) rim.push([at(2, k), 2, k]); for (let k = 2; k > -2; k--) rim.push([at(k, 2), k, 2]); for (let k = 2; k > -2; k--) rim.push([at(-2, k), -2, k]);
      holes.push({ rim: rim.map(q => q[0]), phi: rim.map(q => Math.atan2(q[1], q[2])) });
    }
    for (let r = 0; r < fr - 1; r++) for (let c = 0; c < fc; c++) { const a = r * fc + c; if (skip.has(a)) continue; const b = r * fc + (c + 1) % fc; idx.push(a, a + fc, b, b, a + fc, b + fc); }
    for (let c = 0; c < fc; c++) idx.push((fr - 1) * fc + c, bodyN - 1, (fr - 1) * fc + (c + 1) % fc);
    holes.forEach((h, s) => {
      const o = bodyN + armN * s, ring = k => i => k === 0 ? h.rim[i % SIDES] : o + (k - 1) * SIDES + i % SIDES;
      for (let k = 0; k < RINGS; k++) { const a = ring(k), b = ring(k + 1); for (let i = 0; i < SIDES; i++) idx.push(a(i), b(i), a(i + 1), a(i + 1), b(i), b(i + 1)); }
      const z = ring(RINGS), tip = o + armN - 1; for (let i = 0; i < SIDES; i++) idx.push(z(i), tip, z(i + 1));
    });
    const geo = this.geo = new THREE.BufferGeometry(), attr = new THREE.BufferAttribute(this.pos, 3); attr.setUsage(THREE.DynamicDrawUsage); geo.setAttribute('position', attr);
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.pos.length), 3)); geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.pos.length / 3 * 2), 2)); geo.setIndex(idx);
    this.body = new THREE.Mesh(geo, this.material); this.body.frustumCulled = false; this.body.castShadow = this.body.receiveShadow = true; this.group.add(this.body);

    const ear = new THREE.SphereGeometry(1, 40, 28); this.ears = [[64, 59, 63, 58, .1], [270, 64, 53, 55, -.1]].map(([px, py, rx, ry, tilt]) => {
      const m = new THREE.Mesh(ear, this.material); m.castShadow = m.receiveShadow = true; m.scale.set(rx * PX, ry * PX, .17); m.userData = { x: (px - MID) * PX, y: (BOTTOM - py) * PX, tilt, off: new THREE.Vector3(), vel: new THREE.Vector3(), last: null }; this.group.add(m); return m;
    });
    const finger = new THREE.CapsuleGeometry(.014, .055, 4, 10); this.fingers = [0, 1].map(() => [-.55, 0, .55].map(a => { const m = new THREE.Mesh(finger, this.material); m.castShadow = true; m.userData.a = a; this.group.add(m); return m; }));
    this.F = new Float64Array(12); this.update(1, 0); this.restUV(); this.skinUV();
    this.wire = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#0b6f86', transparent: true, opacity: .55 })); const w = []; for (let r = 0; r < R - 1; r++) for (let c = 0; c < C; c++) { const a = r * 2 * fc + c * 2; w.push(a, a + fc * 2, a, r * 2 * fc + (c * 2 + 2) % fc); }
    this.wire.geometry.setAttribute('position', attr); this.wire.geometry.setIndex(w); this.wire.frustumCulled = false; this.wire.visible = false; this.group.add(this.wire);
  }

  restUV() {                                        // planar front projection, used only by the face decal
    const uv = this.geo.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, (this.pos[i * 3] / PX + MID) / 342, (this.pos[i * 3 + 1] / PX - EXTRA) / 717); uv.needsUpdate = true;
  }
  // Where every point of the fabric finds its picture in the costume atlas (skin.js). Fixed once, in the rest shape.
  // skinBody / skinArm: atlas position on the body / arm strip; skinMix: (faces the front, belongs to the arm).
  skinUV() {
    const { pos, fc, fr, bodyN, F } = this, n = pos.length / 3, B = new Float32Array(n * 2), A = new Float32Array(n * 2), M = new Float32Array(n * 2), [b0, b1] = LAYOUT.BODY, smooth = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
    const body = (px, py) => [b0 + (b1 - b0) * clamp(.5 + (px - MID) / LAYOUT.HALF / 2, .004, .996), clamp((BOTTOM - py) / (BOTTOM - 62), .002, .998)], arm = (s, u, t) => { const [a, b] = LAYOUT.ARMS[s]; return [a + (b - a) * clamp(.5 + u / 2, .03, .97), clamp(t, .004, .996)]; };
    for (let i = 0; i < bodyN; i++) {                // the back of the head has hair all the way down, drawn from the hair above the forehead
      const py = BOTTOM - pos[i * 3 + 1] / PX, z = pos[i * 3 + 2], back = 1 - smooth(-.16, .02, z), hair = back * (1 - smooth(240, 290, py));
      B.set(body(MID + (pos[i * 3] / PX) * (1 - hair * .35), py + (66 + (py - 62) * .09 - py) * hair), i * 2); M[i * 2] = Math.max(1 - back, 1 - smooth(200, 238, py));
    }
    this.armHand = this.holes.map((h, s) => {
      this.sim.arms[s].frame(.3, F, this.sim.arms[s].x); const front = F[11] > 0 ? -1 : 1, o = bodyN + (SIDES * RINGS + 1) * s, hand = Math.sign(F[3] * F[7] - F[4] * F[6]) || 1;
      h.phi.forEach((p, i) => A.set(arm(s, -Math.cos(p), 0), h.rim[i] * 2));
      for (let k = 1; k <= RINGS; k++) for (let i = 0; i < SIDES; i++) { const j = o + (k - 1) * SIDES + i; B.set(B.subarray(h.rim[i] * 2, h.rim[i] * 2 + 2), j * 2); A.set(arm(s, -Math.cos(h.phi[i]), k / RINGS), j * 2); M[j * 2] = smooth(-.75, -.1, Math.sin(h.phi[i]) * front); M[j * 2 + 1] = smooth(0, 1, k / LOFT); }
      const j = o + SIDES * RINGS; A.set(arm(s, 0, 1), j * 2); M.set([1, 1], j * 2); return hand;
    });
    const put = (g, b, a, m) => { g.setAttribute('skinBody', new THREE.BufferAttribute(b, 2)); g.setAttribute('skinArm', new THREE.BufferAttribute(a, 2)); g.setAttribute('skinMix', new THREE.BufferAttribute(m, 2)); }; put(this.geo, B, A, M);
    this.ears.forEach((e, s) => {                   // ears wear the hair from their side of the head
      const g = e.geometry = e.geometry.clone(), p = g.attributes.position, b = new Float32Array(p.count * 2), m = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { b.set(body(MID + (s ? 1 : -1) * 24 + p.getX(i) * 17, 79 - p.getY(i) * 11), i * 2); m[i * 2] = smooth(-.4, .1, p.getZ(i)); } put(g, b, new Float32Array(b.length), m);
    });
    this.fingers.forEach((l, s) => l.forEach(f => { const g = f.geometry = f.geometry.clone(), c = g.attributes.position.count, a = new Float32Array(c * 2), m = new Float32Array(c * 2).fill(1); for (let i = 0; i < c; i++) a.set(arm(s, Math.sin(f.userData.a) * .5, .96), i * 2); put(g, new Float32Array(c * 2), a, m); }));
  }
  addFace(texture) {
    const { fc, fr, pos } = this, idx = []; for (let r = 0; r < fr - 1; r++) for (let c = 0; c < fc; c++) { const a = r * fc + c, b = r * fc + (c + 1) % fc, y = BOTTOM - pos[a * 3 + 1] / PX; if (pos[a * 3 + 2] > .02 && pos[b * 3 + 2] > .02 && y > 105 && y < 205) idx.push(a, a + fc, b, b, a + fc, b + fc); }
    const g = new THREE.BufferGeometry(); for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, this.geo.attributes[k]); g.setIndex(idx);
    this.faceGeo = g; this.face = this.addDecal(texture);
  }
  addDecal(texture) {
    const m = new THREE.Mesh(this.faceGeo, new THREE.MeshStandardMaterial({ map: texture, transparent: true, roughness: .5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, side: THREE.DoubleSide, depthWrite: false })); m.frustumCulled = false; m.receiveShadow = true; this.group.add(m); return m;
  }

  update(alpha, dt) {
    const { sim, cx, half, pos, fc, fr, bodyN, F } = this, { C, R } = sim, n = sim.count * 3; for (let i = 0; i < n; i++) cx[i] = sim.prev[i] + (sim.x[i] - sim.prev[i]) * alpha;
    // 2x cubic refinement of the simulated cage, around then along.
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { const a = (r * C + (c + C - 1) % C) * 3, b = (r * C + c) * 3, d = (r * C + (c + 1) % C) * 3, e = (r * C + (c + 2) % C) * 3, o = (r * fc + c * 2) * 3; for (let k = 0; k < 3; k++) { half[o + k] = cx[b + k]; half[o + 3 + k] = (9 * (cx[b + k] + cx[d + k]) - cx[a + k] - cx[e + k]) / 16; } }
    const S = fc * 3; for (let r = 0; r < R; r++) { const a = Math.max(0, r - 1) * S, b = r * S, d = Math.min(R - 1, r + 1) * S, e = Math.min(R - 1, r + 2) * S, o = r * 2 * S; for (let i = 0; i < S; i++) { pos[o + i] = half[b + i]; if (r < R - 1) pos[o + S + i] = (9 * (half[b + i] + half[d + i]) - half[a + i] - half[e + i]) / 16; } }
    for (let k = 0; k < 3; k++) pos[(bodyN - 1) * 3 + k] = cx[C * R * 3 + k];
    sim.arms.forEach((arm, s) => {
      const x = this['ax' + s] || (this['ax' + s] = new Float64Array(arm.x.length)); for (let i = 0; i < x.length; i++) x[i] = arm.xp[i] + (arm.x[i] - arm.xp[i]) * alpha;
      const h = this.holes[s], o = bodyN + (SIDES * RINGS + 1) * s, len = sim.armLen0 * arm.scale, sc = arm.reach ? arm.sc : 0, plump = this['pl' + s] = (this['pl' + s] ?? 0) + (sc - (this['pl' + s] ?? 0)) * (dt > 0 ? 1 - Math.exp(-dt * 12) : 0), thin = ARM_R * Math.pow(arm.scale, .16) * (1 + .95 * plump);     // a scratching arm is plumper, so it reads as an arm
      for (let k = 1; k <= RINGS; k++) {
        const loft = .11, u = k <= LOFT ? k / LOFT * loft / len : loft / len + (1 - loft / len) * (k - LOFT) / (RINGS - LOFT); arm.frame(u, F, x);
        const w = k < LOFT ? 1 - Math.sqrt(1 - (1 - k / LOFT) ** 2) : 0, end = clamp((u - .9) / .1, 0, 1), rad = thin * (1 + .55 * Math.sin(end * Math.PI * .8)) * (k === RINGS ? .75 : 1);
        for (let i = 0; i < SIDES; i++) { const c = Math.cos(h.phi[i]) * rad, q = Math.sin(h.phi[i]) * rad, j = (o + (k - 1) * SIDES + i) * 3, m = h.rim[i] * 3; for (let e = 0; e < 3; e++) { const round = F[e] + F[6 + e] * c - F[9 + e] * q; pos[j + e] = round + (pos[m + e] + (F[e] - x[e]) - round) * w; } }
      }
      const j = (o + SIDES * RINGS) * 3; for (let e = 0; e < 3; e++) pos[j + e] = F[e] + F[3 + e] * .012;
      this.fingers && this.fingers[s].forEach(m => { const c = Math.cos(m.userData.a), q = Math.sin(m.userData.a), d = new THREE.Vector3(F[3] * c + F[6] * q, F[4] * c + F[7] * q, F[5] * c + F[8] * q); m.scale.setScalar(1 + .7 * plump); m.position.set(F[0], F[1], F[2]).addScaledVector(d, .04 * (1 + .9 * plump)); m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d); });
    });
    this.geo.attributes.position.needsUpdate = true; this.geo.computeVertexNormals();
    if (!this.ears) return; const b = sim.body, x = this.bx || (this.bx = new Float64Array(b.x.length)); for (let i = 0; i < x.length; i++) x[i] = b.xp[i] + (b.x[i] - b.xp[i]) * alpha; b.frame(1 - 65.5 / (BOTTOM - 62), F, x);
    const T = new THREE.Vector3(F[3], F[4], F[5]), N = new THREE.Vector3(F[6], F[7], F[8]), B = new THREE.Vector3().crossVectors(N, T), M = new THREE.Matrix4().makeBasis(N, T, B);
    for (const e of this.ears) {
      const u = e.userData, r = sim.rest;
      if (u.at === undefined) { let best = 9; for (let i = C; i < C * R; i++) { const d = Math.hypot(r[i * 3] - u.x, r[i * 3 + 1] - u.y, r[i * 3 + 2]); if (d < best) { best = d; u.at = i * 3; } } }   // sewn to the nearest point of the head fabric
      const p = new THREE.Vector3(cx[u.at], cx[u.at + 1], cx[u.at + 2]).addScaledVector(N, u.x - r[u.at]).addScaledVector(T, u.y - r[u.at + 1]).addScaledVector(B, -r[u.at + 2]);
      if (u.last && dt > 0) { const d = Math.min(dt, .033), a = p.clone().sub(u.last).divideScalar(d); u.vel.addScaledVector(a.clone().sub(u.lv || a), -.35); u.lv = a; u.vel.addScaledVector(u.off, -260 * d).multiplyScalar(Math.exp(-7 * d)); u.off.addScaledVector(u.vel, d).clampLength(0, .09); }
      u.last = p.clone(); e.position.copy(p).add(u.off); e.quaternion.setFromRotationMatrix(M); e.rotateZ(u.tilt - u.off.dot(N) * 2);
    }
  }
}
