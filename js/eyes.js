// Eye expressions for the moves. Only the eyes change: they are drawn in the style of the official artwork (thick black
// outline, white ball, big black pupil) and laid over the drawn face. A customer's own face is never touched,
// and nothing is shown outside a move.
import * as THREE from 'three';
import { itch } from './drive.js';

const S = Math.sin, INK = '#000', LID = '#d9fa32', clamp = (x, a, b) => x < a ? a : x > b ? b : x;
// The decal covers this part of the official drawing (in its 1368 x 2868 picture).
const X0 = 330, Y0 = 420, W = 780, H = 400, FULL = [1368, 2868];
const ART = [[508, 625, -.05], [918, 553, -.16]];                             // eye centres and tilt

const oval = (g, rx, ry, fill) => { g.beginPath(); g.ellipse(0, 0, rx, ry, 0, 0, 7); g.fillStyle = fill; g.fill(); g.stroke(); };
const line = (g, w, f) => { g.lineWidth = w; g.beginPath(); f(); g.stroke(); g.lineWidth = 11; };
// Each one draws a single eye around (0, 0). e = -1 / 1: left / right eye on screen.
const DRAW = {
  happy(g) { line(g, 27, () => { g.moveTo(-97, 32); g.quadraticCurveTo(0, -89, 97, 32); }); },
  shut(g) { line(g, 27, () => { g.moveTo(-102, -10); g.quadraticCurveTo(0, 70, 102, -10); }); },
  squeeze(g, e) { line(g, 27, () => { g.moveTo(e * 52, -42); g.lineTo(e * -46, 0); g.lineTo(e * 52, 42); }); },
  wide(g, e, t) { oval(g, 98, 98, '#fff'); g.fillStyle = INK; g.beginPath(); g.arc(7 * S(t * 41), 7 * S(t * 53 + 1), 27, 0, 7); g.fill(); },
  spiral(g, e, t) { oval(g, 96, 96, '#fff'); g.save(); g.rotate(e * t * 5); line(g, 13, () => { for (let a = 0; a < 15.5; a += .2) g.lineTo(Math.cos(a) * a * 5.1, Math.sin(a) * a * 5.1 * e); }); g.restore(); },
  // Half closed, looking to one side.
  lazy(g, e, t, look = 0) {
    g.save(); oval(g, 118, 72, '#fff'); g.clip(); g.fillStyle = INK; g.beginPath(); g.ellipse(look * 58, 12, 56, 66, 0, 0, 7); g.fill(); g.fillStyle = LID; g.fillRect(-130, -90, 260, 86); line(g, 13, () => { g.moveTo(-130, -4); g.lineTo(130, -4); }); g.restore(); line(g, 11, () => g.ellipse(0, 0, 118, 72, 0, 0, 7));
  },
};
// Move -> which eyes at time t of the move.
const FACE = {
  waist: () => ['happy'], bow: () => ['shut'], crouch: () => ['squeeze'], hip: () => ['squeeze'], collapse: () => ['spiral'], whip: () => ['wide'], head: () => ['wide'], flail: () => ['wide'], sway: t => ['lazy', S(t * 1.257)],
  scratch: (t, side) => itch(t) > .5 ? ['shut'] : ['lazy', -side],                // relief while scratching, looks away innocently in between
};

export class Eyes {
  constructor() {
    this.enabled = true; this.k = 0; this.move = null; this.canvas = Object.assign(document.createElement('canvas'), { width: W, height: H }); this.g = this.canvas.getContext('2d');
    const t = this.texture = new THREE.CanvasTexture(this.canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.repeat.set(FULL[0] / W, FULL[1] / H); t.offset.set(-X0 / W, -(FULL[1] - Y0 - H) / H);
  }
  attach(shumo, art) { this.art = art; this.mesh = shumo.addDecal(this.texture); this.mesh.visible = false; this.shumo = shumo; }
  // move: name of the move being played, or null. show: the drawn face is on show. Returns how far the eyes have taken over.
  update(dt, move, t, side, show) {
    if (!this.mesh) return 0; const on = this.enabled && show && !!FACE[move]; if (on) Object.assign(this, { move, t, side }); this.k = clamp(this.k + (on ? dt : -dt) / .15, 0, 1);
    this.mesh.visible = this.k > .01; this.mesh.material.opacity = this.k; if (this.mesh.visible) this.draw(); return this.k;
  }
  draw() {
    const g = this.g, [kind, look] = FACE[this.move](this.t, this.side); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, W, H); g.lineCap = g.lineJoin = 'round'; g.strokeStyle = INK; g.lineWidth = 11;
    g.drawImage(this.art, 660, 660, 200, 150, 660 - X0, 660 - Y0, 200, 150);
    ART.forEach(([x, y, tilt], i) => { g.setTransform(1, 0, 0, 1, x - X0, y - Y0); g.rotate(tilt); DRAW[kind](g, i ? 1 : -1, this.t, look); }); this.texture.needsUpdate = true;
  }
}
