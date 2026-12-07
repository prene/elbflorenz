// Entry point: loading, title screen, main loop, pause and map.
import { loadWorld } from './map/world';
import type { World } from './map/world';
import { Camera } from './render/camera';
import { SceneRenderer } from './render/scene';
import { Overview } from './render/overview';
import { Hud } from './ui/hud';
import { Input } from './input';
import { AudioEngine } from './audio/audio';
import { Game } from './game/game';
import { clamp } from './util';
import { findRoute, nearestCarNode } from './map/graph';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = $<HTMLCanvasElement>('game');
const ctx = canvas.getContext('2d', { alpha: false })!;
const overlay = $('touch');
const qs = new URLSearchParams(location.search);

type Mode = 'loading' | 'title' | 'play' | 'pause' | 'map';
let mode: Mode = 'loading';

const cam = new Camera();
const input = new Input(canvas, overlay);
const audio = new AudioEngine();
let world: World;
let game: Game;
let scene: SceneRenderer;
let overview: Overview;
let hud: Hud;
const mapView = { x: 0, y: 0, z: 0.5 };
let mapDrag: { x: number; y: number } | null = null;

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, qs.has('lowres') ? 1 : 1.5);
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  cam.resize(canvas.width, canvas.height, dpr);
  scene?.resized(cam);
}
addEventListener('resize', resize);
resize();

// ------------------------------------------------------------------ loading
const bar = $('load-bar');
const loadText = $('load-text');
const fmtMB = (b: number) => (b / 1e6).toFixed(1).replace('.', ',');

async function boot() {
  try {
    world = await loadWorld('./map/dresden.json', (loaded, total) => {
      const f = total ? loaded / total : 0;
      bar.style.width = `${Math.round(f * 85)}%`;
      loadText.textContent = total ? `Lade Stadtplan … ${fmtMB(loaded)} / ${fmtMB(total)} MB` : `Lade Stadtplan … ${fmtMB(loaded)} MB`;
    });
  } catch (e) {
    loadText.textContent = `Fehler: ${(e as Error).message}`;
    return;
  }
  loadText.textContent = 'Baue die Stadt …';
  bar.style.width = '90%';
  await new Promise((r) => setTimeout(r, 20));
  overview = new Overview(world);
  hud = new Hud(overview);
  scene = new SceneRenderer(world, cam);
  game = new Game(world, cam, input, audio);
  if (qs.has('lat')) {
    const [x, y] = world.fromLatLon(+qs.get('lat')!, +qs.get('lon')!);
    game.player.x = x;
    game.player.y = y;
    cam.snap(x, y, cam.baseSpan());
  }
  (window as unknown as { __game: Game }).__game = game;
  (window as unknown as { __prof: unknown }).__prof = scene.prof;
  if (qs.has('debug')) (window as unknown as { __dbg: unknown }).__dbg = { findRoute, nearestCarNode };
  bar.style.width = '100%';
  showTitle();
  requestAnimationFrame(frame);
}

function showTitle() {
  mode = 'title';
  $('loading').classList.add('hidden');
  $('title').classList.remove('hidden');
  document.title = 'Elbflorenz';
  if (qs.has('autostart')) start();
}

function start() {
  if (mode !== 'title') return;
  $('title').classList.add('hidden');
  input.reset();
  if (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches) input.enableTouch();
  void audio.unlock();
  mode = 'play';
  game.say('Willkommen in Dresden. Drei Leute in der Stadt haben Arbeit für dich.', '#f4ead2', 7);
  game.say('Folge dem Pfeil zum nächsten Kontakt (K, M, L).', '#ffd23f', 7);
  game.banner = { title: 'Elbflorenz', sub: 'Seevorstadt · Wiener Platz', t: 4 };
  canvas.focus();
}

function pause(on: boolean) {
  if (on && mode === 'play') {
    mode = 'pause';
    $('pause').classList.remove('hidden');
    audio.setMuted(true);
  } else if (!on && mode === 'pause') {
    mode = 'play';
    $('pause').classList.add('hidden');
    audio.setMuted(muted);
    input.reset();
  }
}

// storage can be unavailable (sandboxed frames, private mode): settings are a convenience only
const store = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};
let muted = store.get('elbflorenz.muted') === '1';

// ------------------------------------------------------------------ camera zoom (player's choice, remembered)
const ZOOM_MIN = 0.75, ZOOM_MAX = 3, ZOOM_STEP = 1.18;
const ZOOM_PRESETS = [1, 1.7, 2.6]; // touch button cycles these
let zoomPref = clamp(+(store.get('elbflorenz.zoom') ?? 1) || 1, ZOOM_MIN, ZOOM_MAX);
let zoomSave = 0;
function setZoom(z: number) {
  zoomPref = clamp(z, ZOOM_MIN, ZOOM_MAX);
  clearTimeout(zoomSave);
  zoomSave = window.setTimeout(() => store.set('elbflorenz.zoom', zoomPref.toFixed(3)), 400);
}
function updateZoom(dt: number) {
  if (input.zoomSteps) setZoom(zoomPref * ZOOM_STEP ** input.zoomSteps);
  const axis = input.zoomAxis();
  if (axis) setZoom(zoomPref * Math.exp(axis * dt * 1.6));
  if (input.zoomCycle) {
    const next = ZOOM_PRESETS.find((p) => p > zoomPref + 0.05);
    setZoom(next ?? ZOOM_PRESETS[0]);
  }
  input.zoomSteps = 0;
  input.zoomCycle = false;
  cam.userZoom = zoomPref;
}
audio.setMuted(muted);
const musicVol = +(store.get('elbflorenz.music') ?? 0.55);
audio.setMusicVolume(musicVol);

// Browsers only start audio inside a user gesture, and a gamepad press may not count:
// if the game was started from a controller, the next key press or tap unlocks sound.
const retryAudio = () => { if (mode !== 'loading' && mode !== 'title' && !audio.ready) void audio.unlock(); };
addEventListener('pointerdown', retryAudio, true);
addEventListener('keydown', retryAudio, true);
$('btn-start').addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') input.enableTouch(); });
$('btn-start').addEventListener('click', start);
$('btn-resume').addEventListener('click', () => pause(false));
const muteBtn = $<HTMLButtonElement>('btn-mute');
const syncMute = () => { muteBtn.textContent = muted ? 'Ton: aus' : 'Ton: an'; };
syncMute();
muteBtn.addEventListener('click', () => {
  muted = !muted;
  store.set('elbflorenz.muted', muted ? '1' : '0');
  syncMute();
});
const musicSlider = $<HTMLInputElement>('music-vol');
musicSlider.value = String(musicVol);
musicSlider.addEventListener('input', () => {
  audio.setMusicVolume(+musicSlider.value);
  store.set('elbflorenz.music', musicSlider.value);
});
addEventListener('keydown', (e) => {
  if (mode === 'title' && (e.code === 'Enter' || e.code === 'Space')) start();
  else if (mode === 'pause' && (e.code === 'Escape' || e.code === 'KeyP')) { e.preventDefault(); setTimeout(() => pause(false), 0); }
  else if (mode === 'map') {
    if (e.code === 'Equal' || e.code === 'NumpadAdd') mapView.z = clamp(mapView.z * 1.4, 0.12, 3);
    if (e.code === 'Minus' || e.code === 'NumpadSubtract') mapView.z = clamp(mapView.z / 1.4, 0.12, 3);
  }
});
document.addEventListener('visibilitychange', () => { if (document.hidden) pause(true); });
canvas.addEventListener('wheel', (e) => {
  if (mode !== 'map') return;
  mapView.z = clamp(mapView.z * (e.deltaY > 0 ? 1 / 1.2 : 1.2), 0.12, 3);
}, { passive: true });
canvas.addEventListener('pointerdown', (e) => { if (mode === 'map') mapDrag = { x: e.clientX, y: e.clientY }; });
addEventListener('pointermove', (e) => {
  if (mode !== 'map' || !mapDrag) return;
  mapView.x -= (e.clientX - mapDrag.x) / mapView.z;
  mapView.y -= (e.clientY - mapDrag.y) / mapView.z;
  mapDrag = { x: e.clientX, y: e.clientY };
});
addEventListener('pointerup', () => { mapDrag = null; });

// ------------------------------------------------------------------ main loop
const STEP = 1 / 60;
let last = performance.now();
let acc = 0;
let fpsAcc = 0, fpsN = 0;

function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  fpsAcc += dt; fpsN++;
  if (fpsAcc > 0.5) { hud.fps = fpsN / fpsAcc; (window as unknown as { __fps: number }).__fps = hud.fps; fpsAcc = 0; fpsN = 0; }
  input.pollGamepad();
  if (!overview.done) overview.work(mode === 'play' ? 4 : 14);

  if (mode !== 'play') { input.zoomSteps = 0; input.zoomCycle = false; } // +/- and wheel belong to the map there
  if (mode === 'title') {
    cam.userZoom = 1;
    // gamepad A or Start begins the game (keyboard and mouse are handled by DOM events)
    if (input.consume('pause') || input.consume('fire')) { start(); return; }
    // slow fly-over behind the title screen
    const t = now / 1000;
    const [fx, fy] = world.fromLatLon(51.0531, 13.7408);
    cam.update(dt, fx + Math.cos(t * 0.05) * 160, fy + Math.sin(t * 0.05) * 90, 0, 0, cam.baseSpan() * 2.2);
    scene.showMarkers = false;
    scene.draw(ctx, game);
    scene.showMarkers = true;
    return;
  }
  if (mode === 'pause') {
    // gamepad Start resumes (Esc/P are handled by the keydown listener)
    if (input.consume('pause')) { pause(false); return; }
    scene.draw(ctx, game);
    hud.draw(ctx, game, 0);
    return;
  }
  if (mode === 'map') {
    if (input.consume('map') || input.consume('pause')) { mode = 'play'; input.reset(); return; }
    const pan = 900 * dt / mapView.z;
    if (input.held('left')) mapView.x -= pan;
    if (input.held('right')) mapView.x += pan;
    if (input.held('up')) mapView.y -= pan;
    if (input.held('down')) mapView.y += pan;
    game.time += dt;
    hud.drawMap(ctx, game, mapView);
    return;
  }
  if (mode !== 'play') return;

  if (input.consume('pause')) { pause(true); return; }
  if (input.consume('map')) {
    mode = 'map';
    const p = game.playerPos;
    mapView.x = p.x; mapView.y = p.y; mapView.z = clamp(Math.min(cam.W, cam.H) / cam.dpr / 2600, 0.15, 1);
    return;
  }
  updateZoom(dt);
  // mouse aim on foot
  if (input.mouseAim && !game.player.vehicle) {
    game.aim.x = cam.toWorldX(input.mouse.x * cam.dpr);
    game.aim.y = cam.toWorldY(input.mouse.y * cam.dpr);
    game.aim.active = true;
  } else game.aim.active = false;
  input.setTouchContext(!!game.player.vehicle);
  hud.touch = input.touchMode;

  acc += dt;
  let n = 0;
  const t0 = performance.now();
  while (acc >= STEP && n < 6) {
    game.update(STEP);
    acc -= STEP;
    n++;
  }
  if (n >= 6) acc = 0;
  audio.update(dt);
  const t1 = performance.now();
  scene.draw(ctx, game);
  const t2 = performance.now();
  hud.draw(ctx, game, dt);
  const t3 = performance.now();
  scene.prof.sim += ((t1 - t0) / Math.max(1, n) - scene.prof.sim) * 0.1;
  scene.prof.steps += (n - scene.prof.steps) * 0.1;
  scene.prof.scene += (t2 - t1 - scene.prof.scene) * 0.1;
  scene.prof.hud += (t3 - t2 - scene.prof.hud) * 0.1;
  if (game.aim.active && game.player.weapon !== 'fist') drawCrosshair(input.mouse.x * cam.dpr, input.mouse.y * cam.dpr);
}

function drawCrosshair(x: number, y: number) {
  const d = cam.dpr;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2 * d;
  ctx.beginPath();
  ctx.arc(x, y, 8 * d, 0, Math.PI * 2);
  ctx.moveTo(x - 13 * d, y); ctx.lineTo(x - 4 * d, y);
  ctx.moveTo(x + 4 * d, y); ctx.lineTo(x + 13 * d, y);
  ctx.moveTo(x, y - 13 * d); ctx.lineTo(x, y - 4 * d);
  ctx.moveTo(x, y + 4 * d); ctx.lineTo(x, y + 13 * d);
  ctx.stroke();
}

void boot();
