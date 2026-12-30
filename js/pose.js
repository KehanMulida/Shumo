// Landmarks -> control signals. One detector result is split into four independent parts:
// head, torso, left arm, right arm. No DOM or camera dependency, so it can be tested with synthetic poses.
//
// The view is mirrored: the customer's left arm drives the arm on the left of the screen, like a mirror.

const clamp = (x, a, b) => x < a ? a : x > b ? b : x;
const dead = (x, d) => Math.abs(x) <= d ? 0 : x - Math.sign(x) * d;
export const TRACK = { smooth: .5, bodyGain: 1, headGain: 1, fwdGain: 1, hipGain: 1, armGain: 1, swingSpeed: 4.5 };
export const PARTS = { head: [0, 2, 5, 7, 8], torso: [11, 12], waist: [23, 24], armL: [11, 13, 15], armR: [12, 14, 16] };
const USED = [...new Set(Object.values(PARTS).flat())];

// One Euro filter: steady when still, quick when moving.
class Euro {
  constructor() { this.x = null; this.d = 0; }
  next(x, dt, cut, beta) { if (this.x === null) { this.x = x; return x; } const a = f => 1 / (1 + 1 / (2 * Math.PI * f * dt)); const d = (x - this.x) / dt; this.d += (d - this.d) * a(1.2); this.x += (x - this.x) * a(cut + beta * Math.abs(this.d)); return this.x; }
}

// One swing = a fast stroke followed straight away by a fast stroke back. Raising an arm, holding it, or
// lowering it later is a single stroke and never counts. Positions are in shoulder widths, relative to the shoulder.
export class SwingDetector {
  constructor() { this.reset(); }
  reset() { this.p = null; this.v = [0, 0]; this.stroke = null; this.prev = null; }
  next(p, t, minSpeed) {                            // returns swing strength (1 = just fast enough), or 0
    if (this.p && t - this.t > .2) this.reset();
    if (!this.p) { this.p = p; this.t = t; return 0; }
    const dt = Math.max(1 / 120, t - this.t), v = this.v; for (let k = 0; k < 2; k++) v[k] += ((p[k] - this.p[k]) / dt - v[k]) * .7;
    const speed = Math.hypot(...v), from = this.p; let s = this.stroke, hit = 0; this.p = p; this.t = t;
    if (s && (speed < .8 || v[0] * s.dir[0] + v[1] * s.dir[1] < 0)) {
      const dx = from[0] - s.from[0], dy = from[1] - s.from[1], reach = Math.hypot(dx, dy);
      if (s.peak > minSpeed && reach > .55) {
        const q = this.prev, dir = [dx / reach, dy / reach];
        if (q && s.t - q.t < .25 && q.dir[0] * dir[0] + q.dir[1] * dir[1] < -.3) { hit = clamp(Math.sqrt((q.peak + s.peak) / 2 / minSpeed), 1, 2.5); this.prev = null; } else this.prev = { dir, t, peak: s.peak };
      }
      s = this.stroke = null;
    }
    if (!s && speed > 1.2) this.stroke = { from, t, dir: [v[0] / speed, v[1] / speed], peak: speed };
    else if (s) { s.peak = Math.max(s.peak, speed); const dx = p[0] - s.from[0], dy = p[1] - s.from[1], d = Math.hypot(dx, dy); if (d > .15) s.dir = [dx / d, dy / d]; }
    return hit;
  }
}

export class PoseDriver {
  constructor(params = TRACK) { this.T = params; this.enterAfter = .35; this.exitAfter = .8; this.visit = 0; this.reset(); }
  reset() {
    this.f = {}; this.pt = {}; this.last = null; this.present = false; this.seen = 0; this.lostAt = null; this.base = null; this.warm = 0;
    this.parts = { head: false, torso: false, hips: false, armL: false, armR: false }; this.signal = { lean: 0, torso: 0, head: 0, fwd: 0, hip: 0, crouch: 0, armL: 0, armR: 0, upL: 0, foL: 0, poL: 0, upR: 0, foR: 0, poR: 0 }; this.armSeen = { armL: -9, armR: -9 };
    this.swing = { armL: new SwingDetector(), armR: new SwingDetector() }; this.count = { armL: 0, armR: 0 }; this.events = [];
  }

  // landmarks: MediaPipe pose landmarks of the unmirrored frame, or null. t in seconds.
  push(landmarks, aspect, t) {
    const dt = clamp(this.last === null ? 1 / 30 : t - this.last, 1 / 120, .25); this.last = t;
    const good = (i, v = .5) => { const p = landmarks?.[i]; return p && (p.visibility ?? 1) > v && p.x > -.03 && p.x < 1.03 && p.y > -.03 && p.y < 1.03; };
    const wide = good(11) && good(12) ? Math.hypot((landmarks[11].x - landmarks[12].x) * aspect, landmarks[11].y - landmarks[12].y) : 0;
    this.raw = landmarks; this.aspect = aspect; if (wide < .05) return this.lose(t);                       // nobody, or too far away to follow
    this.lostAt = null; this.seen += dt;
    const cut = 4.5 - 3.6 * this.T.smooth, P = this.pt, had = this.ok || {}; this.ok = {};
    // Outside the picture the detector still reports a confident but guessed position that jitters along the edge,
    // so elbows and wrists only count well inside the frame (with a little hysteresis).
    const arm = i => { const p = landmarks[i], m = had[i] ? .03 : .05; return p && (p.visibility ?? 1) > (had[i] ? .25 : .4) && p.x > m && p.x < 1 - m && p.y > m && p.y < 1 - m; };
    for (const i of USED) { const limb = i > 12 && i < 17; if (limb ? arm(i) : good(i)) {
      const f = this.f[i] || (this.f[i] = [new Euro(), new Euro()]), c = limb ? cut * 2.2 : cut, k = limb ? 16 : 9; P[i] = [f[0].next((1 - landmarks[i].x) * aspect, dt, c, k), f[1].next(landmarks[i].y, dt, c, k)]; this.ok[i] = true;
    } else delete this.f[i]; }
    if (!this.present) { if (this.seen < this.enterAfter) return; this.present = true; this.visit++; this.base = null; this.warm = 0; }
    this.solve(dt, t);
    // Swings use the unfiltered wrist: smoothing would hide exactly the speed we are looking for.
    for (const [k, a, r] of [['armL', 11, 15], ['armR', 12, 16]]) {
      if (!this.ok[r]) { this.swing[k].reset(); continue; }      // a stroke may not span a stay outside the picture
      const w = this.base.w, q = landmarks[r], o = landmarks[a];
      const hit = this.swing[k].next([(o.x - q.x) * aspect / w, (q.y - o.y) / w], t, this.T.swingSpeed); if (hit) { this.count[k]++; this.events.push({ arm: k, strength: hit }); }
    }
  }
  lose(t) { if (this.lostAt === null) this.lostAt = t; if (t - this.lostAt > this.exitAfter) this.reset(); else if (!this.present) this.seen = 0; }

  solve(dt, t) {
    const { pt: P, ok, T, signal: S, parts } = this, mid = (a, b) => [(P[a][0] + P[b][0]) / 2, (P[a][1] + P[b][1]) / 2], sh = mid(11, 12), width = Math.hypot(P[11][0] - P[12][0], P[11][1] - P[12][1]);
    const hips = !!(ok[23] && ok[24]), hip = hips ? mid(23, 24) : null, eyes = ok[2] && ok[5], roll = eyes ? Math.atan2(P[5][1] - P[2][1], P[5][0] - P[2][0]) : 0;
    const skull = ok[7] && ok[8] ? mid(7, 8) : eyes ? mid(2, 5) : null, raw = hips ? Math.atan2(sh[0] - hip[0], Math.max(.02, hip[1] - sh[1])) : Math.atan2(P[12][1] - P[11][1], P[12][0] - P[11][0]) * .7;
    let b = this.base; if (!b) b = this.base = { x: sh[0], y: sh[1], w: width, px: sh[0], py: sh[1], speed: 0, roll: 0, off: 0, tilt: 0, hips };
    this.warm += dt; const early = this.warm < .5, ease = tau => 1 - Math.exp(-dt / tau), moved = Math.abs(Math.log(width / b.w)) > .16;
    b.w += (width - b.w) * ease(early ? .15 : moved ? .7 : 6); const w = b.w, off = skull ? (skull[0] - sh[0]) / w : 0;
    b.speed += (Math.hypot(sh[0] - b.px, sh[1] - b.py) / dt / w - b.speed) * ease(.12); b.px = sh[0]; b.py = sh[1];

    // "Upright" is judged from the body itself, never from how someone happened to arrive. Only small
    // constant offsets (a tilted camera, natural posture) are learned, and only while standing still.
    const upright = Math.abs(roll) < .16 && Math.abs(raw) < .13 && Math.abs(off) < .22, still = upright && b.speed < .35;
    if (b.hips !== hips) { b.hips = hips; b.tilt = 0; }
    if (still && !early) { const e = ease(2); b.roll = clamp(b.roll + (roll - b.roll) * e, -.1, .1); b.off = clamp(b.off + (off - b.off) * e, -.1, .1); b.tilt = clamp(b.tilt + (raw - b.tilt) * e, -.09, .09); }
    // Place: standing upright and still anywhere means straight; while leaning or moving the reference is kept.
    b.x += (sh[0] - b.x) * ease(early ? .15 : still ? .45 : 30); b.y += (sh[1] - b.y) * ease(early ? .15 : moved ? .25 : sh[1] < b.y ? .5 : still ? 2.2 : 12);

    const travel = dead((sh[0] - b.x) / w, .04); let tilt = dead(raw - b.tilt, hips ? .035 : .05);
    // Waist: how far the hips are pushed sideways. It drives the lower part of the tube on its own; stepping sideways
    // moves hips and shoulders together and counts only a little. Hips at the picture's edge are guesses: ignored.
    const waist = hips && hip[1] < .96; let push = 0;
    if (waist) {
      if (b.hx === undefined) { b.hx = b.hp = hip[0]; b.hs = 0; } b.hs += (Math.abs(hip[0] - b.hp) / dt / w - b.hs) * ease(.12); b.hp = hip[0];
      b.hx += (hip[0] - b.hx) * ease(early ? .15 : still && b.hs < .25 ? Math.abs(raw - b.tilt) < .05 ? .45 : 3 : 30);
      const shift = (hip[0] - b.hx) / w, along = (sh[0] - b.x) / w * .65; push = dead(shift * along > 0 ? Math.sign(shift) * Math.max(0, Math.abs(shift) - Math.abs(along)) : shift, .04);
      // Hips out to one side under steady shoulders is not a lean to the other side.
      const swing = Math.atan2(hip[0] - b.hx, Math.max(.02, hip[1] - sh[1])); if (swing * tilt < 0) tilt = Math.sign(tilt) * Math.max(0, Math.abs(tilt) - Math.abs(swing));
    } else b.hx = undefined;
    S.hip += (clamp(push * 3 * T.hipGain, -1.1, 1.1) - S.hip) * ease(waist ? .03 : .3);
    S.lean = clamp((travel * .6 + tilt * 1.25) * T.bodyGain, -1.15, 1.15); S.torso = clamp(travel * .35 * T.bodyGain, -.8, .8);
    S.crouch = moved || early ? S.crouch * (1 - ease(.2)) : clamp(dead((sh[1] - b.y) / w, .18) * 1.1 * T.bodyGain, 0, 1);
    // Forwards / backwards. The detector's own depth is far too noisy, but leaning brings the shoulders closer to the
    // camera or takes them away, which shows clearly in their width. Turning sideways also narrows the shoulders,
    // so leaning back only counts as far as the head-to-shoulder distance shrinks as well.
    const size = Math.log(width), neck = skull ? Math.log(Math.max(.01, Math.hypot(sh[0] - skull[0], sh[1] - skull[1]))) : null;
    if (b.size === undefined || early) { b.size = b.size === undefined ? size : b.size + (size - b.size) * ease(.15); if (neck !== null) b.neck = b.neck === undefined ? neck : b.neck + (neck - b.neck) * ease(.15); }
    if (neck !== null && b.neck === undefined) b.neck = neck;
    const grow = size - b.size, tall = neck === null || b.neck === undefined ? 0 : neck - b.neck, near = grow > 0 ? grow : Math.min(0, Math.max(grow, tall));
    // Somebody who walks up keeps their proportions and becomes the new normal; a held lean is foreshortened and stays.
    // Narrow shoulders under an unchanged head are somebody turning: keep the old reference for when they turn back.
    const settle = ease(grow < -.02 && tall - grow > .02 ? 20 : Math.abs(grow) > .22 ? .6 : tall - grow < -.04 ? 8 : Math.abs(grow) > .07 ? 1 : 2.5); b.size += grow * settle; if (neck !== null) b.neck += tall * settle;
    S.fwd += ((early ? 0 : clamp(dead(near, .012) * (near > 0 ? 10 : 7) * T.fwdGain, -1.1, 1.1)) - S.fwd) * ease(.05); S.crouch *= 1 - clamp(S.fwd, 0, 1) * .8;   // bending forwards lowers the shoulders too
    // Head: only its movement relative to the torso. The ears are used for position, so looking sideways is not a tilt.
    const h = eyes ? clamp((dead(roll - b.roll - tilt, .06) * 1.5 + dead(off - b.off, .07) * .9) * T.headGain, -1.1, 1.1) : 0; S.head += (h - S.head) * ease(.05);
    // Arms: upper arm and forearm separately, as angles from "straight out" (0) up (+) or down (-).
    for (const [k, a, e, r, out, z] of [['armL', 11, 13, 15, -1, 'L'], ['armR', 12, 14, 16, 1, 'R']]) {
      const ang = (p, q) => [Math.atan2(p[1] - q[1], (q[0] - p[0]) * out), Math.hypot(p[0] - q[0], p[1] - q[1]) / w], turn = x => Math.atan2(Math.sin(x), Math.cos(x)), seen = ok[e] || ok[r];
      if (seen) {
        this.armSeen[k] = t; let up = S['up' + z], fo = S['fo' + z]; const [u, ul] = ang(P[a], ok[e] ? P[e] : P[r]); if (ul > .18) up += turn(u - up);   // too short on screen = pointing at the camera: keep the last angle
        if (ok[e] && ok[r]) { const [f, fl] = ang(P[e], P[r]); if (fl > .18) fo = turn(f - up); } else fo *= ok[e] ? 1 - ease(.6) : .8;   // hand out of sight: the forearm relaxes gently
        const q = ease(.012); S['up' + z] += (clamp(up, -1.75, 2.1) * T.armGain - S['up' + z]) * q; S['fo' + z] += (clamp(fo, -2.4, 2.4) - S['fo' + z]) * q; S[k] = clamp(S['up' + z] / 1.57, -1.2, 1.2); parts[k] = true;
      } else if (t - this.armSeen[k] > .5) { S[k] += -S[k] * ease(.2); parts[k] = false; }   // brief occlusion: hold the pose
      S['po' + z] = parts[k] ? 1 : 0;
    }
    parts.torso = true; parts.hips = waist; parts.head = !!eyes;
  }
  takeSwings() { const e = this.events; this.events = []; return e; }
  output(o) { if (this.present) Object.assign(o, this.signal, { active: 1 }); }
}
