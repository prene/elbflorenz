// Composes one frame of the world: ground, markers, actors, effects, trees, buildings.
import type { Game, Pickup } from '../game/game';
import type { World } from '../map/world';
import type { Camera } from './camera';
import { GroundRenderer } from './ground';
import { BuildingRenderer } from './buildings';
import { SpriteCache } from './sprites';
import { Ped, Vehicle } from '../game/entities';

type Ctx = CanvasRenderingContext2D;

const PICKUP_STYLE: Record<Pickup['kind'], { bg: string; fg: string; glyph: string }> = {
  pistol: { bg: '#3a3a3a', fg: '#f0d27a', glyph: 'P' },
  smg: { bg: '#3a3a3a', fg: '#f0d27a', glyph: 'MP' },
  shotgun: { bg: '#3a3a3a', fg: '#f0d27a', glyph: 'S' },
  rocket: { bg: '#5a2a1a', fg: '#ffb070', glyph: 'R' },
  flamer: { bg: '#5a2a1a', fg: '#ff9a40', glyph: 'F' },
  health: { bg: '#f4f4f0', fg: '#2c9a4a', glyph: '+' },
  armor: { bg: '#2a4a7a', fg: '#cfe3ff', glyph: 'W' },
  cash: { bg: '#2f7a3a', fg: '#e8ffd8', glyph: '€' },
  bribe: { bg: '#1d2b44', fg: '#ffd76a', glyph: '★' },
};

export class SceneRenderer {
  ground: GroundRenderer;
  buildings: BuildingRenderer;
  sprites = new SpriteCache();
  private groundRes: number;
  /** Smoothed timings in ms, for profiling. */
  prof: Record<string, number> = { sim: 0, steps: 0, scene: 0, hud: 0, ground: 0, actors: 0, trees: 0, buildings: 0, fx: 0 };

  constructor(private world: World, cam: Camera) {
    this.groundRes = SceneRenderer.resFor(cam);
    this.ground = new GroundRenderer(world, this.groundRes);
    this.buildings = new BuildingRenderer(world);
  }

  /** Ground chunk resolution (px per metre) for the current screen. */
  static resFor(cam: Camera) {
    const z = Math.sqrt(cam.W * cam.H) / cam.baseSpan();
    return Math.max(6, Math.min(20, Math.round(z * 0.9)));
  }

  /** Re-create the ground cache when the screen size changes a lot. */
  resized(cam: Camera) {
    const r = SceneRenderer.resFor(cam);
    if (Math.abs(r - this.groundRes) >= 2) {
      this.groundRes = r;
      this.ground = new GroundRenderer(this.world, r);
    }
  }

  /** Off on the title screen: no mission rings, badges or arrows. */
  showMarkers = true;

  draw(ctx: Ctx, g: Game) {
    const cam = g.cam;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const P = this.prof;
    const ema = (k: string, t: number) => { P[k] += (t - P[k]) * 0.1; };
    let t0 = performance.now(), t1: number;
    this.ground.draw(ctx, cam, 3);
    t1 = performance.now(); ema('ground', t1 - t0); t0 = t1;
    g.fx.drawGround(ctx, cam);
    if (this.showMarkers) this.drawMarkers(ctx, g);
    this.drawPickups(ctx, g);

    // actors: corpses, cars (wrecks first), people
    for (const p of g.peds) if (p.dead && !p.vehicle && cam.visible(p.x, p.y, 3)) this.sprites.drawPed(ctx, cam, p);
    const cars = g.vehicles.filter((v) => cam.visible(v.x, v.y, 8));
    cars.sort((a, b) => (a.wreck === b.wreck ? (a.sink > 0 ? -1 : 0) - (b.sink > 0 ? -1 : 0) : a.wreck ? -1 : 1));
    for (const v of cars) this.sprites.drawVehicle(ctx, cam, v, g.time);
    for (const p of g.peds) if (!p.dead && !p.vehicle && cam.visible(p.x, p.y, 3)) this.sprites.drawPed(ctx, cam, p);
    this.drawRockets(ctx, g);
    g.fx.draw(ctx, cam, false);
    t1 = performance.now(); ema('actors', t1 - t0); t0 = t1;

    this.buildings.drawTrees(ctx, cam);
    t1 = performance.now(); ema('trees', t1 - t0); t0 = t1;
    this.buildings.draw(ctx, cam);
    t1 = performance.now(); ema('buildings', t1 - t0); t0 = t1;
    g.fx.draw(ctx, cam, true);
    this.buildings.drawLabels(ctx, cam);
    if (this.showMarkers) this.drawTargets(ctx, g);
    t1 = performance.now(); ema('fx', t1 - t0);
  }

  // ------------------------------------------------------------------ ground markers
  private drawMarkers(ctx: Ctx, g: Game) {
    const cam = g.cam;
    const Z = cam.zoom;
    const t = g.time;
    const ring = (x: number, y: number, r: number, color: string, pulse: boolean) => {
      if (!cam.visible(x, y, r + 2)) return;
      const sx = cam.sx(x), sy = cam.sy(y);
      const pr = pulse ? r * (0.85 + 0.15 * Math.sin(t * 4)) : r;
      ctx.fillStyle = color + '33';
      ctx.beginPath();
      ctx.arc(sx, sy, pr * Z, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, 0.25 * Z);
      ctx.setLineDash([0.9 * Z, 0.5 * Z]);
      ctx.lineDashOffset = -t * 2 * Z;
      ctx.stroke();
      ctx.setLineDash([]);
    };
    // mission markers
    for (const m of g.markers) {
      ring(m.x, m.y, m.r, m.color, !!m.pulse);
    }
    // contacts with jobs left
    if (!g.missions.active) {
      for (const c of g.missions.contacts) {
        if (c.next >= c.missions.length) continue;
        ring(c.x, c.y, 1.8, c.color, true);
        if (!cam.visible(c.x, c.y, 4)) continue;
        this.badge(ctx, cam, c.x, c.y, 2.2 + 0.3 * Math.sin(t * 3), c.letter, c.color, '#1b1b1b');
      }
    }
    // respray shops
    for (const r of g.respray) {
      if (!cam.visible(r.x, r.y, 8)) continue;
      ring(r.x, r.y, 4.5, '#b48cff', false);
      this.badge(ctx, cam, r.x, r.y, 1.5, 'L', '#b48cff', '#1b1b1b', 0.9);
    }
  }

  /** A floating round sign with a letter, at height h. */
  private badge(ctx: Ctx, cam: Camera, x: number, y: number, h: number, text: string, bg: string, fg: string, size = 1.2) {
    const k = cam.k(h) * cam.zoom;
    const sx = cam.W / 2 + cam.shakeX + (x - cam.x) * k, sy = cam.H / 2 + cam.shakeY + (y - cam.y) * k;
    const r = Math.max(9 * cam.dpr, size * 0.55 * k);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.arc(sx + r * 0.12, sy + r * 0.18, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(1.5, r * 0.12);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.stroke();
    ctx.fillStyle = fg;
    ctx.font = `800 ${Math.round(r * 1.2)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, sx, sy + r * 0.06);
  }

  private drawPickups(ctx: Ctx, g: Game) {
    const cam = g.cam;
    for (const p of g.pickups) {
      if (p.respawn > 0 || !cam.visible(p.x, p.y, 2)) continue;
      const st = PICKUP_STYLE[p.kind];
      const bob = 0.5 + 0.15 * Math.sin(g.time * 3 + p.x);
      const k = cam.k(bob) * cam.zoom;
      const sx = cam.sx(p.x, bob), sy = cam.sy(p.y, bob);
      const s = Math.max(10 * cam.dpr, 0.9 * k);
      // glow
      ctx.fillStyle = 'rgba(255,240,170,0.22)';
      ctx.beginPath();
      ctx.arc(sx, sy, s * (0.95 + 0.1 * Math.sin(g.time * 5)), 0, Math.PI * 2);
      ctx.fill();
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(Math.sin(g.time * 1.5 + p.y) * 0.25);
      ctx.fillStyle = 'rgba(0,0,0,0.3)';
      ctx.fillRect(-s / 2 + s * 0.1, -s / 2 + s * 0.12, s, s);
      ctx.fillStyle = st.bg;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.lineWidth = Math.max(1, s * 0.07);
      ctx.strokeRect(-s / 2, -s / 2, s, s);
      ctx.fillStyle = st.fg;
      ctx.font = `800 ${Math.round(s * (st.glyph.length > 1 ? 0.5 : 0.72))}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(st.glyph, 0, s * 0.04);
      ctx.restore();
    }
  }

  private drawRockets(ctx: Ctx, g: Game) {
    const cam = g.cam;
    for (const r of g.rockets) {
      const sx = cam.sx(r.x, 1.2), sy = cam.sy(r.y, 1.2);
      const a = Math.atan2(r.vy, r.vx);
      ctx.save();
      ctx.translate(sx, sy);
      ctx.rotate(a);
      const k = cam.k(1.2) * cam.zoom;
      ctx.fillStyle = '#3d4a35';
      ctx.fillRect(-0.45 * k, -0.08 * k, 0.9 * k, 0.16 * k);
      ctx.fillStyle = '#c44';
      ctx.fillRect(0.3 * k, -0.08 * k, 0.15 * k, 0.16 * k);
      ctx.restore();
    }
  }

  /** Bouncing chevron over the mission target, or an arrow at the screen edge. */
  private drawTargets(ctx: Ctx, g: Game) {
    const cam = g.cam;
    const tgt = g.missions.target;
    const list: { x: number; y: number; color: string }[] = [];
    if (tgt) {
      if (tgt instanceof Ped) { if (!tgt.dead) list.push({ x: tgt.vehicle ? tgt.vehicle.x : tgt.x, y: tgt.vehicle ? tgt.vehicle.y : tgt.y, color: '#ff5a4a' }); }
      else if (tgt instanceof Vehicle) { if (!tgt.wreck) list.push({ x: tgt.x, y: tgt.y, color: '#ffd23f' }); }
      else list.push({ x: tgt.x, y: tgt.y, color: '#ffd23f' });
    } else if (!g.missions.active) {
      // point to the nearest contact when idle
      let best: { x: number; y: number; color: string } | null = null, bd = Infinity;
      for (const c of g.missions.contacts) {
        if (c.next >= c.missions.length) continue;
        const d = Math.hypot(c.x - g.playerPos.x, c.y - g.playerPos.y);
        if (d < bd) { bd = d; best = { x: c.x, y: c.y, color: c.color }; }
      }
      if (best && bd > 30) list.push(best);
    }
    for (const t of list) {
      const margin = 34 * cam.dpr;
      const sx = cam.sx(t.x, 3), sy = cam.sy(t.y, 3);
      const on = sx > margin && sy > margin && sx < cam.W - margin && sy < cam.H - margin;
      ctx.fillStyle = t.color;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 2 * cam.dpr;
      if (on) {
        const b = Math.abs(Math.sin(g.time * 4)) * 8 * cam.dpr;
        const s = 11 * cam.dpr;
        ctx.beginPath();
        ctx.moveTo(sx, sy - b);
        ctx.lineTo(sx - s, sy - b - s * 1.4);
        ctx.lineTo(sx + s, sy - b - s * 1.4);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const cx = cam.W / 2, cy = cam.H / 2;
        const a = Math.atan2(sy - cy, sx - cx);
        const hw = cx - margin, hh = cy - margin;
        const f = Math.min(hw / Math.abs(Math.cos(a) || 1e-6), hh / Math.abs(Math.sin(a) || 1e-6));
        const ex = cx + Math.cos(a) * f, ey = cy + Math.sin(a) * f;
        const s = 15 * cam.dpr;
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(s, 0);
        ctx.lineTo(-s * 0.7, -s * 0.75);
        ctx.lineTo(-s * 0.35, 0);
        ctx.lineTo(-s * 0.7, s * 0.75);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.restore();
        const d = Math.hypot(t.x - g.playerPos.x, t.y - g.playerPos.y);
        ctx.font = `700 ${Math.round(12 * cam.dpr)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const lx = ex - Math.cos(a) * 30 * cam.dpr, ly = ey - Math.sin(a) * 30 * cam.dpr;
        const txt = d > 1000 ? `${(d / 1000).toFixed(1).replace('.', ',')} km` : `${Math.round(d / 10) * 10} m`;
        ctx.lineWidth = 3 * cam.dpr;
        ctx.strokeText(txt, lx, ly);
        ctx.fillText(txt, lx, ly);
      }
    }
  }
}
