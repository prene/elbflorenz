// Pedestrian behaviour: sidewalk walking, panic, fighting back, police on foot.
import type { Game } from './game';
import type { Ped, PedAI } from './entities';
import type { Edge } from '../map/world';
import { EF } from '../map/world';
import { fire } from './weapons';
import { findRoute, nearestCarNode } from '../map/graph';
import { clamp, rand, wrapAngle, approachAngle, chance } from '../util';

const tmp = { x: 0, y: 0, tx: 0, ty: 0 };

export function newPedAI(p: Ped): PedAI {
  return { state: 'walk', edge: null, dir: 1, s: 0, side: 1, timer: 0, fromX: 0, fromY: 0, target: null, car: null,
    speed: rand(1.15, 1.6), shootT: rand(0.5, 1.5), homeX: p.x, homeY: p.y };
}

function sideOffset(e: Edge, side: number): number {
  if (e.flags & EF.SIDEWALK) return side * (e.width / 2 + 1.1 + Math.abs(side) * 0.3);
  if (e.type <= 8) return side * (e.width / 2 + 0.4); // road without sidewalk: hug the edge
  return side * Math.min(0.6, e.width / 4);
}

/** Attach a ped to the nearest walkable way. */
export function attachToWalkway(game: Game, p: Ped): boolean {
  const hit = game.world.nearestEdge(p.x, p.y, 40, EF.WALK);
  if (!hit || !p.ai) return false;
  const ai = p.ai;
  ai.edge = hit.edge;
  ai.dir = chance(0.5) ? 1 : -1;
  ai.s = ai.dir > 0 ? hit.s : hit.edge.len - hit.s;
  const cross = (p.x - hit.x) * -hit.ty + (p.y - hit.y) * hit.tx;
  ai.side = (cross >= 0 ? 1 : -1) * (ai.dir > 0 ? 1 : -1);
  ai.state = 'walk';
  return true;
}

function nextEdge(game: Game, ai: PedAI) {
  const w = game.world;
  const e = ai.edge!;
  const node = ai.dir > 0 ? e.b : e.a;
  const opts = w.nodeEdges[node].filter((id) => {
    const o = w.edges[id];
    return o !== e && o.flags & EF.WALK && !(o.flags & EF.TUNNEL);
  });
  if (!opts.length) {
    ai.dir = (-ai.dir) as 1 | -1;
    ai.s = 0;
    ai.side = -ai.side;
    return;
  }
  const n = w.edges[opts[Math.floor(Math.random() * opts.length)]];
  ai.edge = n;
  ai.dir = n.a === node ? 1 : -1;
  ai.s = 0;
  if (!(n.flags & EF.SIDEWALK) && chance(0.5)) ai.side = -ai.side;
}

function moveTo(p: Ped, tx: number, ty: number, speed: number, dt: number) {
  const dx = tx - p.x, dy = ty - p.y;
  const d = Math.hypot(dx, dy);
  if (d < 0.05) { p.vx = p.vy = 0; return; }
  const want = Math.atan2(dy, dx);
  p.h = approachAngle(p.h, want, dt * 9);
  const s = Math.min(speed, d / dt);
  const k = 1 - Math.exp(-dt * 10);
  p.vx += (Math.cos(want) * s - p.vx) * k;
  p.vy += (Math.sin(want) * s - p.vy) * k;
}

/** React to a threat at (x,y): run away. */
export function panic(p: Ped, x: number, y: number, secs = rand(4, 8)) {
  if (!p.ai || p.dead) return;
  const ai = p.ai;
  if (p.kind === 'cop' || p.kind === 'swat' || p.kind === 'guard' || (p.kind === 'gang' && p.hostile)) return;
  if (ai.state === 'attack' || ai.state === 'follow') return;
  ai.state = 'flee';
  ai.fromX = x;
  ai.fromY = y;
  ai.timer = secs;
  ai.speed = rand(4.2, 5.4);
}

function dodgeCars(game: Game, p: Ped, dt: number) {
  for (const v of game.vehicles) {
    const sp = v.speed;
    if (sp < 7) continue;
    const rx = p.x - v.x, ry = p.y - v.y;
    const d = Math.hypot(rx, ry);
    if (d > 9) continue;
    const vx = v.vx / sp, vy = v.vy / sp;
    const along = rx * vx + ry * vy;
    if (along < 0) continue;
    const lat = -rx * vy + ry * vx;
    if (Math.abs(lat) < v.model.W / 2 + 1 && chance(dt * 6)) {
      const s = lat >= 0 ? 1 : -1;
      p.vx = -vy * s * 5.5;
      p.vy = vx * s * 5.5;
      p.knock = 0.35;
      if (p.ai && p.ai.state === 'walk') panic(p, v.x, v.y, rand(1.5, 3));
      return;
    }
  }
}

export function updatePed(game: Game, p: Ped, dt: number) {
  const ai = p.ai;
  if (!ai || p.dead || p.vehicle) return;
  if (p.fireT > 0) p.fireT -= dt;
  if (p.knock > 0) return;
  if (p.burning > 0) {
    // run around screaming
    ai.timer -= dt;
    if (ai.timer <= 0) { ai.timer = rand(0.3, 0.8); p.h += rand(-1.5, 1.5); }
    p.vx = Math.cos(p.h) * 4.5;
    p.vy = Math.sin(p.h) * 4.5;
    return;
  }
  if (p.kind === 'cop' || p.kind === 'swat') return updateCop(game, p, ai, dt);
  if (ai.state !== 'flee') dodgeCars(game, p, dt);

  switch (ai.state) {
    case 'walk': {
      if (!ai.edge && !attachToWalkway(game, p)) { ai.state = 'stand'; ai.timer = 5; break; }
      const e = ai.edge!;
      ai.s += ai.speed * dt;
      if (ai.s >= e.len) { ai.s -= e.len; nextEdge(game, ai); }
      game.world.edgePoint(ai.edge!, ai.dir, ai.s + 1.2, sideOffset(ai.edge!, ai.side), tmp);
      // stuck behind a wall? re-snap
      if (Math.hypot(tmp.x - p.x, tmp.y - p.y) > 14) { attachToWalkway(game, p); break; }
      moveTo(p, tmp.x, tmp.y, ai.speed, dt);
      if (chance(dt * 0.01)) { ai.state = 'stand'; ai.timer = rand(2, 6); }
      break;
    }
    case 'stand':
      p.vx *= 0.8; p.vy *= 0.8;
      ai.timer -= dt;
      if (ai.timer <= 0) ai.state = 'walk';
      break;
    case 'idle':
      p.vx *= 0.8; p.vy *= 0.8;
      break;
    case 'flee': {
      ai.timer -= dt;
      const ax = p.x - ai.fromX, ay = p.y - ai.fromY;
      const a = Math.atan2(ay, ax) + Math.sin(game.time * 2 + p.id) * 0.6;
      moveTo(p, p.x + Math.cos(a) * 5, p.y + Math.sin(a) * 5, ai.speed, dt);
      if (ai.timer <= 0) { ai.speed = rand(1.15, 1.6); attachToWalkway(game, p); }
      break;
    }
    case 'attack': {
      const t = ai.target;
      if (!t || t.dead) { ai.state = 'walk'; ai.target = null; attachToWalkway(game, p); break; }
      const tx = t.vehicle ? t.vehicle.x : t.x, ty = t.vehicle ? t.vehicle.y : t.y;
      const d = Math.hypot(tx - p.x, ty - p.y);
      const armed = p.weapon !== 'fist' && (p.ammo[p.weapon] ?? 0) > 0;
      if (armed && d < 24) {
        p.vx *= 0.7; p.vy *= 0.7;
        p.h = approachAngle(p.h, Math.atan2(ty - p.y, tx - p.x), dt * 8);
        ai.shootT -= dt;
        if (ai.shootT <= 0 && game.lineOfSight(p.x, p.y, tx, ty)) {
          fire(game, p, Math.cos(p.h), Math.sin(p.h));
          ai.shootT = p.kind === 'guard' ? rand(0.25, 0.6) : rand(0.4, 0.9);
        }
        if (d > 10) moveTo(p, tx, ty, 2.5, dt);
      } else {
        moveTo(p, tx, ty, ai.speed > 3 ? ai.speed : 4.6, dt);
        if (d < 1.3 && !t.vehicle) {
          p.h = Math.atan2(ty - p.y, tx - p.x);
          if (p.weapon !== 'fist' && !armed) p.weapon = 'fist';
          fire(game, p, tx - p.x, ty - p.y);
        }
      }
      if (d > 70) { ai.state = 'walk'; ai.target = null; attachToWalkway(game, p); }
      break;
    }
    case 'follow': {
      // passenger walking to the player's car
      const t = ai.target;
      if (!t) break;
      const tx = t.vehicle ? t.vehicle.x : t.x, ty = t.vehicle ? t.vehicle.y : t.y;
      const d = Math.hypot(tx - p.x, ty - p.y);
      if (d > 2.2) moveTo(p, tx, ty, 3.8, dt);
      else { p.vx *= 0.7; p.vy *= 0.7; }
      break;
    }
    case 'toCar': {
      const c = ai.car;
      if (!c || c.dead || c.driver) { ai.state = 'flee'; ai.timer = 3; break; }
      const d = Math.hypot(c.x - p.x, c.y - p.y);
      moveTo(p, c.x, c.y, 4.5, dt);
      if (d < c.model.W / 2 + 1.2) game.enterVehicle(p, c);
      break;
    }
    case 'chase':
    case 'wander':
      ai.state = 'walk';
      break;
  }
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - ax) * dx + (py - ay) * dy) / L2, 0, 1);
  return Math.hypot(px - ax - dx * t, py - ay - dy * t);
}

/** Run towards (tx,ty) along footways and sidewalks, re-planning every couple of seconds. */
function chasePath(game: Game, p: Ped, ai: PedAI, tx: number, ty: number, speed: number, dt: number) {
  ai.repath = (ai.repath ?? 0) - dt;
  if (!ai.path || ai.repath <= 0) {
    ai.repath = rand(1.4, 2.4);
    const w = game.world;
    const path: number[] = [];
    const a = nearestCarNode(w, p.x, p.y, EF.WALK, 60), b = nearestCarNode(w, tx, ty, EF.WALK, 60);
    if (a >= 0 && b >= 0) {
      const r = findRoute(w, a, b, EF.WALK, 9000, true);
      if (r) {
        for (const st of r) {
          const pts = st.edge.pts;
          const n = pts.length / 2;
          for (let i = 0; i < n; i++) {
            const j = st.dir > 0 ? i : n - 1 - i;
            path.push(pts[j * 2], pts[j * 2 + 1]);
          }
        }
      }
    }
    path.push(tx, ty);
    ai.path = path;
    ai.pathI = 0;
    // continue from the nearest segment, heading for its far end
    let best = 0, bd = Infinity;
    for (let i = 0; i + 2 < Math.min(path.length, 40); i += 2) {
      const dd = segDist(p.x, p.y, path[i], path[i + 1], path[i + 2], path[i + 3]);
      if (dd < bd) { bd = dd; best = i + 2; }
    }
    ai.pathI = best;
  }
  const path = ai.path;
  let i = ai.pathI ?? 0;
  for (;;) {
    if (i >= path.length - 2) break;
    const di = Math.hypot(path[i] - p.x, path[i + 1] - p.y);
    const dn = Math.hypot(path[i + 2] - p.x, path[i + 3] - p.y);
    if (di < 2.4 || dn < di) i += 2;
    else break;
  }
  ai.pathI = i;
  moveTo(p, path[i], path[i + 1], speed, dt);
}

/** Police officer on foot: chase, arrest, and at higher wanted levels shoot. */
function updateCop(game: Game, p: Ped, ai: PedAI, dt: number) {
  const pl = game.player;
  const level = game.police.level;
  if (level === 0 || pl.dead) {
    // stand down: go back to the car and leave, or walk away
    const c = ai.car;
    if (c && !c.dead && !c.driver && Math.hypot(c.x - p.x, c.y - p.y) < 60) {
      moveTo(p, c.x, c.y, 3, dt);
      if (Math.hypot(c.x - p.x, c.y - p.y) < 2.2) game.enterVehicle(p, c);
    } else if (ai.state !== 'walk') {
      attachToWalkway(game, p);
      ai.state = 'walk';
    } else {
      const e = ai.edge;
      if (e) {
        ai.s += 1.4 * dt;
        if (ai.s >= e.len) { ai.s -= e.len; nextEdge(game, ai); }
        game.world.edgePoint(ai.edge!, ai.dir, ai.s + 1.2, sideOffset(ai.edge!, ai.side), tmp);
        moveTo(p, tmp.x, tmp.y, 1.4, dt);
      }
    }
    return;
  }
  const tx = pl.vehicle ? pl.vehicle.x : pl.x, ty = pl.vehicle ? pl.vehicle.y : pl.y;
  const d = Math.hypot(tx - p.x, ty - p.y);
  const shoots = level >= 3 || (level >= 2 && game.police.playerArmed) || p.kind === 'swat';
  const los = d < 32 && game.lineOfSight(p.x, p.y, tx, ty);
  if (shoots && los && d > 3 && d < 26) {
    p.h = approachAngle(p.h, Math.atan2(ty - p.y, tx - p.x), dt * 8);
    if (p.weapon === 'fist') p.weapon = p.kind === 'swat' ? 'smg' : 'pistol';
    p.ammo[p.weapon] = 99;
    ai.shootT -= dt;
    if (ai.shootT <= 0 && Math.abs(wrapAngle(Math.atan2(ty - p.y, tx - p.x) - p.h)) < 0.3) {
      fire(game, p, Math.cos(p.h), Math.sin(p.h));
      ai.shootT = p.kind === 'swat' ? rand(0.15, 0.35) : rand(0.55, 1.1);
    }
    if (d > 12) moveTo(p, tx, ty, 3, dt);
    else { p.vx *= 0.8; p.vy *= 0.8; }
  } else {
    // got stuck against a car or wall? side-step for a moment
    ai.timer -= dt;
    if (ai.timer <= 0) {
      ai.timer = 0.6;
      if (Math.hypot(p.x - ai.homeX, p.y - ai.homeY) < 0.8 && d > 2.5) {
        ai.detourT = rand(0.6, 1.1);
        ai.detourA = Math.atan2(ty - p.y, tx - p.x) + (chance(0.5) ? 1 : -1) * rand(1.3, 2.0);
        ai.repath = 0;
      }
      ai.homeX = p.x;
      ai.homeY = p.y;
    }
    if ((ai.detourT ?? 0) > 0) {
      ai.detourT! -= dt;
      moveTo(p, p.x + Math.cos(ai.detourA!) * 3, p.y + Math.sin(ai.detourA!) * 3, 4.5, dt);
    } else if (los || d < 4) moveTo(p, tx, ty, 5.3, dt);
    else chasePath(game, p, ai, tx, ty, 5.3, dt);
  }
  // arrest on contact
  const reach = pl.vehicle ? pl.vehicle.model.W / 2 + 1.1 : 1.0;
  if (d < reach && (!pl.vehicle || pl.vehicle.speed < 1.5)) {
    game.police.arrestProgress += dt * (pl.vehicle ? 0.8 : 1.4);
  }
  // keep within a sensible radius of the player
  if (d > 120) game.despawnPed(p);
}
