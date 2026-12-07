// 2.5D buildings: perspective-extruded walls with window textures and
// pitched, pyramidal and domed roofs. Also tree canopies and landmark labels.
import type { World, Building, RoofGeom } from '../map/world';
import type { Camera } from './camera';
import { SUN } from './ground';
import { Stamper, hash01, shade, clamp } from '../util';

type Ctx = CanvasRenderingContext2D;
const LX = -SUN.x, LY = -SUN.y; // direction towards the sun on the ground plane

/** Inward offset of a ring for a hipped-roof look; null when the shape can't take it. */
function computeRoof(b: Building): RoofGeom | null {
  if (b.rings.length !== 1) return null;
  const r = b.rings[0];
  const n = r.length / 2;
  if (n < 3 || n > 40) return null;
  const nx = new Float32Array(n), ny = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const dx = r[j * 2] - r[i * 2], dy = r[j * 2 + 1] - r[i * 2 + 1];
    const L = Math.hypot(dx, dy) || 1;
    nx[i] = dy / L;
    ny[i] = -dx / L;
  }
  let d = Math.max(1, b.roofH * 1.1);
  for (let attempt = 0; attempt < 4; attempt++, d *= 0.6) {
    const inset = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const p = (i - 1 + n) % n;
      const sx = nx[p] + nx[i], sy = ny[p] + ny[i];
      const den = Math.max(0.25, 1 + nx[p] * nx[i] + ny[p] * ny[i]);
      inset[i * 2] = r[i * 2] - (sx * d) / den;
      inset[i * 2 + 1] = r[i * 2 + 1] - (sy * d) / den;
    }
    // validate: inset edges keep their direction (no inversion)
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      const j = (i + 1) % n;
      const ox = r[j * 2] - r[i * 2], oy = r[j * 2 + 1] - r[i * 2 + 1];
      const ix = inset[j * 2] - inset[i * 2], iy = inset[j * 2 + 1] - inset[i * 2 + 1];
      if (ox * ix + oy * iy < -0.05 * (ox * ox + oy * oy)) ok = false;
    }
    if (ok) return { inset, d };
  }
  return null;
}

const WIN_W = 3.0, WIN_H = 3.1, TILE_RES = 10;

export class BuildingRenderer {
  private patterns = new Map<string, CanvasPattern | null>();
  private shades = new Map<string, string>();
  private treeStamp: Stamper;
  private list: Building[] = [];
  private dists: number[] = [];
  private order: number[] = [];
  // scratch projected coordinates
  private px0 = new Float32Array(1024);
  private py0 = new Float32Array(1024);
  private px1 = new Float32Array(1024);
  private py1 = new Float32Array(1024);
  night = 0;

  constructor(private world: World) {
    this.treeStamp = new Stamper(world.trees.length / 3);
  }

  private shadeOf(hex: string, f: number): string {
    const q = Math.round(f * 24);
    const key = hex + q;
    let s = this.shades.get(key);
    if (!s) {
      s = shade(hex, q / 24);
      this.shades.set(key, s);
    }
    return s;
  }

  private windowPattern(ctx: Ctx, wall: string, kind: number): CanvasPattern | null {
    const key = wall + kind + (this.night > 0.5 ? 'n' : '');
    if (this.patterns.has(key)) return this.patterns.get(key)!;
    const cv = document.createElement('canvas');
    cv.width = Math.round(WIN_W * TILE_RES);
    cv.height = Math.round(WIN_H * TILE_RES);
    const c = cv.getContext('2d')!;
    const s = TILE_RES;
    c.fillStyle = wall;
    c.fillRect(0, 0, cv.width, cv.height);
    const lit = this.night > 0.5 && hash01(wall.length * 31 + kind) > 0.3;
    const glass = lit ? '#f3d27a' : kind === 1 ? '#5d7287' : '#3e4957';
    // floor line
    c.fillStyle = 'rgba(0,0,0,0.10)';
    c.fillRect(0, cv.height - 0.25 * s, cv.width, 0.25 * s);
    if (kind === 1) {
      c.fillStyle = glass;
      c.fillRect(0, 0.75 * s, cv.width, 1.55 * s);
      c.fillStyle = 'rgba(255,255,255,0.18)';
      c.fillRect(0, 0.75 * s, cv.width, 0.3 * s);
      c.fillStyle = shade(wall, 0.75);
      c.fillRect(0, 0.75 * s, 0.18 * s, 1.55 * s);
    } else if (kind === 3) {
      c.fillStyle = shade(wall, 0.82);
      c.fillRect(0.85 * s, 0.35 * s, 1.3 * s, 2.35 * s);
      c.fillStyle = glass;
      c.beginPath();
      c.moveTo(1.0 * s, 2.6 * s);
      c.lineTo(1.0 * s, 1.0 * s);
      c.arc(1.5 * s, 1.0 * s, 0.5 * s, Math.PI, 0);
      c.lineTo(2.0 * s, 2.6 * s);
      c.closePath();
      c.fill();
    } else {
      c.fillStyle = shade(wall, 0.85);
      c.fillRect(0.82 * s, 0.62 * s, 1.36 * s, 1.75 * s);
      c.fillStyle = glass;
      c.fillRect(0.92 * s, 0.7 * s, 1.16 * s, 1.55 * s);
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.fillRect(0.92 * s, 0.7 * s, 1.16 * s, 0.22 * s);
      c.fillStyle = shade(wall, 0.9);
      c.fillRect(1.47 * s, 0.7 * s, 0.07 * s, 1.55 * s);
    }
    const pat = ctx.createPattern(cv, 'repeat');
    this.patterns.set(key, pat);
    return pat;
  }

  draw(ctx: Ctx, cam: Camera) {
    const list = this.list;
    list.length = 0;
    this.world.forBuildings(cam.x0 - 4, cam.y0 - 4, cam.x1 + 4, cam.y1 + 4, (b) => list.push(b));
    const d = this.dists;
    const order = this.order;
    d.length = order.length = list.length;
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      // distance from the camera to the nearest point of the bbox (better than centroid for big blocks)
      const nx = clamp(cam.x, b.x0, b.x1), ny = clamp(cam.y, b.y0, b.y1);
      d[i] = (nx - cam.x) ** 2 + (ny - cam.y) ** 2 + ((b.cx - cam.x) ** 2 + (b.cy - cam.y) ** 2) * 0.05;
      order[i] = i;
    }
    order.sort((a, b) => d[b] - d[a]);
    ctx.lineJoin = 'round';
    for (const i of order) {
      const b = list[i];
      if (b.parts) for (const p of b.parts) this.drawSolid(ctx, cam, p);
      else this.drawSolid(ctx, cam, b);
    }
  }

  private drawSolid(ctx: Ctx, cam: Camera, b: Building) {
    const top = b.h, roofH = b.roofH, minH = b.minH;
    const W2 = cam.W / 2 + cam.shakeX, H2 = cam.H / 2 + cam.shakeY, Z = cam.zoom, cx = cam.x, cy = cam.y;
    if (b.canopy) {
      const k = cam.k(top) * Z;
      ctx.beginPath();
      for (const r of b.rings) {
        for (let i = 0; i < r.length; i += 2) {
          const x = W2 + (r[i] - cx) * k, y = H2 + (r[i + 1] - cy) * k;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
      ctx.globalAlpha = 0.88;
      ctx.fillStyle = this.shadeOf(b.roof, 0.95);
      ctx.fill('evenodd');
      ctx.globalAlpha = 1;
      return;
    }

    let shape = b.shape;
    let geom: RoofGeom | null = null;
    if (shape === 1 || shape === 2 || shape === 5) {
      if (b.roofCache === undefined) b.roofCache = computeRoof(b);
      geom = b.roofCache;
      if (!geom) shape = 0;
    } else if ((shape === 3 || shape === 4) && b.rings.length !== 1) shape = 0;
    const wallTop = shape === 0 ? top : top - roofH;
    const k0 = cam.k(minH) * Z, k1 = cam.k(wallTop) * Z;

    // ---- walls
    const windows = b.kind !== 2 && b.h > 5;
    for (const r of b.rings) {
      const n = r.length / 2;
      if (n > this.px0.length) continue;
      const px0 = this.px0, py0 = this.py0, px1 = this.px1, py1 = this.py1;
      for (let i = 0; i < n; i++) {
        const dx = r[i * 2] - cx, dy = r[i * 2 + 1] - cy;
        px0[i] = W2 + dx * k0; py0[i] = H2 + dy * k0;
        px1[i] = W2 + dx * k1; py1[i] = H2 + dy * k1;
      }
      for (let i = 0; i < n; i++) {
        const j = i + 1 === n ? 0 : i + 1;
        const ax = r[i * 2], ay = r[i * 2 + 1], bx = r[j * 2], by = r[j * 2 + 1];
        const ex = bx - ax, ey = by - ay;
        const L = Math.hypot(ex, ey);
        if (L < 0.05) continue;
        const nx = ey / L, ny = -ex / L;
        if ((cx - ax) * nx + (cy - ay) * ny <= 0) continue; // back face
        const bright = 0.6 + 0.4 * Math.max(0, nx * LX + ny * LY);
        ctx.beginPath();
        ctx.moveTo(px0[i], py0[i]);
        ctx.lineTo(px0[j], py0[j]);
        ctx.lineTo(px1[j], py1[j]);
        ctx.lineTo(px1[i], py1[i]);
        ctx.closePath();
        const wallPx = Math.abs(px1[i] - px0[i]) + Math.abs(py1[i] - py0[i]);
        if (windows && wallPx > 10 && L > 2.2) {
          const pat = this.windowPattern(ctx, b.wall, b.kind);
          if (pat) {
            const span = (wallTop - minH) * TILE_RES;
            const ux = (px1[j] - px1[i]) / (L * TILE_RES), uy = (py1[j] - py1[i]) / (L * TILE_RES);
            const vx = (px0[i] - px1[i]) / span, vy = (py0[i] - py1[i]) / span;
            pat.setTransform(new DOMMatrix([ux, uy, vx, vy, px1[i], py1[i]]));
            ctx.fillStyle = pat;
            ctx.fill();
            ctx.fillStyle = `rgba(20,18,30,${(1 - bright).toFixed(2)})`;
            ctx.fill();
            continue;
          }
        }
        ctx.fillStyle = this.shadeOf(b.wall, bright);
        ctx.fill();
      }
    }

    // ---- roof
    const kt = cam.k(top) * Z;
    if (shape === 0) {
      ctx.beginPath();
      for (const r of b.rings) {
        for (let i = 0; i < r.length; i += 2) {
          const x = W2 + (r[i] - cx) * k1, y = H2 + (r[i + 1] - cy) * k1;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.closePath();
      }
      ctx.fillStyle = b.roof;
      ctx.fill('evenodd');
      if (Z > 4) {
        ctx.strokeStyle = this.shadeOf(b.roof, 1.18);
        ctx.lineWidth = Math.max(1, 0.45 * Z);
        ctx.stroke();
      }
      return;
    }
    const r = b.rings[0];
    const n = r.length / 2;
    if (shape === 4) {
      // dome / onion: stacked rings
      const steps = [0, 0.42, 0.8, 1.15, 1.42];
      for (let s = 0; s < steps.length; s++) {
        const th = steps[s];
        const sc = Math.cos(th);
        const h = wallTop + roofH * Math.sin(th);
        const k = cam.k(h) * Z;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const x = b.cx + (r[i * 2] - b.cx) * sc, y = b.cy + (r[i * 2 + 1] - b.cy) * sc;
          const sx = W2 + (x - cx) * k, sy = H2 + (y - cy) * k;
          if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
        }
        ctx.closePath();
        ctx.fillStyle = this.shadeOf(b.roof, 0.72 + s * 0.09);
        ctx.fill();
      }
      // lantern highlight towards the sun
      const k = cam.k(top) * Z;
      const hx = W2 + (b.cx + LX * 0.6 - cx) * k, hy = H2 + (b.cy + LY * 0.6 - cy) * k;
      ctx.fillStyle = 'rgba(255,255,240,0.25)';
      ctx.beginPath();
      ctx.arc(hx, hy, Math.max(1, 0.8 * Z), 0, Math.PI * 2);
      ctx.fill();
      return;
    }

    // pitched: faces from eave edge to inset (hipped) or apex (pyramidal)
    const inset = shape === 3 ? null : geom!.inset;
    const ax0 = W2 + (b.cx - cx) * kt, ay0 = H2 + (b.cy - cy) * kt;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < n; i++) {
        const j = i + 1 === n ? 0 : i + 1;
        const ex = r[j * 2] - r[i * 2], ey = r[j * 2 + 1] - r[i * 2 + 1];
        const L = Math.hypot(ex, ey) || 1;
        const nx = ey / L, ny = -ex / L;
        const front = (cx - r[i * 2]) * nx + (cy - r[i * 2 + 1]) * ny > 0;
        if (front !== (pass === 1)) continue;
        const bright = 0.7 + 0.32 * (nx * LX + ny * LY);
        ctx.beginPath();
        ctx.moveTo(W2 + (r[i * 2] - cx) * k1, H2 + (r[i * 2 + 1] - cy) * k1);
        ctx.lineTo(W2 + (r[j * 2] - cx) * k1, H2 + (r[j * 2 + 1] - cy) * k1);
        if (inset) {
          ctx.lineTo(W2 + (inset[j * 2] - cx) * kt, H2 + (inset[j * 2 + 1] - cy) * kt);
          ctx.lineTo(W2 + (inset[i * 2] - cx) * kt, H2 + (inset[i * 2 + 1] - cy) * kt);
        } else {
          ctx.lineTo(ax0, ay0);
        }
        ctx.closePath();
        ctx.fillStyle = this.shadeOf(b.roof, bright);
        ctx.fill();
      }
    }
    if (inset) {
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const sx = W2 + (inset[i * 2] - cx) * kt, sy = H2 + (inset[i * 2 + 1] - cy) * kt;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fillStyle = this.shadeOf(b.roof, 0.92);
      ctx.fill();
      if (Z > 5) {
        ctx.strokeStyle = this.shadeOf(b.roof, 1.12);
        ctx.lineWidth = Math.max(1, 0.18 * Z);
        ctx.stroke();
      }
    }
  }

  drawTrees(ctx: Ctx, cam: Camera) {
    const t = this.world.trees;
    const tag = this.treeStamp.next();
    const W2 = cam.W / 2 + cam.shakeX, H2 = cam.H / 2 + cam.shakeY, Z = cam.zoom;
    this.world.forTrees(cam.x0 - 6, cam.y0 - 6, cam.x1 + 6, cam.y1 + 6, this.treeStamp.stamp, tag, (i) => {
      const x = t[i * 3], y = t[i * 3 + 1], r = t[i * 3 + 2];
      const h = 6 + r * 0.9;
      const k = cam.k(h) * Z;
      const sx = W2 + (x - cam.x) * k, sy = H2 + (y - cam.y) * k, sr = r * k;
      const v = hash01(i);
      ctx.fillStyle = v < 0.33 ? '#3f6a33' : v < 0.66 ? '#4a7638' : '#567f3c';
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = v < 0.5 ? 'rgba(150,190,90,0.35)' : 'rgba(170,200,110,0.30)';
      ctx.beginPath();
      ctx.arc(sx + LX * sr * 0.25, sy + LY * sr * 0.25, sr * 0.62, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  /** Names of landmarks above their roofs. */
  drawLabels(ctx: Ctx, cam: Camera) {
    const Z = cam.zoom;
    ctx.font = `600 ${Math.round(12 * cam.dpr)}px "Barlow Condensed", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const b of this.list) {
      if (!b.name || (b.kind !== 3 && b.h < 30)) continue;
      const area = (b.x1 - b.x0) * (b.y1 - b.y0);
      if (area < 600) continue;
      const k = cam.k(b.h) * Z;
      const sx = cam.W / 2 + (b.cx - cam.x) * k, sy = cam.H / 2 + (b.cy - cam.y) * k;
      if (sx < 0 || sy < 0 || sx > cam.W || sy > cam.H) continue;
      ctx.lineWidth = 3 * cam.dpr;
      ctx.strokeStyle = 'rgba(20,20,28,0.75)';
      ctx.strokeText(b.name, sx, sy);
      ctx.fillStyle = '#f4ead2';
      ctx.fillText(b.name, sx, sy);
    }
  }
}
