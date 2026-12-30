// Special poses that make Shǔmo perform a move. The customer holds a pose for a moment; the move is then laid over
// the live tracking: it takes over the body channels it needs, the arms stay with the customer.
// Works on the driver's filtered points only, so it can be tested without a camera.
import { PRESETS } from './drive.js';

const HOLD = .6, FADE = .3, REST = 1, clamp = (x, a, b) => x < a ? a : x > b ? b : x;
// from / dur: which part of the preset is played; loop: goes on for as long as the pose is held.
export const MOVES = {
  waist: { from: 0, dur: 4, loop: true }, collapse: { from: .7, dur: 3.6 }, whip: { from: 0, dur: 3 }, bow: { from: 0, dur: 6, loop: true },
  sway: { from: 0, dur: 5, loop: true }, head: { from: .3, dur: 4.2 }, crouch: { from: .5, dur: 2.6 }, scratch: { from: 0, dur: 4, loop: true },
};
// Each test gets the arms relative to their own shoulder, in shoulder widths: x outwards, y downwards.
export const POSES = {
  hips: { name: '双手叉腰', move: 'waist', test: (l, r) => [l, r].every(a => a.e[0] > .2 && a.w[0] < .25 && a.w[0] > -.5 && a.e[0] - a.w[0] > .2 && a.w[1] > .65 && a.w[1] < 1.8 && a.w[1] - a.e[1] > .2) },
  head: { name: '双手抱头', move: 'collapse', test: (l, r, gap) => gap > .2 && [l, r].every(a => a.e[0] > .15 && a.e[0] - a.w[0] > .25 && a.w[0] > -.55 && a.w[1] < -.15 && a.w[1] > -.95) },     // crossed wrists would be nicer, but the detector swaps them back
  roof: { name: '双手举过头顶合拢', move: 'whip', test: (l, r, gap) => Math.abs(gap) < .5 && l.w[1] < -.95 && r.w[1] < -.95 },
  behind: { name: '单手放背后', move: 'scratch', hold: .8 },                       // tested in behind(): the hand is out of sight
};

export class Gestures {
  constructor() { this.enabled = true; this.map = Object.fromEntries(Object.entries(POSES).map(([k, p]) => [k, p.move])); this.count = 0; this.reset(); }
  reset() { this.pose = null; this.held = 0; this.gone = 0; this.used = false; this.play = null; this.rest = 0; this.visit = -1; this.vis = [1, 1]; this.side = 1; this.seen = null; }

  // A hand behind the back: the elbow points out, the detector guesses the wrist somewhere behind the trunk and says
  // itself that it cannot see it (visibility .35-.7; a hand in front of the body or on the hip has more than .9).
  behind(d, keep) {
    const q = d.raw, w = d.base?.w, A = d.aspect; if (!q || !w || !d.ok) return 0;
    if (q !== this.seen) { this.seen = q; [15, 16].forEach((i, k) => this.vis[k] += ((q[i].visibility ?? 1) - this.vis[k]) * .3); }
    const hid = [[11, 13, 15, -1], [12, 14, 16, 1]].map(([s, e, h, out], k) => { const x = i => (q[s].x - q[i].x) * A * out / w, y = i => (q[i].y - q[s].y) / w; return d.ok[e] && this.vis[k] < (keep ? .82 : .75) && x(e) > .04 && x(e) - x(h) > .25 && x(h) > -.9 && x(h) < (keep ? .12 : .02) && y(e) > .3 && y(h) > .5 && y(h) < 1.6 && q[h].y < .97; });
    return hid[0] === hid[1] ? 0 : hid[0] ? -1 : 1;   // exactly one hand
  }
  detect(d) {
    const side = d.present && d.lostAt === null ? this.behind(d, this.pose === 'behind') : 0; if (side && (this.pose !== 'behind' || side === this.side)) { this.side = side; return 'behind'; }
    const P = d.pt, ok = d.ok, w = d.base?.w; if (!d.present || d.lostAt !== null || !w || !ok || ![11, 12, 13, 14, 15, 16].every(i => ok[i])) return null;
    const arm = (s, e, h, out) => ({ e: [(P[e][0] - P[s][0]) * out / w, (P[e][1] - P[s][1]) / w], w: [(P[h][0] - P[s][0]) * out / w, (P[h][1] - P[s][1]) / w] });
    const l = arm(11, 13, 15, -1), r = arm(12, 14, 16, 1), gap = (P[16][0] - P[15][0]) / w; for (const k in POSES) if (POSES[k].test?.(l, r, gap)) return k; return null;
  }

  // Once per physics step, after the driver has written its signals into o.
  apply(d, o, dt) {
    if (!d.present || !this.enabled) { if (this.play || this.pose) this.reset(); return; }
    if (d.visit !== this.visit) { this.reset(); this.visit = d.visit; }
    const now = this.detect(d);
    if (now && now === this.pose) { this.held += dt; this.gone = 0; } else if (this.pose && (this.gone += dt) < .25) { /* a short gap in the detection */ } else { this.pose = now; this.held = 0; this.gone = 0; this.used = false; }
    this.rest = Math.max(0, this.rest - dt);
    if (!this.play && this.pose && !this.used && !this.rest && this.held >= (POSES[this.pose].hold || HOLD) && MOVES[this.map[this.pose]]) { this.used = true; this.count++; this.play = { pose: this.pose, move: this.map[this.pose], side: this.pose === 'behind' ? this.side : 1, t: 0, k: 0 }; }
    const p = this.play; if (!p) return; const m = MOVES[p.move], on = m.loop ? p.t < m.dur - FADE || (this.pose === p.pose && !p.end) : p.t < m.dur - FADE; if (!on) p.end = true;
    p.t += dt; p.k = clamp(p.k + (p.end ? -dt : dt) / FADE, 0, 1); if (p.end && !p.k) { this.play = null; this.rest = REST; return; }
    const pre = PRESETS[p.move], f = pre.f(p.at = (m.from + p.t) % pre.period, p.side), k = p.k * p.k * (3 - 2 * p.k); for (const c in f) if (c !== 'armL' && c !== 'armR') o[c] += (f[c] - o[c]) * k;
  }
}
