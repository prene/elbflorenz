// The game state and simulation loop.
import type { World, Edge } from '../map/world';
import { EF, POI, RT } from '../map/world';
import type { Camera } from '../render/camera';
import type { Input } from '../input';
import type { AudioEngine, SfxName } from '../audio/audio';
import { Vehicle, Ped, stepVehicle, stepPed, collideVehicleWorld, collideVehicles } from './entities';
import { TRAFFIC_MODELS, PARKED_MODELS, weightedModel, WEAPONS, WEAPON_ORDER } from './models';
import type { VehicleModel, WeaponId } from './models';
import { Fx, P } from './fx';
import { newDriver, updateTraffic, extendRoute } from './traffic';
import { newPedAI, updatePed, panic, attachToWalkway } from './peds';
import { Police } from './police';
import type { Crime } from './police';
import { fire, damagePed, damageVehicle, explode, updateRockets, updateFlames, giveWeapon } from './weapons';
import type { Rocket } from './weapons';
import { Missions } from './missions';
import { clamp, rand, chance, wrapAngle, rng, dist, formatMoney } from '../util';

export type PickupKind = 'pistol' | 'smg' | 'shotgun' | 'rocket' | 'flamer' | 'health' | 'armor' | 'cash' | 'bribe';
export interface Pickup { kind: PickupKind; x: number; y: number; respawn: number; dynamic?: boolean; amount?: number }
export interface Message { text: string; color: string; t: number }
export interface Marker { x: number; y: number; r: number; color: string; label?: string; pulse?: boolean }

const PICKUP_WEIGHTS: [PickupKind, number][] = [
  ['pistol', 20], ['smg', 11], ['shotgun', 9], ['rocket', 4], ['flamer', 4], ['health', 18], ['armor', 12], ['cash', 14], ['bribe', 5],
];

export class Game {
  vehicles: Vehicle[] = [];
  peds: Ped[] = [];
  rockets: Rocket[] = [];
  pickups: Pickup[] = [];
  player: Ped;
  police: Police;
  missions: Missions;
  fx = new Fx();
  money = 250;
  time = 0;
  messages: Message[] = [];
  banner: { title: string; sub: string; t: number } | null = null;
  big: { text: string; color: string; t: number } | null = null;
  state: 'play' | 'wasted' | 'busted' = 'play';
  private stateT = 0;
  district = '';
  street = '';
  private areaT = 0;
  private spawnT = 0;
  private shotsT = 0;
  respray: { x: number; y: number; name: string }[] = [];
  private resprayCool = 0;
  markers: Marker[] = [];
  objective: { x: number; y: number } | null = null;
  stats = { kills: 0, copsKilled: 0, carsStolen: 0, carsDestroyed: 0, missions: 0, busted: 0, wasted: 0 };
  /** Set by the mouse/touch layer when the player aims with the pointer. */
  aim: { x: number; y: number; active: boolean } = { x: 0, y: 0, active: false };
  private enterCool = 0;

  constructor(readonly world: World, readonly cam: Camera, readonly input: Input, readonly audio: AudioEngine) {
    const [sx, sy] = world.fromLatLon(51.04135, 13.73235); // Wiener Platz, in front of the Hauptbahnhof
    this.player = new Ped('player', sx, sy, -Math.PI / 2);
    this.player.health = 100;
    this.peds.push(this.player);
    this.police = new Police(this);
    this.missions = new Missions(this);
    this.placePickups();
    this.placeResprays();
    cam.snap(sx, sy, cam.baseSpan());
  }

  // ------------------------------------------------------------------ helpers
  say(text: string, color = '#f4ead2', secs = 5) {
    const same = this.messages.find((m) => m.text === text);
    if (same) { same.t = Math.max(same.t, secs); return; }
    this.messages.push({ text, color, t: secs });
    if (this.messages.length > 4) this.messages.shift();
  }

  sfx(name: SfxName, vol = 1) {
    this.audio.play(name, { volume: vol });
  }

  sfxAt(name: SfxName, x: number, y: number, vol = 1) {
    const d = Math.hypot(x - this.cam.x, y - this.cam.y);
    const v = vol * clamp(1 - d / 140, 0, 1) ** 1.5;
    if (v < 0.02) return;
    this.audio.play(name, { volume: v, pan: clamp((x - this.cam.x) / 70, -1, 1) });
  }

  lineOfSight(x1: number, y1: number, x2: number, y2: number): boolean {
    const d = Math.hypot(x2 - x1, y2 - y1);
    if (d < 0.5) return true;
    return this.world.raycastWalls(x1, y1, (x2 - x1) / d, (y2 - y1) / d, d) < 0;
  }

  get playerPos(): { x: number; y: number } {
    const v = this.player.vehicle;
    return v ? { x: v.x, y: v.y } : { x: this.player.x, y: this.player.y };
  }

  addMoney(n: number, x?: number, y?: number) {
    this.money += n;
    if (n > 0) this.sfx('cash', 0.6);
    if (x != null && y != null) this.fx.add(P.Cash, x, y, 2, 0, 0, 3, 1.2, 1, (n > 0 ? '+' : '') + formatMoney(n));
  }

  // ------------------------------------------------------------------ spawning
  spawnVehicle(model: VehicleModel, x: number, y: number, h: number, color?: string): Vehicle {
    const v = new Vehicle(model, x, y, h, color);
    this.vehicles.push(v);
    return v;
  }

  spawnPedAt(kind: Ped['kind'], x: number, y: number): Ped {
    const p = new Ped(kind, x, y, rand(0, Math.PI * 2));
    p.ai = newPedAI(p);
    this.peds.push(p);
    return p;
  }

  despawnPed(p: Ped) {
    if (p === this.player) return;
    if (p.vehicle) {
      if (p.vehicle.driver === p) p.vehicle.driver = null;
      if (p.vehicle.passenger === p) p.vehicle.passenger = null;
    }
    const i = this.peds.indexOf(p);
    if (i >= 0) this.peds.splice(i, 1);
  }

  removeVehicle(v: Vehicle) {
    if (v.driver && v.driver !== this.player) this.despawnPed(v.driver);
    if (v.passenger && v.passenger !== this.player) this.despawnPed(v.passenger);
    const i = this.vehicles.indexOf(v);
    if (i >= 0) this.vehicles.splice(i, 1);
    this.police.units.delete(v);
  }

  /** Put a driver into a new traffic car on an edge. */
  spawnTraffic(e: Edge, dir: 1 | -1, s: number, model?: VehicleModel): Vehicle | null {
    const d = newDriver(e, dir, s);
    const lanes = this.world.lanesFor(e, dir);
    d.lane = Math.floor(Math.random() * lanes);
    const pt = this.world.edgePoint(e, dir, s, this.world.laneOffset(e, dir, d.lane), { x: 0, y: 0, tx: 0, ty: 0 });
    for (const u of this.vehicles) if (Math.hypot(u.x - pt.x, u.y - pt.y) < 12) return null;
    const m = model ?? weightedModel(TRAFFIC_MODELS, 'traffic');
    if (m.style === 'bus' && e.type > RT.TERTIARY) return null;
    const v = this.spawnVehicle(m, pt.x, pt.y, Math.atan2(pt.ty, pt.tx));
    const sp = e.speed * 0.7;
    v.vx = pt.tx * sp;
    v.vy = pt.ty * sp;
    v.ai = d;
    extendRoute(this, d);
    const kind = m.style === 'police' ? 'cop' : 'civ';
    const drv = new Ped(kind, v.x, v.y);
    drv.ai = newPedAI(drv);
    if (kind === 'cop') drv.ai.car = v;
    this.peds.push(drv);
    this.enterVehicle(drv, v, true);
    return v;
  }

  private spawnAround(dt: number) {
    this.spawnT -= dt;
    if (this.spawnT > 0) return;
    this.spawnT = 0.15;
    const { x: px, y: py } = this.playerPos;
    const w = this.world;
    let traffic = 0, parked = 0, peds = 0;
    for (const v of this.vehicles) {
      if (v.persistent || v.driver === this.player) continue;
      if (v.ai && v.driver) traffic++;
      else if (!v.driver) parked++;
    }
    for (const p of this.peds) if (!p.dead && !p.vehicle && !p.persistent && p.kind === 'civ') peds++;
    // populate a ring just outside the visible area, so a wide zoom isn't empty at the edges
    const spanFactor = clamp(this.cam.viewSpan / 110, 0.8, 2.4);
    const reach = this.cam.reach(px, py);

    if (traffic < 30 * Math.sqrt(spanFactor)) {
      const a = rand(0, Math.PI * 2), r = rand(Math.max(80, reach * 0.5), Math.max(210, reach + 80));
      const x = px + Math.cos(a) * r, y = py + Math.sin(a) * r;
      if (w.inBounds(x, y, 10) && !this.cam.visible(x, y, 12)) {
        const hit = w.nearestEdge(x, y, 30, EF.AI);
        if (hit && !this.cam.visible(hit.x, hit.y, 10)) {
          const e = hit.edge;
          const dir: 1 | -1 = e.oneway ? 1 : chance(0.5) ? 1 : -1;
          this.spawnTraffic(e, dir, dir > 0 ? hit.s : e.len - hit.s);
        }
      }
    }
    if (parked < 24 * Math.sqrt(spanFactor)) {
      const a = rand(0, Math.PI * 2), r = rand(Math.max(50, reach * 0.5), Math.max(170, reach + 60));
      const x = px + Math.cos(a) * r, y = py + Math.sin(a) * r;
      if (w.inBounds(x, y, 10) && !this.cam.visible(x, y, 8)) {
        const hit = w.nearestEdge(x, y, 25, EF.CAR, (e) => e.type >= RT.TERTIARY && e.type <= RT.SERVICE && e.len > 12 && !(e.flags & EF.BRIDGE));
        if (hit) {
          const e = hit.edge;
          const side = e.oneway || chance(0.5) ? 1 : -1;
          const off = side * Math.max(0.6, e.width / 2 - 1.05);
          const tx = hit.tx * side, ty = hit.ty * side;
          const ppx = hit.x - hit.ty * off, ppy = hit.y + hit.tx * off;
          if (!this.vehicles.some((u) => Math.hypot(u.x - ppx, u.y - ppy) < 6.5) && !w.insideBuilding(ppx, ppy) && !this.cam.visible(ppx, ppy, 6)) {
            const v = this.spawnVehicle(weightedModel(PARKED_MODELS, 'parked'), ppx, ppy, Math.atan2(ty, tx));
            v.tag = 'parked';
          }
        }
      }
    }
    if (peds < 55 * spanFactor) {
      const a = rand(0, Math.PI * 2), r = rand(Math.max(35, reach * 0.5), Math.max(120, reach + 30));
      const x = px + Math.cos(a) * r, y = py + Math.sin(a) * r;
      if (w.inBounds(x, y, 10) && !this.cam.visible(x, y, 3)) {
        const hit = w.nearestEdge(x, y, 25, EF.WALK, (e) => (e.flags & EF.SIDEWALK) !== 0 || e.type === RT.PEDESTRIAN || e.type === RT.FOOTWAY || e.type === RT.LIVING || e.type === RT.PATH);
        if (hit) {
          const p = this.spawnPedAt('civ', hit.x, hit.y);
          attachToWalkway(this, p);
          const ai = p.ai!;
          const pt = w.edgePoint(ai.edge!, ai.dir, ai.s, ai.edge!.flags & EF.SIDEWALK ? ai.side * (ai.edge!.width / 2 + 1.3) : 0, { x: 0, y: 0, tx: 0, ty: 0 });
          if (w.insideBuilding(pt.x, pt.y) || w.isWater(pt.x, pt.y)) this.despawnPed(p);
          else { p.x = pt.x; p.y = pt.y; }
        }
      }
    }
  }

  private despawnFar() {
    const { x: px, y: py } = this.playerPos;
    const reach = this.cam.reach(px, py);
    const farCar = Math.max(300, reach + 120), farParked = Math.max(240, reach + 90), farPed = Math.max(175, reach + 60);
    for (let i = this.vehicles.length - 1; i >= 0; i--) {
      const v = this.vehicles[i];
      if (v.persistent || v.driver === this.player || this.police.units.has(v)) continue;
      const d = Math.hypot(v.x - px, v.y - py);
      if (d > (v.tag === 'parked' ? farParked : farCar) || (v.wreck && d > 160 && !this.cam.visible(v.x, v.y, 20))) this.removeVehicle(v);
    }
    for (let i = this.peds.length - 1; i >= 0; i--) {
      const p = this.peds[i];
      if (p === this.player || p.persistent || p.vehicle) continue;
      const d = Math.hypot(p.x - px, p.y - py);
      if (d > farPed || (p.dead && p.deadT > 50 && !this.cam.visible(p.x, p.y, 5))) this.peds.splice(i, 1);
    }
  }

  // ------------------------------------------------------------------ vehicles & occupants
  enterVehicle(p: Ped, v: Vehicle, instant = false) {
    const old = v.driver;
    if (old && old !== p) {
      this.exitVehicle(old);
      if (p === this.player) {
        this.stats.carsStolen++;
        this.crime('carjack', v.x, v.y);
        if (old.kind === 'cop') this.crime('hitCop', v.x, v.y);
        if (old.ai) {
          if (old.kind === 'gang' || (old.kind === 'civ' && chance(0.18))) {
            old.ai.state = 'attack';
            old.ai.target = p;
            old.hostile = true;
          } else panic(old, v.x, v.y, rand(4, 7));
        }
      }
    } else if (p === this.player && v.tag === 'parked') {
      this.stats.carsStolen++;
      if (this.police.witnessed(v.x, v.y, 30)) this.crime('theft', v.x, v.y);
    }
    p.vehicle = v;
    v.driver = p;
    p.vx = p.vy = 0;
    if (v.tag === 'parked') v.tag = '';
    if (p === this.player) {
      v.ai = null;
      v.persistent = false;
      v.siren = false;
      if (!instant) this.sfx('door', 0.6);
      this.say(v.model.name, '#e8d9a8', 2);
    } else if (p.kind === 'cop' && v.model.style === 'police' && this.police.level === 0 && !v.ai) {
      Police.resumePatrol(this, v);
    }
  }

  exitVehicle(p: Ped) {
    const v = p.vehicle;
    if (!v) return;
    v.driver = null;
    p.vehicle = null;
    // driver's door is on the left in Germany
    const c = Math.cos(v.h), s = Math.sin(v.h);
    const side = v.model.W / 2 + 0.55;
    const spots: [number, number][] = [
      [v.x + s * side, v.y - c * side],
      [v.x - s * side, v.y + c * side],
      [v.x + c * (v.model.L / 2 + 0.7), v.y + s * (v.model.L / 2 + 0.7)],
      [v.x - c * (v.model.L / 2 + 0.7), v.y - s * (v.model.L / 2 + 0.7)],
    ];
    let spot = spots[0];
    for (const sp of spots) if (!this.world.insideBuilding(sp[0], sp[1])) { spot = sp; break; }
    p.x = spot[0];
    p.y = spot[1];
    p.h = v.h - Math.PI / 2;
    p.vx = v.vx * 0.6;
    p.vy = v.vy * 0.6;
    if (v.speed > 7) {
      p.knock = 0.6;
      damagePed(this, p, v.speed * 1.2, null);
    }
    v.throttle = 0;
    v.steer = 0;
    v.handbrake = false;
    v.siren = v.siren && v.model.style === 'police';
    if (p === this.player) this.sfx('door', 0.5);
  }

  // ------------------------------------------------------------------ crimes, damage, deaths
  crime(c: Crime, x: number, y: number) {
    if (this.state !== 'play') return;
    this.police.report(c, x, y);
  }

  crimeShots(x: number, y: number) {
    if (this.shotsT > 0) return;
    this.shotsT = 1.2;
    this.crime('shots', x, y);
  }

  crimeVehicle(v: Vehicle) {
    this.stats.carsDestroyed++;
    this.crime(v.model.style === 'police' || v.model.style === 'swat' ? 'copCar' : 'wreck', v.x, v.y);
  }

  noise(x: number, y: number, r: number, src: Ped | null) {
    for (const p of this.peds) {
      if (p === src || p.dead || p.vehicle || !p.ai) continue;
      if (Math.abs(p.x - x) > r || Math.abs(p.y - y) > r) continue;
      if (Math.hypot(p.x - x, p.y - y) < r) panic(p, x, y);
    }
    // drivers nearby speed away
    for (const v of this.vehicles) {
      if (!v.ai || v.ai.mode !== 'cruise' || !v.driver || v.driver.kind !== 'civ') continue;
      if (Math.hypot(v.x - x, v.y - y) < r * 0.6 && chance(0.5)) v.ai.mode = 'flee';
    }
  }

  pedHurt(p: Ped, src: Ped | null) {
    if (!src || !p.ai) return;
    if (src === this.player) {
      if (p.kind === 'cop' || p.kind === 'swat') this.crime('hitCop', p.x, p.y);
      else this.crime('assault', p.x, p.y);
    }
    if (p.kind === 'gang' || p.kind === 'guard' || (p.kind === 'civ' && chance(0.12))) {
      p.ai.state = 'attack';
      p.ai.target = src;
      p.hostile = true;
    } else if (p.kind !== 'cop' && p.kind !== 'swat') panic(p, src.x, src.y);
  }

  killPed(p: Ped, src: Ped | null) {
    if (p.dead) return;
    p.dead = true;
    p.deadT = 0;
    p.burning = 0;
    p.vx *= 0.3;
    p.vy *= 0.3;
    this.fx.decal(0, p.x, p.y, rand(0.6, 1.0));
    if (p === this.player) {
      this.wasted();
      return;
    }
    this.sfxAt('scream', p.x, p.y, 0.5);
    if (p.vehicle) {
      const v = p.vehicle;
      this.exitVehicle(p);
      void v;
    }
    if (src === this.player) {
      this.stats.kills++;
      if (p.kind === 'cop' || p.kind === 'swat') {
        this.stats.copsKilled++;
        this.crime('killCop', p.x, p.y);
      } else this.crime('kill', p.x, p.y);
    }
    // drop weapons
    if ((p.kind === 'cop' || p.kind === 'swat' || p.kind === 'gang' || p.kind === 'guard') && chance(0.55)) {
      const kind: PickupKind = p.kind === 'swat' ? 'smg' : p.weapon !== 'fist' && p.weapon in WEAPONS ? (p.weapon as PickupKind) : 'pistol';
      this.pickups.push({ kind, x: p.x + rand(-0.5, 0.5), y: p.y + rand(-0.5, 0.5), respawn: 0, dynamic: true, amount: 12 });
    } else if (chance(0.12)) {
      this.pickups.push({ kind: 'cash', x: p.x, y: p.y, respawn: 0, dynamic: true, amount: Math.round(rand(10, 80)) });
    }
    this.missions.onPedKilled(p, src);
  }

  wasted() {
    if (this.state !== 'play') return;
    this.state = 'wasted';
    this.stateT = 4;
    this.stats.wasted++;
    this.big = { text: 'ERLEDIGT', color: '#ff5a4a', t: 4 };
    this.sfx('wasted', 0.9);
    this.missions.abort('Du bist gestorben.');
  }

  busted() {
    if (this.state !== 'play') return;
    this.state = 'busted';
    this.stateT = 4;
    this.stats.busted++;
    this.big = { text: 'VERHAFTET', color: '#6fb6ff', t: 4 };
    this.sfx('busted', 0.9);
    if (this.player.vehicle) this.exitVehicle(this.player);
    this.missions.abort('Du wurdest verhaftet.');
  }

  private respawn(hospital: boolean) {
    const p = this.player;
    if (p.vehicle) this.exitVehicle(p);
    const poi = hospital ? this.world.nearestPoi(p.x, p.y, POI.HOSPITAL) : this.world.findPoi('Polizeidirektion Dresden') ?? this.world.nearestPoi(p.x, p.y, POI.POLICE);
    let x = poi ? poi.x : p.x, y = poi ? poi.y : p.y;
    const hit = this.world.nearestEdge(x, y, 80, EF.WALK, (e) => (e.flags & EF.SIDEWALK) !== 0 || e.type === RT.FOOTWAY || e.type === RT.PEDESTRIAN);
    if (hit) { x = hit.x; y = hit.y; }
    p.x = x; p.y = y; p.vx = p.vy = 0;
    p.dead = false;
    p.health = 100;
    p.armor = 0;
    p.burning = 0;
    p.knock = 0;
    p.ammo = {};
    p.weapon = 'fist';
    const fee = Math.min(this.money, hospital ? 300 + Math.round(this.money * 0.05) : 500 + Math.round(this.money * 0.1));
    this.money -= fee;
    this.police.clear();
    for (const v of [...this.vehicles]) if (!v.persistent && Math.hypot(v.x - x, v.y - y) < 20 && !v.driver) this.removeVehicle(v);
    this.say(hospital ? `Krankenhausrechnung: ${formatMoney(fee)}` : `Kaution und Strafe: ${formatMoney(fee)} — Waffen beschlagnahmt.`, '#f4ead2', 6);
    this.cam.snap(x, y, this.cam.baseSpan());
    this.state = 'play';
  }

  // ------------------------------------------------------------------ pickups and respray shops
  private placePickups() {
    const r = rng(1906);
    const w = this.world;
    const cands = w.walkEdges.filter((e) => (e.type === RT.FOOTWAY || e.type === RT.PEDESTRIAN || e.type === RT.PATH || e.type === RT.SERVICE) && e.len > 15);
    const total = PICKUP_WEIGHTS.reduce((a, b) => a + b[1], 0);
    const pt = { x: 0, y: 0, tx: 0, ty: 0 };
    let tries = 0;
    while (this.pickups.length < 110 && tries++ < 2000) {
      const e = cands[Math.floor(r() * cands.length)];
      w.edgePoint(e, 1, e.len * r(), 0, pt);
      if (this.pickups.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < 90)) continue;
      if (w.insideBuilding(pt.x, pt.y) || w.isWater(pt.x, pt.y)) continue;
      let pick = r() * total, kind: PickupKind = 'cash';
      for (const [k, wgt] of PICKUP_WEIGHTS) { pick -= wgt; if (pick <= 0) { kind = k; break; } }
      this.pickups.push({ kind, x: pt.x, y: pt.y, respawn: 0 });
    }
    // a starter pistol near the station
    const [sx, sy] = w.fromLatLon(51.04205, 13.7334);
    this.pickups.push({ kind: 'pistol', x: sx, y: sy, respawn: 0 });
  }

  private placeResprays() {
    const w = this.world;
    const spots: [number, number, string][] = [[51.0655, 13.7535, 'Neustadt'], [51.0505, 13.7705, 'Johannstadt'], [51.0565, 13.7155, 'Friedrichstadt'], [51.0395, 13.7520, 'Südvorstadt']];
    for (const [lat, lon, name] of spots) {
      const [x, y] = w.fromLatLon(lat, lon);
      const poi = w.nearestPoi(x, y, POI.CAR_REPAIR);
      const bx = poi && Math.hypot(poi.x - x, poi.y - y) < 700 ? poi.x : x, by = poi && Math.hypot(poi.x - x, poi.y - y) < 700 ? poi.y : y;
      const hit = w.nearestEdge(bx, by, 120, EF.AI);
      if (hit) this.respray.push({ x: hit.x, y: hit.y, name: `Lackiererei ${name}` });
    }
  }

  private collectPickup(p: Pickup) {
    const pl = this.player;
    switch (p.kind) {
      case 'health':
        if (pl.health >= 100) return false;
        pl.health = 100;
        this.say('Erste Hilfe', '#9be39b', 2);
        break;
      case 'armor':
        if (pl.armor >= 100) return false;
        pl.armor = 100;
        this.say('Schutzweste', '#9fd4ff', 2);
        break;
      case 'cash': {
        const n = p.amount ?? Math.round(rand(100, 400) / 10) * 10;
        this.addMoney(n, p.x, p.y);
        break;
      }
      case 'bribe':
        if (this.police.level === 0) return false;
        this.police.drop();
        this.say('Bestechung: Fahndungsstufe gesenkt', '#9fd4ff', 3);
        break;
      default: {
        const id = p.kind as WeaponId;
        giveWeapon(pl, id, p.amount ?? WEAPONS[id].pickupAmmo);
        pl.weapon = id;
        this.say(WEAPONS[id].name, '#f0d27a', 2);
      }
    }
    this.sfx('pickup', 0.6);
    return true;
  }

  // ------------------------------------------------------------------ player control
  private controlPlayer(dt: number) {
    const pl = this.player;
    const inp = this.input;
    if (this.enterCool > 0) this.enterCool -= dt;
    if (pl.fireT > 0) pl.fireT -= dt;
    if (inp.pressed('weaponNext')) this.cycleWeapon(1);
    if (inp.pressed('weaponPrev')) this.cycleWeapon(-1);
    const v = pl.vehicle;
    if (v) {
      v.throttle = inp.throttle();
      v.brake = inp.brakeAxis();
      v.steer = inp.steer();
      v.handbrake = inp.held('handbrake');
      if (inp.pressed('horn')) {
        v.horn = 0.5;
        this.sfx('horn', 0.7);
        if (v.model.style === 'police') v.siren = !v.siren;
        this.noise(v.x, v.y, 14, pl);
      }
      if (inp.pressed('enter') && this.enterCool <= 0) {
        this.enterCool = 0.4;
        this.exitVehicle(pl);
      }
      pl.x = v.x;
      pl.y = v.y;
      return;
    }
    if (pl.knock > 0) return;
    // on foot: screen-relative movement
    const ax = inp.moveX(), ay = inp.moveY();
    const mag = Math.min(1, Math.hypot(ax, ay));
    const walk = inp.held('walk');
    const speed = (walk ? 2.0 : 5.6) * mag;
    if (mag > 0.1) {
      const a = Math.atan2(ay, ax);
      pl.vx += (Math.cos(a) * speed - pl.vx) * Math.min(1, dt * 12);
      pl.vy += (Math.sin(a) * speed - pl.vy) * Math.min(1, dt * 12);
      if (!this.aim.active) pl.h = a;
    } else {
      pl.vx *= Math.exp(-dt * 14);
      pl.vy *= Math.exp(-dt * 14);
    }
    if (this.aim.active) pl.h = Math.atan2(this.aim.y - pl.y, this.aim.x - pl.x);
    if (inp.held('fire')) fire(this, pl, Math.cos(pl.h), Math.sin(pl.h));
    if (inp.pressed('enter') && this.enterCool <= 0) {
      this.enterCool = 0.4;
      let best: Vehicle | null = null, bd = 4.2;
      for (const u of this.vehicles) {
        if (u.dead || u.sink > 0) continue;
        const d = Math.hypot(u.x - pl.x, u.y - pl.y) - u.model.W / 2;
        if (d < bd) { bd = d; best = u; }
      }
      if (best) {
        if (best.speed > 9) this.say('Zu schnell zum Aufspringen!', '#ffb0a0', 1.5);
        else this.enterVehicle(pl, best);
      }
    }
  }

  private cycleWeapon(dir: number) {
    const pl = this.player;
    const owned = WEAPON_ORDER.filter((w) => w === 'fist' || (pl.ammo[w] ?? 0) > 0);
    const i = owned.indexOf(pl.weapon);
    pl.weapon = owned[(i + dir + owned.length) % owned.length];
  }

  // ------------------------------------------------------------------ main update
  update(dt: number) {
    this.time += dt;
    if (this.shotsT > 0) this.shotsT -= dt;
    for (const m of this.messages) m.t -= dt;
    this.messages = this.messages.filter((m) => m.t > 0);
    if (this.banner) { this.banner.t -= dt; if (this.banner.t <= 0) this.banner = null; }
    if (this.big) { this.big.t -= dt; if (this.big.t <= 0) this.big = null; }

    if (this.state === 'play') this.controlPlayer(dt);
    else {
      this.stateT -= dt;
      const v = this.player.vehicle;
      if (v) { v.throttle = 0; v.brake = 1; v.steer = 0; }
      if (this.stateT <= 0) this.respawn(this.state === 'wasted');
    }

    // AI
    for (const v of this.vehicles) {
      if (v.driver && v.driver !== this.player && v.ai && !this.police.units.has(v) && !v.dead) updateTraffic(this, v, dt);
      else if (!v.driver || v.dead) { v.throttle = 0; v.brake = v.driver ? 1 : 0.2; v.steer = 0; v.handbrake = false; }
      if (v.horn > 0) v.horn -= dt;
    }
    this.police.update(dt);
    for (const p of this.peds) if (p !== this.player) updatePed(this, p, dt);

    this.physics(dt);
    updateRockets(this, dt);
    updateFlames(this, dt);
    this.burnAndDamage(dt);

    // pickups
    const pl = this.player;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i];
      if (p.respawn > 0) { p.respawn -= dt; continue; }
      if (this.state !== 'play') continue;
      const reach = pl.vehicle ? 2.6 : 1.2;
      if (Math.abs(pl.x - p.x) < reach && Math.abs(pl.y - p.y) < reach && this.collectPickup(p)) {
        if (p.dynamic) this.pickups.splice(i, 1);
        else p.respawn = 75;
      }
    }
    // respray
    if (this.resprayCool > 0) this.resprayCool -= dt;
    const pv = pl.vehicle;
    if (pv && this.resprayCool <= 0) {
      for (const r of this.respray) {
        if (Math.hypot(pv.x - r.x, pv.y - r.y) < 6 && pv.speed < 8) {
          this.resprayCool = 6;
          if (this.police.level === 0) { this.say(`${r.name}: Komm wieder, wenn die Polizei dich sucht.`, '#e8d9a8', 3); break; }
          if (this.money < 500) { this.say(`${r.name}: Neulackierung kostet 500 €.`, '#ffb0a0', 3); break; }
          this.money -= 500;
          const cols = pv.model.colors.filter((c) => c !== pv.color);
          if (cols.length) pv.color = cols[Math.floor(Math.random() * cols.length)];
          pv.health = Math.max(pv.health, pv.model.health);
          this.police.clear();
          this.sfx('respray', 0.8);
          this.say('Neu lackiert — die Polizei sucht jetzt ein anderes Auto.', '#9fd4ff', 4);
          break;
        }
      }
    }

    this.spawnAround(dt);
    this.despawnFar();
    this.missions.update(dt);
    this.fx.update(dt);
    this.updateArea(dt);
    this.updateCamera(dt);
    this.updateAudio();
    this.input.endFrame();
  }

  private physics(dt: number) {
    const w = this.world;
    const vs = this.vehicles;
    for (const v of vs) {
      if (v.sink >= 1) continue;
      const sub = clamp(Math.ceil((v.speed * dt) / 0.4), 1, 5);
      const h = dt / sub;
      const grass = v.speed > 1 && w.isGrass(v.x, v.y);
      let impact = 0;
      for (let i = 0; i < sub; i++) {
        stepVehicle(v, h, { grass });
        impact = Math.max(impact, collideVehicleWorld(v, w));
      }
      if (impact > 4) this.crash(v, impact, null);
      if (grass && v.speed > 6 && chance(0.3)) this.fx.add(P.Dust, v.x - Math.cos(v.h) * v.model.L * 0.4, v.y - Math.sin(v.h) * v.model.L * 0.4, 0.3, 0, 0, 0.3, 0.8, 0.5);
      // skid marks
      if (v.skid > 0.1 && v.sink === 0) {
        const c = Math.cos(v.h), s = Math.sin(v.h);
        const bx = v.x - c * v.model.L * 0.35, by = v.y - s * v.model.L * 0.35;
        const ox = -s * v.model.W * 0.38, oy = c * v.model.W * 0.38;
        const px = bx - v.vx * dt, py = by - v.vy * dt;
        const a = clamp(v.skid * 0.5, 0.08, 0.45);
        this.fx.skid(px + ox, py + oy, bx + ox, by + oy, a);
        this.fx.skid(px - ox, py - oy, bx - ox, by - oy, a);
        if (v.skid > 0.5 && chance(0.2)) this.fx.add(P.Smoke, bx, by, 0.3, 0, 0, 0.5, 0.6, 0.4, '#bbbbbb');
      }
      // water
      if (w.isWater(v.x, v.y)) {
        if (v.sink === 0) {
          this.fx.splash(v.x, v.y, 26);
          this.sfxAt('splash', v.x, v.y, 0.9);
        }
        v.sink = Math.min(1, v.sink + dt * 0.45);
        v.vx *= Math.exp(-dt * 2.5);
        v.vy *= Math.exp(-dt * 2.5);
        if (chance(0.3)) this.fx.splash(v.x + rand(-1, 1), v.y + rand(-1, 1), 2);
        if (v.sink >= 1) {
          const d = v.driver;
          if (d === this.player) {
            this.exitVehicle(d);
            this.killPed(d, null);
          } else if (d) this.despawnPed(d);
          if (v === this.missions.watchVehicle) this.missions.onVehicleLost(v);
        }
      }
      if (!w.inBounds(v.x, v.y, 2)) {
        v.x = clamp(v.x, 2, w.width - 2);
        v.y = clamp(v.y, 2, w.height - 2);
        v.vx = v.vy = 0;
      }
    }
    // sunk vehicles disappear
    for (let i = vs.length - 1; i >= 0; i--) if (vs[i].sink >= 1 && !vs[i].driver) this.removeVehicle(vs[i]);

    for (let i = 0; i < vs.length; i++)
      for (let j = i + 1; j < vs.length; j++) {
        const a = vs[i], b = vs[j];
        if (a.sink > 0.3 || b.sink > 0.3) continue;
        const imp = collideVehicles(a, b);
        if (imp > 3.5) {
          const pa = this.player.vehicle;
          this.crash(a, imp * (b.model.mass / (a.model.mass + b.model.mass)) * 2, b.driver);
          this.crash(b, imp * (a.model.mass / (a.model.mass + b.model.mass)) * 2, a.driver);
          if (pa === a || pa === b) {
            const other = pa === a ? b : a;
            if (other.model.style === 'police' || other.model.style === 'swat') this.crime('copCar', other.x, other.y);
            if (other.ai && other.driver && other.ai.mode === 'cruise' && chance(0.6)) other.ai.mode = chance(0.25) ? 'flee' : 'stopped';
            if (other.ai && other.ai.mode === 'stopped') setTimeout(() => { if (other.ai && other.ai.mode === 'stopped' && other.driver) other.ai.mode = 'cruise'; }, 4000);
          }
        }
      }

    // pedestrians
    for (const p of this.peds) {
      if (p.vehicle) continue;
      if (p.dead) {
        p.deadT += dt;
        p.vx *= Math.exp(-dt * 5);
        p.vy *= Math.exp(-dt * 5);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        continue;
      }
      stepPed(p, dt, w);
      if (w.isWater(p.x, p.y)) {
        this.fx.splash(p.x, p.y, 10);
        this.sfxAt('splash', p.x, p.y, 0.5);
        if (p === this.player) this.killPed(p, null);
        else { p.dead = true; this.despawnPed(p); }
        continue;
      }
      for (const v of vs) {
        const reach = v.bound + p.r;
        if (Math.abs(v.x - p.x) > reach || Math.abs(v.y - p.y) > reach) continue;
        const c = Math.cos(v.h), s = Math.sin(v.h);
        const rx = p.x - v.x, ry = p.y - v.y;
        const lx = rx * c + ry * s, ly = -rx * s + ry * c;
        const hx = v.model.L / 2 + p.r, hy = v.model.W / 2 + p.r;
        if (Math.abs(lx) > hx || Math.abs(ly) > hy) continue;
        // inside the car's rectangle: push out the short way
        const penX = hx - Math.abs(lx), penY = hy - Math.abs(ly);
        let nx: number, ny: number, pen: number;
        if (penX < penY) { nx = c * Math.sign(lx); ny = s * Math.sign(lx); pen = penX; }
        else { nx = -s * Math.sign(ly); ny = c * Math.sign(ly); pen = penY; }
        p.x += nx * pen;
        p.y += ny * pen;
        const closing = -(v.vx * nx + v.vy * ny) + (p.vx * nx + p.vy * ny);
        if (v.speed > 4.2 && closing < -3) {
          const sp = v.speed;
          p.vx = v.vx * 0.9 + nx * 3;
          p.vy = v.vy * 0.9 + ny * 3;
          p.knock = 1.2;
          const src = v.driver;
          damagePed(this, p, sp * 7, src, nx, ny);
          this.sfxAt('crash_light', p.x, p.y, 0.4);
          if (src === this.player && p.dead) this.crime('runover', p.x, p.y);
          v.vx *= 0.95;
          v.vy *= 0.95;
        } else {
          p.vx += nx * 2;
          p.vy += ny * 2;
        }
      }
    }
  }

  private crash(v: Vehicle, impact: number, other: Ped | null) {
    const dmg = Math.max(0, impact - 4.5) * 2.0 * (100 / Math.max(80, v.model.health * 0.8));
    damageVehicle(this, v, dmg, other);
    this.sfxAt(impact > 12 ? 'crash_heavy' : 'crash_light', v.x, v.y, clamp(impact / 15, 0.25, 1));
    if (impact > 8) this.fx.sparks(v.x + Math.cos(v.h) * v.model.L * 0.45, v.y + Math.sin(v.h) * v.model.L * 0.45, 6);
    if (v === this.player.vehicle) {
      this.cam.addShake(clamp(impact * 0.6, 0, 12));
      if (impact > 22) damagePed(this, this.player, (impact - 22) * 2, null);
    }
  }

  private burnAndDamage(dt: number) {
    for (const v of this.vehicles) {
      if (v.wreck) {
        if (chance(dt * 3)) this.fx.smoke(v.x, v.y, 1.5, 1, true);
        continue;
      }
      if (v.health < v.model.health * 0.3 && v.health > 0 && chance(dt * 8)) this.fx.smoke(v.x + Math.cos(v.h) * v.model.L * 0.4, v.y + Math.sin(v.h) * v.model.L * 0.4, 1.2, 1, v.health < v.model.health * 0.15);
      if (v.health <= 0) {
        if (v.burning <= 0) v.burning = rand(3, 5);
        v.burning -= dt;
        if (chance(dt * 30)) this.fx.add(P.Fire, v.x + rand(-1, 1), v.y + rand(-0.6, 0.6), 1.3, rand(-0.3, 0.3), rand(-0.3, 0.3), rand(1, 2.5), rand(0.3, 0.6), rand(0.5, 1));
        if (chance(dt * 6)) this.fx.smoke(v.x, v.y, 2, 1, true);
        if (v.burning <= 0) {
          v.wreck = true;
          v.siren = false;
          const d = v.driver;
          explode(this, v.x, v.y, 5.5, 140, v.lastHitBy);
          if (d) {
            this.exitVehicle(d);
            this.killPed(d, v.lastHitBy);
          }
          this.missions.onVehicleDestroyed(v);
        }
      }
    }
    for (const p of this.peds) {
      if (p.burning <= 0 || p.dead || p.vehicle) continue;
      p.burning -= dt;
      p.health -= 14 * dt;
      if (chance(dt * 20)) this.fx.add(P.Fire, p.x, p.y, 1, rand(-0.3, 0.3), rand(-0.3, 0.3), 1.5, 0.4, 0.4);
      if (p.health <= 0) this.killPed(p, this.player);
    }
  }

  private updateArea(dt: number) {
    this.areaT -= dt;
    if (this.areaT > 0) return;
    this.areaT = 0.6;
    const { x, y } = this.playerPos;
    const { district } = this.world.districtAt(x, y);
    this.street = this.world.streetAt(x, y) ?? '';
    if (district && district !== this.district) {
      const first = !this.district;
      this.district = district;
      if (!first) this.banner = { title: district, sub: this.street, t: 3.2 };
    }
  }

  private updateCamera(dt: number) {
    const pl = this.player;
    const v = pl.vehicle;
    const base = this.cam.baseSpan();
    let span = base;
    let vx = 0, vy = 0, x = pl.x, y = pl.y;
    if (v) {
      vx = v.vx; vy = v.vy; x = v.x; y = v.y;
      span = base * 1.3 + clamp(v.speed * 2.4, 0, 130);
    }
    this.cam.update(dt, x, y, vx, vy, span);
  }

  private updateAudio() {
    const a = this.audio;
    const v = this.player.vehicle;
    if (v && !v.dead) {
      const sp = Math.abs(v.fwdSpeed);
      // simple 4-gear rpm
      const gear = clamp(Math.floor((sp / v.model.maxSpeed) * 4), 0, 3);
      const lo = (gear / 4) * v.model.maxSpeed, hi = ((gear + 1) / 4) * v.model.maxSpeed;
      const rpm = clamp(0.15 + ((sp - lo) / (hi - lo)) * 0.8, 0.1, 1) * (gear === 0 ? 1 : 0.92);
      a.setEngine({ on: true, rpm, throttle: Math.max(v.throttle, v.brake * 0.3), kind: v.model.engine });
      a.setSkid(v.skid);
    } else {
      a.setEngine({ on: false, rpm: 0, throttle: 0, kind: 'car' });
      a.setSkid(0);
    }
    // nearest siren
    let best = Infinity, pan = 0;
    for (const u of this.vehicles) {
      if (!u.siren || u.dead) continue;
      const d = Math.hypot(u.x - this.cam.x, u.y - this.cam.y);
      if (d < best) { best = d; pan = clamp((u.x - this.cam.x) / 80, -1, 1); }
    }
    a.setSiren(best < 220 ? clamp(1 - best / 220, 0, 1) * 0.55 : 0, pan);
    // radio only while driving
    if (this.input.pressed('radio') && v) {
      const n = a.stations.length;
      const cur = a.radioStation;
      const next = cur == null ? 0 : cur + 1 >= n ? null : cur + 1;
      this.radioPref = next;
      a.setRadio(next);
      this.say(next == null ? 'Radio aus' : `Radio: ${a.stations[next]}`, '#d9c8ff', 2.5);
    }
    const wantRadio = v ? this.radioPref : null;
    if (a.radioStation !== wantRadio) a.setRadio(wantRadio);
  }
  radioPref: number | null = 0;

  /** Player's car is near enough to a point. */
  near(x: number, y: number, r: number): boolean {
    const p = this.playerPos;
    return dist(p.x, p.y, x, y) < r;
  }

  /** Utility for missions: heading-aligned road spot. */
  roadSpot(x: number, y: number) {
    return this.world.roadSpotNear(x, y, 120);
  }

  angleTo(x: number, y: number): number {
    const p = this.playerPos;
    return wrapAngle(Math.atan2(y - p.y, x - p.x));
  }
}
