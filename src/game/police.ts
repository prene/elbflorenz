// Wanted level ("Fahndungsstufe") and police pursuit.
import type { Game } from './game';
import type { Vehicle, DriverState } from './entities';
import { Ped } from './entities';
import { MODELS } from './models';
import { EF } from '../map/world';
import { newDriver, followRoute, steerTowards, planRoute, extendRoute } from './traffic';
import { newPedAI } from './peds';
import { rand, clamp } from '../util';

const THRESH = [0, 1, 4, 9, 16, 26];
const CARS_FOR_LEVEL = [0, 1, 2, 3, 5, 7];

export type Crime = 'carjack' | 'theft' | 'kill' | 'killCop' | 'hitCop' | 'shots' | 'explosion' | 'copCar' | 'wreck' | 'runover' | 'assault';
const SEVERITY: Record<Crime, number> = {
  carjack: 1.2, theft: 0.4, kill: 2.2, killCop: 7, hitCop: 3, shots: 0.6, explosion: 3, copCar: 2, wreck: 1.5, runover: 2, assault: 0.8,
};

export class Police {
  heat = 0;
  level = 0;
  unseen = 0;
  arrestProgress = 0;
  playerArmed = false;
  units = new Set<Vehicle>();
  private spawnT = 0;
  private lastLevel = 0;

  constructor(private game: Game) {}

  /** Is any officer (on foot or in a car) within `r` metres of a point? */
  witnessed(x: number, y: number, r = 55): boolean {
    for (const p of this.game.peds) if ((p.kind === 'cop' || p.kind === 'swat') && !p.dead && Math.hypot(p.x - x, p.y - y) < r) return true;
    for (const v of this.game.vehicles) if ((v.model.style === 'police' || v.model.style === 'swat') && v.driver && Math.hypot(v.x - x, v.y - y) < r) return true;
    return false;
  }

  report(c: Crime, x: number, y: number) {
    const seen = this.witnessed(x, y);
    let add = SEVERITY[c] * (seen ? 1 : 0.6);
    if (c === 'killCop' || c === 'hitCop' || c === 'copCar') { add = SEVERITY[c]; this.playerArmed = true; }
    if (c === 'shots' && seen) this.playerArmed = true;
    this.heat = Math.min(40, this.heat + add);
    if (seen) this.unseen = 0;
  }

  clear() {
    this.heat = 0;
    this.level = 0;
    this.lastLevel = 0;
    this.unseen = 0;
    this.playerArmed = false;
    this.arrestProgress = 0;
    for (const v of this.units) {
      v.siren = false;
      if (v.ai) v.ai.mode = 'cruise';
    }
    this.units.clear();
  }

  /** Reduce by one level (bribe pickup). */
  drop() {
    if (this.level <= 0) return;
    this.heat = Math.max(0, THRESH[this.level - 1] - 0.01 + (this.level > 1 ? 0.5 : 0));
    this.unseen = 0;
  }

  update(dt: number) {
    const g = this.game;
    const pl = g.player;
    let lvl = 0;
    for (let i = 1; i < THRESH.length; i++) if (this.heat >= THRESH[i]) lvl = i;
    this.level = lvl;
    if (lvl > this.lastLevel) {
      g.sfx('wanted_up', 0.7);
      if (lvl >= 4 && this.lastLevel < 4) g.say(lvl >= 5 ? 'Das SEK ist hinter dir her!' : 'Großfahndung läuft!', '#ff8f8f');
    }
    if (lvl === 0 && this.lastLevel > 0) {
      g.say('Die Polizei hat deine Spur verloren.', '#9fd4ff');
      this.clear();
    }
    this.lastLevel = lvl;
    if (lvl === 0) {
      this.arrestProgress = 0;
      return;
    }
    const px = pl.vehicle ? pl.vehicle.x : pl.x, py = pl.vehicle ? pl.vehicle.y : pl.y;

    // line of sight from any officer
    let seen = false;
    for (const p of g.peds) {
      if ((p.kind === 'cop' || p.kind === 'swat') && !p.dead && Math.hypot(p.x - px, p.y - py) < 45 && g.lineOfSight(p.x, p.y, px, py)) { seen = true; break; }
    }
    if (!seen) for (const v of this.units) {
      if (v.driver && Math.hypot(v.x - px, v.y - py) < 65 && g.lineOfSight(v.x, v.y, px, py)) { seen = true; break; }
    }
    this.unseen = seen ? 0 : this.unseen + dt;
    const escape = 14 + lvl * 5;
    if (this.unseen > escape) {
      this.heat = lvl > 1 ? THRESH[lvl - 1] + 0.01 : 0;
      this.unseen = 0;
      if (lvl > 1) g.say('Fahndungsstufe gesenkt.', '#9fd4ff');
    }

    // recruit police already on the streets, spawn more if needed
    for (const v of g.vehicles) {
      if (this.units.size >= CARS_FOR_LEVEL[lvl] + 1) break;
      if ((v.model.style === 'police' || v.model.style === 'swat') && v.driver && v.driver !== pl && !this.units.has(v) && Math.hypot(v.x - px, v.y - py) < 160) this.enlist(v);
    }
    this.spawnT -= dt;
    if (this.units.size < CARS_FOR_LEVEL[lvl] && this.spawnT <= 0) {
      this.spawnT = rand(1.5, 4) / Math.max(1, lvl * 0.7);
      this.spawnUnit(px, py, lvl);
    }
    for (const v of [...this.units]) {
      if (!g.vehicles.includes(v) || v.dead || !v.driver || v.driver === pl) { this.units.delete(v); continue; }
      // a unit that lost the plot far away is replaced by a fresh one nearby
      if (Math.hypot(v.x - px, v.y - py) > 260 && !g.cam.visible(v.x, v.y, 30)) { g.removeVehicle(v); continue; }
      this.pursue(v, v.ai!, dt, px, py);
    }

    // arrest
    if (this.arrestProgress > 0) this.arrestProgress = Math.max(0, this.arrestProgress - dt * 0.5);
    if (this.arrestProgress >= 1) {
      this.arrestProgress = 0;
      g.busted();
    }
  }

  private enlist(v: Vehicle) {
    this.units.add(v);
    v.siren = true;
    v.persistent = false;
    if (!v.ai) {
      const hit = this.game.world.nearestEdge(v.x, v.y, 40, EF.CAR);
      if (!hit) return;
      v.ai = newDriver(hit.edge, 1, hit.s, 'pursue');
    }
    v.ai.mode = 'pursue';
    v.ai.repath = 0;
    v.ai.aggressive = true;
  }

  private spawnUnit(px: number, py: number, lvl: number) {
    const g = this.game;
    const w = g.world;
    for (let attempt = 0; attempt < 12; attempt++) {
      const a = rand(0, Math.PI * 2), r = rand(75, 140);
      const x = px + Math.cos(a) * r, y = py + Math.sin(a) * r;
      if (!w.inBounds(x, y, 20) || g.cam.visible(x, y, 15)) continue;
      const hit = w.nearestEdge(x, y, 40, EF.AI);
      if (!hit) continue;
      if (g.vehicles.some((v) => Math.hypot(v.x - hit.x, v.y - hit.y) < 10)) continue;
      const swat = lvl >= 5 && Math.random() < 0.5;
      const model = swat ? MODELS.sek : MODELS.polizei;
      const v = g.spawnVehicle(model, hit.x, hit.y, Math.atan2(hit.ty, hit.tx));
      const d = newDriver(hit.edge, 1, hit.s, 'pursue');
      v.ai = d;
      const cop = new Ped(swat ? 'swat' : 'cop', v.x, v.y);
      cop.ai = newPedAI(cop);
      cop.ai.car = v;
      g.peds.push(cop);
      g.enterVehicle(cop, v, true);
      this.enlist(v);
      return;
    }
  }

  /** Police car chasing the player. */
  private pursue(v: Vehicle, d: DriverState, dt: number, px: number, py: number) {
    const g = this.game;
    const pl = g.player;
    const dist = Math.hypot(px - v.x, py - v.y);
    v.siren = true;
    if (d.reverse > 0) {
      d.reverse -= dt;
      v.throttle = 0;
      v.brake = 1;
      v.steer = -v.steer;
      return;
    }
    if (!pl.vehicle && v.driver && (dist < 45 || (dist < 120 && (d.route.length === 0 || d.stuck > 0.5)))) {
      // officers get out and chase on foot
      steerTowards(v, px, py, 0, dt);
      if (v.speed < 1.5) this.deploy(v);
      return;
    }
    if (dist < 40 && g.lineOfSight(v.x, v.y, px, py)) {
      const pv = pl.vehicle;
      const lead = clamp(dist / 18, 0, 1.3);
      const tx = px + (pv ? pv.vx * lead : 0), ty = py + (pv ? pv.vy * lead : 0);
      const slow = pv && pv.speed < 2;
      steerTowards(v, tx, ty, slow ? Math.min(6, dist) : Math.min(v.model.maxSpeed, dist * 1.4 + 8), dt, true);
      if (slow && dist < 9 && v.speed < 1.5 && v.driver) this.deploy(v);
    } else {
      d.repath -= dt;
      if (d.repath <= 0 || d.route.length === 0) {
        d.repath = rand(1.2, 2.2);
        if (!planRoute(g, v, d, px, py, true)) {
          steerTowards(v, px, py, 12, dt, true);
          return;
        }
      }
      const st = d.route[0];
      const speed = Math.min(v.model.maxSpeed * 0.92, (st ? st.edge.speed : 14) * 1.9 + 6);
      if (!followRoute(g, v, d, dt, { speed, ignoreObstacles: true, flags: EF.CAR })) steerTowards(v, px, py, 12, dt, true);
    }
    // stuck against something
    if (v.throttle > 0.3 && v.speed < 0.8) {
      d.stuck += dt;
      if (d.stuck > 1.1) {
        d.stuck = 0;
        d.reverse = rand(0.7, 1.2);
        v.steer = v.steer > 0 ? -1 : 1;
      }
    } else d.stuck = Math.max(0, d.stuck - dt);
  }

  private deploy(v: Vehicle) {
    const g = this.game;
    const drv = v.driver;
    if (!drv) return;
    g.exitVehicle(drv);
    if (drv.ai) { drv.ai.car = v; drv.ai.state = 'chase'; }
    // partner from the passenger side
    const c = Math.cos(v.h), s = Math.sin(v.h);
    const side = v.model.W / 2 + 0.6;
    const p2 = new Ped(v.model.style === 'swat' ? 'swat' : 'cop', v.x - s * side, v.y + c * side, v.h);
    p2.ai = newPedAI(p2);
    p2.ai.car = v;
    p2.ai.state = 'chase';
    g.peds.push(p2);
    v.ai!.mode = 'stopped';
    this.units.delete(v);
    v.siren = true;
  }

  /** A cop that returned to its car drives off as normal traffic. */
  static resumePatrol(game: Game, v: Vehicle) {
    const hit = game.world.nearestEdge(v.x, v.y, 40, EF.AI);
    if (!hit) return;
    const hx = Math.cos(v.h), hy = Math.sin(v.h);
    let dir: 1 | -1 = hit.tx * hx + hit.ty * hy >= 0 ? 1 : -1;
    if (hit.edge.oneway) dir = 1;
    v.ai = newDriver(hit.edge, dir, dir > 0 ? hit.s : hit.edge.len - hit.s);
    extendRoute(game, v.ai);
    v.siren = false;
  }
}
