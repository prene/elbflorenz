// The static world: decoded map data, spatial indices and geometric queries.
import { StaticGrid, Stamper, clamp, pointInPoly, pointInRing, raySeg, segT, dist2 } from '../util';

// ------------------------------------------------------------------ raw format
interface RawEdge { a: number; b: number; p: number[]; t: number; w: number; f: number; o: number; lf?: number; lb?: number; n?: number; l?: number; v?: number }
interface RawBuilding { p: number[][]; h: number; rh: number; s: number; w: string; r: string; mh?: number; c?: number; n?: string; hp?: number; b?: number; k?: number }
interface RawMap {
  meta: { width: number; height: number; mLat: number; mLon: number; bbox: { south: number; west: number; north: number; east: number }; attribution: string };
  names: string[];
  nodes: number[];
  edges: RawEdge[];
  buildings: RawBuilding[];
  parts: RawBuilding[];
  rails: { p: number[]; k: number; b?: number; e?: number }[];
  water: number[][][];
  waterLines: { p: number[]; w: number }[];
  areas: { k: number; p: number[][]; s?: number }[];
  trees: number[];
  pois: { x: number; y: number; k: number; n?: string }[];
  places: { x: number; y: number; n: string; l: number }[];
}

// ------------------------------------------------------------------ runtime types
export const EF = { CAR: 1, AI: 2, WALK: 4, SIDEWALK: 8, BRIDGE: 16, TUNNEL: 32, PASSAGE: 64 } as const;
export const RT = { MOTORWAY: 0, TRUNK: 1, PRIMARY: 2, SECONDARY: 3, TERTIARY: 4, UNCLASSIFIED: 5, RESIDENTIAL: 6, LIVING: 7, SERVICE: 8, PEDESTRIAN: 9, TRACK: 10, FOOTWAY: 11, CYCLEWAY: 12, PATH: 13, STEPS: 14, BUSWAY: 15 } as const;

export interface Edge {
  id: number;
  a: number;
  b: number;
  pts: Float32Array;
  cum: Float32Array;
  len: number;
  type: number;
  width: number;
  flags: number;
  oneway: boolean;
  lanesF: number;
  lanesB: number;
  name: number;
  speed: number; // m/s
  layer: number;
  x0: number; y0: number; x1: number; y1: number;
}

export interface Building {
  id: number;
  rings: Float32Array[];
  h: number;
  roofH: number;
  shape: number;
  wall: string;
  roof: string;
  minH: number;
  canopy: boolean;
  /** facade class: 0 residential, 1 office, 2 industrial/small, 3 historic */
  kind: number;
  name?: string;
  parts: Building[] | null;
  cx: number; cy: number;
  x0: number; y0: number; x1: number; y1: number;
  /** lazily computed roof geometry */
  roofCache?: RoofGeom | null;
}
export interface RoofGeom { inset: Float32Array; d: number }

export interface Area { idx: number; k: number; rings: Float32Array[]; s: number; x0: number; y0: number; x1: number; y1: number }
export interface Rail { pts: Float32Array; kind: number; bridge: boolean; embedded: boolean; x0: number; y0: number; x1: number; y1: number }
export interface WaterPoly { rings: Float32Array[]; x0: number; y0: number; x1: number; y1: number }
export interface WaterLine { pts: Float32Array; w: number; x0: number; y0: number; x1: number; y1: number }
export interface Poi { x: number; y: number; k: number; n?: string }
export interface Place { x: number; y: number; n: string; l: number }

export const POI = { POLICE: 1, HOSPITAL: 2, FIRE: 3, FUEL: 4, WORSHIP: 5, THEATRE: 6, MUSEUM: 7, ATTRACTION: 8, CAR_REPAIR: 12 } as const;

const GREEN_KINDS = new Set([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 22, 27, 28, 29]);

const TYPE_SPEED_KMH = [80, 60, 50, 50, 50, 40, 30, 12, 20, 10, 15, 8, 15, 8, 5, 40];

function bboxOf(arr: ArrayLike<number>, out: { x0: number; y0: number; x1: number; y1: number }) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < arr.length; i += 2) {
    const x = arr[i], y = arr[i + 1];
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  out.x0 = x0; out.y0 = y0; out.x1 = x1; out.y1 = y1;
}

const dm = (a: number[]) => {
  const f = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) f[i] = a[i] / 10;
  return f;
};

export interface EdgeHit { edge: Edge; s: number; d2: number; x: number; y: number; tx: number; ty: number }

export class World {
  readonly width: number;
  readonly height: number;
  readonly attribution: string;
  private readonly proj: { mLat: number; mLon: number; west: number; north: number };
  readonly names: string[];
  readonly nodes: Float32Array;
  readonly nodeEdges: number[][];
  readonly edges: Edge[];
  readonly buildings: Building[];
  readonly areas: Area[];
  readonly rails: Rail[];
  readonly water: WaterPoly[];
  readonly waterLines: WaterLine[];
  readonly trees: Float32Array; // x,y,r
  readonly pois: Poi[];
  readonly places: Place[];

  // building collision segments: ax, ay, bx, by, nx, ny
  readonly segs: Float32Array;
  readonly segBuilding: Int32Array;
  readonly segGrid: StaticGrid;
  readonly buildingGrid: StaticGrid;
  readonly edgeGrid: StaticGrid;
  readonly areaGrid: StaticGrid;
  readonly railGrid: StaticGrid;
  readonly waterGrid: StaticGrid;
  readonly waterLineGrid: StaticGrid;
  readonly treeGrid: StaticGrid;

  private readonly segStamp: Stamper;
  private readonly bStamp: Stamper;
  private readonly eStamp: Stamper;
  private readonly aStamp: Stamper;
  private readonly wStamp: Stamper;
  readonly carEdges: Edge[];
  readonly walkEdges: Edge[];

  constructor(raw: RawMap) {
    this.width = raw.meta.width / 10;
    this.height = raw.meta.height / 10;
    this.attribution = raw.meta.attribution;
    this.proj = { mLat: raw.meta.mLat, mLon: raw.meta.mLon, west: raw.meta.bbox.west, north: raw.meta.bbox.north };
    this.names = raw.names;
    this.nodes = dm(raw.nodes);
    const nNodes = this.nodes.length / 2;
    this.nodeEdges = Array.from({ length: nNodes }, () => []);

    // ---------- edges
    this.edges = raw.edges.map((r, id) => {
      const pts = dm(r.p);
      const n = pts.length / 2;
      const cum = new Float32Array(n);
      for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i * 2] - pts[i * 2 - 2], pts[i * 2 + 1] - pts[i * 2 - 1]);
      const e: Edge = {
        id, a: r.a, b: r.b, pts, cum, len: cum[n - 1], type: r.t, width: r.w / 10, flags: r.f, oneway: r.o === 1,
        lanesF: r.lf ?? 1, lanesB: r.o === 1 ? 0 : r.lb ?? 1, name: r.n ?? -1,
        speed: ((r.v && r.v > 5 ? Math.min(r.v, 70) : TYPE_SPEED_KMH[r.t] ?? 30) / 3.6), layer: r.l ?? 0,
        x0: 0, y0: 0, x1: 0, y1: 0,
      };
      bboxOf(pts, e);
      return e;
    });
    for (const e of this.edges) {
      this.nodeEdges[e.a].push(e.id);
      if (e.b !== e.a) this.nodeEdges[e.b].push(e.id);
    }
    this.carEdges = this.edges.filter((e) => e.flags & EF.AI);
    this.walkEdges = this.edges.filter((e) => e.flags & EF.WALK && !(e.flags & EF.TUNNEL));

    // ---------- buildings (parts attached to their parent)
    const mkBuilding = (r: RawBuilding, id: number): Building => {
      const rings = r.p.map(dm);
      const b: Building = {
        id, rings, h: r.h / 10, roofH: r.rh / 10, shape: r.s, wall: r.w, roof: r.r, minH: (r.mh ?? 0) / 10,
        canopy: r.c === 1, kind: r.k ?? 0, name: r.n, parts: null, cx: 0, cy: 0, x0: 0, y0: 0, x1: 0, y1: 0,
      };
      bboxOf(rings[0], b);
      let cx = 0, cy = 0;
      const o = rings[0];
      for (let i = 0; i < o.length; i += 2) { cx += o[i]; cy += o[i + 1]; }
      b.cx = cx / (o.length / 2);
      b.cy = cy / (o.length / 2);
      return b;
    };
    this.buildings = raw.buildings.map(mkBuilding);
    raw.parts.forEach((r, i) => {
      if (r.b == null) return;
      const parent = this.buildings[r.b];
      if (!parent) return;
      (parent.parts ??= []).push(mkBuilding(r, -1 - i));
    });
    for (const b of this.buildings) {
      if (!b.parts) continue;
      // parts must roughly cover the footprint, otherwise draw the outline too
      let partArea = 0;
      for (const p of b.parts) partArea += ringArea(p.rings[0]);
      if (partArea < ringArea(b.rings[0]) * 0.6) {
        const base: Building = { ...b, parts: null, id: -1e9 - b.id, h: Math.min(b.h, Math.min(...b.parts.map((p) => p.h))) };
        b.parts.push(base);
      }
      b.parts.sort((p, q) => p.h - q.h);
    }

    // ---------- collision segments
    let segCount = 0;
    for (const b of this.buildings) if (!b.canopy) for (const r of b.rings) segCount += r.length / 2;
    this.segs = new Float32Array(segCount * 6);
    this.segBuilding = new Int32Array(segCount);
    let si = 0;
    for (const b of this.buildings) {
      if (b.canopy) continue;
      for (const r of b.rings) {
        const n = r.length / 2;
        for (let i = 0; i < n; i++) {
          const ax = r[i * 2], ay = r[i * 2 + 1];
          const j = (i + 1) % n;
          const bx = r[j * 2], by = r[j * 2 + 1];
          const L = Math.hypot(bx - ax, by - ay) || 1;
          const o = si * 6;
          this.segs[o] = ax; this.segs[o + 1] = ay; this.segs[o + 2] = bx; this.segs[o + 3] = by;
          // outward normal for screen-clockwise outer rings / counter-clockwise holes
          this.segs[o + 4] = (by - ay) / L; this.segs[o + 5] = -(bx - ax) / L;
          this.segBuilding[si] = b.id;
          si++;
        }
      }
    }
    const W = this.width, H = this.height;
    const segs = this.segs;
    this.segGrid = new StaticGrid(16, W, H, segCount, (i, out) => {
      const o = i * 6;
      out[0] = Math.min(segs[o], segs[o + 2]); out[1] = Math.min(segs[o + 1], segs[o + 3]);
      out[2] = Math.max(segs[o], segs[o + 2]); out[3] = Math.max(segs[o + 1], segs[o + 3]);
    });
    this.segStamp = new Stamper(segCount);

    const boxGrid = <T extends { x0: number; y0: number; x1: number; y1: number }>(cell: number, list: T[]) =>
      new StaticGrid(cell, W, H, list.length, (i, out) => {
        const t = list[i];
        out[0] = t.x0; out[1] = t.y0; out[2] = t.x1; out[3] = t.y1;
      });
    this.buildingGrid = boxGrid(48, this.buildings);
    this.bStamp = new Stamper(this.buildings.length);
    this.edgeGrid = boxGrid(32, this.edges);
    this.eStamp = new Stamper(this.edges.length);

    // ---------- areas, rails, water, trees
    this.areas = raw.areas.map((a, idx) => {
      const rings = a.p.map(dm);
      const r: Area = { idx, k: a.k, rings, s: a.s ?? 0, x0: 0, y0: 0, x1: 0, y1: 0 };
      bboxOf(rings[0], r);
      return r;
    });
    this.areaGrid = boxGrid(64, this.areas);
    this.aStamp = new Stamper(this.areas.length);
    this.rails = raw.rails.map((r) => {
      const pts = dm(r.p);
      const o: Rail = { pts, kind: r.k, bridge: r.b === 1, embedded: r.e === 1, x0: 0, y0: 0, x1: 0, y1: 0 };
      bboxOf(pts, o);
      return o;
    });
    this.railGrid = boxGrid(64, this.rails);
    this.water = raw.water.map((rs) => {
      const rings = rs.map(dm);
      const w: WaterPoly = { rings, x0: 0, y0: 0, x1: 0, y1: 0 };
      bboxOf(rings[0], w);
      return w;
    });
    this.waterGrid = boxGrid(64, this.water);
    this.wStamp = new Stamper(this.water.length);
    this.waterLines = raw.waterLines.map((l) => {
      const pts = dm(l.p);
      const o: WaterLine = { pts, w: l.w / 10, x0: 0, y0: 0, x1: 0, y1: 0 };
      bboxOf(pts, o);
      return o;
    });
    this.waterLineGrid = boxGrid(64, this.waterLines);
    this.trees = dm(raw.trees);
    const trees = this.trees;
    this.treeGrid = new StaticGrid(32, W, H, trees.length / 3, (i, out) => {
      const r = trees[i * 3 + 2];
      out[0] = trees[i * 3] - r; out[1] = trees[i * 3 + 1] - r; out[2] = trees[i * 3] + r; out[3] = trees[i * 3 + 1] + r;
    });
    this.pois = raw.pois.map((p) => ({ x: p.x / 10, y: p.y / 10, k: p.k, n: p.n }));
    this.places = raw.places.map((p) => ({ x: p.x / 10, y: p.y / 10, n: p.n, l: p.l }));
  }

  // ------------------------------------------------------------------ projection
  fromLatLon(lat: number, lon: number): [number, number] {
    return [(lon - this.proj.west) * this.proj.mLon, (this.proj.north - lat) * this.proj.mLat];
  }

  inBounds(x: number, y: number, margin = 0): boolean {
    return x > margin && y > margin && x < this.width - margin && y < this.height - margin;
  }

  // ------------------------------------------------------------------ queries
  /** Visit buildings whose bbox overlaps the rect. */
  forBuildings(x0: number, y0: number, x1: number, y1: number, visit: (b: Building) => void) {
    const tag = this.bStamp.next();
    this.buildingGrid.query(x0, y0, x1, y1, this.bStamp.stamp, tag, (i) => {
      const b = this.buildings[i];
      if (b.x1 >= x0 && b.x0 <= x1 && b.y1 >= y0 && b.y0 <= y1) visit(b);
    });
  }

  forEdges(x0: number, y0: number, x1: number, y1: number, visit: (e: Edge) => void | boolean) {
    const tag = this.eStamp.next();
    this.edgeGrid.query(x0, y0, x1, y1, this.eStamp.stamp, tag, (i) => {
      const e = this.edges[i];
      if (e.x1 >= x0 && e.x0 <= x1 && e.y1 >= y0 && e.y0 <= y1) return visit(e);
    });
  }

  forAreas(x0: number, y0: number, x1: number, y1: number, visit: (a: Area) => void) {
    const tag = this.aStamp.next();
    this.areaGrid.query(x0, y0, x1, y1, this.aStamp.stamp, tag, (i) => {
      const a = this.areas[i];
      if (a.x1 >= x0 && a.x0 <= x1 && a.y1 >= y0 && a.y0 <= y1) visit(a);
    });
  }

  forWater(x0: number, y0: number, x1: number, y1: number, visit: (w: WaterPoly) => void | boolean) {
    const tag = this.wStamp.next();
    this.waterGrid.query(x0, y0, x1, y1, this.wStamp.stamp, tag, (i) => {
      const w = this.water[i];
      if (w.x1 >= x0 && w.x0 <= x1 && w.y1 >= y0 && w.y0 <= y1) return visit(w);
    });
  }

  /** Building collision: push a circle out of walls. Returns push vector magnitude and normal via out. */
  collideCircle(x: number, y: number, r: number, out: { x: number; y: number; nx: number; ny: number; depth: number }): boolean {
    let px = x, py = y, hit = false, best = 0;
    out.nx = 0; out.ny = 0;
    const s = this.segs;
    for (let iter = 0; iter < 2; iter++) {
      const tag = this.segStamp.next();
      let moved = false;
      this.segGrid.query(px - r, py - r, px + r, py + r, this.segStamp.stamp, tag, (i) => {
        const o = i * 6;
        const ax = s[o], ay = s[o + 1], bx = s[o + 2], by = s[o + 3];
        const t = segT(px, py, ax, ay, bx, by);
        const cx = ax + (bx - ax) * t, cy = ay + (by - ay) * t;
        const dx = px - cx, dy = py - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) return;
        let nx: number, ny: number;
        const d = Math.sqrt(d2);
        const nsx = s[o + 4], nsy = s[o + 5];
        if (d > 1e-4 && dx * nsx + dy * nsy > 0) { nx = dx / d; ny = dy / d; }
        else { nx = nsx; ny = nsy; } // centre is behind the wall: push along the wall normal
        const depth = d > 1e-4 && dx * nsx + dy * nsy > 0 ? r - d : r + d;
        px += nx * depth;
        py += ny * depth;
        hit = moved = true;
        if (depth > best) { best = depth; out.nx = nx; out.ny = ny; }
      });
      if (!moved) break;
    }
    out.x = px; out.y = py; out.depth = best;
    return hit;
  }

  /** True if point lies inside a solid building footprint. */
  insideBuilding(x: number, y: number): boolean {
    let inside = false;
    this.forBuildings(x, y, x, y, (b) => {
      if (!inside && !b.canopy && pointInPoly(x, y, b.rings)) inside = true;
    });
    return inside;
  }

  /** First building wall hit by a ray; returns distance or -1. */
  raycastWalls(ox: number, oy: number, dx: number, dy: number, L: number): number {
    const ex = ox + dx * L, ey = oy + dy * L;
    let best = -1;
    const s = this.segs;
    const tag = this.segStamp.next();
    this.segGrid.query(Math.min(ox, ex), Math.min(oy, ey), Math.max(ox, ex), Math.max(oy, ey), this.segStamp.stamp, tag, (i) => {
      const o = i * 6;
      const t = raySeg(ox, oy, dx, dy, best >= 0 ? best : L, s[o], s[o + 1], s[o + 2], s[o + 3]);
      if (t >= 0 && (best < 0 || t < best)) best = t;
    });
    return best;
  }

  /** Is (x,y) on the open water (and not on a bridge deck)? */
  isWater(x: number, y: number): boolean {
    let wet = false;
    this.forWater(x, y, x, y, (w) => {
      if (pointInPoly(x, y, w.rings)) { wet = true; return true; }
    });
    if (!wet) return false;
    return !this.onBridge(x, y);
  }

  onBridge(x: number, y: number): boolean {
    let on = false;
    this.forEdges(x - 15, y - 15, x + 15, y + 15, (e) => {
      if (!(e.flags & EF.BRIDGE)) return;
      const h = this.edgeDist2(e, x, y);
      const r = e.width / 2 + 3.5;
      if (h < r * r) { on = true; return true; }
    });
    if (on) return true;
    this.forAreas(x, y, x, y, (a) => {
      if (!on && (a.k === 30 || a.k === 31) && pointInPoly(x, y, a.rings)) on = true;
    });
    return on;
  }

  /** Off-road grass/soil (more drag, less grip). */
  isGrass(x: number, y: number): boolean {
    let g = false;
    this.forAreas(x, y, x, y, (a) => {
      if (GREEN_KINDS.has(a.k) && pointInPoly(x, y, a.rings)) g = true;
      else if (g && (a.k === 23 || a.k === 24 || a.k === 25)) g = false;
    });
    if (!g) return false;
    // a road through a park is still a road
    const e = this.nearestEdge(x, y, 12, EF.CAR | EF.WALK);
    if (e && e.d2 < (e.edge.width / 2 + 0.5) ** 2) return false;
    return true;
  }

  edgeDist2(e: Edge, x: number, y: number): number {
    let best = Infinity;
    const p = e.pts;
    for (let i = 0; i < p.length - 2; i += 2) {
      const t = segT(x, y, p[i], p[i + 1], p[i + 2], p[i + 3]);
      const d = dist2(x, y, p[i] + (p[i + 2] - p[i]) * t, p[i + 1] + (p[i + 3] - p[i + 1]) * t);
      if (d < best) best = d;
    }
    return best;
  }

  /** Nearest edge (centre line) matching any of the flag bits. */
  nearestEdge(x: number, y: number, maxDist: number, flags: number, filter?: (e: Edge) => boolean): EdgeHit | null {
    let best: EdgeHit | null = null;
    let bestD = maxDist * maxDist;
    this.forEdges(x - maxDist, y - maxDist, x + maxDist, y + maxDist, (e) => {
      if (!(e.flags & flags) || (e.flags & EF.TUNNEL)) return;
      if (filter && !filter(e)) return;
      const p = e.pts;
      for (let i = 0; i < p.length - 2; i += 2) {
        const ax = p[i], ay = p[i + 1], bx = p[i + 2], by = p[i + 3];
        const t = segT(x, y, ax, ay, bx, by);
        const cx = ax + (bx - ax) * t, cy = ay + (by - ay) * t;
        const d = dist2(x, y, cx, cy);
        if (d < bestD) {
          bestD = d;
          const L = Math.hypot(bx - ax, by - ay) || 1;
          best = { edge: e, s: e.cum[i / 2] + t * L, d2: d, x: cx, y: cy, tx: (bx - ax) / L, ty: (by - ay) / L };
        }
      }
    });
    return best;
  }

  /**
   * Point on an edge at arc length s (measured in travel direction), shifted `offset`
   * metres to the right of travel. dir = 1 travels a->b, -1 travels b->a.
   */
  edgePoint(e: Edge, dir: number, s: number, offset: number, out: { x: number; y: number; tx: number; ty: number }) {
    const sa = dir > 0 ? clamp(s, 0, e.len) : clamp(e.len - s, 0, e.len);
    const cum = e.cum, p = e.pts;
    let lo = 0, hi = cum.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] <= sa) lo = mid; else hi = mid;
    }
    const segL = cum[hi] - cum[lo] || 1;
    const t = (sa - cum[lo]) / segL;
    const ax = p[lo * 2], ay = p[lo * 2 + 1], bx = p[hi * 2], by = p[hi * 2 + 1];
    let tx = (bx - ax) / segL, ty = (by - ay) / segL;
    if (dir < 0) { tx = -tx; ty = -ty; }
    out.x = ax + (bx - ax) * t - ty * offset;
    out.y = ay + (by - ay) * t + tx * offset;
    out.tx = tx;
    out.ty = ty;
    return out;
  }

  /** Lane centre offset (to the right of travel) for a lane index. */
  laneOffset(e: Edge, dir: number, lane: number): number {
    // Lanes are counted from the right-hand kerb (lane 0 = slow lane). Germany drives on the right,
    // so for either direction the right-most lane sits at the right edge of the carriageway.
    const fwd = Math.max(1, dir > 0 ? e.lanesF : e.lanesB);
    const total = Math.max(1, e.lanesF + e.lanesB);
    const lw = Math.min(3.4, e.width / total);
    return (total * lw) / 2 - (Math.min(lane, fwd - 1) + 0.5) * lw;
  }

  lanesFor(e: Edge, dir: number): number {
    return Math.max(1, dir > 0 ? e.lanesF : e.lanesB);
  }

  /** Name of the closest street within radius. */
  streetAt(x: number, y: number): string | null {
    const h = this.nearestEdge(x, y, 30, EF.CAR | EF.WALK, (e) => e.name >= 0 && e.type <= 9);
    return h ? this.names[h.edge.name] : null;
  }

  /** District (Stadtteil) and sub-quarter for a point. */
  districtAt(x: number, y: number): { district: string; quarter: string | null } {
    let best = '', bd = Infinity, quarter: string | null = null, qd = 450 * 450;
    for (const p of this.places) {
      const d = dist2(x, y, p.x, p.y);
      if (p.l === 0 && d < bd) { bd = d; best = p.n; }
      if (p.l > 0 && d < qd) { qd = d; quarter = p.n; }
    }
    return { district: best, quarter };
  }

  findPoi(name: string | RegExp, kind?: number): Poi | undefined {
    return this.pois.find((p) => (kind == null || p.k === kind) && p.n != null && (typeof name === 'string' ? p.n === name : name.test(p.n)));
  }

  nearestPoi(x: number, y: number, kind: number): Poi | undefined {
    let best: Poi | undefined, bd = Infinity;
    for (const p of this.pois) {
      if (p.k !== kind) continue;
      const d = dist2(x, y, p.x, p.y);
      if (d < bd) { bd = d; best = p; }
    }
    return best;
  }

  forTrees(x0: number, y0: number, x1: number, y1: number, stamp: Uint32Array, tag: number, visit: (i: number) => void) {
    this.treeGrid.query(x0, y0, x1, y1, stamp, tag, visit);
  }

  /** A free spot on a drivable edge near (x,y), for spawning. */
  roadSpotNear(x: number, y: number, maxDist = 60): { x: number; y: number; heading: number; edge: Edge } | null {
    const h = this.nearestEdge(x, y, maxDist, EF.AI);
    if (!h) return null;
    return { x: h.x, y: h.y, heading: Math.atan2(h.ty, h.tx), edge: h.edge };
  }
}

export function ringArea(r: ArrayLike<number>): number {
  let s = 0;
  const n = r.length;
  for (let i = 0, j = n - 2; i < n; j = i, i += 2) s += r[j] * r[i + 1] - r[i] * r[j + 1];
  return Math.abs(s / 2);
}

export { pointInRing };

/** Load the map with byte progress. */
export async function loadWorld(url: string, onProgress: (loaded: number, total: number) => void): Promise<World> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Karte konnte nicht geladen werden (${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total);
  }
  const buf = new Uint8Array(loaded);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  const raw = JSON.parse(new TextDecoder().decode(buf)) as RawMap;
  return new World(raw);
}
