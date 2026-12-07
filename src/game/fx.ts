// Particles (smoke, fire, sparks, blood, debris, splashes, tracers) and
// ground decals (blood, scorch marks, skid marks).
import type { Camera } from '../render/camera';
import { rand } from '../util';

export const enum P {
  Smoke, Fire, Spark, Blood, Debris, Splash, Flame, Flash, Tracer, Boom, Dust, Cash,
}

interface Particle {
  t: P;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  life: number; max: number; size: number;
  x2: number; y2: number;
  color: string;
}

interface Decal { kind: 0 | 1 | 2; x: number; y: number; r: number; rot: number; age: number; seed: number }

const MAX_P = 1400;
const MAX_DECALS = 260;
const MAX_SKIDS = 2400;

export class Fx {
  parts: Particle[] = [];
  decals: Decal[] = [];
  private skids = new Float32Array(MAX_SKIDS * 5); // x1,y1,x2,y2,alpha
  private skidHead = 0;
  private skidCount = 0;

  add(t: P, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, color = '') {
    if (this.parts.length >= MAX_P) this.parts.shift();
    this.parts.push({ t, x, y, z, vx, vy, vz, life, max: life, size, x2: 0, y2: 0, color });
  }

  tracer(x1: number, y1: number, x2: number, y2: number) {
    if (this.parts.length >= MAX_P) this.parts.shift();
    this.parts.push({ t: P.Tracer, x: x1, y: y1, z: 1.2, vx: 0, vy: 0, vz: 0, life: 0.07, max: 0.07, size: 1, x2, y2, color: '' });
  }

  smoke(x: number, y: number, z: number, n = 1, dark = false) {
    for (let i = 0; i < n; i++) this.add(P.Smoke, x + rand(-0.5, 0.5), y + rand(-0.5, 0.5), z, rand(-0.6, 0.6), rand(-0.6, 0.6), rand(1.5, 3), rand(1.4, 2.6), rand(0.8, 1.4), dark ? '#2a2a2a' : '#8a8a8a');
  }

  sparks(x: number, y: number, n: number) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), s = rand(3, 11);
      this.add(P.Spark, x, y, 0.8, Math.cos(a) * s, Math.sin(a) * s, rand(0, 3), rand(0.15, 0.4), 0.12);
    }
  }

  blood(x: number, y: number, n: number, dirX = 0, dirY = 0) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), s = rand(0.5, 3.5);
      this.add(P.Blood, x, y, 1, Math.cos(a) * s + dirX * 3, Math.sin(a) * s + dirY * 3, rand(0, 2), rand(0.3, 0.6), rand(0.08, 0.16));
    }
  }

  explosion(x: number, y: number, r: number) {
    this.add(P.Boom, x, y, 1.5, 0, 0, 0, 0.45, r * 1.6);
    for (let i = 0; i < 26; i++) {
      const a = rand(0, Math.PI * 2), s = rand(2, 9);
      this.add(P.Fire, x + Math.cos(a) * rand(0, r * 0.4), y + Math.sin(a) * rand(0, r * 0.4), rand(0.5, 2), Math.cos(a) * s, Math.sin(a) * s, rand(1, 6), rand(0.4, 0.9), rand(0.9, 1.8));
    }
    for (let i = 0; i < 14; i++) {
      const a = rand(0, Math.PI * 2), s = rand(6, 16);
      this.add(P.Debris, x, y, 1, Math.cos(a) * s, Math.sin(a) * s, rand(3, 9), rand(0.6, 1.3), rand(0.15, 0.35));
    }
    this.smoke(x, y, 2, 12, true);
    this.decal(1, x, y, r * 0.9);
  }

  splash(x: number, y: number, n = 16) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, Math.PI * 2), s = rand(1, 5);
      this.add(P.Splash, x, y, 0.3, Math.cos(a) * s, Math.sin(a) * s, rand(2, 6), rand(0.4, 0.9), rand(0.15, 0.4));
    }
  }

  decal(kind: 0 | 1 | 2, x: number, y: number, r: number) {
    if (this.decals.length >= MAX_DECALS) this.decals.shift();
    this.decals.push({ kind, x, y, r, rot: rand(0, Math.PI * 2), age: 0, seed: Math.random() });
  }

  skid(x1: number, y1: number, x2: number, y2: number, alpha: number) {
    const o = this.skidHead * 5;
    this.skids[o] = x1; this.skids[o + 1] = y1; this.skids[o + 2] = x2; this.skids[o + 3] = y2; this.skids[o + 4] = alpha;
    this.skidHead = (this.skidHead + 1) % MAX_SKIDS;
    this.skidCount = Math.min(MAX_SKIDS, this.skidCount + 1);
  }

  update(dt: number) {
    const ps = this.parts;
    let w = 0;
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i];
      p.life -= dt;
      if (p.life <= 0) {
        if (p.t === P.Blood && p.z <= 0.05 && Math.random() < 0.15) this.decal(0, p.x, p.y, 0.25);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      switch (p.t) {
        case P.Smoke:
          p.size += dt * 1.6;
          p.vx *= 1 - dt * 0.6;
          p.vy *= 1 - dt * 0.6;
          break;
        case P.Fire:
        case P.Flame:
          p.size += dt * 1.2;
          p.vx *= 1 - dt * 2.2;
          p.vy *= 1 - dt * 2.2;
          break;
        case P.Spark:
        case P.Blood:
        case P.Debris:
        case P.Splash:
          p.vz -= 18 * dt;
          if (p.z < 0) {
            p.z = 0;
            p.vz = 0;
            p.vx *= 0.5;
            p.vy *= 0.5;
          }
          break;
        case P.Dust:
          p.size += dt * 2;
          break;
        case P.Cash:
          p.vz -= 6 * dt;
          break;
      }
      ps[w++] = p;
    }
    ps.length = w;
    for (const d of this.decals) d.age += dt;
  }

  /** Ground layer: decals and skid marks (drawn under vehicles). */
  drawGround(ctx: CanvasRenderingContext2D, cam: Camera) {
    const Z = cam.zoom;
    const ox = cam.W / 2 + cam.shakeX, oy = cam.H / 2 + cam.shakeY;
    // skids
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(1, 0.26 * Z);
    const s = this.skids;
    for (let n = 0; n < this.skidCount; n++) {
      const o = n * 5;
      const x1 = s[o], y1 = s[o + 1];
      if (x1 < cam.x0 - 2 || x1 > cam.x1 + 2 || y1 < cam.y0 - 2 || y1 > cam.y1 + 2) continue;
      ctx.strokeStyle = `rgba(22,22,22,${s[o + 4].toFixed(2)})`;
      ctx.beginPath();
      ctx.moveTo(ox + (x1 - cam.x) * Z, oy + (y1 - cam.y) * Z);
      ctx.lineTo(ox + (s[o + 2] - cam.x) * Z, oy + (s[o + 3] - cam.y) * Z);
      ctx.stroke();
    }
    for (const d of this.decals) {
      if (!cam.visible(d.x, d.y, d.r + 1)) continue;
      const sx = ox + (d.x - cam.x) * Z, sy = oy + (d.y - cam.y) * Z;
      const fade = d.kind === 1 ? Math.max(0.15, 1 - d.age / 120) : Math.max(0.2, 1 - d.age / 90);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(d.rot);
      ctx.scale(d.r * Z, d.r * Z);
      ctx.fillStyle = d.kind === 0 ? `rgba(110,10,12,${0.75 * fade})` : d.kind === 1 ? `rgba(18,16,14,${0.6 * fade})` : `rgba(30,30,40,${0.4 * fade})`;
      ctx.beginPath();
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * Math.PI * 2;
        const rr = 0.7 + 0.3 * Math.sin(d.seed * 40 + i * 2.3);
        if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  }

  /** Air layer: everything above the ground. `high` selects smoke (drawn above roofs). */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, high: boolean) {
    const Z = cam.zoom;
    const ox = cam.W / 2 + cam.shakeX, oy = cam.H / 2 + cam.shakeY;
    for (const p of this.parts) {
      const isHigh = p.t === P.Smoke;
      if (isHigh !== high) continue;
      if (!cam.visible(p.x, p.y, 20)) continue;
      const k = cam.k(p.z) * Z;
      const sx = ox + (p.x - cam.x) * k, sy = oy + (p.y - cam.y) * k;
      const a = p.life / p.max;
      switch (p.t) {
        case P.Smoke:
          ctx.fillStyle = p.color === '#2a2a2a' ? `rgba(35,33,32,${(a * 0.55).toFixed(2)})` : `rgba(140,140,140,${(a * 0.4).toFixed(2)})`;
          ctx.beginPath(); ctx.arc(sx, sy, p.size * k, 0, Math.PI * 2); ctx.fill();
          break;
        case P.Fire:
        case P.Flame:
          ctx.fillStyle = a > 0.6 ? `rgba(255,230,120,${a})` : a > 0.3 ? `rgba(255,140,30,${a})` : `rgba(200,60,20,${a})`;
          ctx.beginPath(); ctx.arc(sx, sy, p.size * k * (p.t === P.Flame ? 0.6 : 1), 0, Math.PI * 2); ctx.fill();
          break;
        case P.Spark:
          ctx.fillStyle = '#ffe38a';
          ctx.fillRect(sx - 1, sy - 1, Math.max(2, p.size * k), Math.max(2, p.size * k));
          break;
        case P.Blood:
          ctx.fillStyle = '#8b0d10';
          ctx.beginPath(); ctx.arc(sx, sy, Math.max(1, p.size * k), 0, Math.PI * 2); ctx.fill();
          break;
        case P.Debris:
          ctx.fillStyle = '#262422';
          ctx.fillRect(sx, sy, Math.max(2, p.size * k), Math.max(2, p.size * k));
          break;
        case P.Splash:
          ctx.fillStyle = `rgba(220,235,245,${a})`;
          ctx.beginPath(); ctx.arc(sx, sy, Math.max(1, p.size * k), 0, Math.PI * 2); ctx.fill();
          break;
        case P.Dust:
          ctx.fillStyle = `rgba(150,130,100,${(a * 0.35).toFixed(2)})`;
          ctx.beginPath(); ctx.arc(sx, sy, p.size * k, 0, Math.PI * 2); ctx.fill();
          break;
        case P.Flash:
          ctx.fillStyle = `rgba(255,240,170,${a})`;
          ctx.beginPath(); ctx.arc(sx, sy, p.size * k, 0, Math.PI * 2); ctx.fill();
          break;
        case P.Boom: {
          const r = p.size * k * (1.2 - a * 0.6);
          const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
          g.addColorStop(0, `rgba(255,255,220,${a})`);
          g.addColorStop(0.4, `rgba(255,170,50,${a * 0.85})`);
          g.addColorStop(1, 'rgba(200,60,10,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.arc(sx, sy, r, 0, Math.PI * 2); ctx.fill();
          break;
        }
        case P.Tracer: {
          const k2 = cam.k(1.2) * Z;
          ctx.strokeStyle = `rgba(255,236,160,${Math.min(1, a * 1.4)})`;
          ctx.lineWidth = Math.max(1, 0.08 * Z);
          ctx.beginPath();
          ctx.moveTo(ox + (p.x - cam.x) * k2, oy + (p.y - cam.y) * k2);
          ctx.lineTo(ox + (p.x2 - cam.x) * k2, oy + (p.y2 - cam.y) * k2);
          ctx.stroke();
          break;
        }
        case P.Cash:
          ctx.fillStyle = `rgba(120,220,120,${a})`;
          ctx.font = `bold ${Math.round(0.9 * k)}px sans-serif`;
          ctx.textAlign = 'center';
          ctx.fillText(p.color, sx, sy);
          break;
      }
    }
  }
}
