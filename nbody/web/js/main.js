/**
 * main.js — Orquestador: conecta física (physics.js), escenarios (scenarios.js), vista 3D
 * (scene.js), mouse (interaction.js) e interfaz (ui.js, charts.js) en un único bucle de animación.
 *
 *   rAF ──► [si play] sys.advance(dt·pasos)  ──► estelas / gemelo
 *       └─► sincroniza esferas, colas y flechas ──► diagnósticos (E, L, P) ──► render 3D
 *
 * La física avanza en tiempo de SIMULACIÓN (dt × pasos por fotograma), desacoplado de la tasa de
 * refresco: el «tiempo real» lo controlan los sliders de dt y de velocidad.
 *
 * Los objetos (soles, planetas, cometas) viven en dos listas paralelas con el MISMO índice:
 *   this.sys   → física (masa, posición, velocidad)
 *   this.meta  → nombre, tipo y color     (y view.bodies → lo visual)
 */
import { NBodySystem, makePerturbedTwin, phaseDistance } from './physics.js';
import { SCENARIOS, getScenario } from './scenarios.js';
import { SceneView, TYPE_LABEL, TYPE_STYLE } from './scene.js';
import { LineChart, fitExponential } from './charts.js';
import { Interaction } from './interaction.js';
import { Overlay } from './overlay.js';
import { $, fmt, fmtMass, toast, bindRange, MassList } from './ui.js';
import { History, takeSnapshot, sceneToObject, validateScene, encodeScene, decodeScene } from './state.js';

const MAX_BODIES = 24;   // objetos que el usuario puede tener (sin contar fragmentos)
const MAX_TOTAL = 90;    // cuerpos simulados en total, fragmentos incluidos
const STAR_COLORS = ['#ffcf6b', '#ffb347', '#ff8c42', '#9fd3ff', '#fff1c9'];
const PLANET_COLORS = ['#5cc8ff', '#ff6b9d', '#9dff7a', '#c79bff', '#4ddbb4', '#ffa6a6'];
const COMET_COLOR = '#d6f1ff';
const BH_COLOR = '#c8a2ff';

class App {
  constructor() {
    this.view = new SceneView($('stage'));
    this.sys = new NBodySystem();
    this.twin = null;
    this.running = true;
    this.def = null;
    this.meta = [];
    this.selected = 0;
    this.hover = null;
    this.showVectors = true;
    this.arrowMul = 1;
    this.pauseWhileEditing = true;
    this.dragging = false;
    this.editResume = false;
    this.counter = { star: 0, planet: 0, comet: 0, debris: 0, blackhole: 0 };

    this.energyChart = new LineChart($('chart-energy'), { yMin: -16, yMax: 1, logY: true, xLabel: 't', color: '#9be8a8' });
    this.lyapChart = new LineChart($('chart-lyap'), { yMin: -11, yMax: 1, logY: true, xLabel: 't desde el lanzamiento', color: '#ffd9a0' });

    this.overlay = new Overlay($('stage'), this.view);
    this.collisions = false; // fusión inelástica al tocarse
    this.eventId = 0;
    this.realistic = false;
    this.focus = -1;   // objeto en el que está centrada la cámara (-1 = centro de masas)
    this.eta = 0.03;   // tolerancia del paso adaptativo (menor = más preciso en los encuentros cercanos)
    this.hist = new History(4000);   // historial para rebobinar (ver state.js)
    this.histIdx = -1;               // -1 = en vivo; i ≥ 0 = mirando la instantánea i (el «futuro» se descarta al reanudar)
    this._restoring = false;
    this.interaction = new Interaction(this);
    this._buildControls();
    this.loadScenario('figure8');
    this._bindKeys();
    this._loadFromHash();
    window.addEventListener('hashchange', () => this._loadFromHash());
    this.last = performance.now();
    requestAnimationFrame((t) => this._frame(t));
  }

  /** Longitud (en unidades del mundo) que representa una unidad de velocidad en las flechas. */
  get velScale() { return this.velScaleBase * this.arrowMul; }

  // --------------------------------------------------------------------- controles
  _buildControls() {
    // Selector de escenarios agrupado
    const sel = $('scenario');
    const groups = {};
    SCENARIOS.forEach((s) => {
      if (!groups[s.group]) { groups[s.group] = document.createElement('optgroup'); groups[s.group].label = s.group; sel.appendChild(groups[s.group]); }
      const o = document.createElement('option'); o.value = s.id; o.textContent = s.label; groups[s.group].appendChild(o);
    });
    sel.addEventListener('change', () => this.loadScenario(sel.value));

    // Método de cálculo fijo y automático: Yoshida de 4.º orden (simpléctico, conserva muy bien la energía) con paso adaptativo,
    // que se acorta solo en los encuentros cercanos. El paso dt base lo fija cada escenario.
    this.method = 'yoshida4'; this.adaptive = true;

    this.spfCtl = bindRange($('spf'), $('spf-out'), { map: Math.round, show: (v) => `×${v}`, onInput: (v) => { this.spf = v; } });
    this.epsCtl = bindRange($('eps'), $('eps-out'), {
      map: (v) => 10 ** v, show: (v) => v.toExponential(1),
      onInput: (v) => { this.sys.setEps(v); if (this.twin) this.twin.setEps(v); this._rebaseline(); },
    });
    $('lens').addEventListener('change', (e) => this.view.setLens(e.target.checked));
    $('collisions').addEventListener('change', (e) => { this.collisions = e.target.checked; });

    this.trailCtl = bindRange($('trail'), $('trail-out'), { map: Math.round, show: (v) => `${v} pts`, onInput: (v) => this.view.setTrailLength(v) });
    this.vscaleCtl = bindRange($('vscale'), $('vscale-out'), {
      show: (v) => `×${v.toFixed(3)}`,
      onInput: (v) => {
        // Reescala todas las velocidades respecto al valor anterior (cambia la energía cinética)
        this.sys.scaleVelocities(v / this._vscalePrev); this._vscalePrev = v;
        this._relaunchTwin(); this._rebaseline(); this._updateSelCard();
      },
    });
    bindRange($('arrow-scale'), $('arrow-scale-out'), { map: (v) => 10 ** v, show: (v) => `×${v.toFixed(2)}`, onInput: (v) => { this.arrowMul = v; } });
    $('show-vec').addEventListener('change', (e) => { this.showVectors = e.target.checked; });
    $('pause-edit').addEventListener('change', (e) => { this.pauseWhileEditing = e.target.checked; });

    $('btn-play').addEventListener('click', () => this.setRunning(!this.running));
    $('btn-settings').addEventListener('click', () => this.toggleSettings());
    $('settings-close').addEventListener('click', () => this.toggleSettings(false));
    $('hist').addEventListener('input', (e) => this.seekHistory(parseInt(e.target.value, 10)));
    $('btn-save').addEventListener('click', () => this.saveScene());
    $('btn-load').addEventListener('click', () => $('file-scene').click());
    $('btn-link').addEventListener('click', () => this.copyLink());
    $('file-scene').addEventListener('change', (e) => this._readSceneFile(e.target.files[0], e.target));
    $('btn-step').addEventListener('click', () => { this.setRunning(false); this._advanceFrame(); this._updateDiagnostics(); this._updateSelCard(); });
    $('btn-reset').addEventListener('click', () => this.reset());
    $('btn-cam').addEventListener('click', () => this.view.frameCamera());
    $('btn-clear').addEventListener('click', () => this.view.clearTrails());
    $('btn-focus').addEventListener('click', () => this.setFocus(this.selected));
    $('btn-com').addEventListener('click', () => this.setFocus(-1));
    $('btn-map').addEventListener('click', () => this.toggleMap());
    $('labels').addEventListener('change', () => this._applyViewMode());
    $('realistic').addEventListener('change', (e) => this.setRealistic(e.target.checked));
    $('shadows').addEventListener('change', (e) => this.view.setShadows(e.target.checked));
    $('stage').addEventListener('dblclick', (e) => { const h = this.interaction._pick(e); if (h) this.setFocus(h.i); });
    $('follow').addEventListener('change', (e) => { this.follow = e.target.checked; });
    this.follow = true;
    bindRange($('fabric'), $('fabric-out'), { show: (v) => `×${v.toFixed(2)}`, onInput: (v) => { this.view.fabricGain = v; } });
    $('grid').addEventListener('change', (e) => this.view.setGridVisible(e.target.checked));
    $('ghosts').addEventListener('change', (e) => { this.view.showGhosts = e.target.checked; });
    this.view.showGhosts = true;

    $('scenario-desc').addEventListener('click', (e) => e.currentTarget.classList.toggle('open'));
    $('btn-twin').addEventListener('click', () => { this._launchTwin(); toast('Gemelo lanzado con una separación inicial δ₀'); if (!this.running) this.setRunning(true); });
    $('btn-twin-off').addEventListener('click', () => this._removeTwin());
    $('panel-toggle').addEventListener('click', () => document.body.classList.toggle('panel-hidden'));

    // Añadir objetos y acciones sobre el seleccionado
    document.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => this.armAdd(b.dataset.add)));
    $('btn-v0').addEventListener('click', () => this._editSelected(() => this.sys.setBodyState(this.selected, null, [0, 0, 0])));
    $('btn-orbit').addEventListener('click', () => this._editSelected(() => this.applyAutoVelocity(this.selected, { circular: true })));
    $('btn-del').addEventListener('click', () => this.removeBody(this.selected));

    this.massList = new MassList($('mass-sliders'), { onChange: (i, m) => this._setMass(i, m), onSelect: (i) => this.select(i) });
  }

  _bindKeys() {
    window.addEventListener('keydown', (e) => {
      const typing = ['SELECT', 'INPUT', 'TEXTAREA'].includes(e.target.tagName) && e.target.type !== 'range' && e.target.type !== 'checkbox';
      if (typing) return;
      if (e.code === 'Space') { e.preventDefault(); this.setRunning(!this.running); }
      else if (e.key === 'r' || e.key === 'R') this.reset();
      else if (e.key === 'g' || e.key === 'G') this.toggleSettings();
      else if (e.key === ',') this.scrub(-1);
      else if (e.key === '.') this.scrub(1);
      else if (e.key === 'f' || e.key === 'F') this.setFocus(this.selected);
      else if (e.key === 'c' || e.key === 'C') this.setFocus(-1);
      else if (e.key === 'm' || e.key === 'M') this.toggleMap();
      else if (e.key === 'v' || e.key === 'V') this.setRealistic(!this.realistic);
      else if (e.key === 'h' || e.key === 'H') document.body.classList.toggle('panel-hidden');
      else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); this.removeBody(this.selected); }
      else if (e.key === 'Escape') { if (document.body.classList.contains('settings-open')) this.toggleSettings(false); this.interaction.cancelPlacement(); this.onPlacementDone(); }
    });
  }

  toggleSettings(force) {
    const on = force === undefined ? !document.body.classList.contains('settings-open') : force;
    document.body.classList.toggle('settings-open', on);
    $('btn-settings').classList.toggle('armed', on);
  }

  /** Centra la cámara en un objeto (-1 = centro de masas). La cámara lo sigue mientras se mueve. */
  setFocus(i) {
    this.focus = i < this.sys.n ? i : -1;
    this.follow = true; $('follow').checked = true;
    this._updateFocusLabel();
    toast(this.focus < 0 ? 'Cámara en el centro de masas' : `Cámara centrada en ${this.meta[this.focus].name}`);
  }

  /**
   * «Modo realista» (cinemático): sólo hay luz si una estrella la emite; ver SceneView.setRealistic. Pensado para
   * escenas y capturas; el modo normal (por defecto) es el didáctico y no se modifica.
   */
  setRealistic(on) {
    this.realistic = on; $('realistic').checked = on;
    document.body.classList.toggle('realistic', on);
    this.view.setRealistic(on);
    this._applyViewMode();
    const lit = this.meta.some((m) => m.type === 'star' || m.type === 'blackhole');
    toast(on ? (lit ? 'Modo realista: sólo se ve lo que ilumina una estrella' : 'Modo realista: sin estrellas todo queda a oscuras') : 'Modo normal');
  }

  _applyViewMode() { this.overlay.setVisible($('labels').checked && !this.realistic); }

  _updateFocusLabel() { $('focus-name').textContent = this.focus < 0 ? 'CENTRO DE MASAS' : this.meta[this.focus].name.toUpperCase(); }

  toggleMap() {
    const on = !this.view.mapView;
    this.view.setMapView(on);
    $('btn-map').classList.toggle('armed', on);
  }

  setRunning(v) {
    if (v) this._discardFuture();
    this.running = v;
    $('btn-play').querySelector('i').textContent = v ? '❚❚' : '▶';
    $('btn-play').querySelector('span').textContent = v ? 'Pausa' : 'Play';
    const b = $('status-badge'); b.textContent = v ? 'simulando' : 'en pausa'; b.classList.toggle('running', v);
  }

  // --------------------------------------------------------------------- escenarios
  loadScenario(id) { this.loadDef(getScenario(id), id); }

  /** Reinicia: un escenario del selector vuelve a su estado original; una escena cargada, a como se cargó. */
  reset() { if (this.def && this.def.custom) this.loadDef(this.def); else this.loadScenario($('scenario').value); }

  /** Carga una definición de escenario (de scenarios.js o una escena guardada, ver loadSceneObject). */
  loadDef(def, id = def.id) {
    this.def = def;
    if (!def.custom) $('scenario').value = id;
    else if (def.baseId && [...$('scenario').options].some((o) => o.value === def.baseId)) $('scenario').value = def.baseId;
    $('scenario-title').textContent = this.def.label;
    $('scenario-desc').textContent = this.def.description;   // (se completa más abajo si las colisiones están apagadas)
    this.interaction.cancelPlacement(); this.onPlacementDone();

    this.sys = new NBodySystem({ G: this.def.G ?? 1, eps: this.def.eps, c: this.def.c ?? 5 }).load(this.def.bodies.map((b) => ({ ...b, bh: b.type === 'blackhole' })));
    if (this.def.t) this.sys.t = this.def.t;
    this.hist.clear(); this.histIdx = -1;
    this.view.G = this.sys.G; this.view.cLight = this.sys.c;
    this.meta = this.def.bodies.map((b) => (b.hidden ? { name: b.name, type: b.type, color: b.color, hidden: true } : { name: b.name, type: b.type, color: b.color }));
    this.counter = { star: 0, planet: 0, comet: 0, debris: 0, blackhole: 0, ...(this.def.counter || {}) };
    this._removeTwin();

    // Escalas del escenario: masa de referencia y longitud de las flechas de velocidad.
    // Una flecha cuya longitud es 0.45·(radio de vista) corresponde a la velocidad «de referencia»
    // vref = √(G·M_total / radio), del orden de la velocidad orbital típica del sistema.
    const masses = this.def.bodies.map((b) => b.m);
    this.mScale = this.def.mScale ?? Math.max(...masses);
    const Mtot = masses.reduce((a, b) => a + b, 0);
    this.vref = Math.sqrt(Mtot / this.def.viewRadius);
    this.velScaleBase = (0.45 * this.def.viewRadius) / this.vref;
    this.vMax = 4 * this.vref; // tope de seguridad al arrastrar la flecha

    // Parámetros por defecto del escenario → sliders
    this.dt = this.def.dt;
    this.spfCtl.set(this.def.stepsPerFrame); this.spf = this.def.stepsPerFrame;
    this.epsCtl.set(Math.log10(this.def.eps));
    // Escenarios de dinámica pura (1, 2 y 3 cuerpos): los cuerpos son puntos que se atraviesan (colisiones apagadas, para no alterar
    // la solución) y, en los de 3 cuerpos, un integrador preciso de paso adaptativo: así un encuentro cercano conserva la energía
    // (dE ~ 1e-7) en vez de lanzar un cuerpo por error numérico.
    const pure = !this.def.custom && ['1 cuerpo', '2 cuerpos', '3 cuerpos'].includes(this.def.group);
    const three = !this.def.custom && this.def.group === '3 cuerpos';
    this.adaptive = true; this.method = 'yoshida4';
    this.eta = this.def.eta ?? (three ? 0.01 : 0.03);
    this.vscaleCtl.set(1); this._vscalePrev = 1;

    this.view.setBodies(this.def.bodies.map((b) => ({ name: b.name, type: b.type, color: b.color, m: b.m, styleIdx: b.style })), this.def.viewRadius, this.mScale);
    if (this.def.camera) { this.view.camera.position.set(...this.def.camera.pos); this.view.controls.target.set(...this.def.camera.target); this.view.controls.update(); }
    this.view.setTrailLength(this.trailCtl.get());
    this.view.syncMeshes(this.sys);

    this.collisions = this.def.custom ? !!this.def.collisions : !pure;   // cuerpos con tamaño (soles, planetas, agujeros negros): chocan; dinámica pura: puntos
    $('collisions').checked = this.collisions;
    if (pure) $('scenario-desc').textContent += ' (Colisiones desactivadas: aquí los cuerpos son puntos y se atraviesan.)';
    if (this.def.custom && this.def.realistic !== undefined) this.setRealistic(!!this.def.realistic);
    this.focus = -1; this._updateFocusLabel(); $('btn-map').classList.remove('armed');
    this._rebuildMassList();
    this._rebaseline(true);
    this.select(0);
    this.setRunning(true);
    this.view.clearTrails();
    this.view.pushTrailPoints(this.sys);
    toast(`Escenario: ${this.def.label}`);
  }

  // --------------------------------------------------------------------- historial: rebobinar el tiempo
  /** Guarda una instantánea del estado actual (se llama tras cada fotograma simulado y tras cada edición). */
  _recordHistory() {
    if (this._restoring) return;
    this._discardFuture();
    this.hist.push(takeSnapshot(this.sys, this.meta, this.view.bodies.map((b) => b.styleIdx), this.hist.last()));
    this._updateHistUI();
  }

  /** Si estabas mirando el pasado y sigues desde ahí, el «futuro» anterior se descarta (nueva línea temporal). */
  _discardFuture() {
    if (this.histIdx >= 0) { this.hist.truncate(this.histIdx); this.histIdx = -1; this._updateHistUI(); }
  }

  _updateHistUI() {
    const el = $('hist'), n = this.hist.length;
    if (!el) return;
    el.max = String(Math.max(0, n - 1));
    const i = this.histIdx < 0 ? n - 1 : this.histIdx;
    el.value = String(Math.max(0, i));
    const snap = this.hist.at(i);
    $('hist-out').textContent = snap ? `t ${snap.t.toFixed(2)}${this.histIdx >= 0 ? ' ◂' : ''}` : '—';
  }

  /** Lleva la simulación a la instantánea i del historial (cuerpos, masas, posiciones y velocidades). */
  restoreSnapshot(i) {
    const snap = this.hist.at(i);
    if (!snap) return;
    this._restoring = true;
    try {
      const old = this.sys;
      const selName = this.selected >= 0 && this.meta[this.selected] ? this.meta[this.selected].name : null;
      const focName = this.focus >= 0 && this.meta[this.focus] ? this.meta[this.focus].name : null;
      const same = snap.n === old.n && snap.sig === this.meta.map((m) => `${m.name}|${m.type}|${m.color}|${m.hidden ? 1 : 0}`).join(';');
      if (same) {
        old.m.set(snap.m); old.pos.set(snap.pos); old.vel.set(snap.vel); old.accValid = false; old.t = snap.t;
        for (let k = 0; k < snap.n; k++) this.view.setMass(k, snap.m[k]);
      } else {
        const bodies = snap.meta.map((m, k) => ({ m: snap.m[k], r: Array.from(snap.pos.subarray(3 * k, 3 * k + 3)), v: Array.from(snap.vel.subarray(3 * k, 3 * k + 3)), bh: !!snap.bh[k] }));
        this.sys = new NBodySystem({ G: old.G, eps: old.eps, c: old.c }).load(bodies);
        this.sys.t = snap.t;
        this.meta = snap.meta.map((m) => ({ ...m }));
        this.view.rebuildBodies(this.meta.map((m, k) => ({ ...m, m: snap.m[k], styleIdx: snap.styles[k] })));
      }
      this._removeTwin();
      const idx = (name) => (name === null ? -1 : this.meta.findIndex((m) => m.name === name));
      this.focus = idx(focName);
      if (!same) { this._rebuildMassList(); } else this.meta.forEach((m, k) => this.massList.setValue(k, snap.m[k]));
      this.select(idx(selName));
      this._updateFocusLabel();
      this.view.clearTrails(); this.view.pushTrailPoints(this.sys);
      this._rebaseline(true);
      this.view.syncMeshes(this.sys, this.sys.t);
    } finally { this._restoring = false; }
  }

  /** Mueve la barra del historial: pausa y salta a esa instantánea. */
  seekHistory(i) {
    if (i < 0 || i >= this.hist.length) return;
    this.setRunning(false);
    this.histIdx = i === this.hist.length - 1 ? -1 : i;
    this.restoreSnapshot(i);
    this._updateHistUI();
  }

  /** Un paso atrás (−1) o adelante (+1) por el historial; sirve con la simulación en pausa. */
  scrub(d) {
    if (this.running) return;
    const cur = this.histIdx < 0 ? this.hist.length - 1 : this.histIdx;
    const i = Math.max(0, Math.min(this.hist.length - 1, cur + d));
    if (i !== cur) this.seekHistory(i);
  }

  // --------------------------------------------------------------------- guardar / cargar escenas
  saveScene() {
    const obj = sceneToObject(this);
    const slug = String(obj.title).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'escena';
    const blob = new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `${slug}-t${obj.t.toFixed(1)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Escena guardada: ${a.download}`);
  }

  /** Construye un escenario a partir de una escena validada y lo carga (Reiniciar la devuelve a este estado). */
  loadSceneObject(o) {
    const v = validateScene(o);
    if (!v.ok) { toast(`No se pudo cargar la escena: ${v.error}`, 5000); return false; }
    const sc = v.scene;
    this.loadDef({
      id: 'custom', custom: true, baseId: sc.base, label: sc.title, description: 'Escena cargada desde un archivo o un enlace.',
      viewRadius: sc.viewRadius, eps: sc.eps, c: sc.c, G: sc.G, dt: sc.dt, stepsPerFrame: sc.spf, adaptive: sc.adaptive, method: sc.method, eta: sc.eta,
      collisions: sc.collisions, realistic: sc.realistic, mScale: sc.mScale, t: sc.t, counter: sc.counter, camera: sc.camera, bodies: sc.bodies,
    });
    this.setRunning(false);
    toast(`Escena cargada: ${sc.title} (en pausa; pulsa Play)`);
    return true;
  }

  _readSceneFile(file, input) {
    if (!file) return;
    if (file.size > 5e6) { toast('Archivo demasiado grande'); input.value = ''; return; }
    file.text().then((txt) => { let o; try { o = JSON.parse(txt); } catch (e) { toast('El archivo no es JSON válido'); return; } this.loadSceneObject(o); }).finally(() => { input.value = ''; });
  }

  async copyLink() {
    try {
      const code = await encodeScene(sceneToObject(this));
      const url = `${location.href.split('#')[0]}#s=${code}`;
      let copied = false;
      try { await navigator.clipboard.writeText(url); copied = true; } catch (e) { /* sin permiso */ }
      if (!copied) { const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); try { copied = document.execCommand('copy'); } catch (e) { /* nada */ } t.remove(); }
      history.replaceState(null, '', `#s=${code}`);
      const long = url.length > 8000 ? ' · es largo: para compartir mejor guarda el archivo' : '';
      toast(copied ? `Enlace copiado (${url.length} caracteres)${long}` : 'No pude copiar: el enlace está en la barra de direcciones', 4500);
    } catch (e) { toast('No se pudo crear el enlace'); }
  }

  _loadFromHash() {
    const m = /^#s=(.+)$/.exec(location.hash);
    if (!m) return;
    decodeScene(m[1]).then((o) => this.loadSceneObject(o)).catch(() => toast('El enlace de la escena está dañado'));
  }

  _userCount() { return this.meta.reduce((a, m) => a + (m.hidden ? 0 : 1), 0); }

  _rebuildMassList() { this.massList.build(this.meta, this.sys.m, this.selected); this.overlay.build(this.meta); }

  // --------------------------------------------------------------------- selección y edición
  select(i) {
    if (i >= 0 && this.meta[i] && this.meta[i].hidden) i = -1;   // los fragmentos no se seleccionan
    this.selected = i;
    this.view.setSelected(i);
    this.massList.highlight(i);
    this._updateSelCard();
  }

  _updateSelCard() {
    const i = this.selected, s = this.sys;
    if (i < 0 || i >= s.n) return;
    const m = this.meta[i];
    $('sel-name').textContent = m.name;
    $('sel-type').textContent = `(${TYPE_LABEL[m.type]})`;
    $('sel-swatch').style.color = m.color;
    $('sel-speed').textContent = Math.hypot(s.vel[3 * i], s.vel[3 * i + 1], s.vel[3 * i + 2]).toFixed(3);
    $('sel-pos').textContent = [0, 1, 2].map((k) => s.pos[3 * i + k].toFixed(2)).join(', ');
    $('sel-mass').textContent = fmtMass(s.m[i]);
  }

  _setMass(i, m) {
    this.sys.setMass(i, m); this.view.setMass(i, m);
    this._relaunchTwin(); this._rebaseline(); this._updateSelCard();
  }

  /** Aplica un cambio puntual al objeto seleccionado (botones «Velocidad 0», «Órbita circular»). */
  _editSelected(fn) {
    fn();
    this._relaunchTwin(); this._rebaseline(); this._updateSelCard();
  }

  /** El mouse empieza a editar: se pausa (si la casilla está marcada) para que sea fácil apuntar. */
  beginEdit() {
    this.dragging = true;
    this.editResume = this.running && this.pauseWhileEditing;
    if (this.editResume) this.setRunning(false);
  }

  /** El mouse termina: nueva línea base de energía (lo editado cambia E, L), gemelo nuevo y se reanuda. */
  endEdit() {
    this.dragging = false;
    this.view.hidePrediction();
    this._rebaseline(); this._relaunchTwin(); this._updateSelCard();
    this.view.syncMeshes(this.sys);
    if (this.editResume) this.setRunning(true);
    this.editResume = false;
  }

  /** Cada cambio mientras se arrastra: redibuja y recalcula la trayectoria prevista. */
  onEditChange(i) {
    this.view.syncMeshes(this.sys);
    this._updatePrediction(i);
    this._updateSelCard();
  }

  /**
   * Trayectoria prevista del objeto i «si lo soltaras ahora»: se integra una COPIA del sistema (sin
   * fijaciones) con paso adaptativo y se dibuja sólo la ruta de ese objeto. No altera la simulación.
   */
  _updatePrediction(i) {
    const N = 1200, c = this.sys.clone();
    const pts = this._predBuf || (this._predBuf = new Float32Array(1300 * 3));
    const dtMax = this.def.dt * 6;
    const rec = (k) => { pts[3 * k] = c.pos[3 * i]; pts[3 * k + 1] = c.pos[3 * i + 1]; pts[3 * k + 2] = c.pos[3 * i + 2]; };
    rec(0);
    for (let k = 1; k < N; k++) { c.step(c.suggestDt(dtMax, 0.04), 'leapfrog'); rec(k); }
    this.view.setPrediction(pts, N, this.meta[i].color);
  }

  // --------------------------------------------------------------------- añadir / quitar objetos
  armAdd(type) {
    if (this.interaction.placing === type) { this.interaction.cancelPlacement(); this.onPlacementDone(); return; }
    this.interaction.armPlacement(type);
    document.querySelectorAll('[data-add]').forEach((b) => b.classList.toggle('armed', b.dataset.add === type));
    toast(`Haz clic en la escena para colocar un ${TYPE_LABEL[type]}. Arrastra antes de soltar para darle velocidad.`, 4500);
  }

  onPlacementDone() { document.querySelectorAll('[data-add]').forEach((b) => b.classList.remove('armed')); }

  /** Crea un objeto nuevo en `pos`, con la masa típica de su tipo y velocidad 0. Devuelve su índice. */
  addBody(type, pos) {
    if (this._userCount() >= MAX_BODIES) { toast(`Máximo ${MAX_BODIES} objetos`); return -1; }
    const n = ++this.counter[type];
    const palette = type === 'star' ? STAR_COLORS : type === 'planet' ? PLANET_COLORS : type === 'blackhole' ? [BH_COLOR] : [COMET_COLOR];
    const meta = { name: `${TYPE_LABEL[type]} ${n}`, type, color: palette[(n - 1) % palette.length] };
    const m = TYPE_STYLE[type].ref * this.mScale;
    const idx = this.sys.addBody({ m, r: pos, v: [0, 0, 0], bh: type === 'blackhole' });
    this.meta.push(meta);
    this.view.addBodyVisual({ ...meta, m });
    this._rebuildMassList();
    return idx;
  }

  removeBody(i) {
    if (this.interaction.drag || i < 0 || i >= this.sys.n) return;
    if (this.sys.n <= 1) { toast('Debe quedar al menos un objeto'); return; }
    const name = this.meta[i].name;
    this.sys.removeBody(i); this.meta.splice(i, 1); this.view.removeBodyVisual(i);
    if (this.focus === i) this.focus = -1; else if (this.focus > i) this.focus--;
    this._updateFocusLabel();
    this._rebuildMassList();
    this.select(Math.min(i, this.sys.n - 1));
    this._rebaseline(); this._relaunchTwin();
    toast(`${name} eliminado`);
  }

  /**
   * Velocidad sugerida para un objeto recién colocado (o botón «Órbita circular»): perpendicular a la
   * línea que lo une con el Sol que más lo atrae, en el plano de la rejilla, y sumada a la velocidad de
   * ese Sol. Planeta → órbita circular (v = √(G·M/r)); cometa → 55 % de esa velocidad (elipse muy
   * alargada que cae hacia el Sol); Sol nuevo → en reposo.
   */
  applyAutoVelocity(i, { circular = false } = {}) {
    const s = this.sys, type = this.meta[i].type;
    let j = s.dominantAttractor(i, (k) => this.meta[k].type === 'star' || this.meta[k].type === 'blackhole');
    if (j < 0) j = s.dominantAttractor(i);
    if (j < 0 || ((type === 'star' || type === 'blackhole') && !circular)) { s.setBodyState(i, null, [0, 0, 0]); return; }
    const r = [0, 1, 2].map((k) => s.pos[3 * i + k] - s.pos[3 * j + k]);
    const dist = Math.hypot(...r) || 1e-9;
    const rh = r.map((x) => x / dist);
    let t = [-rh[1], rh[0], 0];                          // ẑ × r̂ (sentido antihorario visto desde +z)
    if (Math.hypot(...t) < 1e-6) t = [0, -rh[2], rh[1]]; // r̂ casi vertical: usar x̂ × r̂
    const tl = Math.hypot(...t); t = t.map((x) => x / tl);
    let vc = Math.sqrt((s.G * (s.m[j] + s.m[i])) / dist);
    if (s.bh[j]) vc = Math.sqrt(s.G * s.m[j] * dist) / Math.max(dist - s.horizonRadius(j), 1e-6); // potencial Paczyński–Wiita: v² = GM r/(r−r_s)²
    const f = type === 'comet' && !circular ? 0.55 : 1;
    s.setBodyState(i, null, [0, 1, 2].map((k) => s.vel[3 * j + k] + f * vc * t[k]));
  }



  // --------------------------------------------------------------- agujeros negros
  /**
   * Agujero negro (potencial de Paczyński–Wiita en physics.js; r_s = 2GM/c², ISCO = 3 r_s):
   *   1) CAPTURA: un cuerpo cuyo centro cruza el horizonte (r < r_s) desaparece. El agujero negro gana su masa y su
   *      momento (M' = M+m, V' = (MV+mv)/M'), por lo que r_s CRECE, y el disco se ilumina (destello de acreción).
   *      Si lo que cae es otro agujero negro más pequeño, se fusionan.
   *   2) MAREAS: un cuerpo que entra en el límite de Roche de un fluido  r_t = 2.44·R·(M_BH/m)^(1/3)  (con r > r_s) es DESGARRADO: se
   *      sustituye por una nube de fragmentos con la misma masa y velocidad; la dinámica los estira sola (cizalla
   *      kepleriana) y van cayendo al agujero negro formando una corriente. Una estrella muy ligera frente a un
   *      agujero muy masivo cruza el horizonte antes de llegar a r_t y se traga entera, como en la realidad.
   */
  _handleBlackHoles() {
    const s = this.sys;
    if (!s.bhCount || this.dragging) return;
    for (let guard = 0; guard < 12; guard++) {
      const caps = s.findCaptures();
      if (!caps.length) break;
      this._swallow(caps[0][0], caps[0][1]);
    }
    this._tidalCheck();
  }

  _swallow(b, j) {
    const s = this.sys, mb = s.m[b], mj = s.m[j], M = mb + mj;
    const r = [0, 1, 2].map((k) => (mb * s.pos[3 * b + k] + mj * s.pos[3 * j + k]) / M);
    const v = [0, 1, 2].map((k) => (mb * s.vel[3 * b + k] + mj * s.vel[3 * j + k]) / M);
    const nameB = this.meta[b].name, nameJ = this.meta[j].name, typeJ = this.meta[j].type, rsOld = s.horizonRadius(b);
    s.setMass(b, M); this.view.setMass(b, M); s.setBodyState(b, r, v);
    s.removeBody(j); this.meta.splice(j, 1); this.view.removeBodyVisual(j);
    const bNew = b > j ? b - 1 : b;
    const remap = (x) => (x === j ? bNew : x > j ? x - 1 : x);
    this.selected = remap(this.selected); this.focus = this.focus < 0 ? -1 : remap(this.focus);
    this.view.addAccretionFlare(Math.min(1.6, (typeJ === 'debris' ? 0.05 : 0.25) + 5 * (mj / mb)));
    this._rebuildMassList(); this.select(Math.min(this.selected, s.n - 1)); this._updateFocusLabel();
    this._rebaseline(true); this._relaunchTwin();
    if (typeJ !== 'debris') toast(`${nameB} traga a ${nameJ} · r_s ${rsOld.toFixed(3)} → ${s.horizonRadius(bNew).toFixed(3)}`, 4200);
  }

  _tidalCheck() {
    const s = this.sys;
    for (let b = 0; b < s.n; b++) {
      if (!s.bh[b]) continue;
      const rs = s.horizonRadius(b);
      for (let i = 0; i < s.n; i++) {
        if (i === b || s.bh[i] || this.meta[i].type === 'debris') continue;
        const d = Math.hypot(s.pos[3 * i] - s.pos[3 * b], s.pos[3 * i + 1] - s.pos[3 * b + 1], s.pos[3 * i + 2] - s.pos[3 * b + 2]);
        const R = this.view.bodies[i].radius, rt = 2.44 * R * Math.cbrt(s.m[b] / s.m[i]); // límite de Roche de un fluido: 2.44 R (ρ_BH/ρ)^(1/3)
        if (d < rt && d > 1.05 * rs && MAX_TOTAL - s.n + 1 >= 4) { this._disrupt(b, i, rt); return; }
      }
    }
  }

  _disrupt(b, i, rt) {
    const s = this.sys, R = this.view.bodies[i].radius, mi = s.m[i], name = this.meta[i].name;
    const nFrag = Math.min(MAX_TOTAL - s.n + 1, 9);
    const p0 = [0, 1, 2].map((k) => s.pos[3 * i + k]), v0 = [0, 1, 2].map((k) => s.vel[3 * i + k]);
    const vdisp = 0.25 * Math.sqrt((2 * s.G * mi) / R);           // dispersión interna ~ 25 % de la velocidad de escape del cuerpo
    const rnd = () => { const u = Math.random() * 2 - 1, a = Math.random() * 2 * Math.PI, q = Math.sqrt(1 - u * u); return [q * Math.cos(a), q * Math.sin(a), u]; };
    const offs = [], dv = [];
    for (let f = 0; f < nFrag; f++) {
      const o = rnd().map((x) => x * 0.7 * R * Math.cbrt(Math.random())), d = rnd().map((x) => x * vdisp * Math.random());
      offs.push(o); dv.push(d);
    }
    for (const arr of [offs, dv]) { // media cero: se conservan posición y momento del conjunto
      const mean = [0, 1, 2].map((k) => arr.reduce((a, x) => a + x[k], 0) / nFrag);
      arr.forEach((x) => { for (let k = 0; k < 3; k++) x[k] -= mean[k]; });
    }
    const color = this.meta[i].color;
    s.removeBody(i); this.meta.splice(i, 1); this.view.removeBodyVisual(i);
    const remap = (x) => (x === i ? (b > i ? b - 1 : b) : x > i ? x - 1 : x);
    this.selected = remap(this.selected); this.focus = this.focus < 0 ? -1 : remap(this.focus);
    const grace = { id: ++this.eventId, until: s.t + 0.6 };
    for (let f = 0; f < nFrag; f++) {
      const meta = { name: `Fragmento ${++this.counter.debris}`, type: 'debris', color: '#b5a48e', grace, hidden: true };
      const mf = mi / nFrag;
      s.addBody({ m: mf, r: [0, 1, 2].map((k) => p0[k] + offs[f][k]), v: [0, 1, 2].map((k) => v0[k] + dv[f][k]) });
      this.meta.push(meta); this.view.addBodyVisual({ ...meta, m: mf });
    }
    this.view.addImpact(p0, R, color, 0.9);
    this._rebuildMassList(); this.select(Math.min(Math.max(this.selected, 0), s.n - 1)); this._updateFocusLabel();
    this._rebaseline(true); this._relaunchTwin();
    toast(`Destrucción por marea: ${name} cruza el límite de Roche (${rt.toFixed(2)}) y es desgarrado en ${nFrag} fragmentos`, 5200);
  }

  // --------------------------------------------------------------------- colisiones
  /**
   * Colisiones por CONTACTO (distancia < suma de radios visuales), una comprobación por fotograma; no se actúa
   * mientras arrastras un objeto. El resultado depende de tres cosas, como en la realidad:
   *   · x = v_rel / v_esc, con v_esc = √(2G(m₁+m₂)/(R₁+R₂)) la velocidad de escape mutua en el contacto
   *   · q = m_pequeña / m_grande
   *   · el tipo de los cuerpos (estrella, planeta, cometa, fragmento)
   * Siempre se conservan la masa total (salvo gas estelar expulsado), el momento lineal y el centro de masas.
   *
   *   Sol + Sol      → fusión estelar; sale una fracción de masa como gas (más cuanto más rápido: 3 % … 40 %).
   *   Sol + otro     → el objeto cae en la estrella y es absorbido (la estrella apenas cambia).
   *   q < 0.02       → impacto menor: el cuerpo pequeño se incrusta (cráter).
   *   x < 0.9        → acreción suave: se fusionan sin pérdidas.
   *   x ≥ 0.9        → GRAN IMPACTO: un remanente y una nube de FRAGMENTOS (cuerpos reales que vuelven a atraer y
   *                    a chocar). Fracción expulsada f = 6 %…65 %, creciente con x y con q; x ≳ 2.5 es disrupción casi total.
   * Modelo simplificado: no hay mareas, fusión de núcleos ni fragmentación térmica.
   */
  _handleCollisions() {
    if (!this.collisions || this.dragging || this.sys.n < 2) return;
    for (let guard = 0; guard < 8; guard++) {
      const s = this.sys, n = s.n;
      let pair = null;
      for (let i = 0; i < n && !pair; i++) for (let j = i + 1; j < n; j++) {
        const d = Math.hypot(s.pos[3 * i] - s.pos[3 * j], s.pos[3 * i + 1] - s.pos[3 * j + 1], s.pos[3 * i + 2] - s.pos[3 * j + 2]);
        if (d < this.view.bodies[i].radius + this.view.bodies[j].radius && !this._sameDebrisCloud(i, j) && !s.bh[i] && !s.bh[j]) { pair = [i, j]; break; }
      }
      if (!pair) return;
      this._collide(pair[0], pair[1]);
    }
  }

  /** Los fragmentos recién creados y su remanente no chocan entre sí hasta que se han separado (evita cascadas). */
  _sameDebrisCloud(i, j) {
    const a = this.meta[i].grace, b = this.meta[j].grace;
    return !!a && !!b && a.id === b.id && this.sys.t < a.until;
  }

  /** Clasifica el choque y devuelve { kind, f, x, q, vesc } (ver _handleCollisions). */
  _classifyCollision(i, j) {
    const s = this.sys, ti = this.meta[i].type, tj = this.meta[j].type;
    const M = s.m[i] + s.m[j], R = this.view.bodies[i].radius + this.view.bodies[j].radius;
    const vrel = Math.hypot(...[0, 1, 2].map((k) => s.vel[3 * i + k] - s.vel[3 * j + k]));
    const vesc = Math.sqrt((2 * s.G * M) / R), x = vrel / vesc;
    const q = Math.min(s.m[i], s.m[j]) / Math.max(s.m[i], s.m[j]);
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    if (ti === 'star' && tj === 'star') return { kind: 'stars', f: clamp(0.03 + 0.1 * x * (0.4 + 0.6 * q), 0.03, 0.4), x, q, vesc };
    if (ti === 'star' || tj === 'star') return { kind: 'engulf', f: 0, x, q, vesc };
    if (q < 0.02) return { kind: 'minor', f: 0, x, q, vesc };
    if (x < 0.9) return { kind: 'accrete', f: 0, x, q, vesc };
    return { kind: 'giant', f: clamp(0.06 + 0.12 * (x - 0.9) * (0.4 + 0.6 * q) * 2, 0.06, 0.65), x, q, vesc };
  }

  _collide(i, j) {
    const s = this.sys, rank = { star: 2, planet: 1, comet: 0, debris: -1 };
    const better = (rank[this.meta[i].type] - rank[this.meta[j].type]) || (s.m[i] - s.m[j]);
    const keep = better >= 0 ? i : j, gone = keep === i ? j : i;
    const info = this._classifyCollision(keep, gone);
    const quiet = this.meta[keep].type === 'debris' || this.meta[gone].type === 'debris';
    if (quiet && info.kind !== 'engulf') info.kind = 'minor';   // los fragmentos se absorben sin cascadas ni avisos
    const mk = s.m[keep], mg = s.m[gone], M = mk + mg;
    const pk = [0, 1, 2].map((k) => s.pos[3 * keep + k]), pg = [0, 1, 2].map((k) => s.pos[3 * gone + k]);
    const rCOM = [0, 1, 2].map((k) => (mk * pk[k] + mg * pg[k]) / M);
    const vCOM = [0, 1, 2].map((k) => (mk * s.vel[3 * keep + k] + mg * s.vel[3 * gone + k]) / M);
    const Rk = this.view.bodies[keep].radius, Rg = this.view.bodies[gone].radius;
    const dist = Math.hypot(pk[0] - pg[0], pk[1] - pg[1], pk[2] - pg[2]) || 1e-9;
    const contact = [0, 1, 2].map((k) => pk[k] + ((pg[k] - pk[k]) * Rk) / (Rk + Rg));
    const nameK = this.meta[keep].name, nameG = this.meta[gone].name, color = this.meta[keep].color;
    const nm = `${nameG} + ${nameK}`;
    const xs = info.x.toFixed(1);
    let msg, power = 1;

    // Masa del remanente: en la fusión estelar una parte se pierde como gas; en un gran impacto, como fragmentos
    const slots = MAX_TOTAL - (s.n - 1);
    let nFrag = 0, mFragTotal = 0;
    if (info.kind === 'giant') {
      nFrag = Math.min(slots, 3 + Math.floor(9 * info.f));
      if (nFrag >= 2) mFragTotal = info.f * M; else info.kind = 'accrete';
    }
    const lost = info.kind === 'stars' ? info.f * M : 0;     // gas que sale del sistema
    const mRem = M - mFragTotal - lost;

    s.setMass(keep, mRem); this.view.setMass(keep, mRem);
    s.setBodyState(keep, rCOM, vCOM);
    s.removeBody(gone); this.meta.splice(gone, 1); this.view.removeBodyVisual(gone);
    const keepNew = keep > gone ? keep - 1 : keep;
    const remap = (x) => (x === gone ? keepNew : x > gone ? x - 1 : x);
    this.selected = remap(this.selected); this.focus = this.focus < 0 ? -1 : remap(this.focus);

    if (info.kind === 'giant') {
      // Nube de fragmentos: direcciones aleatorias en el hemisferio opuesto al otro cuerpo + algo de dispersión.
      const Rrem = this.view.bodies[keepNew].radius, vescRem = Math.sqrt((2 * s.G * mRem) / Rrem);
      const nrm = [0, 1, 2].map((k) => (pk[k] - pg[k]) / dist);
      const w = Array.from({ length: nFrag }, () => 0.5 + Math.random()), wsum = w.reduce((a, b) => a + b, 0);
      let P = [0, 0, 0], D = [0, 0, 0];
      const spawn = [];
      for (let f = 0; f < nFrag; f++) {
        let d = [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1];
        const dl = Math.hypot(...d) || 1; d = d.map((v) => v / dl);
        const dir = d.map((v, k) => 0.85 * v + 0.15 * nrm[k]); const L = Math.hypot(...dir) || 1;
        const n = dir.map((v) => v / L);
        const mf = (mFragTotal * w[f]) / wsum;
        const u = vescRem * (0.2 + 0.6 * Math.random()) * Math.min(1.25, 0.6 + 0.25 * info.x);   // la mayoría queda ligada al remanente (y reacumula), como en un gran impacto real
        const off = Rrem * 1.7 + this.view.radiusFor('debris', mf);
        spawn.push({ mf, n, u, off });
        for (let k = 0; k < 3; k++) { P[k] += mf * u * n[k]; D[k] += mf * off * n[k]; }
      }
      // Momento neto de la nube ≈ 0 (se reparte el exceso entre los fragmentos): el remanente no sale despedido
      const Pn = [0, 0, 0]; let mTot = 0;
      for (const f of spawn) { for (let k = 0; k < 3; k++) Pn[k] += f.mf * f.u * f.n[k]; mTot += f.mf; }
      for (const f of spawn) { f.vv = [0, 1, 2].map((k) => f.u * f.n[k] - Pn[k] / mTot); }
      P = [0, 0, 0]; for (const f of spawn) for (let k = 0; k < 3; k++) P[k] += f.mf * f.vv[k];
      // Remanente: compensa momento y posición para conservar ambos exactamente
      s.setBodyState(keepNew, [0, 1, 2].map((k) => rCOM[k] - D[k] / mRem), [0, 1, 2].map((k) => vCOM[k] - P[k] / mRem));
      // Periodo de gracia: el tiempo que tarda el fragmento más lento en alejarse ~3 radios del remanente
      const uMin = Math.min(...spawn.map((f) => f.u)) || 1e-3;
      const grace = { id: ++this.eventId, until: s.t + (3 * Rrem) / uMin };
      for (const f of spawn) {
        const n = ++this.counter.debris;
        const meta = { name: `Fragmento ${n}`, type: 'debris', color: '#b5a48e', hidden: true };
        s.addBody({ m: f.mf, r: [0, 1, 2].map((k) => rCOM[k] + f.n[k] * f.off), v: [0, 1, 2].map((k) => vCOM[k] + f.vv[k]) });
        meta.grace = grace;
        this.meta.push(meta); this.view.addBodyVisual({ ...meta, m: f.mf });
      }
      this.meta[keepNew].grace = grace;
      power = 1.6 + info.f * 1.5;
      msg = `${info.f > 0.35 ? 'Disrupción casi total' : 'Gran impacto'}: ${nm} · ${nFrag} fragmentos (${(info.f * 100).toFixed(0)} % de la masa), v = ${xs}×v_escape`;
    } else if (info.kind === 'stars') {
      msg = `EXPLOSIÓN: fusión estelar: ${nm} · ${(info.f * 100).toFixed(0)} % de la masa expulsada como gas, v = ${xs}×v_escape`;
    } else if (info.kind === 'engulf') {
      power = 1.2; msg = `${nameG} cae en ${nameK} y es absorbido`;
    } else if (info.kind === 'minor') {
      msg = `Impacto menor: ${nameG} se incrusta en ${nameK} (v = ${xs}×v_escape)`;
    } else msg = `Acreción: ${nm} se fusionan suavemente (v = ${xs}×v_escape)`;

    this._rebuildMassList(); this.select(Math.min(this.selected, this.sys.n - 1)); this._updateFocusLabel();
    this._rebaseline(true); this._relaunchTwin();
    if (info.kind === 'stars') this.view.addExplosion(rCOM, Math.max(Rk, Rg), color, 1.4 + info.f * 4);
    else this.view.addImpact(contact, Math.max(Rk, Rg), color, quiet ? 0.35 : power);
    this.view.syncMeshes(s, s.t);
    if (!quiet) toast(msg, 5200);
  }

  // --------------------------------------------------------------------- diagnósticos
  /** Fija los valores de referencia E0, L0 tras cualquier cambio que altere los invariantes. */
  _rebaseline(silent = false) {
    this._recordHistory();
    this.E0 = this.sys.totalEnergy();
    this.L0 = this.sys.angularMomentum();
    this.L0mag = Math.hypot(...this.L0);
    this.enT = []; this.enY = [];
    this.energyChart.setData([], []);
    if (!silent) this._updateDiagnostics();
  }

  _updateDiagnostics() {
    const s = this.sys;
    const E = s.totalEnergy(), L = s.angularMomentum(), P = s.linearMomentum();
    const dE = Math.abs((E - this.E0) / (Math.abs(this.E0) || 1));
    const Lmag = Math.hypot(...L);
    const dL = Math.hypot(L[0] - this.L0[0], L[1] - this.L0[1], L[2] - this.L0[2]);
    $('s-t').textContent = s.t.toFixed(3);
    $('s-e').textContent = E.toFixed(6);
    $('s-de').textContent = fmt(dE);
    $('s-l').textContent = Lmag.toFixed(5);
    $('s-dl').textContent = fmt(dL);
    $('s-p').textContent = fmt(Math.hypot(...P));
    $('s-rmin').textContent = s.n > 1 ? s.minSeparation().toFixed(4) : '—';

    this.enT.push(s.t); this.enY.push(Math.max(dE, 1e-17));
    if (this.enT.length > 1200) { this.enT = this.enT.filter((_, i) => i % 2 === 0); this.enY = this.enY.filter((_, i) => i % 2 === 0); }
    this.energyChart.setData(this.enT, this.enY);
  }

  // --------------------------------------------------------------------- gemelo / Lyapunov
  _launchTwin() {
    const d0 = parseFloat($('d0').value);
    this.d0 = d0;
    this.twin = makePerturbedTwin(this.sys, d0);
    this.lyT = [0]; this.lyD = [phaseDistance(this.sys, this.twin)];
    this.lyT0 = this.sys.t;
    this.view.clearTrails();
    this.view.pushTrailPoints(this.sys); this.view.pushGhostTrailPoints(this.twin);
    this._updateLyap();
  }

  _relaunchTwin() { if (this.twin) this._launchTwin(); }

  _removeTwin() {
    this.twin = null; this.lyT = []; this.lyD = [];
    this.lyapChart.setData([], [], null, '');
    $('lyap-readout').textContent = 'Sin gemelo activo. Pulsa «Lanzar gemelo perturbado».';
    this.view.syncGhosts(null);
  }

  _updateLyap() {
    if (!this.twin) return;
    const t = this.sys.t - this.lyT0;
    this.lyT.push(t); this.lyD.push(Math.max(phaseDistance(this.sys, this.twin), 1e-300));
    if (this.lyT.length > 6000) { this.lyT = this.lyT.filter((_, i) => i % 2 === 0); this.lyD = this.lyD.filter((_, i) => i % 2 === 0); }

    // Ajuste exponencial en el tramo [30·d0, 2 % del tamaño del sistema]
    const fit = fitExponential(this.lyT, this.lyD, 30 * this.d0, 0.02 * this.def.viewRadius);
    const dmax = Math.max(...this.lyD.slice(-400));
    // Criterios (calibrados con la validación en Python, horizonte t = 60):
    //  · caos      → ajuste exponencial con λ > 0.05 y separación > 10³·δ₀
    //  · regular   → tras t > 60 la separación sigue < 10³·δ₀ (Kepler y el «ocho» se quedan en ~10²·δ₀)
    //  · si no hay datos suficientes todavía, se sigue midiendo (un veredicto prematuro engañaría:
    //    la divergencia caótica tarda en despegar según la dirección aleatoria de la perturbación).
    let msg;
    if (fit && fit.lam > 0.05 && dmax > 1e3 * this.d0) {
      msg = `λ ≈ ${fit.lam.toFixed(3)}  (tiempo de Lyapunov ≈ ${(1 / fit.lam).toFixed(1)})\n` +
        `Separación ×${fmt(dmax / this.d0, 1)} respecto a δ₀: divergencia exponencial ⇒ caos determinista.`;
    } else if (t > 60 && dmax < 1e3 * this.d0) {
      msg = `Hasta t = ${t.toFixed(0)} no hay divergencia exponencial (separación ≤ ×${fmt(dmax / this.d0, 1)} δ₀, acotada o lineal) ⇒ movimiento regular, λ ≈ 0.`;
    } else {
      msg = `Midiendo… t = ${t.toFixed(1)},  d/δ₀ ≈ ${fmt(this.lyD[this.lyD.length - 1] / this.d0, 1)}`;
    }
    $('lyap-readout').textContent = msg;
    this.lyapChart.setData(this.lyT, this.lyD, fit, fit ? `λ≈${fit.lam.toFixed(3)}` : '');
  }

  // --------------------------------------------------------------------- bucle
  /** Reparte los pasos del fotograma en tramos tales que, en cada uno, nada recorra más de ~0.8 radios (evita el efecto túnel). */
  _frameParts() {
    const spf = Math.max(1, this.spf), s = this.sys;
    let k = 1;
    if (this.collisions && s.n > 1) {
      let vmax = 0, rmin = Infinity;
      for (let i = 0; i < s.n; i++) {
        if (this.meta[i].type === 'debris' || s.bh[i]) continue;
        vmax = Math.max(vmax, Math.hypot(s.vel[3 * i], s.vel[3 * i + 1], s.vel[3 * i + 2]));
        rmin = Math.min(rmin, this.view.bodies[i].radius);
      }
      if (Number.isFinite(rmin) && rmin > 0) k = Math.ceil((2 * vmax * this.dt * spf) / (0.8 * rmin));
    }
    k = Math.max(1, Math.min(k, spf, 24));
    const parts = [];
    for (let c = 0; c < k; c++) parts.push(Math.floor((spf * (c + 1)) / k) - Math.floor((spf * c) / k));
    return parts;
  }

  _advanceFrame() {
    this._discardFuture();
    const sampleEvery = Math.max(1, Math.round(this.spf / 8));
    // Con colisiones activas, un fotograma se divide en tramos: si los cuerpos van tan rápido que podrían atravesarse entre
    // dos comprobaciones («efecto túnel»), se revisan los contactos entre tramo y tramo.
    const parts = this._frameParts();
    for (let c = 0; c < parts.length; c++) {
      // con muchos cuerpos (nubes de fragmentos) se usa el método de 2.º orden, 3 veces más barato
      this.sys.advance(this.dt * parts[c], this.dt, this.sys.n > 40 ? 'leapfrog' : this.method, {
        adaptive: this.adaptive, eta: this.eta, twin: this.twin, sampleEvery,
        onSample: () => {
          this.view.pushTrailPoints(this.sys);
          if (this.twin) this.view.pushGhostTrailPoints(this.twin);
        },
      });
      if (c < parts.length - 1) this._handleCollisions();
    }
    if (this.twin) this._updateLyap();
    this._handleBlackHoles();
    this._handleCollisions();
    // Seguridad numérica: si algo explota, pausar en lugar de dejar NaN en el buffer de estelas
    if (Number.isFinite(this.sys.pos[0]) && Number.isFinite(this.sys.vel[0])) this._recordHistory();
    if (!Number.isFinite(this.sys.pos[0]) || !Number.isFinite(this.sys.vel[0])) {
      this.setRunning(false);
      toast('Inestabilidad numérica: reinicia o reduce dt / aumenta ε', 5000);
    }
  }

  _frame(now) {
    if (this.running) this._advanceFrame();
    this.view.syncMeshes(this.sys, this.sys.t);
    this.view.syncGhosts(this.twin);
    const hov = this.hover && this.hover.kind === 'vel' ? this.hover.i : -1;
    this.view.updateArrows(this.sys, this.velScale, this.selected, hov, this.showVectors);
    if (this.realistic) this.view.bodies.forEach((b, i) => { if (i !== this.selected) b.arrow.visible = false; }); // cinemático: sólo la flecha del seleccionado
    if (this.follow && !this.dragging) {
      const f = this.focus;
      this.view.followPoint(f >= 0 && f < this.sys.n ? [this.sys.pos[3 * f], this.sys.pos[3 * f + 1], this.sys.pos[3 * f + 2]] : this.sys.centerOfMass());
    }
    this.view.render();
    this.overlay.update(this.sys, this.selected, hov >= 0 ? hov : (this.hover ? this.hover.i : -1), this.focus);
    $('clock').textContent = `T+ ${this.sys.t.toFixed(2).padStart(8, '0')}`;

    // Diagnósticos a ~10 Hz para no gastar CPU
    if (now - this.last > 100) {
      this.last = now;
      if (this.running) { this._updateDiagnostics(); this._updateSelCard(); }
    }
    requestAnimationFrame((t) => this._frame(t));
  }
}

window.app = new App(); // expuesto para depuración desde la consola del navegador
