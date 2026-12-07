// Shooting, rockets, flames, explosions and damage.
import type { Game } from './game';
import type { Ped, Vehicle } from './entities';
import { WEAPONS } from './models';
import type { WeaponId } from './models';
import { P } from './fx';
import { rayCircle, rand, clamp } from '../util';

export interface Rocket { x: number; y: number; vx: number; vy: number; life: number; owner: Ped | null }

/** Try to fire the ped's current weapon in direction (dx,dy). */
export function fire(game: Game, p: Ped, dx: number, dy: number): boolean {
  if (p.fireT > 0 || p.dead) return false;
  const wpn = WEAPONS[p.weapon];
  if (!wpn.melee) {
    const ammo = p.ammo[p.weapon] ?? 0;
    if (ammo <= 0) {
      if (p === game.player) {
        game.sfx('empty', 0.5);
        p.weapon = 'fist';
      }
      p.fireT = 0.3;
      return false;
    }
    p.ammo[p.weapon] = ammo - 1;
  }
  p.fireT = wpn.rate;
  const L = Math.hypot(dx, dy) || 1;
  dx /= L; dy /= L;
  const mx = p.x + dx * 0.55 - dy * 0.12, my = p.y + dy * 0.55 + dx * 0.12;
  const isPlayer = p === game.player;
  game.noise(p.x, p.y, wpn.noise, p);
  if (wpn.melee) {
    game.sfxAt('punch', p.x, p.y, 0.5);
    for (const q of game.peds) {
      if (q === p || q.dead || q.vehicle) continue;
      const rx = q.x - p.x, ry = q.y - p.y;
      const d = Math.hypot(rx, ry);
      if (d < wpn.range && (rx * dx + ry * dy) / (d || 1) > 0.3) {
        damagePed(game, q, wpn.dmg, p, dx, dy);
        q.knock = Math.max(q.knock, 0.5);
        q.vx += dx * 3; q.vy += dy * 3;
        break;
      }
    }
    return true;
  }
  if (wpn.projectile) {
    game.rockets.push({ x: mx, y: my, vx: dx * 38, vy: dy * 38, life: 3, owner: p });
    game.sfxAt('rocket', p.x, p.y, 0.8);
    game.fx.smoke(mx, my, 1, 3);
    if (isPlayer) game.crimeShots(p.x, p.y);
    return true;
  }
  if (wpn.flame) {
    for (let i = 0; i < 2; i++) {
      const a = Math.atan2(dy, dx) + rand(-wpn.spread, wpn.spread);
      const s = rand(13, 17);
      game.fx.add(P.Flame, mx, my, 1.1, Math.cos(a) * s + p.vx, Math.sin(a) * s + p.vy, rand(-0.2, 0.6), rand(0.45, 0.62), rand(0.35, 0.55));
    }
    if (Math.random() < 0.25) game.sfxAt('flame', p.x, p.y, 0.4);
    if (isPlayer && Math.random() < 0.05) game.crimeShots(p.x, p.y);
    return true;
  }
  const pellets = wpn.pellets ?? 1;
  for (let i = 0; i < pellets; i++) {
    const a = Math.atan2(dy, dx) + rand(-wpn.spread, wpn.spread) * (p.kind === 'cop' || p.kind === 'gang' || p.kind === 'guard' || p.kind === 'swat' ? 2.2 : 1);
    hitscan(game, p, mx, my, Math.cos(a), Math.sin(a), wpn.range, wpn.dmg);
  }
  game.fx.add(P.Flash, mx + dx * 0.3, my + dy * 0.3, 1.2, 0, 0, 0, 0.05, 0.35);
  game.sfxAt(p.weapon === 'pistol' ? 'pistol' : p.weapon === 'smg' ? 'smg' : 'shotgun', p.x, p.y, isPlayer ? 0.75 : 0.55);
  if (isPlayer) game.crimeShots(p.x, p.y);
  return true;
}

/** Instant bullet: nearest of wall, pedestrian or vehicle. */
export function hitscan(game: Game, shooter: Ped | null, ox: number, oy: number, dx: number, dy: number, range: number, dmg: number) {
  let best = game.world.raycastWalls(ox, oy, dx, dy, range);
  let hitPed: Ped | null = null, hitVeh: Vehicle | null = null;
  if (best < 0) best = range;
  for (const q of game.peds) {
    if (q === shooter || q.dead || q.vehicle) continue;
    const t = rayCircle(ox, oy, dx, dy, best, q.x, q.y, 0.45);
    if (t >= 0 && t < best) { best = t; hitPed = q; hitVeh = null; }
  }
  for (const v of game.vehicles) {
    if (shooter && v === shooter.vehicle) continue;
    const c = Math.cos(v.h), s = Math.sin(v.h);
    for (const off of v.offsets) {
      const t = rayCircle(ox, oy, dx, dy, best, v.x + c * off, v.y + s * off, v.radius);
      if (t >= 0 && t < best) { best = t; hitVeh = v; hitPed = null; }
    }
  }
  const ex = ox + dx * best, ey = oy + dy * best;
  game.fx.tracer(ox, oy, ex, ey);
  if (hitPed) damagePed(game, hitPed, dmg, shooter, dx, dy);
  else if (hitVeh) {
    damageVehicle(game, hitVeh, dmg * 0.35, shooter);
    game.fx.sparks(ex, ey, 3);
    // occupants can be hit through the glass
    if (hitVeh.driver && Math.random() < 0.12) damagePed(game, hitVeh.driver, dmg * 0.6, shooter, dx, dy);
  } else if (best < range) {
    game.fx.sparks(ex, ey, 4);
    if (Math.random() < 0.3) game.sfxAt('ricochet', ex, ey, 0.25);
  }
}

export function damagePed(game: Game, p: Ped, dmg: number, src: Ped | null, dx = 0, dy = 0) {
  if (p.dead) return;
  if (p.armor > 0) {
    const absorbed = Math.min(p.armor, dmg * 0.7);
    p.armor -= absorbed;
    dmg -= absorbed;
  }
  p.health -= dmg;
  game.fx.blood(p.x, p.y, Math.min(10, 2 + Math.round(dmg / 6)), dx, dy);
  if (p.health <= 0) game.killPed(p, src);
  else if (p !== game.player) game.pedHurt(p, src);
}

export function damageVehicle(game: Game, v: Vehicle, dmg: number, src: Ped | null) {
  if (v.wreck) return;
  const before = v.health;
  v.health -= dmg;
  if (src) v.lastHitBy = src;
  if (v.health <= 0 && before > 0) {
    v.burning = rand(3, 5);
    if (src === game.player) game.crimeVehicle(v);
  }
}

/** Blast: damages and throws everything in the radius, sets off nearby cars. */
export function explode(game: Game, x: number, y: number, r: number, dmg: number, src: Ped | null) {
  game.fx.explosion(x, y, r);
  game.sfxAt('explosion', x, y, 1);
  const d = Math.hypot(game.cam.x - x, game.cam.y - y);
  game.cam.addShake(clamp(26 - d * 0.25, 0, 22));
  game.noise(x, y, 90, src);
  for (const p of game.peds) {
    if (p.dead || p.vehicle) continue;
    const dd = Math.hypot(p.x - x, p.y - y);
    if (dd > r * 1.6) continue;
    const f = 1 - dd / (r * 1.6);
    const nx = (p.x - x) / (dd || 1), ny = (p.y - y) / (dd || 1);
    p.vx += nx * 14 * f;
    p.vy += ny * 14 * f;
    p.knock = 1;
    damagePed(game, p, dmg * f * 1.4, src, nx, ny);
    if (f > 0.4) p.burning = Math.max(p.burning, 3);
  }
  for (const v of game.vehicles) {
    const dc = Math.hypot(v.x - x, v.y - y);
    // distance to the hull (roughly), not the centre: a direct hit on a long truck counts in full
    const dd = Math.max(0, dc - v.model.W / 2);
    if (dd > r * 1.8 || v.wreck) continue;
    const f = 1 - dd / (r * 1.8);
    const nx = (v.x - x) / (dc || 1), ny = (v.y - y) / (dc || 1);
    const imp = (9000 * f) / v.model.mass;
    v.vx += nx * imp;
    v.vy += ny * imp;
    v.w += rand(-2, 2) * f;
    damageVehicle(game, v, dmg * f, src);
    if (v.driver && f > 0.5) damagePed(game, v.driver, dmg * f * 0.5, src);
  }
  if (src === game.player) game.crime('explosion', x, y);
}

export function updateRockets(game: Game, dt: number) {
  const rs = game.rockets;
  for (let i = rs.length - 1; i >= 0; i--) {
    const r = rs[i];
    const nx = r.x + r.vx * dt, ny = r.y + r.vy * dt;
    r.life -= dt;
    let boom = r.life <= 0;
    const sp = Math.hypot(r.vx, r.vy);
    if (!boom && game.world.raycastWalls(r.x, r.y, r.vx / sp, r.vy / sp, sp * dt) >= 0) boom = true;
    if (!boom) {
      for (const v of game.vehicles) {
        if (r.owner && v === r.owner.vehicle) continue;
        if (Math.hypot(v.x - nx, v.y - ny) < v.bound * 0.8) { boom = true; break; }
      }
    }
    if (!boom) {
      for (const p of game.peds) {
        if (p === r.owner || p.dead || p.vehicle) continue;
        if (Math.hypot(p.x - nx, p.y - ny) < 0.6) { boom = true; break; }
      }
    }
    r.x = nx;
    r.y = ny;
    game.fx.add(P.Smoke, r.x, r.y, 1.2, rand(-0.3, 0.3), rand(-0.3, 0.3), 0.5, 0.9, 0.35, '#9a9a9a');
    game.fx.add(P.Fire, r.x, r.y, 1.2, -r.vx * 0.05, -r.vy * 0.05, 0, 0.08, 0.3);
    if (boom) {
      explode(game, r.x, r.y, 6, 160, r.owner);
      rs.splice(i, 1);
    }
  }
}

/** Flamethrower particles ignite what they touch. */
export function updateFlames(game: Game, dt: number) {
  for (const f of game.fx.parts) {
    if (f.t !== P.Flame) continue;
    if (game.world.collideCircle(f.x, f.y, 0.2, tmpHit)) { f.vx *= 0.3; f.vy *= 0.3; }
    for (const p of game.peds) {
      if (p.dead || p.vehicle || p === game.player) continue;
      if (Math.abs(p.x - f.x) < 0.8 && Math.abs(p.y - f.y) < 0.8) {
        if (p.burning <= 0) game.pedHurt(p, game.player);
        p.burning = Math.max(p.burning, 4);
      }
    }
    for (const v of game.vehicles) {
      if (v === game.player.vehicle || v.wreck) continue;
      if (Math.abs(v.x - f.x) < v.model.L / 2 && Math.abs(v.y - f.y) < v.model.L / 2) damageVehicle(game, v, 14 * dt, game.player);
    }
  }
}
const tmpHit = { x: 0, y: 0, nx: 0, ny: 0, depth: 0 };

export function giveWeapon(p: Ped, id: WeaponId, ammo: number) {
  p.ammo[id] = (p.ammo[id] ?? 0) + ammo;
  if (p.weapon === 'fist' || WEAPONS[p.weapon].rate > 0) p.weapon = id;
}
