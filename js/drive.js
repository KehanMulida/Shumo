// Camera-free inputs. Every preset is a pure function of time, so a test run is repeatable.
const S = Math.sin, pulse = (t, a, b, e = .18) => Math.max(0, Math.min(1, (t - a) / e)) * Math.max(0, Math.min(1, (b - t) / e));
// Scratching comes in two bursts per round, with a short rest after each.
export const itch = t => pulse(t % 2, .05, 1.45, .15);
export const PRESETS = {
  idle: { name: '待机', period: 8, f: () => ({ active: 0 }) },
  sway: { name: '左右摇摆', period: 5, f: t => ({ active: 1, lean: S(t * 1.257) * .9, armL: S(t * 2.5) * .5, armR: -S(t * 2.5) * .5 }) },
  hip: { name: '低位弯折', period: 6, f: t => { const k = pulse(t, .5, 2.6) - pulse(t, 3.4, 5.4); return { active: 1, torso: k * 1.3, lean: k * .85, armL: .3, armR: .3 }; } },
  waist: { name: '扭腰', period: 4, f: t => ({ active: 1, hip: S(t * 3.142), armL: .4 + S(t * 3.142) * .3, armR: .4 - S(t * 3.142) * .3 }) },
  head: { name: '头部甩动', period: 5, f: t => { const k = pulse(t, .4, 2) - pulse(t, 2.7, 4.3); return { active: 1, head: k * 1.05, torso: -k * .75, armL: k * .4, armR: -k * .4 }; } },
  whip: { name: '快速甩身', period: 4, f: t => ({ active: 1, lean: t < 2.6 ? Math.sign(S(t * 4.83)) * .85 : 0, armL: S(t * 9), armR: S(t * 9 + 1) }) },
  bow: { name: '前后弯腰', period: 6, f: t => ({ active: 1, fwd: S(t * 1.047) * 1.1, armL: .5, armR: .5 }) },
  // side: which arm scratches (-1 = left of the screen). Facing the viewer, belly a little forward, weight on one hip, head
  // tilted the other way as if nothing were going on.
  scratch: { name: '挠屁股', period: 4, f: (t, side = 1) => ({ active: 1, rear: -.22, scY: itch(t) * S(t * 15.708), hip: side * (.42 + .13 * itch(t) * S(t * 15.708)), fwd: 0, lean: 0, torso: 0, head: -side * (.13 + .05 * S(t * 1.571)), yaw: -side * .18, crouch: 0, scL: side < 0 ? 1 : 0, scR: side > 0 ? 1 : 0, armL: -.85, armR: -.85 }) },
  crouch: { name: '下蹲压缩', period: 5, f: t => ({ active: 1, crouch: pulse(t, .6, 2.6, .3), lean: .1 * pulse(t, .6, 2.6), armL: .8, armR: .8 }) },
  flail: { name: '甩臂拉伸', period: 11, f: t => ({ active: t < 8 ? 1 : 0, lean: t < 8 ? .12 * S(t * 2) : 0, armL: S(t * 14) * .9, armR: t > 3 ? S(t * 14 + 1) * .9 : -.5 }), swing: t => [t < 6.5 ? Math.floor(t / .45) : 0, t > 3 && t < 6.5 ? Math.floor((t - 3) / .45) : 0] },
  collapse: { name: '漏气与重新充气', period: 7, f: t => ({ active: .4, leak: pulse(t, .8, 3, .4) * .88, lean: .12 * pulse(t, .8, 3) }) },
};
