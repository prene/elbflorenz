// Top-down perspective camera hovering above the ground.
//
// A point at ground position (x,y) and height h projects to
//   screen = centre + (p - c) * zoom * Hc / (Hc - h)
// where c is the camera's ground focus and Hc its height. Tall things lean
// away from the screen centre, which gives buildings their 2.5D look.
import { clamp, lerp } from '../util';

export class Camera {
  /** Widest view in metres (rendering and spawning are budgeted for this). */
  static readonly MAX_SPAN = 360;
  x = 0;
  y = 0;
  zoom = 10; // device pixels per metre at ground level
  Hc = 100; // camera height in metres
  W = 1;
  H = 1;
  dpr = 1;
  span = 100; // automatic span: metres across sqrt(W*H) before the player's zoom
  /** Player zoom factor (>1 shows more); the camera eases towards it. */
  userZoom = 1;
  private zoomCur = 1;
  /** Metres actually visible across sqrt(W*H): span x player zoom, capped. */
  viewSpan = 100;
  /** tan of half the field of view; smaller = flatter perspective */
  tanHalf = 0.32;
  private shakeAmp = 0;
  shakeX = 0;
  shakeY = 0;
  // view rect at ground level
  x0 = 0;
  y0 = 0;
  x1 = 0;
  y1 = 0;

  resize(W: number, H: number, dpr: number) {
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    this.recompute();
  }

  /** Metres across the geometric-mean screen size, scaled for small screens. */
  baseSpan(): number {
    const cssMean = Math.sqrt((this.W / this.dpr) * (this.H / this.dpr));
    // phones get a slightly closer camera so sprites stay legible
    return clamp(cssMean / 20, 40, 80);
  }

  snap(x: number, y: number, span: number) {
    this.x = x;
    this.y = y;
    this.span = span;
    this.zoomCur = this.userZoom;
    this.recompute();
  }

  update(dt: number, tx: number, ty: number, vx: number, vy: number, targetSpan: number) {
    // look ahead in the direction of travel
    const lead = 0.55;
    const lx = clamp(vx * lead, -this.viewSpan * 0.28, this.viewSpan * 0.28);
    const ly = clamp(vy * lead, -this.viewSpan * 0.28, this.viewSpan * 0.28);
    const k = 1 - Math.exp(-dt * 4.5);
    this.x = lerp(this.x, tx + lx, k);
    this.y = lerp(this.y, ty + ly, k);
    const kz = 1 - Math.exp(-dt * (targetSpan > this.span ? 0.9 : 0.6));
    this.span = lerp(this.span, targetSpan, kz);
    // the player's zoom responds quickly; the speed-based span eases slowly
    this.zoomCur = lerp(this.zoomCur, this.userZoom, 1 - Math.exp(-dt * 7));
    if (this.shakeAmp > 0.01) {
      this.shakeX = (Math.random() * 2 - 1) * this.shakeAmp * this.dpr;
      this.shakeY = (Math.random() * 2 - 1) * this.shakeAmp * this.dpr;
      this.shakeAmp *= Math.exp(-dt * 7);
    } else {
      this.shakeX = this.shakeY = 0;
    }
    this.recompute();
  }

  addShake(px: number) {
    this.shakeAmp = Math.min(22, this.shakeAmp + px);
  }

  recompute() {
    this.viewSpan = Math.min(this.span * this.zoomCur, Math.max(this.span, Camera.MAX_SPAN));
    this.zoom = Math.sqrt(this.W * this.H) / this.viewSpan;
    this.Hc = this.viewSpan / 2 / this.tanHalf;
    const hw = this.W / 2 / this.zoom, hh = this.H / 2 / this.zoom;
    this.x0 = this.x - hw;
    this.x1 = this.x + hw;
    this.y0 = this.y - hh;
    this.y1 = this.y + hh;
  }

  /** Perspective scale factor for height h (metres). */
  k(h: number): number {
    return this.Hc / (this.Hc - this.hEff(h));
  }

  /**
   * Soft height compression: ordinary buildings keep their true height, towers
   * and domes are squashed towards an asymptote so they never swallow the screen.
   */
  hEff(h: number): number {
    const a = this.Hc * 0.18, b = this.Hc * 0.13;
    return h <= a ? h : a + (h - a) / (1 + (h - a) / b);
  }

  sx(x: number, h = 0): number {
    return this.W / 2 + this.shakeX + (x - this.x) * this.zoom * (h ? this.k(h) : 1);
  }

  sy(y: number, h = 0): number {
    return this.H / 2 + this.shakeY + (y - this.y) * this.zoom * (h ? this.k(h) : 1);
  }

  /** Screen -> ground. */
  toWorldX(sx: number): number {
    return this.x + (sx - this.W / 2) / this.zoom;
  }
  toWorldY(sy: number): number {
    return this.y + (sy - this.H / 2) / this.zoom;
  }

  /** Distance from (x,y) to the farthest corner of the view. */
  reach(x: number, y: number): number {
    const dx = Math.max(Math.abs(this.x0 - x), Math.abs(this.x1 - x));
    const dy = Math.max(Math.abs(this.y0 - y), Math.abs(this.y1 - y));
    return Math.hypot(dx, dy);
  }

  visible(x: number, y: number, margin: number): boolean {
    return x > this.x0 - margin && x < this.x1 + margin && y > this.y0 - margin && y < this.y1 + margin;
  }
}
