// Story missions, written as generator scripts.
//
// Three original characters hand out jobs at real Dresden locations:
//   K — "Der Kurfürst", an old-school fence in the Altstadt
//   M — Mandy, who runs a bar in the Äußere Neustadt
//   L — Onkel Lutz, a garage owner in Johannstadt
import type { Game } from './game';
import { Vehicle, Ped } from './entities';
import { MODELS } from './models';
import type { PedKind, WeaponId } from './models';
import { EF, RT } from '../map/world';
import type { Edge } from '../map/world';
import { findRoute, nearestCarNode } from '../map/graph';
import { newDriver, planRoute } from './traffic';
import { newPedAI, attachToWalkway } from './peds';
import { giveWeapon } from './weapons';
import { rand } from '../util';

type Script = Generator<void, void, void>;
class MissionFail extends Error {}

interface MissionDef {
  id: string;
  title: string;
  reward: number;
  run: (m: Missions) => Script;
}

export interface Contact {
  id: string;
  letter: string;
  name: string;
  x: number;
  y: number;
  color: string;
  missions: MissionDef[];
  next: number;
}

interface Pt { x: number; y: number }

export class Missions {
  contacts: Contact[] = [];
  active: { def: MissionDef; contact: Contact; gen: Script } | null = null;
  timer: number | null = null;
  timerLabel = '';
  watchVehicle: Vehicle | null = null;
  completed = new Set<string>();
  private spawned: (Ped | Vehicle)[] = [];
  private cooldown = 3;
  dt = 0;
  private killed = new Set<Ped>();
  private destroyed = new Set<Vehicle>();
  private lost = new Set<Vehicle>();
  finished = false;
  /** objective entity followed by the arrow */
  target: Ped | Vehicle | Pt | null = null;

  constructor(readonly game: Game) {
    const g = game;
    const at = (lat: number, lon: number) => g.world.fromLatLon(lat, lon);
    const mk = (id: string, letter: string, name: string, lat: number, lon: number, color: string, missions: MissionDef[]): Contact => {
      const [x, y] = at(lat, lon);
      const hit = g.world.nearestEdge(x, y, 60, EF.WALK, (e) => e.type >= RT.LIVING || (e.flags & EF.SIDEWALK) !== 0);
      return { id, letter, name, x: hit ? hit.x : x, y: hit ? hit.y : y, color, missions, next: 0 };
    };
    this.contacts = [
      mk('K', 'K', 'Der Kurfürst', 51.04995, 13.73905, '#e8b04a', KURFUERST),
      mk('M', 'M', 'Mandy', 51.06735, 13.75335, '#e8708f', MANDY),
      mk('L', 'L', 'Onkel Lutz', 51.05330, 13.76930, '#6fc2a8', LUTZ),
    ];
  }

  get total() {
    return this.contacts.reduce((a, c) => a + c.missions.length, 0);
  }

  // ------------------------------------------------------------------ engine
  update(dt: number) {
    this.dt = dt;
    const g = this.game;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (!this.active) {
      if (g.state !== 'play' || this.cooldown > 0 || g.player.vehicle) return;
      for (const c of this.contacts) {
        if (c.next >= c.missions.length) continue;
        if (Math.hypot(g.player.x - c.x, g.player.y - c.y) < 2.2) {
          this.start(c);
          break;
        }
      }
      return;
    }
    if (this.timer != null) {
      this.timer -= dt;
      if (this.timer <= 0) {
        this.fail('Die Zeit ist abgelaufen!');
        return;
      }
    }
    try {
      const r = this.active.gen.next();
      if (r.done) this.pass();
    } catch (e) {
      if (e instanceof MissionFail) this.fail(e.message);
      else {
        console.error(e);
        this.fail('Auftrag abgebrochen.');
      }
    }
  }

  private start(c: Contact) {
    const def = c.missions[c.next];
    this.active = { def, contact: c, gen: def.run(this) };
    this.game.banner = { title: def.title, sub: `${c.name} · Auftrag ${c.next + 1}/${c.missions.length}`, t: 4 };
    this.game.sfx('mission_start', 0.8);
  }

  private pass() {
    const a = this.active;
    if (!a) return;
    const g = this.game;
    a.contact.next++;
    this.completed.add(a.def.id);
    g.stats.missions++;
    g.addMoney(a.def.reward);
    g.big = { text: 'AUFTRAG ERLEDIGT', color: '#ffd76a', t: 3.5 };
    g.say(`Belohnung: ${a.def.reward.toLocaleString('de-DE')} €`, '#ffd76a', 5);
    g.sfx('mission_pass', 0.9);
    this.cleanup();
    if (this.completed.size === this.total && !this.finished) {
      this.finished = true;
      g.say('Kurfürst, Mandy und Lutz verneigen sich: Elbflorenz gehört dir.', '#ffd76a', 10);
      g.say('Freies Spiel — die Stadt bleibt offen.', '#f4ead2', 10);
    }
  }

  fail(reason: string) {
    if (!this.active) return;
    const g = this.game;
    g.big = { text: 'AUFTRAG GESCHEITERT', color: '#ff6b5a', t: 3.5 };
    g.say(reason, '#ffb0a0', 5);
    g.sfx('mission_fail', 0.9);
    try { this.active.gen.return(); } catch { /* ignore */ }
    this.cleanup();
  }

  abort(reason: string) {
    if (this.active) this.fail(reason);
  }

  private cleanup() {
    this.active = null;
    this.timer = null;
    this.timerLabel = '';
    this.watchVehicle = null;
    this.target = null;
    this.cooldown = 4;
    this.game.markers = [];
    this.game.objective = null;
    for (const e of this.spawned) e.persistent = false;
    this.spawned = [];
    this.killed.clear();
    this.destroyed.clear();
    this.lost.clear();
  }

  onPedKilled(p: Ped, _src: Ped | null) {
    this.killed.add(p);
  }
  onVehicleDestroyed(v: Vehicle) {
    this.destroyed.add(v);
  }
  onVehicleLost(v: Vehicle) {
    this.lost.add(v);
  }

  // ------------------------------------------------------------------ script helpers
  pt(lat: number, lon: number): Pt {
    const [x, y] = this.game.world.fromLatLon(lat, lon);
    return { x, y };
  }

  /** A point on a drivable street near (lat, lon): for destinations reached by car. */
  spot(lat: number, lon: number): Pt {
    const p = this.pt(lat, lon);
    const hit = this.game.world.nearestEdge(p.x, p.y, 250, EF.CAR, (e) => e.type >= RT.TRUNK && e.type <= RT.LIVING && !(e.flags & (EF.BRIDGE | EF.TUNNEL)));
    return hit ? { x: hit.x, y: hit.y } : p;
  }

  say(text: string, color = '#f4ead2', secs = 6) {
    this.game.say(text, color, secs);
  }

  /** The contact speaks. */
  talk(text: string, secs = 7) {
    const c = this.active?.contact;
    this.game.say(c ? `${c.name}: „${text}“` : text, c?.color ?? '#f4ead2', secs);
  }

  check(cond: boolean, reason: string) {
    if (cond) throw new MissionFail(reason);
  }

  *wait(secs: number): Script {
    let t = secs;
    while (t > 0) {
      t -= this.dt;
      yield;
    }
  }

  *until(pred: () => boolean, guard?: () => void): Script {
    while (!pred()) {
      guard?.();
      yield;
    }
  }

  setTarget(t: Ped | Vehicle | Pt | null, marker?: { r: number; color: string; label?: string }) {
    this.target = t;
    this.game.markers = [];
    if (t && marker && !(t instanceof Ped) && !(t instanceof Vehicle)) this.game.markers.push({ x: t.x, y: t.y, r: marker.r, color: marker.color, label: marker.label, pulse: true });
  }

  /** Drive or walk to a point. */
  *goto(p: Pt, r: number, label: string, cond: () => boolean = () => true, guard?: () => void): Script {
    this.setTarget(p, { r, color: '#ffd23f', label });
    yield* this.until(() => this.game.near(p.x, p.y, r) && cond(), guard);
    this.setTarget(null);
  }

  startTimer(secs: number, label = '') {
    this.timer = secs;
    this.timerLabel = label;
  }

  stopTimer() {
    this.timer = null;
  }

  /** Spawn a persistent vehicle on the nearest road; parked at the kerb or in a lane. */
  car(modelId: keyof typeof MODELS, at: Pt, opts: { color?: string; parked?: boolean; driver?: PedKind; goal?: Pt } = {}): Vehicle {
    const g = this.game;
    const w = g.world;
    const ok = (e: Edge) => e.type >= RT.TRUNK && e.type <= RT.LIVING && !(e.flags & (EF.BRIDGE | EF.TUNNEL));
    let hit = w.nearestEdge(at.x, at.y, 150, EF.CAR, ok);
    let dir: 1 | -1 = 1;
    if (hit && opts.goal) {
      // a driven car starts on the carriageway and in the direction that leads to its goal
      const goal = nearestCarNode(w, opts.goal.x, opts.goal.y);
      const tried = new Set<Edge>();
      let best = Infinity;
      let cand: typeof hit | null = hit;
      const first = hit;
      for (let k = 0; k < 10 && cand; k++) {
        tried.add(cand.edge);
        for (const dd of [1, -1] as const) {
          if (cand.edge.oneway && dd < 0) continue;
          const r = findRoute(w, dd > 0 ? cand.edge.b : cand.edge.a, goal, EF.CAR, 40000);
          if (!r) continue;
          const len = r.reduce((a, st) => a + st.edge.len, 0) + (dd > 0 ? cand.edge.len - cand.s : cand.s) + Math.sqrt(cand.d2) * 3;
          if (len < best) { best = len; hit = cand; dir = dd; }
        }
        cand = w.nearestEdge(at.x, at.y, Math.sqrt(first.d2) + 30, EF.CAR, (e) => ok(e) && !tried.has(e));
      }
    }
    let x = at.x, y = at.y, h = 0;
    if (hit) {
      const off = opts.parked ? Math.max(0.6, hit.edge.width / 2 - 1.1) : w.laneOffset(hit.edge, dir, 0);
      const tx = hit.tx * dir, ty = hit.ty * dir;
      x = hit.x - ty * off;
      y = hit.y + tx * off;
      h = Math.atan2(ty, tx);
    }
    // clear the spot
    for (const u of [...g.vehicles]) if (!u.persistent && u.driver !== g.player && Math.hypot(u.x - x, u.y - y) < 7) g.removeVehicle(u);
    const v = g.spawnVehicle(MODELS[modelId], x, y, h, opts.color);
    v.persistent = true;
    if (opts.parked) v.tag = 'parked';
    if (opts.driver) {
      const d = new Ped(opts.driver, x, y);
      d.ai = newPedAI(d);
      d.persistent = true;
      g.peds.push(d);
      g.enterVehicle(d, v, true);
      if (hit) v.ai = newDriver(hit.edge, dir, dir > 0 ? hit.s : hit.edge.len - hit.s);
      this.spawned.push(d);
    }
    this.spawned.push(v);
    return v;
  }

  /** Spawn a persistent pedestrian. */
  ped(kind: PedKind, at: Pt, opts: { weapon?: WeaponId; health?: number; name?: string; hostile?: boolean; state?: 'idle' | 'walk' } = {}): Ped {
    const g = this.game;
    let x = at.x, y = at.y;
    if (g.world.insideBuilding(x, y)) {
      const hit = g.world.nearestEdge(x, y, 60, EF.WALK);
      if (hit) { x = hit.x; y = hit.y; }
    }
    const p = new Ped(kind, x + rand(-0.5, 0.5), y + rand(-0.5, 0.5), rand(0, Math.PI * 2));
    p.ai = newPedAI(p);
    p.ai.state = opts.state ?? 'idle';
    p.persistent = true;
    p.name = opts.name ?? '';
    p.hostile = opts.hostile ?? false;
    if (opts.health) p.health = opts.health;
    if (opts.weapon) giveWeapon(p, opts.weapon, 400);
    if (p.ai.state === 'walk') attachToWalkway(g, p);
    g.peds.push(p);
    this.spawned.push(p);
    return p;
  }

  isDead(p: Ped) {
    return p.dead || this.killed.has(p) || !this.game.peds.includes(p);
  }

  isGone(v: Vehicle) {
    return v.dead || this.destroyed.has(v) || this.lost.has(v) || !this.game.vehicles.includes(v);
  }

  /** Make guards hostile towards the player. */
  provoke(peds: Ped[]) {
    for (const p of peds) {
      if (p.dead || !p.ai) continue;
      p.hostile = true;
      p.ai.state = 'attack';
      p.ai.target = this.game.player;
    }
  }

  /** Send an AI car to a destination along the road graph. */
  driveTo(v: Vehicle, to: Pt, speedFactor = 1) {
    if (!v.ai) return false;
    v.ai.mode = 'goto';
    v.ai.speedFactor = speedFactor;
    return planRoute(this.game, v, v.ai, to.x, to.y, false);
  }

  /** Passenger walks to the player's car and gets in. */
  *pickUpPassenger(p: Ped): Script {
    const g = this.game;
    this.setTarget(p);
    for (;;) {
      this.check(this.isDead(p), 'Dein Fahrgast ist tot.');
      const v = g.player.vehicle;
      const d = Math.hypot(p.x - g.playerPos.x, p.y - g.playerPos.y);
      if (v && d < 14 && v.speed < 2) {
        if (p.ai) { p.ai.state = 'follow'; p.ai.target = g.player; }
        if (d < v.model.W / 2 + 1.6) {
          v.passenger = p;
          p.vehicle = v;
          g.sfx('door', 0.5);
          break;
        }
      } else if (p.ai && p.ai.state === 'follow') p.ai.state = 'idle';
      yield;
    }
    this.setTarget(null);
  }

  dropPassenger(p: Ped) {
    const v = p.vehicle;
    if (!v) return;
    v.passenger = null;
    p.vehicle = null;
    p.x = v.x + Math.sin(v.h) * -(v.model.W / 2 + 0.6);
    p.y = v.y - Math.cos(v.h) * -(v.model.W / 2 + 0.6);
    if (p.ai) attachToWalkway(this.game, p);
    p.persistent = false;
  }
}

// ======================================================================== missions
const KURFUERST: MissionDef[] = [
  {
    id: 'k1', title: 'Porzellan-Express', reward: 2500,
    *run(m) {
      const g = m.game;
      m.talk('Neu in der Stadt? Gut. Neue Gesichter fallen nicht auf.');
      m.talk('Am Hauptbahnhof wartet eine Kiste Porzellan auf dich. Echtes Porzellan. Sehr echt.', 8);
      m.say('Hol die Kiste mit einem Auto ab (gelber Marker).', '#ffd23f');
      const crate = m.spot(51.04225, 13.73565);
      yield* m.goto(crate, 4, 'Kiste', () => !!g.player.vehicle, () => {
        if (g.player.vehicle == null && g.near(crate.x, crate.y, 6)) m.say('Du brauchst ein Auto für die Kiste.', '#ffb0a0', 0.2);
      });
      g.sfx('pickup', 0.7);
      m.talk('Liefer sie zum Antiquariat am Neumarkt. Und fahr wie ein Rentner — das Zeug zerbricht!', 7);
      m.startTimer(150, 'Lieferung');
      let car = g.player.vehicle!;
      let hp = car.health;
      let damage = 0;
      const shop = m.spot(51.05072, 13.74275);
      yield* m.goto(shop, 5, 'Antiquariat', () => !!g.player.vehicle && g.player.vehicle.speed < 6, () => {
        const v = g.player.vehicle;
        if (v && v === car) {
          if (v.health < hp) damage += hp - v.health;
          hp = v.health;
        } else if (v) { car = v; hp = v.health; }
        m.check(damage > 30, 'Das Porzellan ist zu Bruch gegangen.');
        m.timerLabel = `Lieferung · Porzellan ${Math.max(0, 100 - Math.round((damage / 30) * 100))} %`;
      });
      m.stopTimer();
      m.talk('Kein Kratzer. Du hast Talent.', 5);
    },
  },
  {
    id: 'k2', title: 'Der Wagen des Stadtrats', reward: 4000,
    *run(m) {
      const g = m.game;
      m.talk('Ein Stadtrat schuldet mir Geld. Er parkt seinen Kurfürst S immer am Neuen Rathaus.', 8);
      m.talk('Bring mir den Wagen in die Garage in der Friedrichstadt, bei der Yenidze. Heil, bitte.', 8);
      const car = m.car('kurfuerst', m.pt(51.04745, 13.74135), { parked: true, color: '#1d1f22' });
      m.setTarget(car);
      yield* m.until(() => g.player.vehicle === car, () => m.check(m.isGone(car), 'Der Wagen ist hinüber.'));
      g.police.report('copCar', car.x, car.y);
      g.police.heat = Math.max(g.police.heat, 4.2);
      m.say('Alarmanlage! Die Polizei ist unterwegs.', '#ff8f8f');
      m.watchVehicle = car;
      const garage = m.spot(51.05775, 13.72525);
      yield* m.goto(garage, 6, 'Garage', () => g.player.vehicle === car && car.speed < 5, () => {
        m.check(m.isGone(car), 'Der Wagen ist hinüber.');
        if (g.player.vehicle !== car && !m.target) m.setTarget(car);
        else if (g.player.vehicle === car && m.target === car) m.setTarget(garage, { r: 6, color: '#ffd23f', label: 'Garage' });
        m.timerLabel = `Zustand ${Math.round((car.health / car.model.health) * 100)} %`;
        m.check(car.health < car.model.health * 0.6, 'Zu viele Beulen — der Kurfürst will ihn nicht mehr.');
      });
      g.exitVehicle(g.player);
      car.persistent = false;
      g.police.clear();
      m.talk('Wie neu. Fast.', 5);
    },
  },
  {
    id: 'k3', title: 'Ärger an der Semperoper', reward: 7000,
    *run(m) {
      const g = m.game;
      m.talk('Der Holländer verkauft auf meinem Gebiet. Heute Abend trifft er Kunden auf dem Theaterplatz.', 8);
      m.talk('Hier, nimm die. Er hat zwei Leibwächter — und er fährt einen Blitz GT.', 8);
      giveWeapon(g.player, 'pistol', 45);
      g.player.weapon = 'pistol';
      const square = m.pt(51.05462, 13.73655);
      const target = m.ped('target', square, { name: 'Der Holländer', health: 120 });
      target.look = { shirt: '#e67e22', pants: '#20232a', skin: '#f1c9a5', hair: '#c9a15a' };
      const guards = [m.ped('guard', { x: square.x + 3, y: square.y + 2 }, { weapon: 'pistol' }), m.ped('guard', { x: square.x - 3, y: square.y + 1 }, { weapon: 'smg' })];
      const getaway = m.car('blitz', m.pt(51.05505, 13.73815), { parked: true, color: '#f2c200' });
      m.setTarget(target);
      let fleeing = false;
      yield* m.until(() => m.isDead(target), () => {
        const d = Math.hypot(target.x - g.player.x, target.y - g.player.y);
        if (!fleeing && (d < 16 || target.health < 120 || guards.some((p) => p.hostile))) {
          fleeing = true;
          m.provoke(guards);
          m.say('Der Holländer flieht zu seinem Wagen!', '#ffb0a0');
          if (target.ai) { target.ai.state = 'toCar'; target.ai.car = getaway; }
        }
        if (fleeing && target.vehicle === getaway && getaway.ai && getaway.ai.mode !== 'flee') {
          getaway.ai.mode = 'flee';
          getaway.persistent = true;
        }
        if (target.vehicle && !getaway.ai) {
          const hit = g.world.nearestEdge(getaway.x, getaway.y, 40, EF.AI);
          if (hit) { getaway.ai = newDriver(hit.edge, 1, hit.s, 'flee'); }
        }
        if (fleeing) m.check(Math.hypot(target.x - g.playerPos.x, target.y - g.playerPos.y) > 450, 'Der Holländer ist entkommen.');
      });
      m.setTarget(null);
      m.talk('Gute Arbeit. Und jetzt verschwinde, bevor die Polizei kommt.', 6);
      if (g.police.level > 0) {
        m.say('Häng die Polizei ab!', '#9fd4ff');
        yield* m.until(() => g.police.level === 0);
      }
    },
  },
];

const MANDY: MissionDef[] = [
  {
    id: 'm1', title: 'Der letzte Zug', reward: 2000,
    *run(m) {
      const g = m.game;
      m.talk('Mein Cousin Ronny steht an der Pfunds Molkerei und verpasst gleich seinen Zug nach Prag.', 8);
      m.talk('Hol ihn ab und bring ihn zum Hauptbahnhof. Schnell!', 6);
      const ronny = m.ped('passenger', m.pt(51.06395, 13.75935), { name: 'Ronny' });
      ronny.look = { shirt: '#3d8f5a', pants: '#2c3e50', skin: '#f1c9a5', hair: '#7a5230', hat: '#c0392b' };
      m.say('Steig in ein Auto und hol Ronny ab.', '#ffd23f');
      yield* m.pickUpPassenger(ronny);
      m.say('Ronny: „Hauptbahnhof! Der Zug fährt in zweieinhalb Minuten!“', '#9be39b');
      m.startTimer(160, 'Zug nach Prag');
      const station = m.spot(51.04135, 13.73235);
      yield* m.goto(station, 8, 'Hauptbahnhof', () => g.player.vehicle === ronny.vehicle && !!ronny.vehicle && ronny.vehicle.speed < 4, () => {
        m.check(m.isDead(ronny) || (ronny.vehicle != null && ronny.vehicle.dead), 'Ronny hat es nicht geschafft.');
        if (ronny.vehicle && g.player.vehicle !== ronny.vehicle) m.say('Steig wieder ein — Ronny wartet!', '#ffb0a0', 0.2);
      });
      m.stopTimer();
      m.dropPassenger(ronny);
      m.say('Ronny: „Danke, Alter!“', '#9be39b', 4);
    },
  },
  {
    id: 'm2', title: 'Elbhang-Rallye', reward: 4000,
    *run(m) {
      const g = m.game;
      m.talk('Die Jungs aus der Neustadt wetten, dass niemand die Runde unter vier Minuten schafft.', 8);
      m.talk('Albertplatz, rüber zur Waldschlößchenbrücke, Johannstadt, Pirnaischer Platz und zurück. Los!', 8);
      yield* m.until(() => !!g.player.vehicle, () => {
        if (!m.target) m.say('Besorg dir ein Auto.', '#ffd23f', 0.2);
      });
      const cps = [
        m.spot(51.06335, 13.74655), m.spot(51.06445, 13.76045), m.spot(51.06705, 13.77405), m.spot(51.05865, 13.77565),
        m.spot(51.04975, 13.77185), m.spot(51.04655, 13.75555), m.spot(51.04845, 13.74405), m.spot(51.05815, 13.74115),
      ];
      m.startTimer(240, 'Rallye');
      for (let i = 0; i < cps.length; i++) {
        m.timerLabel = `Rallye · Checkpoint ${i + 1}/${cps.length}`;
        yield* m.goto(cps[i], 9, `${i + 1}`, () => !!g.player.vehicle);
        g.sfx('checkpoint', 0.8);
      }
      m.stopTimer();
      m.talk('Rekord! Die Wettschulden gehören dir.', 6);
    },
  },
  {
    id: 'm3', title: 'Rocker-Rache', reward: 5000,
    *run(m) {
      const g = m.game;
      m.talk('Die Rocker vom Alaunplatz haben meine Kneipe zerlegt. Ihr Transporter steht am Bischofsweg.', 8);
      m.talk('Ich will, dass von dem Ding nur Asche übrig bleibt. Hier, die Flinte hat mein Opa im Keller vergessen.', 8);
      giveWeapon(g.player, 'shotgun', 24);
      g.player.weapon = 'shotgun';
      const spot = m.pt(51.06935, 13.75745);
      const van = m.car('transporter', spot, { parked: true, color: '#1a1a1a' });
      van.health = 260;
      const gang = [0, 1, 2, 3].map((i) => m.ped('gang', { x: van.x + Math.cos(i * 1.6) * 4, y: van.y + Math.sin(i * 1.6) * 4 }, { weapon: i % 2 ? 'pistol' : 'fist', hostile: false }));
      m.setTarget(van);
      yield* m.until(() => m.isGone(van), () => {
        if (gang.some((p) => !p.hostile) && Math.hypot(van.x - g.player.x, van.y - g.player.y) < 22) m.provoke(gang);
        if (g.player.vehicle === van) { g.exitVehicle(g.player); m.say('Nicht klauen — zerstören!', '#ffb0a0', 3); }
      });
      m.setTarget(null);
      m.talk('Herrlich. Das Bier geht heute auf mich.', 6);
    },
  },
];

const LUTZ: MissionDef[] = [
  {
    id: 'l1', title: 'Die Rennpappe', reward: 3000,
    *run(m) {
      const g = m.game;
      m.talk('Irgendwelche Halunken haben meine Rennpappe geklaut. Baujahr 1974, Originallack!', 8);
      m.talk('Sie steht vorm Palais im Großen Garten. Bring sie heim — mit mindestens 70 Prozent Blech.', 8);
      const car = m.car('rennpappe', m.pt(51.03895, 13.76215), { parked: true, color: '#9fb9cb' });
      const thieves = [m.ped('gang', { x: car.x + 3, y: car.y - 2 }, { weapon: 'fist' }), m.ped('gang', { x: car.x - 2, y: car.y + 3 }, { weapon: 'pistol' })];
      m.setTarget(car);
      yield* m.until(() => g.player.vehicle === car, () => {
        m.check(m.isGone(car), 'Die Rennpappe ist Schrott.');
        if (Math.hypot(car.x - g.player.x, car.y - g.player.y) < 15) m.provoke(thieves);
      });
      m.watchVehicle = car;
      const garage = m.spot(51.05345, 13.76885);
      yield* m.goto(garage, 6, 'Lutz’ Werkstatt', () => g.player.vehicle === car && car.speed < 5, () => {
        m.check(m.isGone(car), 'Die Rennpappe ist Schrott.');
        m.check(car.health < car.model.health * 0.7, 'Zu viele Beulen — Lutz weint.');
        m.timerLabel = `Blech ${Math.round((car.health / car.model.health) * 100)} %`;
        if (g.player.vehicle !== car && m.target !== car) m.setTarget(car);
        else if (g.player.vehicle === car && m.target === car) m.setTarget(garage, { r: 6, color: '#ffd23f', label: 'Werkstatt' });
      });
      g.exitVehicle(g.player);
      m.talk('Mein Schätzchen! Komm, ich zeig dir was Größeres.', 6);
    },
  },
  {
    id: 'l2', title: 'Blaulicht', reward: 6000,
    *run(m) {
      const g = m.game;
      m.talk('Ich hab einen Käufer für einen Funkstreifenwagen. Frag nicht.', 6);
      m.talk('Vor der Polizeidirektion an der Schießgasse steht einer. Bring ihn mir.', 8);
      const car = m.car('polizei', m.pt(51.05045, 13.74445), { parked: true });
      m.setTarget(car);
      yield* m.until(() => g.player.vehicle === car, () => m.check(m.isGone(car), 'Der Streifenwagen ist zerstört.'));
      g.police.heat = Math.max(g.police.heat, 9.5);
      m.say('Jede Streife der Stadt sucht dich jetzt!', '#ff8f8f');
      m.watchVehicle = car;
      const garage = m.spot(51.05345, 13.76885);
      yield* m.goto(garage, 6, 'Werkstatt', () => g.player.vehicle === car && car.speed < 5, () => {
        m.check(m.isGone(car), 'Der Streifenwagen ist zerstört.');
        if (g.player.vehicle !== car && m.target !== car) m.setTarget(car);
        else if (g.player.vehicle === car && m.target === car) m.setTarget(garage, { r: 6, color: '#ffd23f', label: 'Werkstatt' });
      });
      g.exitVehicle(g.player);
      car.persistent = false;
      g.removeVehicle(car);
      g.police.clear();
      m.talk('Rolltor zu. Die finden hier gar nichts.', 6);
    },
  },
  {
    id: 'l3', title: 'Das Blaue Wunder', reward: 15000,
    *run(m) {
      const g = m.game;
      m.talk('Der große Coup: Ein Geldtransporter fährt gleich von der Uniklinik Richtung Blaues Wunder.', 8);
      m.talk('Wenn er über die Brücke ist, ist er weg. Knack ihn vorher — mit allem, was du hast.', 8);
      giveWeapon(g.player, 'rocket', 6);
      giveWeapon(g.player, 'smg', 120);
      g.player.weapon = 'smg';
      const bridge = m.pt(51.05455, 13.81135);
      const truck = m.car('geldtransporter', m.pt(51.05525, 13.77845), { driver: 'guard', goal: bridge });
      m.driveTo(truck, bridge, 0.9);
      m.watchVehicle = truck;
      m.setTarget(truck);
      m.say('Stoppe den Geldtransporter!', '#ffd23f');
      yield* m.until(() => truck.dead || m.isGone(truck), () => {
        m.check(Math.hypot(truck.x - bridge.x, truck.y - bridge.y) < 25, 'Der Transporter ist übers Blaue Wunder entkommen.');
        if (truck.ai && truck.ai.mode === 'stopped' && !truck.dead) m.driveTo(truck, bridge, 0.9);
        if (truck.health < truck.model.health * 0.8 && truck.ai) truck.ai.speedFactor = 1.4;
      });
      const loot = { x: truck.x, y: truck.y };
      g.pickups.push({ kind: 'cash', x: loot.x + 2, y: loot.y, respawn: 0, dynamic: true, amount: 3000 });
      m.say('Der Transporter ist offen — schnapp dir das Geld!', '#ffd23f');
      m.setTarget(loot, { r: 3, color: '#7ee07e', label: 'Geld' });
      yield* m.until(() => g.near(loot.x + 2, loot.y, 3));
      g.police.heat = Math.max(g.police.heat, 16.5);
      m.say('Häng die Polizei ab und versteck dich!', '#9fd4ff');
      m.setTarget(null);
      yield* m.until(() => g.police.level === 0);
      m.talk('Das war der Coup des Jahrhunderts. Elbflorenz wird noch lange darüber reden.', 8);
    },
  },
];
