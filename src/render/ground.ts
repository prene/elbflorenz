// Ground layer: land use, water, roads, rails, bridges and baked shadows,
// rendered into cached square chunks and blitted every frame.
import type { World, Edge, Building, Area, Rail } from '../map/world';
import { EF, RT } from '../map/world';
import type { Camera } from './camera';
import { Stamper, hash01 } from '../util';

export const SUN = { x: 0.42, y: -0.91, len: 0.42 }; // shadow direction (sun from SSW) and length per metre of height

const AREA_COLOUR: Record<number, string> = {
  1: '#c3bba7', 2: '#c2b8a8', 3: '#b4ad9e', 4: '#aaa08f', 5: '#bea888',
  10: '#8db063', 11: '#86aa5c', 12: '#9bb56c', 13: '#88ad60', 14: '#9fb35c', 15: '#5c8444', 16: '#7d9850',
  17: '#7b9b5a', 18: '#97ad6b', 19: '#6aa451', 20: '#b0583f', 21: '#a8b28f', 22: '#d0bd8a', 23: '#8b8a85',
  24: '#d6cbb5', 25: '#aaa69c', 26: '#ddcb98', 27: '#c2bd86', 28: '#93ad66', 29: '#93ad66', 31: '#8f7758',
  32: '#c8bfac', 33: '#cdbfb3',
};
const PITCH_SURFACE = ['#6aa451', '#b0583f', '#8c8c8a', '#d8c48f'];
const ROAD_COLOUR = ['#505154', '#525356', '#55565a', '#58595c', '#5b5c5f', '#5f6062', '#626365', '#7b756b', '#69696b',
  '#d8cdb6', '#a08d6c', '#d3c9b3', '#c4a596', '#c6b48d', '#b9af9f', '#5f5b5a'];
const GROUND = '#bab3a0';
const SIDEWALK = '#cdc6b6';
const KERB = '#8f8a7f';
const WATER = '#3d7193';
const DECK = '#a39e93';
const RAILING = '#59544d';

type Ctx = CanvasRenderingContext2D;

function strokePoly(ctx: Ctx, p: ArrayLike<number>) {
  ctx.beginPath();
  ctx.moveTo(p[0], p[1]);
  for (let i = 2; i < p.length; i += 2) ctx.lineTo(p[i], p[i + 1]);
  ctx.stroke();
}

function ringsPath(ctx: Ctx, rings: Float32Array[]) {
  ctx.beginPath();
  for (const r of rings) {
    ctx.moveTo(r[0], r[1]);
    for (let i = 2; i < r.length; i += 2) ctx.lineTo(r[i], r[i + 1]);
    ctx.closePath();
  }
}

/** Offset a polyline to the right by `off` metres (per-vertex miter, clamped). */
export function offsetPolyline(p: ArrayLike<number>, off: number): number[] {
  const n = p.length / 2;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let nx = 0, ny = 0;
    if (i > 0) {
      const dx = p[i * 2] - p[i * 2 - 2], dy = p[i * 2 + 1] - p[i * 2 - 1];
      const L = Math.hypot(dx, dy) || 1;
      nx += -dy / L; ny += dx / L;
    }
    if (i < n - 1) {
      const dx = p[i * 2 + 2] - p[i * 2], dy = p[i * 2 + 3] - p[i * 2 + 1];
      const L = Math.hypot(dx, dy) || 1;
      nx += -dy / L; ny += dx / L;
    }
    const L = Math.hypot(nx, ny) || 1;
    nx /= L; ny /= L;
    // miter length correction
    let m = 1;
    if (i > 0 && i < n - 1) {
      const dx = p[i * 2 + 2] - p[i * 2], dy = p[i * 2 + 3] - p[i * 2 + 1];
      const l2 = Math.hypot(dx, dy) || 1;
      const cos = (-dy / l2) * nx + (dx / l2) * ny;
      m = 1 / Math.max(0.5, cos);
    }
    out.push(p[i * 2] + nx * off * m, p[i * 2 + 1] + ny * off * m);
  }
  return out;
}

interface Chunk { canvas: HTMLCanvasElement; used: number }

export class GroundRenderer {
  readonly size = 64;
  readonly res: number;
  private cache = new Map<number, Chunk>();
  private maxChunks: number;
  private frame = 0;
  private patterns: Record<string, CanvasPattern | null> = {};
  private treeStamp: Stamper;
  private bStamp: Stamper;

  constructor(private world: World, res: number, budgetBytes = 180e6) {
    this.res = res;
    const bytes = (this.size * res) ** 2 * 4;
    this.maxChunks = Math.max(24, Math.min(160, Math.floor(budgetBytes / bytes)));
    this.treeStamp = new Stamper(world.trees.length / 3);
    this.bStamp = new Stamper(world.buildings.length);
    this.makePatterns();
  }

  private makeTile(metres: number, draw: (c: Ctx, px: number) => void): CanvasPattern | null {
    const px = Math.max(4, Math.round(metres * this.res));
    const cv = document.createElement('canvas');
    cv.width = cv.height = px;
    const c = cv.getContext('2d')!;
    draw(c, px / metres);
    const pat = c.createPattern(cv, 'repeat');
    pat?.setTransform(new DOMMatrix().scale(metres / px));
    return pat;
  }

  private makePatterns() {
    const rnd = (i: number) => hash01(i * 7919 + 13);
    this.patterns.grass = this.makeTile(6, (c, s) => {
      for (let i = 0; i < 70; i++) {
        c.fillStyle = rnd(i) > 0.5 ? 'rgba(40,70,20,0.10)' : 'rgba(230,240,180,0.10)';
        c.beginPath();
        c.arc(rnd(i + 100) * 6 * s, rnd(i + 200) * 6 * s, (0.12 + rnd(i + 300) * 0.25) * s, 0, Math.PI * 2);
        c.fill();
      }
    });
    this.patterns.forest = this.makeTile(14, (c, s) => {
      for (let i = 0; i < 16; i++) {
        const x = rnd(i) * 14 * s, y = rnd(i + 50) * 14 * s, r = (1.8 + rnd(i + 90) * 1.6) * s;
        for (const [dx, dy] of [[0, 0], [14 * s, 0], [0, 14 * s], [-14 * s, 0], [0, -14 * s]]) {
          c.fillStyle = 'rgba(25,50,20,0.35)';
          c.beginPath();
          c.arc(x + dx + 0.5 * s, y + dy + 0.6 * s, r, 0, Math.PI * 2);
          c.fill();
          c.fillStyle = 'rgba(120,160,80,0.30)';
          c.beginPath();
          c.arc(x + dx - 0.4 * s, y + dy - 0.5 * s, r * 0.6, 0, Math.PI * 2);
          c.fill();
        }
      }
    });
    this.patterns.paving = this.makeTile(2, (c, s) => {
      c.strokeStyle = 'rgba(90,80,60,0.07)';
      c.lineWidth = Math.max(1, 0.05 * s);
      c.strokeRect(0, 0, 2 * s, 2 * s);
      c.beginPath();
      c.moveTo(1 * s, 0);
      c.lineTo(1 * s, 2 * s);
      c.stroke();
    });
    this.patterns.cobble = this.makeTile(1.2, (c, s) => {
      c.fillStyle = 'rgba(0,0,0,0.10)';
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 3; x++) {
          c.beginPath();
          c.arc((x * 0.4 + 0.2 + (y % 2) * 0.2) * s, (y * 0.4 + 0.2) * s, 0.15 * s, 0, Math.PI * 2);
          c.fill();
        }
    });
    this.patterns.water = this.makeTile(18, (c, s) => {
      c.strokeStyle = 'rgba(255,255,255,0.07)';
      c.lineWidth = Math.max(1, 0.25 * s);
      for (let i = 0; i < 10; i++) {
        const x = rnd(i + 400) * 18 * s, y = rnd(i + 500) * 18 * s, w = (2 + rnd(i + 600) * 4) * s;
        c.beginPath();
        c.moveTo(x, y);
        c.quadraticCurveTo(x + w / 2, y - 0.5 * s, x + w, y);
        c.stroke();
      }
    });
    this.patterns.allot = this.makeTile(8, (c, s) => {
      c.fillStyle = 'rgba(120,90,50,0.18)';
      for (let i = 0; i < 4; i++) c.fillRect(0, (i * 2 + 0.3) * s, 8 * s, 0.6 * s);
      c.strokeStyle = 'rgba(70,60,40,0.25)';
      c.lineWidth = Math.max(1, 0.1 * s);
      c.strokeRect(0, 0, 8 * s, 8 * s);
    });
    this.patterns.graves = this.makeTile(3, (c, s) => {
      c.fillStyle = 'rgba(200,200,190,0.35)';
      c.fillRect(1 * s, 0.6 * s, 0.9 * s, 0.5 * s);
      c.fillRect(1 * s, 2.1 * s, 0.9 * s, 0.5 * s);
    });
    this.patterns.parking = this.makeTile(2.5, (c, s) => {
      c.strokeStyle = 'rgba(240,240,230,0.35)';
      c.lineWidth = Math.max(1, 0.12 * s);
      c.beginPath();
      c.moveTo(0.06 * s, 0);
      c.lineTo(0.06 * s, 2.5 * s);
      c.stroke();
    });
    this.patterns.gravel = this.makeTile(2, (c, s) => {
      for (let i = 0; i < 40; i++) {
        c.fillStyle = rnd(i + 700) > 0.5 ? 'rgba(60,55,50,0.18)' : 'rgba(240,235,225,0.15)';
        c.fillRect(rnd(i + 800) * 2 * s, rnd(i + 900) * 2 * s, 0.12 * s, 0.12 * s);
      }
    });
  }

  invalidate() {
    this.cache.clear();
  }

  /** A cached chunk, without rendering one. */
  peek(key: number): HTMLCanvasElement | null {
    const ch = this.cache.get(key);
    return ch ? ch.canvas : null;
  }

  /**
   * Blit all chunks covering the view. A chunk not rendered yet is taken from
   * another detail level's cache if one has it, so zooming never shows holes.
   */
  draw(ctx: Ctx, cam: Camera, maxNewChunks = 3, fallbacks: GroundRenderer[] = []) {
    this.frame++;
    const S = this.size;
    const cx0 = Math.floor(cam.x0 / S), cx1 = Math.floor(cam.x1 / S);
    const cy0 = Math.floor(cam.y0 / S), cy1 = Math.floor(cam.y1 / S);
    let made = 0;
    ctx.imageSmoothingEnabled = true;
    // render nearest-to-centre chunks first
    const order: [number, number, number][] = [];
    for (let cy = cy0; cy <= cy1; cy++)
      for (let cx = cx0; cx <= cx1; cx++) order.push([cx, cy, (cx + 0.5 - cam.x / S) ** 2 + (cy + 0.5 - cam.y / S) ** 2]);
    order.sort((a, b) => a[2] - b[2]);
    for (const [cx, cy] of order) {
      const key = cy * 4096 + cx;
      let ch = this.cache.get(key);
      if (!ch && made < maxNewChunks) {
        ch = { canvas: this.renderChunk(cx, cy), used: this.frame };
        this.cache.set(key, ch);
        made++;
      }
      const sx0 = Math.floor(cam.sx(cx * S)), sy0 = Math.floor(cam.sy(cy * S));
      const sx1 = Math.floor(cam.sx((cx + 1) * S)), sy1 = Math.floor(cam.sy((cy + 1) * S));
      if (ch) {
        ch.used = this.frame;
        ctx.drawImage(ch.canvas, sx0, sy0, sx1 - sx0 + 1, sy1 - sy0 + 1);
      } else {
        let alt: HTMLCanvasElement | null = null;
        for (const f of fallbacks) if ((alt = f.peek(key))) break;
        if (alt) ctx.drawImage(alt, sx0, sy0, sx1 - sx0 + 1, sy1 - sy0 + 1);
        else {
          ctx.fillStyle = GROUND;
          ctx.fillRect(sx0, sy0, sx1 - sx0 + 1, sy1 - sy0 + 1);
        }
      }
    }
    // prefetch a ring around the view when idle
    if (made === 0) {
      for (let cy = cy0 - 1; cy <= cy1 + 1 && made < 1; cy++)
        for (let cx = cx0 - 1; cx <= cx1 + 1 && made < 1; cx++) {
          const key = cy * 4096 + cx;
          if (!this.cache.has(key)) {
            this.cache.set(key, { canvas: this.renderChunk(cx, cy), used: this.frame });
            made++;
          }
        }
    }
    if (this.cache.size > this.maxChunks) {
      const entries = [...this.cache.entries()].sort((a, b) => a[1].used - b[1].used);
      for (let i = 0; i < entries.length - this.maxChunks; i++) this.cache.delete(entries[i][0]);
    }
  }

  /** Render one chunk (also used for the overview map at low resolution). */
  renderChunk(cx: number, cy: number): HTMLCanvasElement {
    const S = this.size, res = this.res;
    const cv = document.createElement('canvas');
    cv.width = cv.height = Math.round(S * res);
    const ctx = cv.getContext('2d')!;
    const x0 = cx * S, y0 = cy * S;
    ctx.setTransform(res, 0, 0, res, -x0 * res, -y0 * res);
    this.drawRegion(ctx, x0, y0, x0 + S, y0 + S, true);
    return cv;
  }

  /** Draw all ground features in a world rect into ctx (already transformed to world metres). */
  drawRegion(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, detail: boolean) {
    const w = this.world;
    const P = this.patterns;
    ctx.fillStyle = GROUND;
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // ---- land use (largest first)
    const areas: Area[] = [];
    w.forAreas(x0, y0, x1, y1, (a) => areas.push(a));
    areas.sort((a, b) => a.idx - b.idx);
    for (const a of areas) {
      if (a.k === 30) continue; // bridges later
      const col = a.k === 19 ? PITCH_SURFACE[a.s] ?? PITCH_SURFACE[0] : AREA_COLOUR[a.k];
      if (!col) continue;
      ringsPath(ctx, a.rings);
      ctx.fillStyle = col;
      ctx.fill('evenodd');
      if (!detail) continue;
      let pat: CanvasPattern | null = null;
      if (a.k >= 10 && a.k <= 14) pat = P.grass;
      else if (a.k === 15 || a.k === 16) pat = P.forest;
      else if (a.k === 17) pat = P.graves;
      else if (a.k === 18) pat = P.allot;
      else if (a.k === 23) pat = P.parking;
      else if (a.k === 24) pat = P.paving;
      else if (a.k === 4) pat = P.gravel;
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fill('evenodd');
      }
      if (a.k === 19 && a.s === 0) {
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 0.15;
        ctx.stroke();
      }
    }

    // ---- water
    ctx.fillStyle = WATER;
    w.forWater(x0, y0, x1, y1, (p) => {
      ringsPath(ctx, p.rings);
      ctx.fillStyle = WATER;
      ctx.fill('evenodd');
      if (detail) {
        ctx.strokeStyle = 'rgba(30,60,80,0.45)';
        ctx.lineWidth = 1.2;
        ctx.stroke();
        if (P.water) {
          ctx.fillStyle = P.water;
          ctx.fill('evenodd');
        }
      }
    });
    w.waterLineGrid.query(x0, y0, x1, y1, new Uint32Array(w.waterLines.length), 1, (i) => {
      const l = w.waterLines[i];
      ctx.strokeStyle = WATER;
      ctx.lineWidth = l.w;
      strokePoly(ctx, l.pts);
    });

    // ---- collect edges and rails
    const m = 30;
    const edges: Edge[] = [];
    w.forEdges(x0 - m, y0 - m, x1 + m, y1 + m, (e) => {
      if (!(e.flags & EF.TUNNEL)) edges.push(e);
    });
    edges.sort((a, b) => a.layer - b.layer || b.type - a.type);
    const rails: Rail[] = [];
    w.railGrid.query(x0 - m, y0 - m, x1 + m, y1 + m, new Uint32Array(w.rails.length), 1, (i) => {
      rails.push(w.rails[i]);
    });

    this.drawNetwork(ctx, edges.filter((e) => !(e.flags & EF.BRIDGE)), rails.filter((r) => !r.bridge), detail, false);

    // ---- baked shadows (buildings and trees)
    if (detail) this.drawShadows(ctx, x0, y0, x1, y1);

    // ---- bridges on top
    for (const a of areas) {
      if (a.k !== 30) continue;
      ringsPath(ctx, a.rings);
      ctx.fillStyle = DECK;
      ctx.fill('evenodd');
      ctx.strokeStyle = RAILING;
      ctx.lineWidth = 0.5;
      ctx.stroke();
    }
    this.drawNetwork(ctx, edges.filter((e) => e.flags & EF.BRIDGE), rails.filter((r) => r.bridge), detail, true);
  }

  private drawNetwork(ctx: Ctx, edges: Edge[], rails: Rail[], detail: boolean, bridge: boolean) {
    const car = (e: Edge) => e.type <= RT.SERVICE || e.type === RT.BUSWAY;
    if (bridge) {
      for (const e of edges) {
        const deck = e.width + (e.flags & EF.SIDEWALK ? 5 : 1.4);
        ctx.strokeStyle = RAILING;
        ctx.lineWidth = deck + 0.7;
        ctx.lineCap = 'butt';
        strokePoly(ctx, e.pts);
        ctx.strokeStyle = DECK;
        ctx.lineWidth = deck;
        strokePoly(ctx, e.pts);
        ctx.lineCap = 'round';
      }
      for (const r of rails) {
        ctx.strokeStyle = RAILING;
        ctx.lineWidth = 4.6;
        ctx.lineCap = 'butt';
        strokePoly(ctx, r.pts);
        ctx.strokeStyle = '#8d867a';
        ctx.lineWidth = 3.8;
        strokePoly(ctx, r.pts);
        ctx.lineCap = 'round';
      }
    }
    // rail beds (not street-running tram tracks)
    for (const r of rails) {
      if (r.embedded) continue;
      ctx.strokeStyle = r.kind === 0 ? '#8e8a72' : '#9a9184';
      ctx.lineWidth = r.kind === 2 ? 2 : 3.4;
      strokePoly(ctx, r.pts);
      if (detail && r.kind !== 0) {
        ctx.strokeStyle = '#6e5d4b';
        ctx.lineWidth = r.kind === 2 ? 1.4 : 2.5;
        ctx.setLineDash([0.22, 0.42]);
        ctx.lineCap = 'butt';
        strokePoly(ctx, r.pts);
        ctx.setLineDash([]);
        ctx.lineCap = 'round';
      }
    }
    // sidewalks
    ctx.strokeStyle = SIDEWALK;
    for (const e of edges) {
      if (!(e.flags & EF.SIDEWALK)) continue;
      ctx.lineWidth = e.width + 5;
      strokePoly(ctx, e.pts);
    }
    if (detail && this.patterns.paving) {
      ctx.strokeStyle = this.patterns.paving;
      for (const e of edges) {
        if (!(e.flags & EF.SIDEWALK)) continue;
        ctx.lineWidth = e.width + 5;
        strokePoly(ctx, e.pts);
      }
    }
    // paths, footways, pedestrian streets
    for (const e of edges) {
      if (car(e)) continue;
      ctx.strokeStyle = ROAD_COLOUR[e.type];
      ctx.lineWidth = e.width;
      strokePoly(ctx, e.pts);
    }
    if (detail && this.patterns.paving) {
      ctx.strokeStyle = this.patterns.paving;
      for (const e of edges) {
        if (e.type !== RT.PEDESTRIAN) continue;
        ctx.lineWidth = e.width;
        strokePoly(ctx, e.pts);
      }
    }
    // kerbs then asphalt
    for (const e of edges) {
      if (!car(e)) continue;
      ctx.strokeStyle = KERB;
      ctx.lineWidth = e.width + 0.5;
      strokePoly(ctx, e.pts);
    }
    for (const e of edges) {
      if (!car(e)) continue;
      ctx.strokeStyle = ROAD_COLOUR[e.type];
      ctx.lineWidth = e.width;
      strokePoly(ctx, e.pts);
    }
    if (detail && this.patterns.cobble) {
      ctx.strokeStyle = this.patterns.cobble;
      for (const e of edges) {
        if (e.type !== RT.LIVING) continue;
        ctx.lineWidth = e.width;
        strokePoly(ctx, e.pts);
      }
    }
    // lane markings
    if (detail) {
      ctx.strokeStyle = 'rgba(236,232,220,0.85)';
      ctx.lineWidth = 0.14;
      ctx.lineCap = 'butt';
      for (const e of edges) {
        if (e.type > RT.RESIDENTIAL || e.width < 5.5 || e.len < 6) continue;
        const total = e.lanesF + e.lanesB;
        const lw = Math.min(3.4, e.width / Math.max(1, total));
        // dividers between lanes; the direction divider is solid on major roads
        for (let i = 1; i < total; i++) {
          const off = (total * lw) / 2 - i * lw;
          const divider = !e.oneway && i === e.lanesF;
          ctx.setLineDash(divider && e.type <= RT.SECONDARY ? [] : [3, 6]);
          const p = Math.abs(off) < 0.05 ? e.pts : offsetPolyline(e.pts, off);
          strokePoly(ctx, p);
        }
        if (e.type <= RT.TERTIARY) {
          // edge lines
          ctx.setLineDash([]);
          strokePoly(ctx, offsetPolyline(e.pts, e.width / 2 - 0.35));
          strokePoly(ctx, offsetPolyline(e.pts, -e.width / 2 + 0.35));
        }
      }
      ctx.setLineDash([]);
      ctx.lineCap = 'round';
    }
    // rails (steel)
    for (const r of rails) {
      const g = r.kind === 2 ? 0.38 : 0.725;
      ctx.lineCap = 'butt';
      for (const s of [-g, g]) {
        const p = offsetPolyline(r.pts, s);
        ctx.strokeStyle = '#38383a';
        ctx.lineWidth = 0.16;
        strokePoly(ctx, p);
        if (detail) {
          ctx.strokeStyle = 'rgba(200,200,205,0.6)';
          ctx.lineWidth = 0.05;
          strokePoly(ctx, p);
        }
      }
      ctx.lineCap = 'round';
    }
    if (bridge) {
      // railings along car bridges
      for (const e of edges) {
        if (!car(e) && e.type !== RT.PEDESTRIAN && e.type !== RT.FOOTWAY) continue;
        const half = (e.width + (e.flags & EF.SIDEWALK ? 5 : 1.4)) / 2;
        ctx.strokeStyle = 'rgba(70,64,58,0.9)';
        ctx.lineWidth = 0.35;
        ctx.lineCap = 'butt';
        strokePoly(ctx, offsetPolyline(e.pts, half));
        strokePoly(ctx, offsetPolyline(e.pts, -half));
        ctx.lineCap = 'round';
      }
    }
  }

  private drawShadows(ctx: Ctx, x0: number, y0: number, x1: number, y1: number) {
    const w = this.world;
    const maxL = 70 * SUN.len;
    const shadows = new Path2D();
    const tag = this.bStamp.next();
    w.buildingGrid.query(x0 - maxL, y0 - maxL, x1 + maxL, y1 + maxL, this.bStamp.stamp, tag, (i) => {
      const b = w.buildings[i];
      const list: Building[] = b.parts ?? [b];
      for (const part of list) {
        const L = Math.min(part.h, 70) * SUN.len;
        const sx = SUN.x * L, sy = SUN.y * L;
        const r = part.rings[0];
        const n = r.length / 2;
        const ring = (dx: number, dy: number) => {
          shadows.moveTo(r[0] + dx, r[1] + dy);
          for (let k = 1; k < n; k++) shadows.lineTo(r[k * 2] + dx, r[k * 2 + 1] + dy);
          shadows.closePath();
        };
        ring(0, 0);
        ring(sx, sy);
        for (let k = 0; k < n; k++) {
          const ax = r[k * 2], ay = r[k * 2 + 1];
          const j = (k + 1) % n;
          const bx = r[j * 2], by = r[j * 2 + 1];
          const cross = (bx - ax) * sy - (by - ay) * sx;
          if (cross > 0) {
            shadows.moveTo(ax, ay); shadows.lineTo(bx, by); shadows.lineTo(bx + sx, by + sy); shadows.lineTo(ax + sx, ay + sy);
          } else {
            shadows.moveTo(ax, ay); shadows.lineTo(ax + sx, ay + sy); shadows.lineTo(bx + sx, by + sy); shadows.lineTo(bx, by);
          }
          shadows.closePath();
        }
      }
    });
    ctx.fillStyle = 'rgba(28,30,44,0.30)';
    ctx.fill(shadows, 'nonzero');
    // trees
    const trees = w.trees;
    const ttag = this.treeStamp.next();
    ctx.fillStyle = 'rgba(28,36,30,0.26)';
    w.forTrees(x0 - 8, y0 - 8, x1 + 8, y1 + 8, this.treeStamp.stamp, ttag, (i) => {
      const x = trees[i * 3], y = trees[i * 3 + 1], r = trees[i * 3 + 2];
      const L = (6 + r) * SUN.len;
      ctx.beginPath();
      ctx.ellipse(x + SUN.x * L, y + SUN.y * L, r * 0.95, r * 0.95, 0, 0, Math.PI * 2);
      ctx.fill();
    });
  }
}
