// Compiles the raw Overpass JSON in data/raw/ into the compact game map
// public/map/dresden.json.
//
// World coordinates are metres in a local equirectangular projection whose
// origin is the north-west corner of the bounding box; x grows east, y grows
// south (screen convention). Coordinates are stored as integer decimetres.
//
// Map data © OpenStreetMap contributors, available under the ODbL 1.0.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { BBOX } from './bbox.mjs';

// ---------------------------------------------------------------- projection
const lat0 = (BBOX.south + BBOX.north) / 2;
const phi = (lat0 * Math.PI) / 180;
const M_LAT = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
const M_LON = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
const WIDTH = (BBOX.east - BBOX.west) * M_LON;
const HEIGHT = (BBOX.north - BBOX.south) * M_LAT;
const proj = (g) => [(g.lon - BBOX.west) * M_LON, (BBOX.north - g.lat) * M_LAT];
const q = (v) => Math.round(v * 10); // metres -> decimetres

async function layer(name) {
  try {
    return JSON.parse(await readFile(`data/raw/${name}.json`, 'utf8')).elements;
  } catch {
    console.warn(`! missing layer ${name}`);
    return [];
  }
}

// ---------------------------------------------------------------- geometry
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

function signedArea(r) {
  let s = 0;
  for (let i = 0, n = r.length; i < n; i++) {
    const a = r[i], b = r[(i + 1) % n];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

function segDist2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  let t = l ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l : 0;
  t = Math.max(0, Math.min(1, t));
  return dist2(p, [a[0] + t * dx, a[1] + t * dy]);
}

function simplify(pts, tol) {
  if (pts.length <= 2) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const t2 = tol * tol;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const d = segDist2(pts[k], pts[i], pts[j]);
      if (d > best) { best = d; bi = k; }
    }
    if (best > t2) { keep[bi] = 1; stack.push([i, bi], [bi, j]); }
  }
  return pts.filter((_, i) => keep[i]);
}

function simplifyRing(r, tol) {
  if (r.length < 4) return r;
  // split the ring at the vertex farthest from the first one so DP works on two open chains
  let far = 0, fd = -1;
  for (let i = 1; i < r.length; i++) { const d = dist2(r[0], r[i]); if (d > fd) { fd = d; far = i; } }
  const a = simplify(r.slice(0, far + 1), tol);
  const b = simplify(r.slice(far).concat([r[0]]), tol);
  const out = a.concat(b.slice(1, -1));
  return out.length >= 3 ? out : r;
}

function dedupe(pts, eps = 0.05) {
  const out = [];
  for (const p of pts) if (!out.length || dist2(out[out.length - 1], p) > eps * eps) out.push(p);
  return out;
}

const flat = (pts) => pts.flatMap((p) => [q(p[0]), q(p[1])]);
const centroid = (r) => {
  let x = 0, y = 0;
  for (const p of r) { x += p[0]; y += p[1]; }
  return [x / r.length, y / r.length];
};

function pointInRing(p, r) {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Projected runs of a way's geometry, split where Overpass clipped nodes (null entries). */
function runs(way) {
  const out = [];
  let cur = [], ids = [];
  const g = way.geometry || [];
  for (let i = 0; i < g.length; i++) {
    if (g[i]) { cur.push(proj(g[i])); ids.push(way.nodes ? way.nodes[i] : -1); }
    else if (cur.length) { out.push({ pts: cur, ids }); cur = []; ids = []; }
  }
  if (cur.length) out.push({ pts: cur, ids });
  return out;
}

/** A closed ring from a way; clipped parts are bridged with straight lines just outside the bbox. */
function wayRing(way) {
  const pts = dedupe((way.geometry || []).filter(Boolean).map(proj));
  if (pts.length > 2 && dist2(pts[0], pts[pts.length - 1]) < 0.01) pts.pop();
  return pts.length >= 3 ? pts : null;
}

/** Assemble multipolygon rings from relation members (geometry only, joined by coordinates). */
function relationRings(rel) {
  const chains = { outer: [], inner: [] };
  for (const m of rel.members || []) {
    if (m.type !== 'way' || !m.geometry) continue;
    const pts = dedupe(m.geometry.filter(Boolean).map(proj));
    if (pts.length < 2) continue;
    (m.role === 'inner' ? chains.inner : chains.outer).push(pts);
  }
  const join = (list) => {
    const rings = [];
    const open = [];
    for (const c of list) {
      if (c.length > 3 && dist2(c[0], c[c.length - 1]) < 0.01) rings.push(c.slice(0, -1));
      else open.push(c);
    }
    while (open.length) {
      let cur = open.shift();
      for (;;) {
        if (cur.length > 3 && dist2(cur[0], cur[cur.length - 1]) < 0.01) { cur.pop(); break; }
        const end = cur[cur.length - 1];
        let bi = -1, rev = false, bd = 0.01;
        for (let i = 0; i < open.length; i++) {
          const o = open[i];
          if (dist2(o[0], end) < bd) { bi = i; rev = false; bd = dist2(o[0], end); }
          if (dist2(o[o.length - 1], end) < bd) { bi = i; rev = true; bd = dist2(o[o.length - 1], end); }
        }
        if (bi < 0) {
          // clipped: greedily attach the nearest remaining chain (cut lines lie outside the bbox)
          let nd = Infinity;
          for (let i = 0; i < open.length; i++) {
            const o = open[i];
            const d0 = dist2(o[0], end), d1 = dist2(o[o.length - 1], end);
            if (d0 < nd) { nd = d0; bi = i; rev = false; }
            if (d1 < nd) { nd = d1; bi = i; rev = true; }
          }
          if (bi < 0 || nd > dist2(cur[0], end)) break; // closing on itself is shorter
        }
        let o = open.splice(bi, 1)[0];
        if (rev) o = o.slice().reverse();
        cur = cur.concat(o.slice(1));
      }
      if (cur.length >= 3) rings.push(cur);
    }
    return rings;
  };
  return { outer: join(chains.outer), inner: join(chains.inner) };
}

/** Normalise to [outer, ...holes] polygons: outers positive (screen-clockwise) area, holes negative. */
function polygonsFrom(outer, inner, tol) {
  const polys = [];
  for (let r of outer) {
    r = simplifyRing(dedupe(r), tol);
    if (r.length < 3 || Math.abs(signedArea(r)) < 1) continue;
    if (signedArea(r) < 0) r.reverse();
    polys.push([r]);
  }
  for (let h of inner) {
    h = simplifyRing(dedupe(h), tol);
    if (h.length < 3 || Math.abs(signedArea(h)) < 1) continue;
    if (signedArea(h) > 0) h.reverse();
    const c = h[0];
    const owner = polys.find((p) => pointInRing(c, p[0]));
    if (owner) owner.push(h);
  }
  return polys;
}

function elementPolygons(e, tol) {
  if (e.type === 'way') {
    const r = wayRing(e);
    return r ? polygonsFrom([r], [], tol) : [];
  }
  if (e.type === 'relation') {
    const { outer, inner } = relationRings(e);
    return polygonsFrom(outer, inner, tol);
  }
  return [];
}

// ---------------------------------------------------------------- tag parsing
function parseLen(v) {
  if (v == null) return NaN;
  const s = String(v).replace(',', '.');
  const m = s.match(/-?\d+(\.\d+)?/);
  if (!m) return NaN;
  let n = parseFloat(m[0]);
  if (/ft|'/.test(s)) n *= 0.3048;
  return n;
}

const NAMED_COLOURS = {
  white: '#ecebe6', black: '#2b2b2b', grey: '#8f8f8f', gray: '#8f8f8f', lightgrey: '#c4c4c0', lightgray: '#c4c4c0',
  darkgrey: '#5a5a5a', darkgray: '#5a5a5a', silver: '#b8bcbf', red: '#a5452f', darkred: '#7d2f22', brown: '#76523d',
  maroon: '#6e3326', orange: '#cf8a4a', yellow: '#dccb7a', beige: '#d9c9a3', tan: '#c7ab82', cream: '#e8dfc6',
  ivory: '#ece6d2', green: '#5f8c5a', darkgreen: '#3f5f3b', lightgreen: '#9cc08f', olive: '#7a7a4a',
  blue: '#5a7a9c', lightblue: '#9db7cc', navy: '#2f3e5a', teal: '#3f8a86', turquoise: '#58a8a0', cyan: '#62b3c0',
  pink: '#d79aa0', salmon: '#d98b74', purple: '#7a5a8a', copper: '#5f9a85', gold: '#c9a64a', sandstone: '#b9a27c',
  terracotta: '#b2603f', bordeaux: '#6d2b2b', anthracite: '#3c3f44', khaki: '#b5a77a', peru: '#c08a4f', sienna: '#9a5a3a',
  wheat: '#e2cfa3', lavender: '#b7a8c9', crimson: '#9a2f35', 'dark grey': '#5a5a5a', 'light grey': '#c4c4c0',
};
function parseColour(v) {
  if (!v) return null;
  let s = String(v).trim().toLowerCase().split(';')[0];
  if (/^#?[0-9a-f]{6}$/.test(s)) return s.startsWith('#') ? s : '#' + s;
  if (/^#?[0-9a-f]{3}$/.test(s)) { s = s.replace('#', ''); return '#' + s.split('').map((c) => c + c).join(''); }
  return NAMED_COLOURS[s] || NAMED_COLOURS[s.replace(/[\s_-]/g, '')] || null;
}

const ROOF_SHAPES = { flat: 0, gabled: 1, hipped: 2, pyramidal: 3, dome: 4, skillion: 0, round: 5, onion: 4, mansard: 2,
  half_hipped: 2, 'half-hipped': 2, gambrel: 1, cone: 3, spherical: 4, saltbox: 1, sawtooth: 0, crosspitched: 2 };

const TYPE_HEIGHT = {
  apartments: 17, residential: 15, yes: 12, house: 8.5, detached: 8.5, semidetached_house: 8.5, terrace: 11, villa: 11,
  garages: 2.8, garage: 2.8, shed: 2.5, hut: 3, carport: 2.6, roof: 4.5, office: 18, commercial: 14, retail: 7,
  industrial: 9, warehouse: 9, service: 4, school: 13, kindergarten: 7, hospital: 16, hotel: 20, university: 15,
  college: 14, church: 22, cathedral: 32, chapel: 10, public: 14, civic: 14, government: 16, train_station: 16,
  allotment_house: 3, greenhouse: 3, container: 2.6, tech_cab: 2.2, transformer_tower: 6, bungalow: 3.5,
  construction: 8, ruins: 5, dormitory: 17, sports_centre: 10, power: 6, kiosk: 3, stadium: 15, palace: 22,
  castle: 22, museum: 16, theatre: 20, historic: 14, parking: 10, bunker: 6, toilets: 3, pavilion: 4,
};

// Wall and roof palettes; picked deterministically by element id when OSM has no colours.
const PAL = {
  oldTown: ['#d8c7a3', '#e2d2b0', '#cdb68f', '#e7dbc1', '#d2b28c', '#dcc39a', '#c9b79a', '#e3cfa7', '#d6c08f', '#e5c9a7', '#cfc3ad', '#bfc6b4', '#e2d6c6', '#d9b9a3'],
  plattenbau: ['#d6d6cf', '#cfd2cd', '#e2e1da', '#c4c8c4', '#d9d2c0', '#c9d0d4'],
  sandstone: ['#a8977a', '#93836a', '#b5a283', '#8a7a62'],
  office: ['#a9b3ba', '#bcc2c4', '#97a8b6', '#c7c7c0', '#b0b8b0'],
  industrial: ['#a39d92', '#b0a99d', '#8f8a82', '#bdb5a5'],
  small: ['#c9bba2', '#b9a891', '#d1c6b2', '#a89a86'],
  roofTile: ['#9c4a32', '#8a3f2c', '#a85a3c', '#7f3b2a', '#94523a', '#b0623f'],
  roofSlate: ['#4b4f57', '#565a62', '#5e5a58', '#47494f'],
  roofFlat: ['#8d8d88', '#7f817d', '#9a9890', '#74766f', '#868680', '#a09d95'],
  roofCopper: ['#5f9a85', '#6aa58e', '#578f7b'],
};
const pick = (arr, id) => arr[Math.abs((id * 2654435761) | 0) % arr.length];

function buildingStyle(t, id, levels, roofShape) {
  const b = t.building || t['building:part'] || 'yes';
  const historic = t.historic || t.heritage || /church|cathedral|chapel|palace|castle|museum|theatre/.test(b) ||
    /church|cathedral|museum|theatre|castle/.test(t.amenity || '') || t.tourism === 'museum';
  let wall, roof;
  if (historic && /church|cathedral|chapel|palace|castle/.test(b + (t.amenity || ''))) wall = pick(PAL.sandstone, id);
  else if (/office|commercial|retail|hotel|university|college|hospital|government/.test(b)) wall = pick(PAL.office, id);
  else if (/industrial|warehouse|service|garage|garages|tech_cab|power|container/.test(b)) wall = pick(PAL.industrial, id);
  else if (/shed|hut|allotment|carport|kiosk|greenhouse|bungalow/.test(b)) wall = pick(PAL.small, id);
  else if (levels >= 6 && roofShape === 0) wall = pick(PAL.plattenbau, id);
  else wall = pick(PAL.oldTown, id);
  if (roofShape === 0) roof = pick(PAL.roofFlat, id);
  else if (historic) roof = pick(id % 3 ? PAL.roofCopper : PAL.roofSlate, id);
  else roof = pick(id % 5 === 0 ? PAL.roofSlate : PAL.roofTile, id);
  return { wall, roof };
}

function buildingRecord(e, poly, isPart) {
  const t = e.tags || {};
  const type = t.building || t['building:part'] || 'yes';
  let shape = ROOF_SHAPES[t['roof:shape']] ?? -1;
  const levels = parseFloat(t['building:levels']);
  const roofLevels = parseFloat(t['roof:levels']) || 0;
  let total = parseLen(t.height);
  const minH = parseLen(t.min_height) || (parseFloat(t['building:min_level']) || 0) * 3.1 || 0;
  if (shape < 0) shape = TYPE_HEIGHT[type] && /house|detached|semidetached|terrace|villa|church|chapel|allotment|bungalow/.test(type) ? 1 : 0;
  if (!(total > 0)) {
    if (levels > 0) total = levels * 3.1 + (roofLevels ? roofLevels * 2.6 : shape ? 3.5 : 0.6);
    else total = TYPE_HEIGHT[type] ?? 12;
  }
  total = Math.min(total, 140);
  const outer = poly[0];
  // shortest side of the oriented bounding box, for default roof pitch
  let minSide = Infinity;
  for (let i = 0; i < outer.length; i++) {
    const a = outer[i], b = outer[(i + 1) % outer.length];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l > 2) minSide = Math.min(minSide, l);
  }
  if (!isFinite(minSide)) minSide = 6;
  let roofH = 0;
  if (shape) {
    roofH = parseLen(t['roof:height']);
    if (!(roofH > 0)) roofH = roofLevels ? roofLevels * 2.6 : shape === 4 || shape === 5 ? Math.min(minSide * 0.5, 30) : Math.min(minSide * 0.45, 7);
    roofH = Math.min(roofH, (total - minH) * (shape === 3 || shape === 4 ? 0.9 : 0.6));
  }
  const style = buildingStyle(t, e.id, levels || total / 3.1, shape);
  const wall = parseColour(t['building:colour'] || t.colour) || style.wall;
  const roof = parseColour(t['roof:colour']) || style.roof;
  const rec = {
    p: poly.map(flat), // rings
    h: Math.round(total * 10),
    rh: Math.round(roofH * 10),
    s: shape,
    w: wall,
    r: roof,
  };
  if (minH > 0.2) rec.mh = Math.round(minH * 10);
  // facade class: 0 residential, 1 office/commercial glass, 2 industrial/small (no windows), 3 historic
  const historic = /church|cathedral|chapel|palace|castle|museum|theatre|synagogue|mosque/.test(type + ' ' + (t.amenity || '')) || !!t.historic;
  const k = historic ? 3 : /office|commercial|retail|hotel|university|college|hospital|government|train_station|public|civic|school/.test(type) ? 1
    : /industrial|warehouse|service|garage|shed|hut|carport|container|tech_cab|power|greenhouse|allotment|kiosk|roof|transformer|toilets/.test(type) ? 2 : 0;
  if (k) rec.k = k;
  if (type === 'roof' || type === 'carport' || t.covered === 'yes') rec.c = 1; // canopy: no walls, no collision
  if (t.name && !isPart) rec.n = t.name;
  return rec;
}

// ---------------------------------------------------------------- buildings
console.log('buildings ...');
const SKIP_BUILDING = new Set(['no', 'bridge', 'demolished', 'razed', 'proposed', 'abandoned:yes']);
const buildings = [];
const bPolys = []; // for part assignment: { ring, bbox }
for (const e of await layer('buildings')) {
  const t = e.tags || {};
  if (SKIP_BUILDING.has(t.building) || parseFloat(t.layer) < 0 || t.location === 'underground') continue;
  for (const poly of elementPolygons(e, 0.25)) {
    const area = signedArea(poly[0]);
    if (area < 4) continue;
    const rec = buildingRecord(e, poly, false);
    bPolys.push(poly[0]);
    buildings.push(rec);
  }
}

// building parts: rendered instead of their parent outline when present
console.log('parts ...');
const GRID = 50;
const bGrid = new Map();
const key = (x, y) => `${Math.floor(x / GRID)},${Math.floor(y / GRID)}`;
bPolys.forEach((r, i) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of r) { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); }
  for (let gx = Math.floor(x0 / GRID); gx <= Math.floor(x1 / GRID); gx++)
    for (let gy = Math.floor(y0 / GRID); gy <= Math.floor(y1 / GRID); gy++) {
      const k = `${gx},${gy}`;
      if (!bGrid.has(k)) bGrid.set(k, []);
      bGrid.get(k).push(i);
    }
});
const parts = [];
for (const e of await layer('parts')) {
  const t = e.tags || {};
  if (t['building:part'] === 'no' || parseFloat(t.layer) < 0) continue;
  for (const poly of elementPolygons(e, 0.2)) {
    if (signedArea(poly[0]) < 1) continue;
    const c = centroid(poly[0]);
    const owner = (bGrid.get(key(c[0], c[1])) || []).find((i) => pointInRing(c, bPolys[i]));
    if (owner == null) continue;
    const rec = buildingRecord(e, poly, true);
    rec.b = owner;
    buildings[owner].hp = 1;
    parts.push(rec);
  }
}
// a parent drawn through parts keeps its collision outline; drop parts of parents with only one tiny part
console.log(`  ${buildings.length} buildings, ${parts.length} parts`);

// ---------------------------------------------------------------- highways
console.log('highways ...');
const RT = { motorway: 0, trunk: 1, primary: 2, secondary: 3, tertiary: 4, unclassified: 5, residential: 6, living_street: 7,
  service: 8, pedestrian: 9, track: 10, footway: 11, cycleway: 12, path: 13, steps: 14, busway: 15, bridleway: 13, road: 6 };
const DEFAULT_W = [11, 10, 10, 9, 8, 6.5, 6.5, 5.5, 4.2, 6, 3, 2.2, 2.2, 1.8, 2.4, 6.5];
const streetNames = [];
const nameIdx = new Map();
const nameId = (n) => {
  if (!n) return -1;
  if (!nameIdx.has(n)) { nameIdx.set(n, streetNames.length); streetNames.push(n); }
  return nameIdx.get(n);
};

const roadWays = [];
const areaFeatures = []; // pedestrian plazas from highway=*, area=yes
for (const e of await layer('highways')) {
  const t = e.tags || {};
  let hw = t.highway || '';
  const link = hw.endsWith('_link');
  hw = hw.replace('_link', '');
  if (!(hw in RT)) continue;
  if (t.indoor === 'yes' || t.level && parseFloat(t.level) < 0 && !t.bridge) continue;
  if (t.area === 'yes') {
    for (const poly of elementPolygons(e, 0.3)) areaFeatures.push({ k: hw === 'pedestrian' || hw === 'footway' ? 'plaza' : 'paved', poly, id: e.id });
    continue;
  }
  if (t.access === 'private' && RT[hw] === 8 && t.service === 'driveway') continue;
  roadWays.push({ e, t, type: RT[hw], link });
}

// junction detection over shared OSM nodes
const nodeUse = new Map();
for (const { e } of roadWays) {
  const seen = new Set();
  (e.nodes || []).forEach((id, i) => {
    if (!e.geometry[i]) return;
    nodeUse.set(id, (nodeUse.get(id) || 0) + (seen.has(id) ? 1 : 1));
    seen.add(id);
  });
}

const gNodes = []; // [x, y]
const gNodeIdx = new Map();
const nodeFor = (id, p) => {
  if (id < 0) { gNodes.push(p); return gNodes.length - 1; }
  if (!gNodeIdx.has(id)) { gNodeIdx.set(id, gNodes.length); gNodes.push(p); }
  return gNodeIdx.get(id);
};

const edges = [];
for (const { e, t, type, link } of roadWays) {
  let w = parseLen(t.width);
  const oneway = t.oneway === 'yes' || t.oneway === '1' || t.oneway === 'true' || t.oneway === '-1' || t.junction === 'roundabout' || t.junction === 'circular' || (type === 0 && t.oneway !== 'no');
  const lanes = parseInt(t.lanes, 10);
  if (!(w >= 1.5 && w <= 45)) {
    if (lanes > 0 && type <= 8) w = lanes * 3.1 + 0.6;
    else if (oneway && type <= 4) w = link ? 4.5 : 7;
    else if (oneway && type <= 8) w = 4.2;
    else w = DEFAULT_W[type] * (link ? 0.7 : 1);
  }
  let lf = 1, lb = oneway ? 0 : 1;
  if (lanes > 0) {
    if (oneway) lf = lanes;
    else { lf = parseInt(t['lanes:forward'], 10) || Math.max(1, Math.floor(lanes / 2)); lb = parseInt(t['lanes:backward'], 10) || Math.max(1, lanes - lf); }
  }
  const tunnel = t.tunnel && t.tunnel !== 'no' ? (t.tunnel === 'building_passage' ? 2 : 1) : 0;
  const bridge = t.bridge && t.bridge !== 'no' ? 1 : 0;
  const sidewalkTag = t.sidewalk || t['sidewalk:both'] || '';
  const sidewalk = type >= 2 && type <= 7 && !/^(no|none|separate)$/.test(sidewalkTag) && !(t['sidewalk:left'] === 'separate' && t['sidewalk:right'] === 'separate') ? 1 : 0;
  const nm = nameId(t.name);
  const service = t.service || '';
  // flags: 1 car, 2 ai-car, 4 walk, 8 sidewalk, 16 bridge, 32 tunnel, 64 passage, 128 tram on road (filled later)
  let f = 4;
  if (type <= 8 || type === 15) f |= 1;
  if ((type <= 7 || (type === 8 && !/parking_aisle|driveway|drive-through|emergency_access/.test(service) && t.access !== 'private' && t.access !== 'no')) && type !== 15 && t.motor_vehicle !== 'no' && t.access !== 'no') f |= 2;
  if (sidewalk) f |= 8;
  if (bridge) f |= 16;
  if (tunnel === 1) f |= 32;
  if (tunnel === 2) f |= 64;
  if (type === 0 || type === 1) f &= ~4;

  for (const run of runs(e)) {
    let { pts, ids } = run;
    if (t.oneway === '-1') { pts = pts.slice().reverse(); ids = ids.slice().reverse(); }
    if (pts.length < 2) continue;
    let start = 0;
    for (let i = 1; i < pts.length; i++) {
      const junction = (nodeUse.get(ids[i]) || 0) > 1;
      if (i === pts.length - 1 || junction) {
        const seg = dedupe(pts.slice(start, i + 1), 0.05);
        if (seg.length >= 2) {
          const a = nodeFor(ids[start], pts[start]);
          const b = nodeFor(ids[i], pts[i]);
          const s = simplify(seg, type >= 9 ? 0.5 : 0.3);
          let len = 0;
          for (let k = 1; k < s.length; k++) len += Math.hypot(s[k][0] - s[k - 1][0], s[k][1] - s[k - 1][1]);
          if (len > 0.3 || a !== b) {
            const edge = { a, b, p: flat(s), t: type, w: Math.round(w * 10), f, o: oneway ? 1 : 0 };
            if (lf !== 1) edge.lf = lf;
            if (lb !== 1) edge.lb = lb;
            if (nm >= 0) edge.n = nm;
            if (t.layer && parseInt(t.layer, 10)) edge.l = parseInt(t.layer, 10);
            if (t.maxspeed && parseInt(t.maxspeed, 10)) edge.v = parseInt(t.maxspeed, 10);
            edges.push(edge);
          }
        }
        start = i;
      }
    }
  }
}
console.log(`  ${gNodes.length} nodes, ${edges.length} edges, ${streetNames.length} street names`);

// ---------------------------------------------------------------- railways
console.log('railways ...');
const rails = [];
for (const e of await layer('railways')) {
  const t = e.tags || {};
  if (t.service === 'yard' && t.railway === 'rail' && Math.random() < 0) continue;
  const kind = { tram: 0, rail: 1, light_rail: 1, narrow_gauge: 2, funicular: 2 }[t.railway];
  if (kind == null) continue;
  const tunnel = t.tunnel && t.tunnel !== 'no' ? 1 : 0;
  if (tunnel) continue;
  const bridge = t.bridge && t.bridge !== 'no' ? 1 : 0;
  for (const run of runs(e)) {
    const s = simplify(dedupe(run.pts), 0.3);
    if (s.length < 2) continue;
    const r = { p: flat(s), k: kind };
    if (bridge) r.b = 1;
    if (t.embedded === 'yes' || t.embedded === 'partial') r.e = 1;
    rails.push(r);
  }
}
console.log(`  ${rails.length} rail lines`);

// ---------------------------------------------------------------- water
console.log('water ...');
const water = [];
const waterLines = [];
for (const e of await layer('water')) {
  const t = e.tags || {};
  if (t.waterway && /river|stream|canal/.test(t.waterway) && e.type === 'way') {
    if (t.tunnel || t.layer && parseInt(t.layer, 10) < 0) continue;
    if (t.waterway === 'river' && t.name === 'Elbe') continue; // the polygons cover it
    const w = parseLen(t.width) || (t.waterway === 'river' ? 6 : t.waterway === 'canal' ? 5 : 1.6);
    for (const run of runs(e)) {
      const s = simplify(dedupe(run.pts), 0.5);
      if (s.length >= 2) waterLines.push({ p: flat(s), w: Math.round(w * 10) });
    }
    continue;
  }
  if (t.amenity === 'fountain' && !t.name) {
    // small decorative fountains still render as water
  }
  for (const poly of elementPolygons(e, 0.5)) water.push(poly.map(flat));
}
console.log(`  ${water.length} water polygons, ${waterLines.length} streams`);

// ---------------------------------------------------------------- areas
console.log('areas ...');
// kind -> [code, draw order]
const AREA_KIND = {
  residential: 1, commercial: 2, retail: 2, industrial: 3, railway: 4, construction: 5, brownfield: 5, garages: 3,
  grass: 10, village_green: 10, recreation_ground: 11, meadow: 12, grassland: 12, park: 11, garden: 13, greenfield: 12,
  flowerbed: 14, forest: 15, wood: 15, scrub: 16, heath: 16, cemetery: 17, grave_yard: 17, allotments: 18,
  pitch: 19, track: 20, sports_centre: 21, stadium: 21, playground: 22, dog_park: 12, parking: 23, plaza: 24,
  paved: 25, sand: 26, beach: 26, farmland: 27, orchard: 28, vineyard: 29, bridge: 30, pier: 31, school: 32,
  university: 32, college: 32, hospital: 33, kindergarten: 32, marketplace: 24, square: 24, golf_course: 12,
  plant_nursery: 13, religious: 17, fountain: 34, water_park: 21, swimming_pool: 34, bare_rock: 26, basin: 34, reservoir: 34,
};
const areas = [];
const pushArea = (k, poly, extra) => {
  const code = AREA_KIND[k];
  if (code == null) return;
  if (code === 34) { water.push(poly.map(flat)); return; }
  const a = { k: code, p: poly.map(flat), A: Math.round(signedArea(poly[0])) };
  if (extra) Object.assign(a, extra);
  areas.push(a);
};
for (const e of await layer('areas')) {
  const t = e.tags || {};
  let k = null, extra = null;
  if (t['area:highway']) k = /footway|pedestrian|path|cycleway/.test(t['area:highway']) ? 'plaza' : 'paved';
  else if (t.man_made === 'bridge') k = 'bridge';
  else if (t.man_made === 'pier') k = 'pier';
  else if (t.highway) k = t.highway === 'pedestrian' || t.highway === 'footway' ? 'plaza' : 'paved';
  else if (t.place === 'square') k = 'square';
  else if (t.leisure) {
    k = t.leisure;
    if (k === 'pitch') extra = { s: /tartan|clay/.test(t.surface || '') ? 1 : /asphalt|concrete|paved/.test(t.surface || '') ? 2 : /sand/.test(t.surface || '') ? 3 : 0 };
  } else if (t.landuse) k = t.landuse;
  else if (t.natural) k = t.natural;
  else if (t.amenity) k = t.amenity;
  if (!k) continue;
  if (t.amenity === 'parking' && (t.parking === 'underground' || t.parking === 'multi-storey' || t.location === 'underground')) continue;
  if (t.layer && parseInt(t.layer, 10) < 0) continue;
  for (const poly of elementPolygons(e, 0.5)) pushArea(k, poly, extra);
}
for (const a of areaFeatures) pushArea(a.k, a.poly);
areas.sort((a, b) => b.A - a.A);
for (const a of areas) delete a.A;
console.log(`  ${areas.length} areas`);

// ---------------------------------------------------------------- trees
console.log('trees ...');
const trees = [];
const treeRand = (i) => ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;
for (const e of await layer('trees')) {
  const t = e.tags || {};
  if (e.type === 'node') {
    const [x, y] = proj(e);
    let r = parseLen(t.diameter_crown) / 2;
    if (!(r > 0.5 && r < 15)) r = 2.6 + treeRand(e.id) * 2.4;
    trees.push(q(x), q(y), Math.round(r * 10));
  } else if (e.type === 'way') {
    for (const run of runs(e)) {
      const pts = run.pts;
      let carry = 0;
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const L = Math.hypot(bx - ax, by - ay);
        for (let d = carry; d < L; d += 9) {
          const u = d / L;
          trees.push(q(ax + (bx - ax) * u), q(ay + (by - ay) * u), Math.round((2.8 + treeRand(trees.length) * 1.5) * 10));
        }
        carry = Math.max(0, carry - L) || ((carry + 9 - (L % 9)) % 9);
      }
    }
  }
}
console.log(`  ${trees.length / 3} trees`);

// ---------------------------------------------------------------- POIs & places
console.log('pois ...');
const POI_KIND = {
  police: 1, hospital: 2, fire_station: 3, fuel: 4, place_of_worship: 5, theatre: 6, museum: 7, attraction: 8,
  viewpoint: 9, monument: 10, memorial: 10, castle: 11, car_repair: 12, hotel: 13, townhall: 14, cinema: 15,
  nightclub: 16, bar: 17, pub: 17, biergarten: 17, cafe: 18, restaurant: 19, fast_food: 20, ice_cream: 18,
  supermarket: 21, mall: 22, department_store: 22, car: 23, car_wash: 24, gallery: 7, artwork: 25, palace: 11,
  zoo: 8, bank: 26, post_office: 27, pharmacy: 28, marketplace: 29, building: 30, ruins: 10, fountain: 31,
};
const pois = [];
const places = [];
for (const e of await layer('pois')) {
  const t = e.tags || {};
  const c = e.type === 'node' ? e : e.center;
  if (!c) continue;
  const [x, y] = proj(c);
  if (x < 0 || y < 0 || x > WIDTH || y > HEIGHT) continue;
  if (t.place && e.type === 'node') {
    if (/suburb|quarter|neighbourhood|borough/.test(t.place) && t.name) places.push({ x: q(x), y: q(y), n: t.name, l: t.place === 'suburb' ? 0 : t.place === 'quarter' ? 1 : 2 });
    continue;
  }
  let k = POI_KIND[t.amenity] ?? POI_KIND[t.shop] ?? POI_KIND[t.tourism] ?? POI_KIND[t.historic];
  if (k == null && t.building && t.name) k = 30;
  if (k == null) continue;
  if (!t.name && ![1, 2, 3, 4, 12, 24].includes(k)) continue;
  const poi = { x: q(x), y: q(y), k };
  if (t.name) poi.n = t.name;
  pois.push(poi);
}
console.log(`  ${pois.length} pois, ${places.length} places`);

console.log('districts ...');
const districts = [];
for (const e of await layer('districts')) {
  const t = e.tags || {};
  if (t.admin_level !== '10' || !t.name) continue;
  const polys = elementPolygons(e, 2);
  if (polys.length) districts.push({ n: t.name.replace(/^Dresden-/, ''), p: polys.map((poly) => poly.map(flat)) });
}
console.log(`  ${districts.length} districts`);

// ---------------------------------------------------------------- output
const out = {
  meta: {
    name: 'Dresden',
    bbox: BBOX,
    width: Math.round(WIDTH * 10),
    height: Math.round(HEIGHT * 10),
    mLat: M_LAT,
    mLon: M_LON,
    unit: 'dm',
    attribution: '© OpenStreetMap contributors (ODbL)',
    built: new Date().toISOString().slice(0, 10),
  },
  names: streetNames,
  nodes: gNodes.flatMap((p) => [q(p[0]), q(p[1])]),
  edges,
  buildings,
  parts,
  rails,
  water,
  waterLines,
  areas,
  trees,
  pois,
  places,
  districts,
};
await mkdir('public/map', { recursive: true });
const json = JSON.stringify(out);
await writeFile('public/map/dresden.json', json);
console.log(`wrote public/map/dresden.json (${(json.length / 1e6).toFixed(2)} MB), world ${WIDTH.toFixed(0)} x ${HEIGHT.toFixed(0)} m`);
