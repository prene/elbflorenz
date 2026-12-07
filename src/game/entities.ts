// Vehicles and pedestrians: state, arcade physics and collision response.
import type { World, Edge } from '../map/world';
import { clamp } from '../util';
import type { VehicleModel, PedKind, PedLook, WeaponId } from './models';
import { randomLook } from './models';

// ------------------------------------------------------------------ vehicles
export interface DriverState {
  mode: 'cruise' | 'pursue' | 'flee' | 'goto' | 'stopped' | 'escort';
  route: { edge: Edge; dir: 1 | -1 }[];
  s: number;
  lane: number;
  speedFactor: number;
  blocked: number;
  honkT: number;
  bypass: number;
  repath: number;
  stuck: number;
  reverse: number;
  goal?: { x: number; y: number };
  goalNode?: number;
  aggressive: boolean;
  /** watchdog: progress along the route in the current window */
  progT?: number;
  progS?: number;
}

export class Vehicle {
  static seq = 1;
  readonly id = Vehicle.seq++;
  readonly model: VehicleModel;
  color: string;
  x: number;
  y: number;
  h: number;
  vx = 0;
  vy = 0;
  w = 0;
  health: number;
  burning = 0; // seconds until explosion once on fire
  wreck = false;
  sink = 0; // 0..1 sinking in the Elbe
  driver: Ped | null = null;
  passenger: Ped | null = null;
  ai: DriverState | null = null;
  throttle = 0;
  brake = 0;
  steer = 0;
  handbrake = false;
  siren = false;
  horn = 0;
  persistent = false;
  tag = '';
  skid = 0;
  lastHitBy: Ped | null = null;
  smoke = 0;
  age = 0;
  readonly radius: number;
  readonly offsets: number[];
  readonly I: number;

  constructor(model: VehicleModel, x: number, y: number, h: number, color?: string) {
    this.model = model;
    this.color = color ?? model.colors[Math.floor(Math.random() * model.colors.length)];
    this.x = x;
    this.y = y;
    this.h = h;
    this.health = model.health;
    this.radius = model.W / 2;
    const n = Math.max(2, Math.round(model.L / model.W) + (model.L > 8 ? 1 : 0));
    const span = model.L - 2 * this.radius;
    this.offsets = Array.from({ length: n }, (_, i) => -span / 2 + (span * i) / (n - 1));
    this.I = (model.mass * (model.L ** 2 + model.W ** 2)) / 12;
  }

  get speed() {
    return Math.hypot(this.vx, this.vy);
  }
  get fwdSpeed() {
    return this.vx * Math.cos(this.h) + this.vy * Math.sin(this.h);
  }
  get dead() {
    return this.wreck || this.health <= 0;
  }
  /** Bounding circle radius. */
  get bound() {
    return Math.hypot(this.model.L / 2, this.model.W / 2);
  }
}

export interface Surface { grass: boolean }

/** Arcade top-down car model: forward/lateral velocity with grip, yaw tracks steering. */
export function stepVehicle(v: Vehicle, dt: number, surf: Surface) {
  const m = v.model;
  const c = Math.cos(v.h), s = Math.sin(v.h);
  let vf = v.vx * c + v.vy * s;
  let vr = -v.vx * s + v.vy * c;
  const canDrive = !v.dead && v.sink === 0;
  const thr = canDrive ? v.throttle : 0;
  const brk = canDrive ? v.brake : 0;
  const hb = canDrive && v.handbrake;
  const dmg = v.health < m.health * 0.3 ? 0.78 : 1;
  const maxV = m.maxSpeed * (surf.grass ? 0.55 : 1) * dmg;

  if (thr > 0) {
    if (vf < -0.3) vf += m.brake * thr * dt;
    else {
      const f = 1 - clamp(vf / maxV, 0, 1) ** 1.6;
      vf += m.accel * thr * f * dt;
    }
  }
  if (brk > 0) {
    if (vf > 0.3) vf -= m.brake * brk * dt;
    else if (vf > -maxV * 0.32) vf -= m.accel * 0.7 * brk * dt;
  }
  const idle = thr === 0 && brk === 0;
  const roll = (surf.grass ? 3.2 : 0.55) + (idle ? 0.9 : 0) + (v.dead ? 4 : 0);
  vf -= Math.sign(vf) * Math.min(Math.abs(vf), roll * dt);
  vf -= vf * Math.abs(vf) * 0.0006 * dt;
  if (hb) vf -= Math.sign(vf) * Math.min(Math.abs(vf), 5.5 * dt);

  // lateral grip: handbrake lets the rear slide
  const grip = m.grip * (surf.grass ? 0.5 : 1) * (hb ? 0.16 : 1);
  const slip = Math.abs(vr);
  v.skid = slip > 2.4 ? clamp((slip - 2.4) / 6, 0, 1) : 0;
  if (brk > 0 && vf > 8 && brk > 0.5) v.skid = Math.max(v.skid, 0.25);
  vr -= vr * Math.min(1, grip * dt);

  // steering
  const sp = Math.abs(vf);
  const scale = clamp(sp / 4.5, 0, 1) * (1 - 0.42 * clamp(sp / m.maxSpeed, 0, 1));
  const target = (canDrive ? v.steer : 0) * m.turn * scale * Math.sign(vf) * (hb ? 1.45 : 1);
  v.w += (target - v.w) * Math.min(1, (hb ? 3.5 : 8.5) * dt);

  v.vx = c * vf - s * vr;
  v.vy = s * vf + c * vr;
  v.h += v.w * dt;
  v.x += v.vx * dt;
  v.y += v.vy * dt;
}

const tmpHit = { x: 0, y: 0, nx: 0, ny: 0, depth: 0 };

/** Push a vehicle out of building walls; returns impact speed (m/s) of the hardest hit. */
export function collideVehicleWorld(v: Vehicle, world: World): number {
  let worst = 0;
  const c = Math.cos(v.h), s = Math.sin(v.h);
  for (const off of v.offsets) {
    const px = v.x + c * off, py = v.y + s * off;
    if (!world.collideCircle(px, py, v.radius, tmpHit)) continue;
    v.x += tmpHit.x - px;
    v.y += tmpHit.y - py;
    const nx = tmpHit.nx, ny = tmpHit.ny;
    const rx = px - v.x, ry = py - v.y;
    const vcx = v.vx - v.w * ry, vcy = v.vy + v.w * rx;
    const vn = vcx * nx + vcy * ny;
    if (vn < 0) {
      const m = v.model.mass;
      const rn = rx * ny - ry * nx;
      const j = (-(1 + 0.22) * vn) / (1 / m + (rn * rn) / v.I);
      v.vx += (j * nx) / m;
      v.vy += (j * ny) / m;
      v.w += (rn * j) / v.I;
      // scrape: lose some tangential speed
      const tx = -ny, ty = nx;
      const vt = v.vx * tx + v.vy * ty;
      v.vx -= tx * vt * 0.08;
      v.vy -= ty * vt * 0.08;
      worst = Math.max(worst, -vn);
    }
  }
  return worst;
}

/** Circle-set collision between two vehicles; returns relative impact speed. */
export function collideVehicles(a: Vehicle, b: Vehicle): number {
  const reach = a.bound + b.bound;
  if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 > reach * reach) return 0;
  let worst = 0;
  const ca = Math.cos(a.h), sa = Math.sin(a.h), cb = Math.cos(b.h), sb = Math.sin(b.h);
  for (const oa of a.offsets) {
    const ax = a.x + ca * oa, ay = a.y + sa * oa;
    for (const ob of b.offsets) {
      const bx = b.x + cb * ob, by = b.y + sb * ob;
      const dx = bx - ax, dy = by - ay;
      const r = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, ny = dy / d;
      const pen = r - d;
      const ima = 1 / a.model.mass, imb = 1 / b.model.mass;
      const corr = pen / (ima + imb);
      a.x -= nx * corr * ima;
      a.y -= ny * corr * ima;
      b.x += nx * corr * imb;
      b.y += ny * corr * imb;
      // contact point halfway
      const px = (ax + bx) / 2, py = (ay + by) / 2;
      const rax = px - a.x, ray = py - a.y, rbx = px - b.x, rby = py - b.y;
      const vax = a.vx - a.w * ray, vay = a.vy + a.w * rax;
      const vbx = b.vx - b.w * rby, vby = b.vy + b.w * rbx;
      const vn = (vbx - vax) * nx + (vby - vay) * ny;
      if (vn < 0) {
        const rna = rax * ny - ray * nx, rnb = rbx * ny - rby * nx;
        const j = (-(1 + 0.25) * vn) / (ima + imb + (rna * rna) / a.I + (rnb * rnb) / b.I);
        a.vx -= j * nx * ima;
        a.vy -= j * ny * ima;
        a.w -= (rna * j) / a.I;
        b.vx += j * nx * imb;
        b.vy += j * ny * imb;
        b.w += (rnb * j) / b.I;
        worst = Math.max(worst, -vn);
      }
    }
  }
  return worst;
}

// ------------------------------------------------------------------ pedestrians
export interface PedAI {
  state: 'walk' | 'flee' | 'attack' | 'idle' | 'stand' | 'chase' | 'toCar' | 'follow' | 'wander';
  edge: Edge | null;
  dir: 1 | -1;
  s: number;
  side: number;
  timer: number;
  fromX: number;
  fromY: number;
  target: Ped | null;
  car: Vehicle | null;
  speed: number;
  shootT: number;
  homeX: number;
  homeY: number;
  /** foot path along the walk graph (flat x,y list) for chasing around buildings */
  path?: number[];
  pathI?: number;
  repath?: number;
  detourT?: number;
  detourA?: number;
}

export class Ped {
  static seq = 1;
  readonly id = Ped.seq++;
  kind: PedKind;
  look: PedLook;
  x: number;
  y: number;
  h: number;
  vx = 0;
  vy = 0;
  health = 100;
  armor = 0;
  dead = false;
  deadT = 0;
  vehicle: Vehicle | null = null;
  weapon: WeaponId = 'fist';
  ammo: Partial<Record<WeaponId, number>> = {};
  fireT = 0;
  walk = 0;
  moving = false;
  knock = 0;
  burning = 0;
  ai: PedAI | null = null;
  persistent = false;
  tag = '';
  name = '';
  hostile = false;
  readonly r = 0.34;

  constructor(kind: PedKind, x: number, y: number, h = 0, look?: PedLook) {
    this.kind = kind;
    this.look = look ?? randomLook(kind);
    this.x = x;
    this.y = y;
    this.h = h;
  }

  get active() {
    return !this.dead && !this.vehicle;
  }
}

/** Move a pedestrian, sliding along walls. */
export function stepPed(p: Ped, dt: number, world: World) {
  if (p.knock > 0) {
    p.knock -= dt;
    p.vx *= Math.exp(-dt * 4);
    p.vy *= Math.exp(-dt * 4);
  }
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  if (world.collideCircle(p.x, p.y, p.r, tmpHit)) {
    p.x = tmpHit.x;
    p.y = tmpHit.y;
    const vn = p.vx * tmpHit.nx + p.vy * tmpHit.ny;
    if (vn < 0) {
      p.vx -= vn * tmpHit.nx;
      p.vy -= vn * tmpHit.ny;
    }
  }
  const sp = Math.hypot(p.vx, p.vy);
  p.moving = sp > 0.3;
  if (p.moving) p.walk += sp * dt * 1.9;
}
