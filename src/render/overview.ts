// Pre-rendered overview of the whole city for the minimap and the full map.
import type { World } from '../map/world';
import { EF, RT } from '../map/world';

const M_PER_PX = 2.5;

const AREA: Record<number, string> = {
  10: '#9fbf78', 11: '#93b86e', 12: '#a8c486', 13: '#a8c486', 15: '#6f9a58', 16: '#86a868', 17: '#9cb68a', 18: '#b4c98f',
  19: '#a9c98f', 21: '#b8cfa0', 27: '#d8d0a0', 28: '#b9cc8d', 29: '#b9c48a', 3: '#d6cfc6', 4: '#cfc8bd', 24: '#e6dccb',
};

export class Overview {
  readonly canvas: HTMLCanvasElement;
  readonly scale = 1 / M_PER_PX; // px per metre
  private ctx: CanvasRenderingContext2D;
  private step = 0;
  private tiles: [number, number, number, number][] = [];
  done = false;

  constructor(private world: World) {
    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.ceil(world.width * this.scale);
    this.canvas.height = Math.ceil(world.height * this.scale);
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.fillStyle = '#e4ddd0';
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    const T = 1000;
    for (let y = 0; y < world.height; y += T) for (let x = 0; x < world.width; x += T) this.tiles.push([x, y, Math.min(world.width, x + T), Math.min(world.height, y + T)]);
  }

  /** Render a few tiles; returns true when complete. Call repeatedly (e.g. once per frame). */
  work(budgetMs = 12): boolean {
    if (this.done) return true;
    const t0 = performance.now();
    while (performance.now() - t0 < budgetMs) {
      const n = this.tiles.length;
      const pass = Math.floor(this.step / n);
      const tile = this.tiles[this.step % n];
      this.drawTile(pass, tile);
      this.step++;
      if (this.step >= n * 3) { this.done = true; return true; }
    }
    return false;
  }

  get progress() {
    return Math.min(1, this.step / (this.tiles.length * 3));
  }

  private drawTile(pass: number, [x0, y0, x1, y1]: [number, number, number, number]) {
    const c = this.ctx;
    const w = this.world;
    const s = this.scale;
    c.save();
    c.beginPath();
    c.rect(x0 * s, y0 * s, (x1 - x0) * s, (y1 - y0) * s);
    c.clip();
    c.setTransform(s, 0, 0, s, 0, 0);
    c.lineJoin = c.lineCap = 'round';
    if (pass === 0) {
      w.forAreas(x0, y0, x1, y1, (a) => {
        const col = AREA[a.k];
        if (!col) return;
        c.fillStyle = col;
        c.beginPath();
        for (const r of a.rings) {
          c.moveTo(r[0], r[1]);
          for (let i = 2; i < r.length; i += 2) c.lineTo(r[i], r[i + 1]);
          c.closePath();
        }
        c.fill('evenodd');
      });
      c.fillStyle = '#6fa3c9';
      w.forWater(x0, y0, x1, y1, (p) => {
        c.beginPath();
        for (const r of p.rings) {
          c.moveTo(r[0], r[1]);
          for (let i = 2; i < r.length; i += 2) c.lineTo(r[i], r[i + 1]);
          c.closePath();
        }
        c.fill('evenodd');
      });
      c.strokeStyle = '#6fa3c9';
      for (const l of w.waterLines) {
        if (l.x1 < x0 || l.x0 > x1 || l.y1 < y0 || l.y0 > y1) continue;
        c.lineWidth = Math.max(2, l.w);
        c.beginPath();
        c.moveTo(l.pts[0], l.pts[1]);
        for (let i = 2; i < l.pts.length; i += 2) c.lineTo(l.pts[i], l.pts[i + 1]);
        c.stroke();
      }
    } else if (pass === 1) {
      c.fillStyle = '#c4b9a8';
      w.forBuildings(x0, y0, x1, y1, (b) => {
        c.beginPath();
        for (const r of b.rings) {
          c.moveTo(r[0], r[1]);
          for (let i = 2; i < r.length; i += 2) c.lineTo(r[i], r[i + 1]);
          c.closePath();
        }
        c.fill('evenodd');
      });
    } else {
      const edges: { pts: Float32Array; type: number; width: number; flags: number }[] = [];
      w.forEdges(x0 - 50, y0 - 50, x1 + 50, y1 + 50, (e) => { edges.push(e); });
      // footways faint, roads white with casing, majors yellow
      c.strokeStyle = 'rgba(255,255,255,0.55)';
      for (const e of edges) {
        if (e.flags & EF.CAR || e.flags & EF.TUNNEL) continue;
        if (e.type !== RT.PEDESTRIAN && e.type !== RT.LIVING) continue;
        c.lineWidth = 4;
        line(c, e.pts);
      }
      c.strokeStyle = '#8f8678';
      for (const e of edges) {
        if (!(e.flags & EF.CAR) || e.flags & EF.TUNNEL) continue;
        c.lineWidth = roadW(e.type) + 2.5;
        line(c, e.pts);
      }
      for (const e of edges) {
        if (!(e.flags & EF.CAR) || e.flags & EF.TUNNEL) continue;
        c.strokeStyle = e.type <= RT.SECONDARY ? '#f2d27a' : '#ffffff';
        c.lineWidth = roadW(e.type);
        line(c, e.pts);
      }
    }
    c.restore();
  }
}

function roadW(t: number) {
  return t <= RT.TRUNK ? 11 : t <= RT.PRIMARY ? 10 : t <= RT.SECONDARY ? 9 : t <= RT.TERTIARY ? 7.5 : 5.5;
}

function line(c: CanvasRenderingContext2D, p: Float32Array) {
  c.beginPath();
  c.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]);
  c.stroke();
}
