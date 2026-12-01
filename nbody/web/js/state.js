/**
 * state.js — Historial para REBOBINAR y formato de ESCENA GUARDADA (archivo .json y enlace).
 *
 * Sin dependencias del navegador salvo en las funciones de enlace (CompressionStream / btoa), para poder probarlo en Node.
 *
 * HISTORIAL: cada fotograma simulado se guarda una instantánea completa {t, m, pos, vel, bh, meta}. Como las colisiones
 * cambian el número de cuerpos (fusiones, fragmentos), la instantánea incluye la lista de metadatos (nombre, tipo, color…);
 * la lista se comparte entre instantáneas consecutivas mientras no cambie (ahorra memoria).
 *
 * ESCENA: JSON con formato {format:'nbody-scene', version:1, …}. Se valida al cargar: un archivo ajeno o dañado no rompe la app.
 */

export class History {
  constructor(max = 4000) { this.max = max; this.items = []; }
  get length() { return this.items.length; }
  clear() { this.items.length = 0; }
  at(i) { return this.items[i]; }
  last() { return this.items[this.items.length - 1]; }
  /** Si la última instantánea tiene el mismo tiempo (edición sin avanzar), se reemplaza en vez de añadir. */
  push(snap) {
    const l = this.last();
    if (l && l.t === snap.t) this.items[this.items.length - 1] = snap;
    else { this.items.push(snap); if (this.items.length > this.max) this.items.shift(); }
  }
  /** Descarta el «futuro»: deja sólo las instantáneas 0..i. */
  truncate(i) { this.items.length = Math.max(0, Math.min(this.items.length, i + 1)); }
}

const metaSig = (meta) => meta.map((m) => `${m.name}|${m.type}|${m.color}|${m.hidden ? 1 : 0}`).join(';');

/** Instantánea del estado: `prev` (la anterior) permite compartir la lista de metadatos si no cambió. */
export function takeSnapshot(sys, meta, styles, prev = null) {
  const sig = metaSig(meta);
  let metaCopy, stylesCopy;
  if (prev && prev.sig === sig) { metaCopy = prev.meta; stylesCopy = prev.styles; }
  else { metaCopy = meta.map((m) => ({ ...m })); stylesCopy = styles ? styles.slice() : []; }
  return { t: sys.t, n: sys.n, sig, m: sys.m.slice(), pos: sys.pos.slice(), vel: sys.vel.slice(), bh: sys.bh.slice(), meta: metaCopy, styles: stylesCopy };
}

// ------------------------------------------------------------------------------------------------ escena guardada
const round = (x) => (Number.isFinite(x) ? Number(x.toPrecision(9)) : 0);

/** Convierte el estado actual de la app en un objeto JSON serializable. */
export function sceneToObject(app) {
  const s = app.sys, v = app.view, cam = v.camera.position, tgt = v.controls.target;
  const bodies = [];
  for (let i = 0; i < s.n; i++) {
    const m = app.meta[i];
    bodies.push({
      name: m.name, type: m.type, color: m.color, hidden: !!m.hidden, bh: !!s.bh[i], style: v.bodies[i] ? v.bodies[i].styleIdx : undefined,
      m: round(s.m[i]), r: [0, 1, 2].map((k) => round(s.pos[3 * i + k])), v: [0, 1, 2].map((k) => round(s.vel[3 * i + k])),
    });
  }
  return {
    format: 'nbody-scene', version: 1, title: app.def ? app.def.label : 'Escena', base: app.def ? (app.def.baseId || app.def.id || null) : null,
    t: round(s.t), G: s.G, eps: s.eps, c: s.c, dt: app.dt, spf: app.spf, method: app.method, eta: app.eta, adaptive: !!app.adaptive,
    collisions: !!app.collisions, realistic: !!app.realistic,
    viewRadius: app.def ? app.def.viewRadius : 6, mScale: app.mScale,
    counter: { ...app.counter },
    camera: { pos: [cam.x, cam.y, cam.z].map(round), target: [tgt.x, tgt.y, tgt.z].map(round) },
    bodies,
  };
}

/** Valida un objeto leído de un archivo/enlace. Devuelve {ok, error?, scene?}. */
export function validateScene(o) {
  const bad = (error) => ({ ok: false, error });
  if (!o || typeof o !== 'object') return bad('el archivo no es una escena');
  if (o.format !== 'nbody-scene') return bad('no es un archivo de escena de este simulador');
  if (o.version !== 1) return bad(`versión de escena no soportada (${o.version})`);
  if (!Array.isArray(o.bodies) || o.bodies.length < 1) return bad('la escena no tiene cuerpos');
  if (o.bodies.length > 200) return bad('demasiados cuerpos');
  const num = (x) => typeof x === 'number' && Number.isFinite(x);
  const vec = (a) => Array.isArray(a) && a.length === 3 && a.every(num);
  const types = ['star', 'planet', 'comet', 'debris', 'blackhole'];
  for (const [i, b] of o.bodies.entries()) {
    if (!b || !num(b.m) || b.m <= 0 || !vec(b.r) || !vec(b.v)) return bad(`el cuerpo ${i + 1} tiene datos inválidos`);
    if (!types.includes(b.type)) return bad(`el cuerpo ${i + 1} tiene un tipo desconocido`);
    if (typeof b.name !== 'string' || typeof b.color !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(b.color)) return bad(`el cuerpo ${i + 1} tiene nombre o color inválido`);
  }
  const clampN = (x, lo, hi, d) => (num(x) ? Math.min(hi, Math.max(lo, x)) : d);
  const scene = {
    title: typeof o.title === 'string' ? o.title.slice(0, 80) : 'Escena guardada',
    base: typeof o.base === 'string' ? o.base : null,
    t: clampN(o.t, 0, 1e9, 0), G: clampN(o.G, 1e-6, 1e6, 1), eps: clampN(o.eps, 1e-4, 0.3, 0.02), c: clampN(o.c, 0.1, 1e4, 5),
    dt: clampN(o.dt, 1e-4, 0.1, 0.005), spf: Math.round(clampN(o.spf, 1, 400, 10)),
    method: ['leapfrog', 'yoshida4', 'rk4'].includes(o.method) ? o.method : 'leapfrog',
    eta: clampN(o.eta, 1e-4, 0.3, 0.03), adaptive: !!o.adaptive, collisions: !!o.collisions, realistic: !!o.realistic,
    viewRadius: clampN(o.viewRadius, 0.1, 1e4, 6), mScale: clampN(o.mScale, 1e-12, 1e12, Math.max(...o.bodies.map((b) => b.m))),
    counter: { star: 0, planet: 0, comet: 0, debris: 0, blackhole: 0, ...(o.counter && typeof o.counter === 'object' ? Object.fromEntries(Object.entries(o.counter).filter(([, v]) => num(v))) : {}) },
    camera: o.camera && vec(o.camera.pos) && vec(o.camera.target) ? { pos: o.camera.pos, target: o.camera.target } : null,
    bodies: o.bodies.map((b) => ({ name: b.name.slice(0, 60), type: b.type, color: b.color, hidden: !!b.hidden, bh: b.type === 'blackhole', style: Number.isInteger(b.style) ? b.style : undefined, m: b.m, r: b.r.slice(), v: b.v.slice() })),
  };
  return { ok: true, scene };
}

// ------------------------------------------------------------------------------------------------ enlaces
const b64u = (bytes) => {
  let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (str) => {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4));
  const out = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i); return out;
};
async function streamBytes(stream) { return new Uint8Array(await new Response(stream).arrayBuffer()); }

/** Objeto → texto corto para el enlace: «z…» (comprimido con deflate) o «j…» (JSON sin comprimir). */
export async function encodeScene(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const w = cs.writable.getWriter(); w.write(bytes); w.close();
      return 'z' + b64u(await streamBytes(cs.readable));
    } catch (e) { /* cae al formato sin comprimir */ }
  }
  return 'j' + b64u(bytes);
}

export async function decodeScene(code) {
  const kind = code[0], body = code.slice(1);
  let bytes = unb64u(body);
  if (kind === 'z') {
    const ds = new DecompressionStream('deflate-raw');
    const w = ds.writable.getWriter(); w.write(bytes); w.close();
    bytes = await streamBytes(ds.readable);
  } else if (kind !== 'j') throw new Error('formato de enlace desconocido');
  return JSON.parse(new TextDecoder().decode(bytes));
}
