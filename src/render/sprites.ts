// Procedurally drawn top-down sprites for vehicles and pedestrians.
import type { Vehicle, Ped } from '../game/entities';
import type { VehicleModel } from '../game/models';
import type { Camera } from './camera';
import { shade } from '../util';

type Ctx = CanvasRenderingContext2D;
const SPR = 16; // sprite pixels per metre
const PAD = 4;

function rrect(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + w - r, y);
  c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r);
  c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h);
  c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r);
  c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

/** Draw a car body facing +x, centred at origin, in metres (context pre-scaled). */
function paintVehicle(c: Ctx, m: VehicleModel, color: string, wreck: boolean) {
  const L = m.L, W = m.W;
  const body = wreck ? '#2b2826' : color;
  const glass = wreck ? '#161616' : '#28323d';
  const light = (f: number) => (wreck ? shade('#3a3532', f) : shade(color, f));
  const st = m.style;
  const x0 = -L / 2, y0 = -W / 2;

  // body
  const radius = st === 'small' ? W * 0.42 : st === 'bus' || st === 'fire' || st === 'armored' || st === 'swat' || st === 'van' || st === 'ambulance' ? 0.35 : W * 0.3;
  rrect(c, x0, y0, L, W, radius);
  c.fillStyle = body;
  c.fill();
  c.lineWidth = 0.07;
  c.strokeStyle = 'rgba(0,0,0,0.45)';
  c.stroke();
  // soft highlight along the spine
  const g = c.createLinearGradient(0, y0, 0, y0 + W);
  g.addColorStop(0, 'rgba(0,0,0,0.18)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(0,0,0,0.22)');
  c.fillStyle = g;
  c.fill();

  const lights = () => {
    if (wreck) return;
    c.fillStyle = '#fff6c8';
    rrect(c, L / 2 - 0.22, y0 + 0.12, 0.18, 0.34, 0.06); c.fill();
    rrect(c, L / 2 - 0.22, W / 2 - 0.46, 0.18, 0.34, 0.06); c.fill();
    c.fillStyle = '#b3241d';
    c.fillRect(x0 + 0.04, y0 + 0.12, 0.14, 0.32);
    c.fillRect(x0 + 0.04, W / 2 - 0.44, 0.14, 0.32);
  };

  if (st === 'bus') {
    c.fillStyle = glass;
    c.fillRect(L / 2 - 0.55, y0 + 0.18, 0.35, W - 0.36); // windscreen
    c.fillRect(x0 + 0.5, y0 + 0.06, L - 1.4, 0.22); // side windows
    c.fillRect(x0 + 0.5, W / 2 - 0.28, L - 1.4, 0.22);
    c.fillStyle = light(1.1);
    c.fillRect(x0 + 0.6, y0 + 0.4, L - 1.6, W - 0.8); // roof
    c.fillStyle = 'rgba(80,80,80,0.6)';
    for (const f of [0.25, 0.55]) rrect(c, x0 + L * f, -0.5, 1.4, 1.0, 0.15), c.fill(); // AC units
    lights();
    return;
  }
  if (st === 'fire') {
    c.fillStyle = glass;
    c.fillRect(L / 2 - 0.55, y0 + 0.15, 0.32, W - 0.3);
    c.fillStyle = light(1.12);
    c.fillRect(L / 2 - 2.2, y0 + 0.2, 1.6, W - 0.4); // cab roof
    c.fillStyle = '#b9b9b9';
    c.fillRect(x0 + 0.4, -0.45, L - 3.0, 0.22); // ladder rails
    c.fillRect(x0 + 0.4, 0.23, L - 3.0, 0.22);
    for (let x = x0 + 0.6; x < L / 2 - 2.7; x += 0.5) c.fillRect(x, -0.45, 0.08, 0.9);
    c.fillStyle = '#3d7fff';
    c.fillRect(L / 2 - 2.0, -0.6, 0.25, 1.2);
    lights();
    return;
  }
  const van = st === 'van' || st === 'ambulance' || st === 'armored' || st === 'swat';
  if (van) {
    c.fillStyle = glass;
    c.beginPath();
    c.moveTo(L / 2 - 0.35, y0 + 0.16);
    c.lineTo(L / 2 - 0.35, W / 2 - 0.16);
    c.lineTo(L / 2 - 0.9, W / 2 - 0.2);
    c.lineTo(L / 2 - 0.9, y0 + 0.2);
    c.closePath();
    c.fill();
    c.fillStyle = light(1.13);
    rrect(c, x0 + 0.2, y0 + 0.17, L - 1.25, W - 0.34, 0.2);
    c.fill();
    if (st === 'ambulance') {
      c.fillStyle = '#d4352a';
      c.fillRect(x0 + 0.25, -0.18, L - 1.35, 0.36);
      c.fillStyle = '#f2a33a';
      c.fillRect(x0 + 0.15, y0, L - 1.1, 0.12);
      c.fillRect(x0 + 0.15, W / 2 - 0.12, L - 1.1, 0.12);
    }
    if (st === 'swat') {
      c.fillStyle = '#c9d2e0';
      c.font = 'bold 0.7px sans-serif';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('SEK', -0.4, 0.05);
    }
    if (st === 'armored') {
      c.fillStyle = '#5d6268';
      for (let x = x0 + 0.5; x < L / 2 - 1.3; x += 0.6) c.fillRect(x, y0 + 0.25, 0.08, W - 0.5);
    }
    lights();
    return;
  }

  // ---- passenger cars
  const sport = st === 'sport', small = st === 'small', limo = st === 'limo';
  const wsFront = L / 2 - L * (sport ? 0.36 : small ? 0.24 : 0.27);
  const wsBack = wsFront - L * (sport ? 0.12 : 0.11);
  const roofBack = x0 + L * (sport ? 0.22 : small ? 0.2 : limo ? 0.26 : 0.22);
  const rwBack = roofBack - L * 0.08;
  const inset = W * 0.1;
  // windscreen
  c.fillStyle = glass;
  c.beginPath();
  c.moveTo(wsFront, y0 + inset * 1.5);
  c.lineTo(wsFront, W / 2 - inset * 1.5);
  c.lineTo(wsBack, W / 2 - inset);
  c.lineTo(wsBack, y0 + inset);
  c.closePath();
  c.fill();
  // rear window
  c.beginPath();
  c.moveTo(roofBack, y0 + inset);
  c.lineTo(roofBack, W / 2 - inset);
  c.lineTo(rwBack, W / 2 - inset * 1.6);
  c.lineTo(rwBack, y0 + inset * 1.6);
  c.closePath();
  c.fill();
  // side windows
  c.fillRect(roofBack, y0 + inset * 0.55, wsBack - roofBack, inset * 0.5);
  c.fillRect(roofBack, W / 2 - inset * 1.05, wsBack - roofBack, inset * 0.5);
  // roof
  c.fillStyle = small && !wreck ? '#efeee6' : light(1.1);
  rrect(c, roofBack + 0.04, y0 + inset * 1.15, wsBack - roofBack - 0.08, W - inset * 2.3, 0.18);
  c.fill();
  // mirrors
  if (!wreck) {
    c.fillStyle = light(0.8);
    c.fillRect(wsBack + 0.05, y0 - 0.1, 0.16, 0.14);
    c.fillRect(wsBack + 0.05, W / 2 - 0.04, 0.16, 0.14);
  }
  // hood crease
  c.strokeStyle = 'rgba(0,0,0,0.15)';
  c.lineWidth = 0.05;
  c.beginPath();
  c.moveTo(wsFront + 0.1, 0);
  c.lineTo(L / 2 - 0.15, 0);
  c.stroke();
  if (sport && !wreck) {
    c.fillStyle = 'rgba(255,255,255,0.75)';
    c.fillRect(x0 + 0.1, -0.22, L - 0.2, 0.12);
    c.fillRect(x0 + 0.1, 0.1, L - 0.2, 0.12);
  }
  if (st === 'police' && !wreck) {
    c.fillStyle = '#1f4fa0';
    c.fillRect(wsFront + 0.05, y0, L / 2 - wsFront - 0.3, 0.16);
    c.fillRect(wsFront + 0.05, W / 2 - 0.16, L / 2 - wsFront - 0.3, 0.16);
    c.fillRect(x0 + 0.25, y0, roofBack - x0 - 0.3, 0.16);
    c.fillRect(x0 + 0.25, W / 2 - 0.16, roofBack - x0 - 0.3, 0.16);
    c.fillStyle = '#2a2f38';
    c.fillRect((roofBack + wsBack) / 2 - 0.18, y0 + 0.25, 0.36, W - 0.5); // light bar base
  }
  if (st === 'taxi' && !wreck) {
    c.fillStyle = '#f3d23c';
    c.fillRect((roofBack + wsBack) / 2 - 0.15, -0.4, 0.3, 0.8);
    c.fillStyle = '#222';
    c.fillRect((roofBack + wsBack) / 2 - 0.05, -0.3, 0.1, 0.6);
  }
  lights();
}

const PED_SCALE = 1.45;

export class SpriteCache {
  private cache = new Map<string, HTMLCanvasElement>();

  vehicle(v: Vehicle): HTMLCanvasElement {
    const wreck = v.wreck;
    const key = v.model.id + v.color + (wreck ? 'w' : '');
    let cv = this.cache.get(key);
    if (cv) return cv;
    const m = v.model;
    cv = document.createElement('canvas');
    cv.width = Math.ceil(m.L * SPR) + PAD * 2;
    cv.height = Math.ceil(m.W * SPR) + PAD * 2;
    const c = cv.getContext('2d')!;
    c.translate(cv.width / 2, cv.height / 2);
    c.scale(SPR, SPR);
    paintVehicle(c, m, v.color, wreck);
    this.cache.set(key, cv);
    return cv;
  }

  drawVehicle(ctx: Ctx, cam: Camera, v: Vehicle, time: number) {
    const k = cam.k(1.2) * cam.zoom;
    const sx = cam.W / 2 + cam.shakeX + (v.x - cam.x) * k, sy = cam.H / 2 + cam.shakeY + (v.y - cam.y) * k;
    const m = v.model;
    const sink = v.sink;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(v.h);
    // shadow
    if (sink === 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      ctx.beginPath();
      ctx.ellipse(-0.35 * k * -0.3, 0.35 * k, (m.L / 2) * k * 1.02, (m.W / 2) * k * 1.05, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    const spr = this.vehicle(v);
    const s = k / SPR;
    if (sink > 0) ctx.globalAlpha = Math.max(0, 1 - sink);
    const sc = 1 - sink * 0.25;
    ctx.drawImage(spr, (-spr.width / 2) * s * sc, (-spr.height / 2) * s * sc, spr.width * s * sc, spr.height * s * sc);
    // dynamic lights
    if (!v.dead && (m.style === 'police' || m.style === 'ambulance' || m.style === 'fire' || m.style === 'swat') && v.siren) {
      const phase = Math.floor(time * 7) % 2;
      const lx = m.style === 'police' ? -m.L * 0.05 : m.L / 2 - 1.2;
      ctx.fillStyle = phase ? '#4da3ff' : '#1d5cff';
      ctx.shadowColor = '#4da3ff';
      ctx.shadowBlur = 12 * cam.dpr;
      ctx.fillRect((lx - 0.15) * k, (phase ? -0.62 : 0.12) * k, 0.3 * k, 0.5 * k);
      ctx.shadowBlur = 0;
    }
    if (!v.dead && v.brake > 0.1 && v.fwdSpeed > 0.5) {
      ctx.fillStyle = 'rgba(255,40,30,0.7)';
      ctx.fillRect((-m.L / 2) * k, (-m.W / 2 + 0.1) * k, 0.2 * k, 0.4 * k);
      ctx.fillRect((-m.L / 2) * k, (m.W / 2 - 0.5) * k, 0.2 * k, 0.4 * k);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  drawPed(ctx: Ctx, cam: Camera, p: Ped) {
    const k = cam.k(0.9) * cam.zoom;
    const sx = cam.W / 2 + cam.shakeX + (p.x - cam.x) * k, sy = cam.H / 2 + cam.shakeY + (p.y - cam.y) * k;
    const L = p.look;
    ctx.save();
    ctx.translate(sx, sy);
    ctx.rotate(p.h);
    // people are drawn a bit larger than life so they read at street scale
    ctx.scale(k * PED_SCALE, k * PED_SCALE);
    if (p.dead) {
      // lying on the ground
      ctx.fillStyle = L.pants;
      ctx.fillRect(-0.85, -0.2, 0.7, 0.4);
      ctx.fillStyle = L.shirt;
      rrect(ctx, -0.2, -0.27, 0.62, 0.54, 0.15);
      ctx.fill();
      ctx.fillStyle = L.skin;
      ctx.beginPath(); ctx.arc(0.55, 0, 0.14, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = L.hair;
      ctx.beginPath(); ctx.arc(0.6, 0, 0.11, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = L.shirt;
      ctx.fillRect(0.05, -0.48, 0.18, 0.22);
      ctx.fillRect(0.1, 0.27, 0.18, 0.22);
      ctx.restore();
      return;
    }
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.beginPath();
    ctx.ellipse(0.06, 0.08, 0.34, 0.3, 0, 0, Math.PI * 2);
    ctx.fill();
    const sw = p.moving ? Math.sin(p.walk * Math.PI) : 0;
    // legs
    ctx.fillStyle = L.pants;
    ctx.beginPath(); ctx.ellipse(sw * 0.28, -0.11, 0.14, 0.08, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-sw * 0.28, 0.11, 0.14, 0.08, 0, 0, Math.PI * 2); ctx.fill();
    // arms
    ctx.fillStyle = L.shirt;
    const armed = p.weapon !== 'fist';
    if (armed) {
      ctx.fillStyle = '#1c1c1c';
      ctx.fillRect(0.12, 0.02, p.weapon === 'rocket' ? 0.75 : p.weapon === 'pistol' ? 0.38 : 0.55, p.weapon === 'rocket' ? 0.14 : 0.08);
      ctx.fillStyle = L.shirt;
      ctx.beginPath(); ctx.ellipse(0.2, 0.12, 0.17, 0.08, 0.3, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(0.18, -0.12, 0.17, 0.08, -0.3, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath(); ctx.ellipse(-sw * 0.2, -0.27, 0.13, 0.08, 0, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(sw * 0.2, 0.27, 0.13, 0.08, 0, 0, Math.PI * 2); ctx.fill();
    }
    // torso
    ctx.fillStyle = L.shirt;
    ctx.beginPath(); ctx.ellipse(0, 0, 0.17, 0.27, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.lineWidth = 0.03;
    ctx.stroke();
    // head
    ctx.fillStyle = L.skin;
    ctx.beginPath(); ctx.arc(0.04, 0, 0.12, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = L.hat ?? L.hair;
    ctx.beginPath(); ctx.arc(-0.01, 0, L.hat ? 0.125 : 0.105, 0, Math.PI * 2); ctx.fill();
    if (p.kind === 'cop' && L.hat) {
      ctx.fillStyle = '#1d2b44';
      ctx.fillRect(0.06, -0.1, 0.07, 0.2);
    }
    if (p.burning > 0) {
      ctx.fillStyle = `rgba(255,${120 + Math.random() * 100},30,0.8)`;
      ctx.beginPath(); ctx.arc(0, 0, 0.35 + Math.random() * 0.1, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
}
