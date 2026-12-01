/**
 * ui.js — Utilidades de interfaz: lista de masas, formato numérico y avisos.
 * No conoce la física: sólo crea controles y notifica cambios mediante callbacks.
 */
export const $ = (id) => document.getElementById(id);

/** Formato compacto para magnitudes que pueden ser ~1e-15 o ~1e3. */
export function fmt(x, digits = 4) {
  if (x === 0 || !Number.isFinite(x)) return String(x);
  const a = Math.abs(x);
  return a < 1e-3 || a >= 1e5 ? x.toExponential(2) : x.toFixed(digits);
}

/** Masas: 1.00, 0.30, 3.0e-3, 1.0e-6… */
export function fmtMass(m) {
  return m >= 0.01 ? m.toFixed(m >= 10 ? 1 : 2) : m.toExponential(1);
}

let toastTimer = null;
export function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

/** Vincula un <input type=range> con su <output>; `map` convierte valor crudo → valor mostrado. */
export function bindRange(input, output, { map = (v) => v, show = (v) => String(v), onInput }) {
  const update = () => {
    const v = map(parseFloat(input.value));
    if (output) output.textContent = show(v);
    return v;
  };
  input.addEventListener('input', () => { const v = update(); onInput && onInput(v); });
  update();
  return { set(raw) { input.value = raw; update(); }, get: () => map(parseFloat(input.value)) };
}

/**
 * Lista de masas: un slider por objeto, en ESCALA LOGARÍTMICA (de 10⁻⁷ a ~30), porque un cometa
 * pesa millones de veces menos que un sol y un slider lineal no podría cubrir ambos.
 * Pulsar el nombre o arrastrar el slider selecciona el objeto.
 */
export class MassList {
  constructor(container, { onChange, onSelect }) {
    this.container = container;
    this.onChange = onChange;
    this.onSelect = onSelect;
    this.rows = [];
  }

  /** @param {{name:string,color:string}[]} metas  @param {ArrayLike<number>} masses */
  build(metas, masses, selected = -1) {
    this.container.innerHTML = '';
    this.rows = [];
    metas.forEach((meta, i) => {
      if (meta.hidden) return;   // fragmentos: se simulan pero no aparecen en la lista
      const row = document.createElement('label');
      row.className = 'row mass-row';
      row.innerHTML = `
        <span class="mass-name" title="Seleccionar"><i class="swatch" style="color:${meta.color}"></i>${meta.name}</span>
        <input type="range" min="-7" max="1.5" step="0.01" value="${Math.log10(masses[i])}" />
        <output>${fmtMass(masses[i])}</output>`;
      const input = row.querySelector('input'), out = row.querySelector('output');
      row.querySelector('.mass-name').addEventListener('click', (e) => { e.preventDefault(); this.onSelect(i); });
      input.addEventListener('pointerdown', () => this.onSelect(i));
      input.addEventListener('input', () => {
        const m = 10 ** parseFloat(input.value);
        out.textContent = fmtMass(m);
        this.onChange(i, m);
      });
      this.container.appendChild(row);
      this.rows[i] = { row, input, out };
    });
    this.highlight(selected);
  }

  setValue(i, m) {
    const r = this.rows[i]; if (!r) return;
    r.input.value = Math.log10(m);
    r.out.textContent = fmtMass(m);
  }

  highlight(sel) { this.rows.forEach((r, i) => { if (r) r.row.classList.toggle('selected', i === sel); }); }
}
