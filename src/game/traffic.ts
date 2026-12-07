// Road-following driver AI for ordinary traffic, police pursuit and mission cars.
import type { Edge } from '../map/world';
import { EF } from '../map/world';
import { canDrive, findRoute, nearestCarNode } from '../map/graph';
import type { Game } from './game';
import type { Vehicle, DriverState } from './entities';
import { clamp, wrapAngle, rand } from '../util';

const tmp = { x: 0, y: 0, tx: 0, ty: 0 };
const tmp2 = { x: 0, y: 0, tx: 0, ty: 0 };

export function newDriver(edge: Edge, dir: 1 | -1, s: number, mode: DriverState['mode'] = 'cruise'): DriverState {
  return {
    mode, route: [{ edge, dir }], s, lane: Math.random() < 0.7 ? 0 : 1, speedFactor: rand(0.82, 1.08),
    blocked: 0, honkT: 0, bypass: 0, repath: 0, stuck: 0, reverse: 0, aggressive: false,
  };
}

function startTangent(e: Edge, dir: number): [number, number] {
  const p = e.pts, n = p.length;
  let dx: number, dy: number;
  if (dir > 0) { dx = p[2] - p[0]; dy = p[3] - p[1]; } else { dx = p[n - 4] - p[n - 2]; dy = p[n - 3] - p[n - 1]; }
  const L = Math.hypot(dx, dy) || 1;
  return [dx / L, dy / L];
}
function endTangent(e: Edge, dir: number): [number, number] {
  const p = e.pts, n = p.length;
  let dx: number, dy: number;
  if (dir > 0) { dx = p[n - 2] - p[n - 4]; dy = p[n - 1] - p[n - 3]; } else { dx = p[0] - p[2]; dy = p[1] - p[3]; }
  const L = Math.hypot(dx, dy) || 1;
  return [dx / L, dy / L];
}

/** Append random continuations so the route always reaches a few edges ahead. */
export function extendRoute(game: Game, d: DriverState, flags: number = EF.AI) {
  const w = game.world;
  let guard = 0;
  while (d.route.length < 4 && guard++ < 8) {
    const last = d.route[d.route.length - 1];
    if (!last) return;
    const node = last.dir > 0 ? last.edge.b : last.edge.a;
    const [ex, ey] = endTangent(last.edge, last.dir);
    let total = 0;
    const cands: { e: Edge; dir: 1 | -1; wgt: number }[] = [];
    for (const eid of w.nodeEdges[node]) {
      const e = w.edges[eid];
      if (e === last.edge) continue;
      const dir: 1 | -1 = e.a === node ? 1 : -1;
      if (!canDrive(e, dir, flags) || e.flags & EF.TUNNEL && Math.random() < 0.5) continue;
      const [sx, sy] = startTangent(e, dir);
      const cos = ex * sx + ey * sy;
      if (cos < -0.85) continue; // no hairpin U-turns
      const wgt = Math.max(0.05, 1.2 + cos * 1.6 + (e.type <= last.edge.type ? 0.5 : 0) - (e.type === 8 ? 0.8 : 0));
      cands.push({ e, dir, wgt });
      total += wgt;
    }
    if (!cands.length) {
      // dead end: turn around if the road allows it
      if (!last.edge.oneway) d.route.push({ edge: last.edge, dir: (-last.dir) as 1 | -1 });
      else return;
      continue;
    }
    let r = Math.random() * total;
    let pick = cands[0];
    for (const c of cands) {
      r -= c.wgt;
      if (r <= 0) { pick = c; break; }
    }
    d.route.push({ edge: pick.e, dir: pick.dir });
  }
}

function laneOff(game: Game, d: DriverState, e: Edge, dir: number): number {
  if (d.mode === 'pursue') return 0;
  return game.world.laneOffset(e, dir, d.lane);
}

/** Point `dist` metres ahead along the route (with lane offsets). */
function pointAhead(game: Game, d: DriverState, dist: number, out: typeof tmp) {
  let i = 0, s = d.s + dist;
  while (i < d.route.length - 1 && s > d.route[i].edge.len) {
    s -= d.route[i].edge.len;
    i++;
  }
  const st = d.route[i];
  return game.world.edgePoint(st.edge, st.dir, s, laneOff(game, d, st.edge, st.dir), out);
}

export interface FollowOpts { speed: number; ignoreObstacles?: boolean; flags?: number }

/** Steer and throttle a vehicle along its route. Returns false if the route ran out. */
export function followRoute(game: Game, v: Vehicle, d: DriverState, dt: number, o: FollowOpts): boolean {
  const w = game.world;
  if (!d.route.length) return false;
  if (d.route.length < 3 && d.mode !== 'goto' && d.mode !== 'pursue') extendRoute(game, d, o.flags ?? EF.AI);
  // track progress by projecting onto the current edge
  let st = d.route[0];
  w.edgePoint(st.edge, st.dir, d.s, laneOff(game, d, st.edge, st.dir), tmp);
  const ds = (v.x - tmp.x) * tmp.tx + (v.y - tmp.y) * tmp.ty;
  d.s += clamp(ds, -1, 8);
  if (d.s < 0) d.s = 0;
  // watchdog: moving but not getting anywhere along the route (orbiting a junction,
  // pushed off the road) -> re-plan from where we are
  d.progT = (d.progT ?? 0) + dt;
  d.progS = (d.progS ?? 0) + clamp(ds, -1, 8);
  if (d.progT > 3) {
    const lost = d.progS < 3 && v.speed > 1.2;
    d.progT = 0;
    d.progS = 0;
    if (lost) {
      if (d.goal) planRoute(game, v, d, d.goal.x, d.goal.y, d.mode === 'pursue');
      else reattach(game, v, d);
      if (!d.route.length) return false;
      st = d.route[0];
    }
  }
  while (d.s > st.edge.len) {
    if (d.route.length < 2) {
      if (d.mode === 'goto' || d.mode === 'pursue') { d.route.length = 0; return false; }
      extendRoute(game, d, o.flags ?? EF.AI);
      if (d.route.length < 2) { d.route.length = 0; return false; }
    }
    d.s -= st.edge.len;
    d.route.shift();
    st = d.route[0];
    const lanes = w.lanesFor(st.edge, st.dir);
    if (d.lane >= lanes || Math.random() < 0.15) d.lane = Math.floor(Math.random() * lanes);
  }
  const sp = Math.max(0, v.fwdSpeed);
  const look = 3.2 + sp * 0.5;
  pointAhead(game, d, look, tmp);
  // curvature ahead -> slow down
  pointAhead(game, d, 9 + sp * 1.1, tmp2);
  const hx = Math.cos(v.h), hy = Math.sin(v.h);
  const fx = tmp2.x - v.x, fy = tmp2.y - v.y;
  const fl = Math.hypot(fx, fy) || 1;
  const turn = Math.acos(clamp((fx * hx + fy * hy) / fl, -1, 1));
  let target = o.speed;
  if (turn > 0.25) target = Math.min(target, Math.max(4.5, o.speed * (1 - (turn - 0.25) / 1.6)));

  // obstacles ahead
  if (!o.ignoreObstacles && d.bypass <= 0) {
    const ahead = 5 + sp * 0.9 + (sp * sp) / 12;
    let gapMin = Infinity, blocker: unknown = null;
    const halfW = v.model.W / 2;
    for (const u of game.vehicles) {
      if (u === v) continue;
      const rx = u.x - v.x, ry = u.y - v.y;
      const f = rx * hx + ry * hy;
      if (f <= 0 || f > ahead + u.model.L) continue;
      const l = -rx * hy + ry * hx;
      if (Math.abs(l) > halfW + u.model.W / 2 + 0.35) continue;
      const gap = f - v.model.L / 2 - u.model.L / 2;
      if (gap < gapMin) { gapMin = gap; blocker = u; }
    }
    for (const p of game.peds) {
      if (p.dead || p.vehicle) continue;
      const rx = p.x - v.x, ry = p.y - v.y;
      const f = rx * hx + ry * hy;
      if (f <= 0 || f > ahead) continue;
      const l = -rx * hy + ry * hx;
      if (Math.abs(l) > halfW + 0.6) continue;
      const gap = f - v.model.L / 2 - 0.5;
      if (gap < gapMin) { gapMin = gap; blocker = p; }
    }
    if (gapMin < Infinity) {
      target = Math.min(target, Math.max(0, (gapMin - 2.2) * 0.85));
      if (target < 0.5 && sp < 0.8) {
        d.blocked += dt;
        const byPlayer = blocker === game.player || blocker === game.player.vehicle;
        if (byPlayer && d.blocked > 1.6 && d.honkT <= 0) {
          v.horn = 0.4;
          d.honkT = rand(1.5, 3.5);
          game.sfxAt('horn', v.x, v.y, 0.6);
        }
        if (d.blocked > (byPlayer ? 6 : 4.5)) {
          d.bypass = 2.2;
          d.blocked = 0;
        }
      } else d.blocked = Math.max(0, d.blocked - dt);
    } else d.blocked = Math.max(0, d.blocked - dt);
  }
  if (d.honkT > 0) d.honkT -= dt;
  let tx = tmp.x, ty = tmp.y;
  if (d.bypass > 0) {
    d.bypass -= dt;
    // swing out to the left to pass the obstruction
    tx += -tmp.ty * -3.2;
    ty += tmp.tx * -3.2;
    target = Math.min(target, 5);
  }
  // hairpins (e.g. U-turn links between one-way carriageways) need a reverse manoeuvre
  steerTowards(v, tx, ty, target, dt, true);
  return true;
}

/** Simple controller: steer at a point and hold a target speed. */
export function steerTowards(v: Vehicle, tx: number, ty: number, target: number, _dt: number, allowReverse = false) {
  const ang = wrapAngle(Math.atan2(ty - v.y, tx - v.x) - v.h);
  const sp = v.fwdSpeed;
  if (allowReverse && Math.abs(ang) > 2.2 && Math.hypot(tx - v.x, ty - v.y) < 14) {
    // target behind and close: back up
    v.steer = -clamp(Math.sign(ang) * (Math.PI - Math.abs(ang)) * 2, -1, 1);
    v.throttle = 0;
    v.brake = 0.7;
    v.handbrake = false;
    return;
  }
  v.steer = clamp(ang * 2.4, -1, 1);
  const diff = target - sp;
  if (diff > 0) {
    v.throttle = clamp(0.25 + diff * 0.35, 0, 1);
    v.brake = 0;
  } else {
    v.throttle = 0;
    v.brake = sp > 0.3 ? clamp(-diff * 0.35, 0, 1) : 0;
  }
  v.handbrake = false;
}

/** Ordinary traffic. */
export function updateTraffic(game: Game, v: Vehicle, dt: number) {
  const d = v.ai!;
  if (d.mode === 'stopped') {
    v.throttle = 0;
    v.brake = 1;
    return;
  }
  if (d.mode === 'flee') {
    // panicked driver: same route, much faster, ignores others
    const ok = followRoute(game, v, d, dt, { speed: Math.min(v.model.maxSpeed * 0.8, 25), ignoreObstacles: true });
    if (!ok) d.mode = 'stopped';
    return;
  }
  const st = d.route[0];
  const speed = (st ? st.edge.speed : 13) * d.speedFactor;
  if (!followRoute(game, v, d, dt, { speed })) {
    if (d.mode !== 'cruise' || !reattach(game, v, d)) d.mode = 'stopped';
  }
}

/** Put a lost driver back onto the nearest road in the direction it is facing. */
export function reattach(game: Game, v: Vehicle, d: DriverState): boolean {
  const hit = game.world.nearestEdge(v.x, v.y, 30, EF.AI);
  if (!hit) return false;
  const e = hit.edge;
  let dir: 1 | -1 = hit.tx * Math.cos(v.h) + hit.ty * Math.sin(v.h) >= 0 ? 1 : -1;
  if (e.oneway) dir = 1;
  d.route = [{ edge: e, dir }];
  d.s = dir > 0 ? hit.s : e.len - hit.s;
  extendRoute(game, d);
  return d.route.length > 1;
}

/** Re-plan a route to a goal on the road graph (police and scripted cars). */
export function planRoute(game: Game, v: Vehicle, d: DriverState, gx: number, gy: number, ignoreOneway: boolean): boolean {
  const w = game.world;
  const flags = EF.CAR;
  const hit = w.nearestEdge(v.x, v.y, 60, flags);
  if (!hit) return false;
  const e = hit.edge;
  // drive the current edge in the direction we are facing
  const hx = Math.cos(v.h), hy = Math.sin(v.h);
  let dir: 1 | -1 = hit.tx * hx + hit.ty * hy >= 0 ? 1 : -1;
  if (!ignoreOneway && e.oneway) dir = 1;
  const goal = nearestCarNode(w, gx, gy, flags, 200);
  if (goal < 0) return false;
  const len = (r: { edge: Edge }[]) => r.reduce((a, st) => a + st.edge.len, 0);
  let best: { edge: Edge; dir: 1 | -1 }[] | null = null, bestDir = dir, bestLen = Infinity;
  // pursuers may also turn around (a U-turn costs the equivalent of ~25 m)
  const dirs: (1 | -1)[] = ignoreOneway ? [dir, (-dir) as 1 | -1] : [dir];
  for (const dd of dirs) {
    const r = findRoute(w, dd > 0 ? e.b : e.a, goal, flags, 25000, ignoreOneway);
    if (!r) continue;
    const rest = dd > 0 ? e.len - hit.s : hit.s;
    const total = rest + len(r) + (dd !== dir ? 25 : 0);
    if (total < bestLen) { bestLen = total; best = r; bestDir = dd; }
  }
  if (!best) return false;
  d.route = [{ edge: e, dir: bestDir }, ...best];
  d.s = bestDir > 0 ? hit.s : e.len - hit.s;
  d.goal = { x: gx, y: gy };
  return true;
}
