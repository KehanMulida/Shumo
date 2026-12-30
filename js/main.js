import * as THREE from 'three';
import { OrbitControls } from '../lib/OrbitControls.js';
import { Sim, DEFAULTS, PX, BOTTOM, EXTRA } from './sim.js';
import { ShumoMesh } from './mesh.js';
import { PRESETS } from './drive.js';
import { CameraInput } from './camera.js';
import { TRACK } from './pose.js';
import { PersonSkin } from './skin.js';
import { Eyes } from './eyes.js';
import { PhotoSet } from './photo.js';
import { Gestures, POSES, MOVES } from './gesture.js';

const $ = id => document.getElementById(id), stage = $('stage'), canvas = $('view');
const sim = new Sim(), shumo = new ShumoMesh(sim);
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; renderer.toneMapping = THREE.NeutralToneMapping;
const scene = new THREE.Scene(); scene.background = new THREE.Color('#e8e8df'); scene.add(shumo.group);
const camera = new THREE.PerspectiveCamera(28, 1.6, .1, 60), controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.enablePan = false; controls.minDistance = 4; controls.maxDistance = 18; controls.maxPolarAngle = 1.62;
const view = a => { const y = EXTRA * PX / 2; controls.target.set(0, 1.62 + y, 0); camera.position.set(Math.sin(a) * 9.3, 2.1 + y, Math.cos(a) * 9.3); controls.update(); }; view(0);
scene.add(new THREE.HemisphereLight('#ffffff', '#b9bca6', 1.9));
const key = new THREE.DirectionalLight('#fffaf0', 2.5); key.position.set(-3.2, 7, 4.6); key.target.position.set(0, 1.4, 0); key.castShadow = true; key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -4, right: 4, top: 4, bottom: -4, near: 1, far: 16 }); key.shadow.normalBias = .025; key.shadow.radius = 5; scene.add(key, key.target);
const rim = new THREE.DirectionalLight('#e4f0ff', 1.1); rim.position.set(5, 3, -4); scene.add(rim);
const floor = new THREE.Mesh(new THREE.CircleGeometry(14, 48), new THREE.ShadowMaterial({ opacity: .2 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

// Official eyes and nose, cut out of the supplied vector art (body colour made transparent).
const eyes = new Eyes(), art = new Image(); art.onload = () => {
  const c = Object.assign(document.createElement('canvas'), { width: 1368, height: 2868 }), g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(art, 0, 0, c.width, c.height);
  const y0 = 440, d = g.getImageData(0, y0, c.width, 380), p = d.data; for (let i = 0; i < p.length; i += 4) { const a = Math.hypot(p[i] - 217, p[i + 1] - 250, p[i + 2] - 50); p[i + 3] = Math.min(p[i + 3], a * 2.2); }
  g.clearRect(0, 0, c.width, c.height); g.putImageData(d, 0, y0); g.clearRect(0, 0, 330, c.height); g.clearRect(1080, 0, 300, c.height);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; shumo.addFace(t); eyes.attach(shumo, c); shumo.face.visible = $('face').checked;
}; art.src = 'assets/idle.svg';

const TRACK0 = { ...TRACK }, cam = new CameraInput($('video'), $('preview'), (text, kind) => { $('camStatus').textContent = text; $('camStatus').dataset.kind = kind; $('camStart').disabled = cam.wanted; $('camStop').disabled = !cam.wanted; $('preview').hidden = !cam.live; });
const skin = new PersonSkin(renderer, shumo); cam.wantSkin = () => skin.enabled; cam.onFrame = f => skin.frame(f);
async function openCamera(id) { setSource('camera'); await cam.start(id); listCameras(); }
async function listCameras() {
  const s = $('camList'), all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput' && d.deviceId), now = cam.stream?.getVideoTracks()[0]?.getSettings().deviceId;
  s.replaceChildren(...all.map((d, i) => new Option(d.label || '摄像头 ' + (i + 1), d.deviceId, false, d.deviceId === now))); s.hidden = all.length < 2;
}
$('camStart').onclick = () => openCamera(); $('camStop').onclick = () => cam.stop(); $('camList').onchange = e => openCamera(e.target.value); addEventListener('pagehide', () => cam.stop());

const gestures = new Gestures();
let visit = 0, swings = [0, 0], source = 'mouse', t0 = 0, paused = false, hover = false; const mouse = { x: 0, y: 0 }, manual = { lean: 0, torso: 0, head: 0, fwd: 0, hip: 0, crouch: 0, leak: 0, armL: 0, armR: 0 };
function input() {
  const o = sim.input; for (const k in o) o[k] = 0;
  for (const e of cam.driver.takeSwings()) if (source === 'camera') sim.addSwing(e.arm === 'armL' ? 0 : 1, e.strength);
  if (source === 'camera' && cam.driver.visit !== visit) { visit = cam.driver.visit; sim.clearGrowth(); }              // every customer starts from the default length
  if (source === 'mouse') { if (hover) Object.assign(o, { active: 1, lean: mouse.x * 1.05, crouch: Math.max(0, mouse.y - .15) * 1.1, armL: -mouse.x * .8, armR: mouse.x * .8 }); }
  else if (source === 'camera') { cam.driver.output(o); gestures.apply(cam.driver, o, DT); }
  else if (source === 'manual') Object.assign(o, manual, { active: 1 });
  else { const p = PRESETS[source], t = (sim.time - t0) % p.period; Object.assign(o, p.f(t)); if (p.swing) { const n = p.swing(t); n.forEach((k, i) => { if (k > swings[i]) sim.addSwing(i, 1.2); }); swings = n; } }
}
stage.addEventListener('pointermove', e => { const r = stage.getBoundingClientRect(); hover = true; mouse.x = (e.clientX - r.left) / r.width * 2 - 1; mouse.y = (e.clientY - r.top) / r.height * 2 - 1; });
stage.addEventListener('pointerleave', () => hover = false);

const modes = [['camera', '摄像头'], ['mouse', '鼠标跟随'], ['manual', '手动滑块'], ...Object.entries(PRESETS).map(([k, p]) => [k, p.name])];
function setSource(s) { source = s; t0 = sim.time; for (const b of $('modes').children) b.setAttribute('aria-pressed', b.dataset.k === s); $('manual').hidden = s !== 'manual'; }
for (const [k, n] of modes) { const b = document.createElement('button'); b.textContent = n; b.dataset.k = k; b.onclick = () => k === 'camera' && !cam.wanted ? openCamera() : setSource(k); $('modes').append(b); }

function slider(box, obj, k, label, a, b, step, fmt = v => v.toFixed(2)) {
  const l = document.createElement('label'), v = document.createElement('b'), i = Object.assign(document.createElement('input'), { type: 'range', min: a, max: b, step, value: obj[k], id: 'p-' + k + (obj === manual ? '-m' : '') }); l.className = 'range'; l.append(label, v, i); const show = () => v.textContent = fmt(+i.value); show();
  i.oninput = () => { obj[k] = +i.value; show(); }; l.sync = () => { i.value = obj[k]; show(); }; $(box).append(l);
}
for (const k in POSES) {                         // which pose starts which move
  const l = document.createElement('label'), s = document.createElement('select'); l.className = 'pose'; s.append(new Option('不触发', ''), ...Object.keys(MOVES).map(m => new Option(PRESETS[m].name, m, false, m === gestures.map[k]))); s.onchange = () => gestures.map[k] = s.value; l.append(POSES[k].name, s); $('poses').append(l);
}
$('eyeMove').onchange = e => { eyes.enabled = e.target.checked; };
$('gest').onchange = e => { gestures.enabled = e.target.checked; };
const P = sim.P;
slider('params', P, 'follow', '动作跟随灵敏度', .2, 2, .05); slider('params', P, 'gain', '动作放大倍率', .3, 1.6, .05); slider('params', P, 'softness', '身体柔软程度', 0, 1, .02); slider('params', P, 'bending', '布料弯曲刚度', 0, 1, .02);
slider('params', P, 'pressure', '内部压力', .3, 1.6, .02); slider('params', P, 'volume', '体积约束强度', 0, 1, .02); slider('params', P, 'damping', '阻尼', 0, 1, .02); slider('params', P, 'gravity', '重力', 0, 2, .05); slider('params', P, 'rebound', '弹性回弹', 0, 1, .02);
slider('params', P, 'substeps', '物理求解次数', 6, 20, 1, v => String(v)); slider('arms', TRACK, 'swingSpeed', '甩动速度阈值（肩宽/秒）', 2, 10, .1, v => v.toFixed(1)); slider('arms', P, 'armFollow', '手臂跟随力度', 0, 1, .02); slider('arms', P, 'armGrow', '每次甩动增长', .1, 1.5, .05); slider('arms', P, 'armMax', '最大长度倍数', 1, 5, .1); slider('arms', P, 'armRetract', '离场回缩速度', .3, 6, .1);
slider('arms', P, 'armL', '左臂起始长度', 1, 5, .05); slider('arms', P, 'armR', '右臂起始长度', 1, 5, .05);
$('swingL').onclick = () => sim.addSwing(0); $('swingR').onclick = () => sim.addSwing(1); $('armClear').onclick = () => sim.clearGrowth();
slider('track', TRACK, 'smooth', '追踪平滑', 0, 1, .02); slider('track', TRACK, 'bodyGain', '身体动作灵敏度', .3, 2, .05); slider('track', TRACK, 'fwdGain', '前后摇晃灵敏度', 0, 2, .05); slider('track', TRACK, 'hipGain', '腰部灵敏度', 0, 2, .05); slider('track', TRACK, 'headGain', '头部动作灵敏度', 0, 2, .05); slider('track', TRACK, 'armGain', '手臂动作灵敏度', .3, 1.5, .05);
[['lean', '整体倾斜', -1.2], ['torso', '身体推移', -1.2], ['head', '头部偏转', -1.2], ['fwd', '前后', -1.2], ['hip', '腰部左右', -1.2], ['crouch', '下压', 0], ['leak', '漏气', 0], ['armL', '左臂抬放', -1.2], ['armR', '右臂抬放', -1.2]].forEach(([k, n, a]) => slider('manual', manual, k, n, a, a ? 1.2 : 1, .02));
$('defaults').onclick = () => { Object.assign(P, DEFAULTS); Object.assign(TRACK, TRACK0); for (const l of [...$('params').children, ...$('track').children, ...$('arms').children]) l.sync?.(); };
$('reset').onclick = () => { sim.reset(); t0 = 0; }; $('pause').onclick = () => { paused = !paused; $('pause').textContent = paused ? '继续' : '暂停'; };
$('front').onclick = () => view(0); $('quarter').onclick = () => view(.75); $('side').onclick = () => view(1.57);
$('wire').onchange = e => shumo.wire.visible = e.target.checked; $('skin').onchange = e => { skin.enabled = e.target.checked; };
const project = () => document.fullscreenElement ? document.exitFullscreen() : stage.requestFullscreen();
$('full').onclick = project; addEventListener('keydown', e => { if (e.key.toLowerCase() === 'f' && !e.ctrlKey && !e.metaKey && !e.altKey) project(); });
let awake = null; async function keepAwake() { const want = !!document.fullscreenElement || document.body.classList.contains('show'); try { if (want && !document.hidden && (!awake || awake.released)) awake = await navigator.wakeLock?.request('screen'); else if (!want) { await awake?.release(); awake = null; } } catch { } }
document.addEventListener('fullscreenchange', keepAwake); document.addEventListener('visibilitychange', keepAwake);

function resize() { const w = stage.clientWidth, h = stage.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.fov = camera.aspect < 1.1 ? 40 : 28; camera.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(stage); resize();

let last = 0, acc = 0, frames = 0, mark = 0, cost = 0, worst = 0; const DT = 1 / 60;
function render(alpha, dt) {
  const worn = skin.update(dt, cam.live && cam.driver.present), f = shumo.face; if (f) {
    const bare = $('faceOver').checked || worn < .5, p = source === 'camera' ? gestures.play : null, k = eyes.update(dt, p ? p.move : source === 'camera' ? null : source, p ? p.at : PRESETS[source] ? (sim.time - t0) % PRESETS[source].period : 0, p ? p.side : 1, bare, !bare || $('face').checked);
    f.material.opacity = ($('faceOver').checked ? 1 : 1 - worn) * (1 - k); f.visible = $('face').checked && f.material.opacity > .01; }   // the customer's own face replaces the drawn one
  shumo.update(alpha, dt); controls.update(); renderer.render(scene, camera); }
function loop(now) {
  requestAnimationFrame(loop); if (lab.hold) return; const dt = Math.min(.05, (now - (last || now)) / 1000); last = now; if (!paused) acc += dt;
  let n = 0; while (acc >= DT && n < 2) { const a = performance.now(); input(); sim.step(DT); const c = performance.now() - a; cost += (c - cost) * .05; worst = Math.max(worst, c); acc -= DT; n++; } if (acc > DT) acc = 0;   // slow down rather than spiral
  render(acc / DT, dt); frames++;
  if (now - mark > 500) { const s = sim.stats; if (s) $('hud').textContent = `${(frames / (now - mark) * 1000).toFixed(0)} fps · 物理 ${cost.toFixed(1)} ms · 折点高度 ${s.kink > .25 ? (s.kinkAt * 100).toFixed(0) + '%' : '—'} · 最扁截面 ${(s.flat * 100).toFixed(0)}% · 体积 ${(s.volume * 100).toFixed(0)}% · 最低气压 ${(s.minP * 100).toFixed(0)}%` + (cam.live ? ` · 识别 ${cam.stats.hz.toFixed(0)} 次/秒，延迟 ${cam.stats.latency.toFixed(0)} ms` : ""); $('armState').textContent = `左臂 ${sim.arms[0].scale.toFixed(1)} 倍 · 右臂 ${sim.arms[1].scale.toFixed(1)} 倍` + (cam.live ? ` · 甩动 左 ${cam.driver.count.armL} 次，右 ${cam.driver.count.armR} 次` : ''); $('poseState').textContent = gestures.play ? `正在播放：${PRESETS[gestures.play.move].name}（${POSES[gestures.play.pose].name}）` : '摆好姿势保持约半秒就会触发。双手和手肘都要在画面里。'; frames = 0; mark = now; }
}
const photo = new PhotoSet({ renderer, render: () => render(acc / DT, 0), gallery: $('gallery'), capture: $('capture'), save: $('download'), hint: $('capHint'), overlay: $('count') });
addEventListener('keydown', e => { if (e.key.toLowerCase() === 'p' && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey) photo.shoot(); });
export const lab = window.__lab = { photo, eyes, gestures, cam, skin, openCamera, sim, shumo, camera, controls, render, setSource, view, input, hold: false, get worst() { return worst; }, clearWorst() { worst = 0; } };
const query = new URLSearchParams(location.search), preset = query.get('preset'); setSource(preset in PRESETS ? preset : 'mouse'); requestAnimationFrame(loop);
if (query.has('show')) { document.body.classList.add('show'); keepAwake(); }   // projection window without the panel
if (query.has('camera')) openCamera();             // unattended start for the installation
