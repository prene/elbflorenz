// Heads-up display, minimap and the full city map, drawn on the game canvas.
import type { Game } from '../game/game';
import type { Overview } from '../render/overview';
import { WEAPONS } from '../game/models';
import { Ped, Vehicle } from '../game/entities';
import { formatMoney, clamp } from '../util';

type Ctx = CanvasRenderingContext2D;
const FONT = '"Barlow Condensed", "Roboto Condensed", "Arial Narrow", system-ui, sans-serif';

export class Hud {
  showFps = false;
  fps = 60;
  private moneyShown = 0;

  constructor(private overview: Overview) {}

  /** Touch controls are showing: keep the HUD out of the thumbs' way. */
  touch = false;

  draw(ctx: Ctx, g: Game, dt: number) {
    const cam = g.cam;
    const d = cam.dpr;
    const W = cam.W, H = cam.H;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const pl = g.player;
    const pad = 16 * d;

    // ---- money (counts up like an odometer)
    this.moneyShown += (g.money - this.moneyShown) * Math.min(1, dt * 6);
    if (Math.abs(g.money - this.moneyShown) < 1) this.moneyShown = g.money;
    text(ctx, formatMoney(Math.round(this.moneyShown)), W - pad, pad + 20 * d, 34 * d, '#ffd76a', 'right', 800);

    // ---- wanted level: five beacons
    const lvl = g.police.level;
    const bs = 22 * d;
    for (let i = 0; i < 5; i++) {
      const x = W - pad - (4 - i) * (bs + 6 * d) - bs / 2, y = pad + 58 * d;
      const on = i < lvl;
      const flash = on && Math.floor(g.time * 4 + i) % 2 === 0;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.arc(x, y, bs / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = on ? (flash ? '#5fb4ff' : '#1f5fe0') : 'rgba(255,255,255,0.14)';
      if (on) { ctx.shadowColor = '#4da3ff'; ctx.shadowBlur = flash ? 14 * d : 4 * d; }
      ctx.beginPath();
      ctx.moveTo(x - bs * 0.32, y + bs * 0.28);
      ctx.lineTo(x - bs * 0.24, y - bs * 0.12);
      ctx.quadraticCurveTo(x, y - bs * 0.46, x + bs * 0.24, y - bs * 0.12);
      ctx.lineTo(x + bs * 0.32, y + bs * 0.28);
      ctx.closePath();
      ctx.fill();
      ctx.shadowBlur = 0;
    }
    if (lvl > 0 && g.police.arrestProgress > 0.05) {
      const w = 140 * d;
      bar(ctx, W - pad - w, pad + 78 * d, w, 6 * d, g.police.arrestProgress, '#6fb6ff');
      text(ctx, 'Festnahme', W - pad - w - 6 * d, pad + 81 * d, 12 * d, '#cfe3ff', 'right', 600);
    }

    // ---- health, armour, weapon
    const hx = pad, hy = pad;
    const bw = 190 * d;
    bar(ctx, hx, hy, bw, 10 * d, clamp(pl.health / 100, 0, 1), pl.health < 30 && Math.floor(g.time * 3) % 2 ? '#ff8a7a' : '#e5473a');
    if (pl.armor > 0) bar(ctx, hx, hy + 14 * d, bw, 6 * d, clamp(pl.armor / 100, 0, 1), '#5aa0ff');
    const wp = WEAPONS[pl.weapon];
    const ammo = wp.melee ? '' : `  ${pl.ammo[pl.weapon] ?? 0}`;
    text(ctx, wp.name + ammo, hx, hy + 40 * d, 20 * d, '#f4ead2', 'left', 700);

    // ---- vehicle and speed
    // With touch controls the thumbs cover the bottom corners, so the speedometer
    // moves under the wanted beacons and the minimap under the weapon.
    const v = pl.vehicle;
    if (v) {
      const kmh = Math.round(Math.abs(v.fwdSpeed) * 3.6);
      const by = this.touch ? pad + 140 * d : H - pad;
      text(ctx, `${kmh}`, W - pad - 48 * d, by - 26 * d, 40 * d, '#f4ead2', 'right', 800);
      text(ctx, 'km/h', W - pad, by - 26 * d, 16 * d, '#c9bfa6', 'right', 600);
      text(ctx, v.model.name, W - pad, by - 2 * d, 15 * d, '#e8d9a8', 'right', 600);
      const hp = clamp(v.health / v.model.health, 0, 1);
      bar(ctx, W - pad - 120 * d, this.touch ? pad + 72 * d : by - 64 * d, 120 * d, 4 * d, hp, hp < 0.3 ? '#ff6a3a' : '#9bd17a');
      if (g.audio.radioStation != null) {
        const radio = `♪ ${g.audio.stations[g.audio.radioStation]}`;
        if (this.touch) text(ctx, radio, hx, hy + 62 * d, 13 * d, '#d9c8ff', 'left', 600);
        else text(ctx, radio, W - pad, by - 78 * d, 13 * d, '#d9c8ff', 'right', 600);
      }
    }

    // ---- minimap with district / street
    const mr = Math.round(clamp(Math.min(W, H) * 0.13, 62 * d, 105 * d));
    const mx = pad + mr;
    const my = this.touch ? hy + (v && g.audio.radioStation != null ? 76 : 58) * d + mr : H - pad - mr - 24 * d;
    this.minimap(ctx, g, mx, my, mr);
    const ty = this.touch ? my + mr + 40 * d : H - pad - 4 * d;
    text(ctx, g.district, mx - mr, ty, 17 * d, '#f4ead2', 'left', 700);
    if (g.street) text(ctx, g.street, mx - mr, ty - 18 * d, 13 * d, '#c9bfa6', 'left', 500);

    // ---- mission timer
    const ms = g.missions;
    if (ms.timer != null || (ms.active && ms.timerLabel)) {
      const t = ms.timer;
      const s = t != null ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '';
      const y = pad + 22 * d;
      if (s) text(ctx, s, W / 2, y, 30 * d, t != null && t < 15 && Math.floor(g.time * 4) % 2 ? '#ff6b5a' : '#f4ead2', 'center', 800);
      if (ms.timerLabel) text(ctx, ms.timerLabel, W / 2, y + (s ? 24 : 0) * d, 14 * d, '#e8d9a8', 'center', 600);
    }

    // ---- banner (district / mission title)
    if (g.banner) {
      const a = clamp(g.banner.t, 0, 1);
      ctx.globalAlpha = a;
      text(ctx, g.banner.title, W / 2, H * 0.2, 38 * d, '#f4ead2', 'center', 800);
      if (g.banner.sub) text(ctx, g.banner.sub, W / 2, H * 0.2 + 30 * d, 17 * d, '#e8d9a8', 'center', 600);
      ctx.globalAlpha = 1;
    }

    // ---- messages
    let my2 = H - pad - 150 * d;
    for (let i = g.messages.length - 1; i >= 0; i--) {
      const m = g.messages[i];
      ctx.globalAlpha = clamp(m.t * 2, 0, 1);
      const lines = wrap(ctx, m.text, Math.min(W * 0.7, 720 * d), 18 * d);
      for (let j = lines.length - 1; j >= 0; j--) {
        text(ctx, lines[j], W / 2, my2, 18 * d, m.color, 'center', 600);
        my2 -= 24 * d;
      }
      my2 -= 4 * d;
    }
    ctx.globalAlpha = 1;

    // ---- big centre text
    if (g.big) {
      const a = clamp(g.big.t * 1.5, 0, 1);
      ctx.globalAlpha = a;
      const sz = Math.min(72 * d, W / 10);
      text(ctx, g.big.text, W / 2, H * 0.42, sz, g.big.color, 'center', 900);
      ctx.globalAlpha = 1;
    }

    if (this.showFps) text(ctx, `${Math.round(this.fps)} fps`, W - pad, H * 0.5, 12 * d, '#9f9', 'right', 600);
  }

  /** Circular north-up minimap. */
  minimap(ctx: Ctx, g: Game, cx: number, cy: number, r: number) {
    const ov = this.overview;
    const p = g.playerPos;
    const metres = 520 + (g.player.vehicle ? clamp(g.player.vehicle.speed * 6, 0, 280) : 0);
    const k = (2 * r) / metres; // screen px per metre
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = '#d9d2c4';
    ctx.fill();
    ctx.clip();
    const s = ov.scale;
    const half = metres / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(ov.canvas, (p.x - half) * s, (p.y - half) * s, metres * s, metres * s, cx - r, cy - r, 2 * r, 2 * r);
    const to = (x: number, y: number): [number, number] => [cx + (x - p.x) * k, cy + (y - p.y) * k];
    const blip = (x: number, y: number, color: string, size: number, edge: boolean, letter?: string) => {
      let [bx, by] = to(x, y);
      const dx = bx - cx, dy = by - cy;
      const dd = Math.hypot(dx, dy);
      if (dd > r - size) {
        if (!edge) return;
        bx = cx + (dx / dd) * (r - size);
        by = cy + (dy / dd) * (r - size);
      }
      ctx.fillStyle = color;
      ctx.strokeStyle = 'rgba(0,0,0,0.7)';
      ctx.lineWidth = 1.5 * g.cam.dpr;
      ctx.beginPath();
      ctx.arc(bx, by, size, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (letter) {
        ctx.fillStyle = '#1b1b1b';
        ctx.font = `800 ${Math.round(size * 1.3)}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(letter, bx, by + size * 0.08);
      }
    };
    const d = g.cam.dpr;
    for (const rs of g.respray) blip(rs.x, rs.y, '#b48cff', 4 * d, false);
    for (const u of g.police.units) blip(u.x, u.y, Math.floor(g.time * 6) % 2 ? '#4da3ff' : '#ff4a4a', 3.5 * d, false);
    if (!g.missions.active) for (const c of g.missions.contacts) if (c.next < c.missions.length) blip(c.x, c.y, c.color, 7 * d, true, c.letter);
    const t = g.missions.target;
    if (t) {
      const tx = t instanceof Ped ? (t.vehicle ? t.vehicle.x : t.x) : t instanceof Vehicle ? t.x : t.x;
      const ty = t instanceof Ped ? (t.vehicle ? t.vehicle.y : t.y) : t instanceof Vehicle ? t.y : t.y;
      blip(tx, ty, Math.floor(g.time * 3) % 2 ? '#ffd23f' : '#ff8a3a', 5.5 * d, true);
    }
    // player arrow
    const h = g.player.vehicle ? g.player.vehicle.h : g.player.h;
    ctx.translate(cx, cy);
    ctx.rotate(h);
    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#1b1b1b';
    ctx.lineWidth = 1.5 * d;
    ctx.beginPath();
    ctx.moveTo(8 * d, 0);
    ctx.lineTo(-6 * d, -5.5 * d);
    ctx.lineTo(-3 * d, 0);
    ctx.lineTo(-6 * d, 5.5 * d);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.lineWidth = 3 * d;
    ctx.strokeStyle = 'rgba(20,20,24,0.8)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
    text(ctx, 'N', cx, cy - r + 10 * d, 11 * d, '#1b1b1b', 'center', 800);
  }

  /** Full-screen map (M). `view` holds the map centre and zoom. */
  drawMap(ctx: Ctx, g: Game, view: { x: number; y: number; z: number }) {
    const cam = g.cam;
    const d = cam.dpr;
    const W = cam.W, H = cam.H;
    const ov = this.overview;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#1b1c20';
    ctx.fillRect(0, 0, W, H);
    // metres -> px
    const k = view.z * d;
    const sx = (x: number) => W / 2 + (x - view.x) * k;
    const sy = (y: number) => H / 2 + (y - view.y) * k;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(ov.canvas, sx(0), sy(0), g.world.width * k, g.world.height * k);
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.lineWidth = 2 * d;
    ctx.strokeRect(sx(0), sy(0), g.world.width * k, g.world.height * k);
    // district names
    for (const p of g.world.places) {
      if (p.l > 0 && view.z < 0.9) continue;
      const fs = (p.l === 0 ? 15 : 11) * d;
      ctx.globalAlpha = p.l === 0 ? 0.9 : 0.7;
      text(ctx, p.n.toUpperCase(), sx(p.x), sy(p.y), fs, '#3a3328', 'center', p.l === 0 ? 800 : 600, 'rgba(255,255,255,0.6)');
    }
    ctx.globalAlpha = 1;
    const mark = (x: number, y: number, color: string, label: string, letter?: string) => {
      const X = sx(x), Y = sy(y);
      ctx.fillStyle = color;
      ctx.strokeStyle = '#1b1b1b';
      ctx.lineWidth = 2 * d;
      ctx.beginPath();
      ctx.arc(X, Y, (letter ? 10 : 6) * d, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (letter) text(ctx, letter, X, Y + 1 * d, 13 * d, '#1b1b1b', 'center', 800);
      if (label) text(ctx, label, X + 14 * d, Y + 1 * d, 13 * d, '#1b1b1b', 'left', 700, 'rgba(255,255,255,0.75)');
    };
    for (const r of g.respray) mark(r.x, r.y, '#b48cff', view.z > 0.5 ? r.name : '');
    for (const c of g.missions.contacts) {
      const left = c.missions.length - c.next;
      mark(c.x, c.y, left > 0 ? c.color : '#888', `${c.name}${left > 0 ? ` (${left})` : ' ✓'}`, c.letter);
    }
    const t = g.missions.target;
    if (t) {
      const tx = t instanceof Ped ? (t.vehicle ? t.vehicle.x : t.x) : t.x;
      const ty = t instanceof Ped ? (t.vehicle ? t.vehicle.y : t.y) : t.y;
      mark(tx, ty, '#ffd23f', 'Ziel');
    }
    const p = g.playerPos;
    const h = g.player.vehicle ? g.player.vehicle.h : g.player.h;
    ctx.save();
    ctx.translate(sx(p.x), sy(p.y));
    ctx.rotate(h);
    ctx.fillStyle = Math.floor(g.time * 3) % 2 ? '#ffffff' : '#ffd76a';
    ctx.strokeStyle = '#1b1b1b';
    ctx.lineWidth = 2 * d;
    ctx.beginPath();
    ctx.moveTo(12 * d, 0);
    ctx.lineTo(-8 * d, -8 * d);
    ctx.lineTo(-4 * d, 0);
    ctx.lineTo(-8 * d, 8 * d);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // legend
    const pad = 16 * d;
    text(ctx, 'STADTPLAN DRESDEN', pad, pad + 18 * d, 26 * d, '#f4ead2', 'left', 800, 'rgba(0,0,0,0.6)');
    text(ctx, `Missionen: ${g.missions.completed.size}/${g.missions.total}   ·   Pfeiltasten/Ziehen: verschieben · Mausrad/+/−: Zoom · M: zurück`, pad, pad + 44 * d, 13 * d, '#e8d9a8', 'left', 600, 'rgba(0,0,0,0.6)');
    text(ctx, '© OpenStreetMap-Mitwirkende (ODbL)', W - pad, H - pad, 12 * d, '#e8d9a8', 'right', 500, 'rgba(0,0,0,0.6)');
  }
}

function text(ctx: Ctx, s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign, weight: number, outline = 'rgba(12,12,16,0.85)') {
  ctx.font = `${weight} ${Math.round(size)}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(2, size * 0.16);
  ctx.strokeStyle = outline;
  ctx.strokeText(s, x, y);
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
}

function bar(ctx: Ctx, x: number, y: number, w: number, h: number, f: number, color: string) {
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.fillRect(x - 2, y - 2, w + 4, h + 4);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w * f, h);
}

function wrap(ctx: Ctx, s: string, maxW: number, size: number): string[] {
  ctx.font = `600 ${Math.round(size)}px ${FONT}`;
  const words = s.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; }
    else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}
