/**
 * overlay.js — Marcadores HTML sobre la escena 3D, al estilo del «mapa de la nave»:
 * una retícula de esquinas alrededor de cada objeto, su nombre al lado y, para el objeto
 * seleccionado, la distancia al objeto de referencia (el que tiene la cámara centrada) y su velocidad.
 *
 * Son elementos DOM con pointer-events:none, así que nunca estorban al mouse. Cada fotograma se
 * proyecta la posición 3D a píxeles con SceneView.toScreen().
 */
import { TYPE_LABEL } from './scene.js';

export class Overlay {
  constructor(container, view) {
    this.view = view;
    this.root = document.createElement('div');
    this.root.id = 'overlay';
    container.appendChild(this.root);
    this.items = [];   // { el, name, sub, type }
    this.visible = true;
  }

  setVisible(v) { this.visible = v; this.root.style.display = v ? '' : 'none'; }

  /** Reconstruye los marcadores a partir de la lista de metadatos {name,type,color}. */
  build(meta) {
    this.root.textContent = '';
    this.items = meta.map((m) => {
      if (m.hidden) return null;   // sin marcador para los fragmentos
      const el = document.createElement('div');
      el.className = `marker marker-${m.type}`;
      el.style.setProperty('--c', m.color);
      el.innerHTML = '<i class="c tl"></i><i class="c tr"></i><i class="c bl"></i><i class="c br"></i>' +
        '<div class="tag"><b class="name"></b><span class="sub"></span></div>';
      el.querySelector('.name').textContent = m.name;
      this.root.appendChild(el);
      return { el, sub: el.querySelector('.sub'), type: m.type };
    });
  }

  /**
   * @param sys       sistema físico (posiciones, velocidades)
   * @param selected  índice seleccionado (-1 = ninguno)
   * @param hover     índice bajo el mouse (-1 = ninguno)
   * @param ref       índice de referencia para la distancia (-1 = centro de masas)
   */
  update(sys, selected, hover, ref) {
    if (!this.visible) return;
    const p = sys.pos, v = sys.vel;
    for (let i = 0; i < this.items.length; i++) {
      const it = this.items[i];
      if (!it) continue;
      const s = this.view.toScreen(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
      if (!s.ok) { it.el.style.display = 'none'; continue; }
      const size = Math.max(22, 2 * this.view.radiusPx(i) + 14);
      it.el.style.display = '';
      it.el.style.width = it.el.style.height = `${size}px`;
      it.el.style.transform = `translate(${s.x - size / 2}px, ${s.y - size / 2}px)`;
      const isSel = i === selected;
      it.el.classList.toggle('sel', isSel);
      it.el.classList.toggle('hov', i === hover);
      if (isSel) {
        const o = ref >= 0 && ref < sys.n ? [p[3 * ref], p[3 * ref + 1], p[3 * ref + 2]] : sys.centerOfMass();
        const d = Math.hypot(p[3 * i] - o[0], p[3 * i + 1] - o[1], p[3 * i + 2] - o[2]);
        const sp = Math.hypot(v[3 * i], v[3 * i + 1], v[3 * i + 2]);
        it.sub.textContent = `${TYPE_LABEL[it.type]} · d ${d.toFixed(2)} · v ${sp.toFixed(2)}`;
      } else it.sub.textContent = '';
    }
  }
}
