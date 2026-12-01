/**
 * charts.js — Gráfico 2D mínimo sobre <canvas> (sin dependencias) con eje Y logarítmico opcional.
 * Se usa para (a) la divergencia de trayectorias (Lyapunov) y (b) la deriva de la energía.
 */
export class LineChart {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} o { yMin, yMax, logY, xLabel, yLabel, color }
   *   Con logY=true, yMin/yMax son los EXPONENTES decimales (p. ej. -9 → 1e-9).
   */
  constructor(canvas, { yMin = -9, yMax = 1, logY = true, xLabel = 't', yLabel = '', color = '#5cc8ff' } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    Object.assign(this, { yMin, yMax, logY, xLabel, yLabel, color });
    this.xs = []; this.ys = []; this.fit = null; this.note = '';
    this._resize();
    new ResizeObserver(() => { this._resize(); this.draw(); }).observe(canvas);
  }

  _resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.w = Math.max(10, r.width); this.h = Math.max(10, r.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** @param {number[]} xs  @param {number[]} ys (valores reales; se toma log10 si logY) */
  setData(xs, ys, fit = null, note = '') {
    this.xs = xs; this.ys = ys; this.fit = fit; this.note = note;
    this.draw();
  }

  draw() {
    const { ctx, w, h } = this;
    const css = getComputedStyle(document.documentElement);
    const grid = css.getPropertyValue('--grid').trim() || 'rgba(255,255,255,.12)';
    const txt = css.getPropertyValue('--muted').trim() || '#9aa7b8';
    const L = 38, R = 8, T = 8, B = 20;
    ctx.clearRect(0, 0, w, h);
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillStyle = txt; ctx.strokeStyle = grid; ctx.lineWidth = 1;

    const xmax = this.xs.length ? Math.max(this.xs[this.xs.length - 1], 1e-9) : 1;
    const px = (x) => L + (x / xmax) * (w - L - R);
    const val = (y) => (this.logY ? Math.log10(Math.max(y, 1e-300)) : y);
    const py = (y) => T + (1 - (val(y) - this.yMin) / (this.yMax - this.yMin)) * (h - T - B);

    // Rejilla horizontal (una línea por década)
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    const step = Math.max(1, Math.round((this.yMax - this.yMin) / 6));
    for (let e = Math.ceil(this.yMin); e <= this.yMax; e += step) {
      const y = T + (1 - (e - this.yMin) / (this.yMax - this.yMin)) * (h - T - B);
      ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
      ctx.fillText(this.logY ? `1e${e}` : String(e), L - 4, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    ctx.fillText(this.xLabel + `  (0 → ${xmax.toFixed(xmax < 10 ? 1 : 0)})`, (L + w - R) / 2, h - 12);

    // Serie
    if (this.xs.length > 1) {
      ctx.strokeStyle = this.color; ctx.lineWidth = 1.4; ctx.beginPath();
      this.xs.forEach((x, i) => {
        const X = px(x), Y = Math.min(h - B, Math.max(T, py(this.ys[i])));
        i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y);
      });
      ctx.stroke();
    }
    // Recta de ajuste exponencial (y = exp(c + λ t)) dibujada sólo en su tramo de validez
    if (this.fit) {
      const { c, lam, t0, t1 } = this.fit;
      ctx.strokeStyle = '#ffd166'; ctx.lineWidth = 2; ctx.setLineDash([6, 4]); ctx.beginPath();
      [t0, t1].forEach((t, i) => {
        const Y = py(Math.exp(c + lam * t));
        i ? ctx.lineTo(px(t), Y) : ctx.moveTo(px(t), Y);
      });
      ctx.stroke(); ctx.setLineDash([]);
    }
    if (this.note) {
      ctx.fillStyle = '#ffd166'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(this.note, L + 6, T + 2);
    }
  }
}

/**
 * Ajuste de ln d(t) = c + λ t en el tramo exponencial: d entre dLow y dHigh.
 * (Descarta el transitorio inicial y la saturación cuando d alcanza el tamaño del sistema.)
 * @returns {{lam:number,c:number,t0:number,t1:number,n:number}|null}
 */
export function fitExponential(ts, ds, dLow, dHigh) {
  let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, t0 = Infinity, t1 = -Infinity;
  for (let i = 0; i < ts.length; i++) {
    if (ds[i] > dLow && ds[i] < dHigh) {
      const x = ts[i], y = Math.log(ds[i]);
      n++; sx += x; sy += y; sxx += x * x; sxy += x * y;
      t0 = Math.min(t0, x); t1 = Math.max(t1, x);
    }
  }
  if (n < 8) return null;
  const den = n * sxx - sx * sx;
  if (Math.abs(den) < 1e-12) return null;
  const lam = (n * sxy - sx * sy) / den;
  const c = (sy - lam * sx) / n;
  return { lam, c, t0, t1, n };
}
