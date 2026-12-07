// Keyboard, mouse, gamepad and touch input, folded into a few actions and axes.
import { clamp } from './util';

export type Action =
  | 'up' | 'down' | 'left' | 'right'
  | 'handbrake' | 'fire' | 'enter' | 'weaponNext' | 'weaponPrev'
  | 'horn' | 'radio' | 'map' | 'pause' | 'walk';

// KeyboardEvent.code is the physical key, so this also works on QWERTZ.
const KEYS: Record<Action, string[]> = {
  up: ['KeyW', 'ArrowUp'],
  down: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  handbrake: ['Space'],
  fire: ['Space', 'ControlLeft', 'ControlRight'],
  enter: ['KeyF', 'Enter'],
  weaponNext: ['KeyE'],
  weaponPrev: ['KeyQ'],
  horn: ['KeyH'],
  radio: ['KeyR'],
  map: ['KeyM', 'Tab'],
  pause: ['Escape', 'KeyP'],
  walk: ['ShiftLeft', 'ShiftRight'],
};

// Standard gamepad mapping
const PAD: Partial<Record<Action, number[]>> = {
  handbrake: [0], fire: [0, 7], enter: [3], horn: [1], radio: [2], weaponPrev: [4], weaponNext: [5], map: [8], pause: [9],
  up: [12], down: [13], left: [14], right: [15],
};

interface TouchBtn { el: HTMLElement; action: Action; held: boolean }

export class Input {
  private keys = new Set<string>();
  private pressedSet = new Set<Action>();
  private padHeld = new Set<Action>();
  private padAxes = { lx: 0, ly: 0, rt: 0, lt: 0, ry: 0 };
  /** Pointer in CSS pixels. */
  mouse = { x: 0, y: 0, down: false, moved: -1e9 };
  /** Zoom notches since last read: + zooms out, - zooms in (wheel, +/- keys). */
  zoomSteps = 0;
  /** The touch Zoom button was tapped (cycles preset zoom levels). */
  zoomCycle = false;
  touchMode = false;
  private stick = { id: -1, cx: 0, cy: 0, x: 0, y: 0 };
  private stickEl: HTMLElement | null = null;
  private knobEl: HTMLElement | null = null;
  private touchBtns: TouchBtn[] = [];
  enabled = true;

  constructor(canvas: HTMLCanvasElement, private overlay: HTMLElement) {
    addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!e.repeat) this.keyAction(e.code, true);
      if (e.code === 'Equal' || e.code === 'NumpadAdd' || e.code === 'BracketRight') this.zoomSteps--;
      if (e.code === 'Minus' || e.code === 'NumpadSubtract' || e.code === 'Slash') this.zoomSteps++;
      this.keys.add(e.code);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.mouse.down = false; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') return this.touchStart(e);
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      this.mouse.moved = performance.now();
      if (e.button === 0) { this.mouse.down = true; this.pressedSet.add('fire'); }
      if (e.button === 2) this.pressedSet.add('enter');
    });
    addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return this.touchMove(e);
      this.mouse.x = e.clientX; this.mouse.y = e.clientY;
      this.mouse.moved = performance.now();
    });
    addEventListener('pointerup', (e) => {
      if (e.pointerType === 'touch') return this.touchEnd(e);
      if (e.button === 0) this.mouse.down = false;
    });
    addEventListener('pointercancel', (e) => { if (e.pointerType === 'touch') this.touchEnd(e); });
    // mouse wheel zooms the camera (weapons stay on Q / E)
    canvas.addEventListener('wheel', (e) => { this.zoomSteps += e.deltaY > 0 ? 1 : -1; }, { passive: true });
  }

  private keyAction(code: string, _down: boolean) {
    for (const a in KEYS) if (KEYS[a as Action].includes(code)) this.pressedSet.add(a as Action);
  }

  /** Mouse aim is active while the pointer moved recently or a button is held. */
  get mouseAim(): boolean {
    return !this.touchMode && (this.mouse.down || performance.now() - this.mouse.moved < 2500);
  }

  // ------------------------------------------------------------------ queries
  held(a: Action): boolean {
    for (const k of KEYS[a]) if (this.keys.has(k)) return true;
    if (this.padHeld.has(a)) return true;
    // a click (or key tap) shorter than one frame still fires once
    if (a === 'fire' && (this.mouse.down || this.pressedSet.has('fire'))) return true;
    for (const b of this.touchBtns) if (b.held && (b.action === a || (b.action === 'fire' && a === 'handbrake'))) return true;
    return false;
  }

  /** Was the action triggered since the last simulation step? */
  pressed(a: Action): boolean {
    return this.pressedSet.has(a);
  }

  /** For UI actions handled outside the simulation: read and clear. */
  consume(a: Action): boolean {
    const had = this.pressedSet.has(a);
    this.pressedSet.delete(a);
    return had;
  }

  throttle(): number {
    let t = this.held('up') ? 1 : 0;
    t = Math.max(t, this.padAxes.rt);
    if (this.stick.id >= 0) t = Math.max(t, clamp(-this.stick.y * 1.4, 0, 1));
    return t;
  }

  brakeAxis(): number {
    let b = this.held('down') ? 1 : 0;
    b = Math.max(b, this.padAxes.lt);
    if (this.stick.id >= 0) b = Math.max(b, clamp(this.stick.y * 1.4, 0, 1));
    return b;
  }

  steer(): number {
    let s = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    if (Math.abs(this.padAxes.lx) > Math.abs(s)) s = this.padAxes.lx;
    if (this.stick.id >= 0 && Math.abs(this.stick.x) > 0.05) s = clamp(this.stick.x * 1.3, -1, 1);
    return s;
  }

  moveX(): number {
    let x = (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0);
    if (Math.abs(this.padAxes.lx) > Math.abs(x)) x = this.padAxes.lx;
    if (this.stick.id >= 0) x = this.stick.x;
    return x;
  }

  moveY(): number {
    let y = (this.held('down') ? 1 : 0) - (this.held('up') ? 1 : 0);
    if (Math.abs(this.padAxes.ly) > Math.abs(y)) y = this.padAxes.ly;
    if (this.stick.id >= 0) y = this.stick.y;
    return y;
  }

  /** Right stick, vertical: >0 (pulled down) zooms out, <0 zooms in. */
  zoomAxis(): number {
    return this.padAxes.ry;
  }

  /** Called by the simulation after each fixed step. */
  endFrame() {
    this.pressedSet.delete('enter');
    this.pressedSet.delete('weaponNext');
    this.pressedSet.delete('weaponPrev');
    this.pressedSet.delete('horn');
    this.pressedSet.delete('radio');
    this.pressedSet.delete('fire');
    this.pressedSet.delete('handbrake');
    this.pressedSet.delete('up');
    this.pressedSet.delete('down');
    this.pressedSet.delete('left');
    this.pressedSet.delete('right');
    this.pressedSet.delete('walk');
  }

  /** Clear everything (e.g. when pausing). */
  reset() {
    this.pressedSet.clear();
    this.keys.clear();
    this.mouse.down = false;
  }

  // ------------------------------------------------------------------ gamepad
  pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const gp = [...pads].find((p) => p && p.connected);
    const prev = new Set(this.padHeld);
    this.padHeld.clear();
    if (!gp) { this.padAxes.lx = this.padAxes.ly = this.padAxes.rt = this.padAxes.lt = this.padAxes.ry = 0; return; }
    const dz = (v: number) => (Math.abs(v) < 0.18 ? 0 : (v - Math.sign(v) * 0.18) / 0.82);
    this.padAxes.lx = dz(gp.axes[0] ?? 0);
    this.padAxes.ly = dz(gp.axes[1] ?? 0);
    this.padAxes.rt = gp.buttons[7]?.value ?? 0;
    this.padAxes.lt = gp.buttons[6]?.value ?? 0;
    this.padAxes.ry = dz(gp.axes[3] ?? 0);
    for (const a in PAD) {
      const act = a as Action;
      if (act === 'fire' && (gp.buttons[7]?.value ?? 0) > 0 && !(gp.buttons[0]?.pressed)) continue; // RT is throttle in cars
      if (PAD[act]!.some((i) => gp.buttons[i]?.pressed)) {
        this.padHeld.add(act);
        if (!prev.has(act)) this.pressedSet.add(act);
      }
    }
    // right trigger also fires on foot
    if ((gp.buttons[7]?.value ?? 0) > 0.5) this.padHeld.add('fire');
  }

  // ------------------------------------------------------------------ touch
  enableTouch() {
    if (this.touchMode) return;
    this.touchMode = true;
    const o = this.overlay;
    o.classList.add('touch');
    this.stickEl = document.createElement('div');
    this.stickEl.className = 'stick';
    this.knobEl = document.createElement('div');
    this.knobEl.className = 'knob';
    this.stickEl.appendChild(this.knobEl);
    o.appendChild(this.stickEl);
    const btns: [Action, string, string][] = [
      ['fire', 'Feuer', 'b-fire'],
      ['enter', 'Ein/Aus', 'b-enter'],
      ['weaponNext', 'Waffe', 'b-weapon'],
      ['horn', 'Hupe', 'b-horn'],
      ['map', 'Karte', 'b-map'],
      ['pause', 'II', 'b-pause'],
    ];
    for (const [action, label, cls] of btns) {
      const el = document.createElement('button');
      el.className = `tbtn ${cls}`;
      el.textContent = label;
      const b: TouchBtn = { el, action, held: false };
      el.addEventListener('pointerdown', (e) => { e.preventDefault(); b.held = true; this.pressedSet.add(action); el.classList.add('on'); });
      const up = () => { b.held = false; el.classList.remove('on'); };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
      el.addEventListener('pointerleave', up);
      o.appendChild(el);
      this.touchBtns.push(b);
    }
    // camera zoom: cycles through near / normal / far
    const z = document.createElement('button');
    z.className = 'tbtn b-zoom';
    z.textContent = 'Zoom';
    z.addEventListener('pointerdown', (e) => { e.preventDefault(); this.zoomCycle = true; z.classList.add('on'); });
    const zu = () => z.classList.remove('on');
    z.addEventListener('pointerup', zu);
    z.addEventListener('pointercancel', zu);
    z.addEventListener('pointerleave', zu);
    o.appendChild(z);
  }

  /** Label the fire button by context (Feuer on foot, Handbremse in a car). */
  setTouchContext(inCar: boolean) {
    const b = this.touchBtns.find((t) => t.action === 'fire');
    if (b) b.el.textContent = inCar ? 'Handbremse' : 'Feuer';
  }

  private touchStart(e: PointerEvent) {
    this.enableTouch();
    if (this.stick.id >= 0 || e.clientX > innerWidth * 0.5) return;
    this.stick.id = e.pointerId;
    this.stick.cx = e.clientX;
    this.stick.cy = e.clientY;
    this.stick.x = this.stick.y = 0;
    if (this.stickEl) {
      this.stickEl.style.display = 'block';
      this.stickEl.style.left = `${e.clientX}px`;
      this.stickEl.style.top = `${e.clientY}px`;
    }
    this.moveKnob();
  }

  private touchMove(e: PointerEvent) {
    if (e.pointerId !== this.stick.id) return;
    const R = 56;
    let dx = e.clientX - this.stick.cx, dy = e.clientY - this.stick.cy;
    const d = Math.hypot(dx, dy);
    if (d > R) { dx *= R / d; dy *= R / d; }
    this.stick.x = dx / R;
    this.stick.y = dy / R;
    this.moveKnob();
  }

  private touchEnd(e: PointerEvent) {
    if (e.pointerId !== this.stick.id) return;
    this.stick.id = -1;
    this.stick.x = this.stick.y = 0;
    if (this.stickEl) this.stickEl.style.display = 'none';
  }

  private moveKnob() {
    if (this.knobEl) this.knobEl.style.transform = `translate(${this.stick.x * 56}px, ${this.stick.y * 56}px)`;
  }
}
