// Vehicle catalogue, pedestrian looks and weapons. All names are original.

export type VehicleStyle = 'car' | 'small' | 'sport' | 'van' | 'bus' | 'truck' | 'police' | 'taxi' | 'ambulance' | 'fire' | 'armored' | 'swat' | 'limo';
export type EngineKind = 'small' | 'car' | 'sport' | 'truck';

export interface VehicleModel {
  id: string;
  name: string;
  L: number; // length (m)
  W: number; // width (m)
  mass: number; // kg
  maxSpeed: number; // m/s
  accel: number; // m/s^2 at low speed
  brake: number; // m/s^2
  turn: number; // rad/s at full lock
  grip: number; // lateral grip (1/s)
  health: number;
  engine: EngineKind;
  colors: string[];
  style: VehicleStyle;
  /** relative frequency in ordinary traffic (0 = never spawns randomly) */
  traffic: number;
  /** relative frequency among parked cars */
  parked: number;
}

export const MODELS: Record<string, VehicleModel> = {
  rennpappe: { id: 'rennpappe', name: 'Rennpappe 601', L: 3.55, W: 1.5, mass: 620, maxSpeed: 31, accel: 4.4, brake: 9, turn: 2.7, grip: 7, health: 70, engine: 'small',
    colors: ['#c9d6c4', '#9fb9cb', '#e3d8b0', '#d9a68f', '#b6ca9a', '#ece5d1', '#8fa3b8'], style: 'small', traffic: 3, parked: 4 },
  kombi: { id: 'kombi', name: 'Elbe Kombi', L: 4.6, W: 1.78, mass: 1350, maxSpeed: 46, accel: 6.2, brake: 10, turn: 2.3, grip: 7.5, health: 100, engine: 'car',
    colors: ['#6b7d8f', '#8a8f94', '#a3483d', '#2f4a6b', '#d7d3c8', '#4f6b4a', '#3a3d42'], style: 'car', traffic: 6, parked: 6 },
  spatz: { id: 'spatz', name: 'Spatz', L: 4.05, W: 1.76, mass: 1150, maxSpeed: 48, accel: 7, brake: 10, turn: 2.5, grip: 7.8, health: 90, engine: 'car',
    colors: ['#c0392b', '#2c3e50', '#e7e3da', '#7f8c8d', '#2980b9', '#16a085', '#e3b505', '#8e44ad'], style: 'car', traffic: 8, parked: 7 },
  kurfuerst: { id: 'kurfuerst', name: 'Kurfürst S', L: 5.15, W: 1.92, mass: 1950, maxSpeed: 60, accel: 8.4, brake: 11, turn: 2.1, grip: 8, health: 130, engine: 'car',
    colors: ['#1d1f22', '#3b3f45', '#d9d9d6', '#2a3b55', '#5a2a2a'], style: 'limo', traffic: 2, parked: 2 },
  blitz: { id: 'blitz', name: 'Blitz GT', L: 4.45, W: 1.96, mass: 1350, maxSpeed: 74, accel: 12.5, brake: 13, turn: 2.6, grip: 9.5, health: 90, engine: 'sport',
    colors: ['#d62b2b', '#f2c200', '#1e5bd8', '#151515', '#f4f4f4', '#ff7a00'], style: 'sport', traffic: 1, parked: 1 },
  taxi: { id: 'taxi', name: 'Taxi', L: 4.9, W: 1.86, mass: 1650, maxSpeed: 52, accel: 7.4, brake: 10, turn: 2.2, grip: 7.8, health: 110, engine: 'car',
    colors: ['#efe6c6'], style: 'taxi', traffic: 3, parked: 1 },
  transporter: { id: 'transporter', name: 'Transporter', L: 5.4, W: 2.02, mass: 2400, maxSpeed: 40, accel: 5, brake: 8.5, turn: 1.9, grip: 7, health: 140, engine: 'truck',
    colors: ['#e8e8e4', '#c9cfd3', '#3f5f8a', '#b03a2e', '#e0c24a'], style: 'van', traffic: 3, parked: 2 },
  bus: { id: 'bus', name: 'Stadtbus', L: 12, W: 2.55, mass: 11000, maxSpeed: 23, accel: 2.6, brake: 6, turn: 1.15, grip: 6, health: 300, engine: 'truck',
    colors: ['#f2c300'], style: 'bus', traffic: 1, parked: 0 },
  polizei: { id: 'polizei', name: 'Funkstreife', L: 4.9, W: 1.86, mass: 1650, maxSpeed: 62, accel: 9.5, brake: 12, turn: 2.4, grip: 8.6, health: 140, engine: 'car',
    colors: ['#eef0f2'], style: 'police', traffic: 0.6, parked: 0 },
  rtw: { id: 'rtw', name: 'Rettungswagen', L: 6.2, W: 2.15, mass: 3800, maxSpeed: 44, accel: 5, brake: 9, turn: 1.8, grip: 7, health: 180, engine: 'truck',
    colors: ['#f4f4f0'], style: 'ambulance', traffic: 0.4, parked: 0 },
  feuerwehr: { id: 'feuerwehr', name: 'Löschzug', L: 8.6, W: 2.5, mass: 12000, maxSpeed: 34, accel: 3, brake: 7, turn: 1.3, grip: 6.5, health: 320, engine: 'truck',
    colors: ['#c8241c'], style: 'fire', traffic: 0.25, parked: 0 },
  geldtransporter: { id: 'geldtransporter', name: 'Geldtransporter', L: 5.8, W: 2.15, mass: 4200, maxSpeed: 40, accel: 4.8, brake: 8, turn: 1.8, grip: 7, health: 420, engine: 'truck',
    colors: ['#7d8288'], style: 'armored', traffic: 0, parked: 0 },
  sek: { id: 'sek', name: 'SEK-Wagen', L: 5.6, W: 2.1, mass: 3600, maxSpeed: 52, accel: 7, brake: 10, turn: 2, grip: 8, health: 300, engine: 'truck',
    colors: ['#24324a'], style: 'swat', traffic: 0, parked: 0 },
};

export const TRAFFIC_MODELS = Object.values(MODELS).filter((m) => m.traffic > 0);
export const PARKED_MODELS = Object.values(MODELS).filter((m) => m.parked > 0);

export function weightedModel(list: VehicleModel[], key: 'traffic' | 'parked'): VehicleModel {
  let total = 0;
  for (const m of list) total += m[key];
  let r = Math.random() * total;
  for (const m of list) {
    r -= m[key];
    if (r <= 0) return m;
  }
  return list[0];
}

// ------------------------------------------------------------------ pedestrians
export type PedKind = 'player' | 'civ' | 'cop' | 'swat' | 'gang' | 'target' | 'guard' | 'passenger' | 'contact';

export interface PedLook { shirt: string; pants: string; skin: string; hair: string; hat?: string }

const SHIRTS = ['#c0392b', '#2c3e50', '#e7e3da', '#7f8c8d', '#2980b9', '#16a085', '#d35400', '#8e44ad', '#f1c40f', '#3d5a40', '#b5651d', '#e8a0a8', '#5d6d7e', '#1abc9c'];
const PANTS = ['#2c3e50', '#34495e', '#4a4a4a', '#5d4037', '#1f2a44', '#6d6d6d', '#3b3b3b', '#7a6a53'];
const SKIN = ['#f1c9a5', '#e0ac83', '#c68863', '#8d5a3b', '#f5d6bd', '#d1a07a'];
const HAIR = ['#2b1d14', '#4a3222', '#7a5230', '#c9a15a', '#151515', '#8a8a8a', '#a0522d', '#e6d3a3'];

const pick = <T>(a: T[]) => a[Math.floor(Math.random() * a.length)];

export function randomLook(kind: PedKind): PedLook {
  switch (kind) {
    case 'cop':
      return { shirt: '#2b4a78', pants: '#1d2b44', skin: pick(SKIN), hair: pick(HAIR), hat: '#e9ecef' };
    case 'swat':
      return { shirt: '#1d2531', pants: '#151b24', skin: pick(SKIN), hair: '#111', hat: '#1d2531' };
    case 'gang':
      return { shirt: pick(['#141414', '#2a2a2a', '#4b1f1f']), pants: '#1a1a1a', skin: pick(SKIN), hair: pick(HAIR), hat: Math.random() < 0.4 ? '#141414' : undefined };
    case 'target':
    case 'guard':
      return { shirt: '#20232a', pants: '#20232a', skin: pick(SKIN), hair: pick(HAIR) };
    case 'player':
      return { shirt: '#e8b04a', pants: '#2d3b55', skin: '#e9bf98', hair: '#3a2617' };
    default:
      return { shirt: pick(SHIRTS), pants: pick(PANTS), skin: pick(SKIN), hair: pick(HAIR), hat: Math.random() < 0.08 ? pick(['#7a2e2e', '#2e4a7a', '#d8cfa8']) : undefined };
  }
}

// ------------------------------------------------------------------ weapons
export type WeaponId = 'fist' | 'pistol' | 'smg' | 'shotgun' | 'rocket' | 'flamer';

export interface WeaponDef {
  id: WeaponId;
  name: string;
  rate: number; // seconds between shots
  dmg: number;
  range: number;
  spread: number;
  pellets?: number;
  melee?: boolean;
  projectile?: boolean;
  flame?: boolean;
  pickupAmmo: number;
  noise: number; // radius in which pedestrians panic
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  fist: { id: 'fist', name: 'Fäuste', rate: 0.42, dmg: 14, range: 1.5, spread: 0, melee: true, pickupAmmo: 0, noise: 6 },
  pistol: { id: 'pistol', name: 'Pistole', rate: 0.3, dmg: 30, range: 55, spread: 0.025, pickupAmmo: 30, noise: 45 },
  smg: { id: 'smg', name: 'Maschinenpistole', rate: 0.085, dmg: 15, range: 50, spread: 0.07, pickupAmmo: 120, noise: 55 },
  shotgun: { id: 'shotgun', name: 'Schrotflinte', rate: 0.85, dmg: 17, range: 28, spread: 0.2, pellets: 7, pickupAmmo: 20, noise: 55 },
  rocket: { id: 'rocket', name: 'Raketenwerfer', rate: 1.2, dmg: 200, range: 120, spread: 0, projectile: true, pickupAmmo: 6, noise: 80 },
  flamer: { id: 'flamer', name: 'Flammenwerfer', rate: 0.045, dmg: 4, range: 10, spread: 0.12, flame: true, pickupAmmo: 250, noise: 25 },
};
export const WEAPON_ORDER: WeaponId[] = ['fist', 'pistol', 'smg', 'shotgun', 'flamer', 'rocket'];
