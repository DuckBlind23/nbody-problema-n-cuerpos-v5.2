/**
 * interaction.js — Interacción con el mouse sobre la escena 3D.
 *
 *   · Arrastrar un OBJETO            → lo mueve (queda «fijado» mientras lo sostienes).
 *   · Arrastrar la PUNTA de su flecha → cambia su velocidad (reemplaza a los sliders vx, vy, vz).
 *   · «Añadir objeto» + clic         → lo coloca; si arrastras antes de soltar, el vector que
 *                                       dibujas es su velocidad inicial («honda»). Si sólo haces
 *                                       clic, recibe una velocidad sugerida (órbita alrededor del Sol).
 *
 * Plano de trabajo: por defecto el plano de la rejilla (z = const), así los movimientos son
 * predecibles; con SHIFT pulsado se mueve en un plano paralelo a la pantalla (permite subir/bajar).
 *
 * Detalles técnicos:
 *   · Se escucha `pointerdown` en FASE DE CAPTURA sobre el contenedor: llega antes que a OrbitControls
 *     y, si el clic agarra algo, se detiene la propagación para que la cámara no gire a la vez.
 *   · La selección de objetos se hace en coordenadas de pantalla (distancia en píxeles a la
 *     proyección del objeto o de la punta de su flecha), sin Raycaster.
 */
import * as THREE from 'three';
import { toast } from './ui.js';

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export class Interaction {
  constructor(app) {
    this.app = app;
    this.view = app.view;
    this.el = this.view.renderer.domElement;
    this.placing = null;   // tipo que se colocará con el próximo clic, o null
    this.drag = null;      // arrastre en curso
    this._onMove = (e) => this._move(e);
    this._onUp = (e) => this._up(e);
    this.view.container.addEventListener('pointerdown', (e) => this._down(e), true);
    this.view.container.addEventListener('pointermove', (e) => this._hover(e));
  }

  // ------------------------------------------------------------------ geometría de pantalla
  _local(e) {
    const r = this.el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  }

  /** Rayo del mouse en el mundo: origen = cámara, dirección unitaria. */
  _ray(e) {
    const { x, y, w, h } = this._local(e);
    const cam = this.view.camera;
    const far = new THREE.Vector3((x / w) * 2 - 1, -((y / h) * 2 - 1), 0.5).unproject(cam);
    const o = [cam.position.x, cam.position.y, cam.position.z];
    const d = [far.x - o[0], far.y - o[1], far.z - o[2]];
    const L = Math.hypot(d[0], d[1], d[2]) || 1;
    return { o, d: [d[0] / L, d[1] / L, d[2] / L] };
  }

  /** Normal de un plano paralelo a la pantalla (dirección de la cámara hacia su objetivo). */
  _camNormal() {
    const t = this.view.controls.target, c = this.view.camera.position;
    const n = [t.x - c.x, t.y - c.y, t.z - c.z];
    const L = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / L, n[1] / L, n[2] / L];
  }

  _hitPlane(ray, p0, n) {
    const dn = dot(ray.d, n);
    if (Math.abs(dn) < 1e-4) return null;                // rayo paralelo al plano
    const t = dot(sub(p0, ray.o), n) / dn;
    return t < 0 ? null : add(ray.o, mul(ray.d, t));
  }

  /** Intersección del mouse con el plano de trabajo que pasa por p0 (rejilla, o pantalla con Shift). */
  _planeHit(e, p0, shift) {
    const ray = this._ray(e);
    const n = !shift && Math.abs(ray.d[2]) > 0.15 ? [0, 0, 1] : this._camNormal(); // de canto → plano pantalla
    return this._hitPlane(ray, p0, n);
  }

  _toScreen(p) {
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.view.camera);
    if (v.z > 1 || v.z < -1) return null; // detrás de la cámara
    const r = this.el.getBoundingClientRect();
    return { x: (v.x * 0.5 + 0.5) * r.width, y: (-v.y * 0.5 + 0.5) * r.height };
  }

  _radiusPx(i, p) {
    const cam = this.view.camera;
    const dist = Math.hypot(p[0] - cam.position.x, p[1] - cam.position.y, p[2] - cam.position.z) || 1;
    const h = this.el.getBoundingClientRect().height;
    return (this.view.bodies[i].radius * h) / (2 * dist * Math.tan((cam.fov * Math.PI) / 360));
  }

  _bodyPos(i) { const s = this.app.sys; return [s.pos[3 * i], s.pos[3 * i + 1], s.pos[3 * i + 2]]; }
  _bodyVel(i) { const s = this.app.sys; return [s.vel[3 * i], s.vel[3 * i + 1], s.vel[3 * i + 2]]; }
  _cursor(c) { this.el.style.cursor = c; }

  // ------------------------------------------------------------------------------- selección
  /** ¿Qué hay bajo el mouse? → { kind: 'body' | 'vel', i } o null. La punta de flecha tiene prioridad. */
  _pick(e) {
    const { x, y } = this._local(e);
    const bodies = this.view.bodies;
    let best = null;
    for (let i = 0; i < bodies.length; i++) {
      if (bodies[i].type === 'debris') continue;   // los fragmentos no se agarran con el mouse
      const p = this._bodyPos(i);
      const sp = this._toScreen(p);
      if (sp) {
        const d = Math.hypot(x - sp.x, y - sp.y), thr = Math.max(14, this._radiusPx(i, p) + 5);
        if (d <= thr && (!best || d / thr < best.score)) best = { kind: 'body', i, score: d / thr };
      }
      const hp = this.app.showVectors ? this.view.handles[i] : null;
      if (hp) {
        const sh = this._toScreen(hp);
        if (sh) {
          const d = Math.hypot(x - sh.x, y - sh.y);
          if (d <= 16 && (!best || 0.7 * (d / 16) < best.score)) best = { kind: 'vel', i, score: 0.7 * (d / 16) };
        }
      }
    }
    return best;
  }

  _hover(e) {
    if (this.drag || e.buttons) return;
    if (this.placing) { this._cursor('crosshair'); return; }
    const hit = this._pick(e);
    this.app.hover = hit;
    this._cursor(!hit ? '' : hit.kind === 'vel' ? 'grab' : 'pointer');
  }

  // --------------------------------------------------------------------------------- empezar
  _down(e) {
    if (e.button !== 0 || this.drag) return;
    if (this.placing) { this._startPlace(e); return; }
    const hit = this._pick(e);
    if (!hit) return;                         // espacio vacío: OrbitControls orbita la cámara
    e.stopPropagation(); e.preventDefault();  // agarramos algo: la cámara NO debe girar
    this.app.select(hit.i);
    if (hit.kind === 'body') this._startBody(e, hit.i); else this._startVel(e, hit.i);
  }

  _listen(e) {
    try { this.el.setPointerCapture(e.pointerId); } catch (_) { /* eventos sintéticos sin puntero activo */ }
    window.addEventListener('pointermove', this._onMove);
    window.addEventListener('pointerup', this._onUp);
    window.addEventListener('pointercancel', this._onUp);
  }

  _unlisten(e) {
    window.removeEventListener('pointermove', this._onMove);
    window.removeEventListener('pointerup', this._onUp);
    window.removeEventListener('pointercancel', this._onUp);
    try { this.el.releasePointerCapture(e.pointerId); } catch (_) { /* nada */ }
  }

  _startBody(e, i) {
    const p = this._bodyPos(i);
    const hit = this._planeHit(e, p, e.shiftKey);
    this.app.beginEdit();
    this.app.sys.pin(i);                       // se queda donde el mouse lo ponga, pero sigue atrayendo
    this.drag = { kind: 'body', i, shift: e.shiftKey, offset: hit ? sub(p, hit) : [0, 0, 0], x0: e.clientX, y0: e.clientY, moved: false };
    this._listen(e); this._cursor('grabbing');
  }

  _startVel(e, i) {
    const app = this.app;
    const tipDisp = this.view.handles[i].slice();                       // punta dibujada
    const tipAct = add(this._bodyPos(i), mul(this._bodyVel(i), app.velScale)); // punta «real» (≠ si |v|≈0)
    const hit = this._planeHit(e, tipDisp, e.shiftKey);
    app.beginEdit();
    this.drag = {
      kind: 'vel', i, shift: e.shiftKey, tip: tipDisp,
      grab: hit ? sub(tipDisp, hit) : [0, 0, 0],   // desfase entre el mouse y la punta: evita saltos
      delta: sub(tipDisp, tipAct), x0: e.clientX, y0: e.clientY, moved: false,
    };
    this._listen(e); this._cursor('grabbing');
  }

  // --------------------------------------------------------------------------- colocar objeto
  armPlacement(type) { this.placing = type; this._cursor('crosshair'); }

  cancelPlacement() { this.placing = null; this._cursor(''); }

  _startPlace(e) {
    e.stopPropagation(); e.preventDefault();
    const app = this.app, ray = this._ray(e);
    // Plano de colocación: la rejilla (z = 0); con Shift o vista de canto, plano de pantalla por el centro de masas.
    let n = [0, 0, 1], p0 = [0, 0, 0];
    if (e.shiftKey || Math.abs(ray.d[2]) < 0.15) { n = this._camNormal(); p0 = app.sys.centerOfMass(); }
    const hit = this._hitPlane(ray, p0, n);
    if (!hit) { toast('No se pudo colocar ahí: gira un poco la cámara y prueba otra vez'); return; }
    const type = this.placing;
    const i = app.addBody(type, hit);
    if (i < 0) { this.cancelPlacement(); app.onPlacementDone(); return; }
    this.placing = null;
    app.onPlacementDone();
    app.select(i);
    app.beginEdit();
    app.sys.pin(i);
    this.drag = { kind: 'place', i, n, p0: hit, x0: e.clientX, y0: e.clientY, moved: false };
    this._listen(e); this._cursor('grabbing');
    app.onEditChange(i);
  }

  // ---------------------------------------------------------------------------------- mover
  _move(e) {
    const d = this.drag;
    if (!d) return;
    if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) > 5) d.moved = true;
    if (d.kind === 'body') this._moveBody(e, d);
    else if (d.kind === 'vel') this._moveVel(e, d);
    else this._movePlace(e, d);
  }

  _moveBody(e, d) {
    const p0 = this._bodyPos(d.i);
    const hit = this._planeHit(e, p0, e.shiftKey);
    if (!hit) return;
    if (e.shiftKey !== d.shift) { d.offset = sub(p0, hit); d.shift = e.shiftKey; } // al cambiar de plano, sin saltos
    this.app.sys.movePinned(d.i, add(hit, d.offset));
    this.app.onEditChange(d.i);
  }

  /** Velocidad = (punta − cuerpo) / escala, con un tope de seguridad. */
  _setVelFromTip(i, tipActual) {
    const app = this.app;
    let v = mul(sub(tipActual, this._bodyPos(i)), 1 / app.velScale);
    const sp = Math.hypot(v[0], v[1], v[2]);
    if (sp > app.vMax) v = mul(v, app.vMax / sp);
    app.sys.setBodyState(i, null, v);
    app.onEditChange(i);
  }

  _moveVel(e, d) {
    const hit = this._planeHit(e, d.tip, e.shiftKey);
    if (!hit) return;
    if (e.shiftKey !== d.shift) { d.grab = sub(d.tip, hit); d.shift = e.shiftKey; }
    d.tip = add(hit, d.grab);
    this._setVelFromTip(d.i, sub(d.tip, d.delta));
  }

  _movePlace(e, d) {
    const h = this._hitPlane(this._ray(e), d.p0, d.n);
    if (h) this._setVelFromTip(d.i, h);   // el vector dibujado desde el punto de colocación es la velocidad
  }

  // ---------------------------------------------------------------------------------- soltar
  _up(e) {
    const d = this.drag;
    if (!d) return;
    this._unlisten(e);
    this.drag = null;
    const app = this.app;
    if (d.kind === 'body' || d.kind === 'place') {
      app.sys.unpin(d.i);
      if (d.kind === 'body' && d.moved || d.kind === 'place') app.view.bodies[d.i].trail.clear(); // evita una raya recta por el «teletransporte»
    }
    if (d.kind === 'place' && !d.moved) app.applyAutoVelocity(d.i); // clic simple → velocidad sugerida
    this._cursor('');
    app.endEdit(d.i);
  }
}
