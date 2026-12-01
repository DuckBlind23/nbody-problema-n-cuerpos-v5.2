// Pruebas de historial (rebobinar) y de escenas guardadas.
import { NBodySystem } from '../js/physics.js';
import { History, takeSnapshot, validateScene, encodeScene, decodeScene } from '../js/state.js';
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? '✓' : '✗'} ${name} ${info}`); if (!ok) fails++; };

const mkSys = () => new NBodySystem({ eps: 0.01 }).load([
  { m: 1, r: [0, 0, 0], v: [0, 0, 0] }, { m: 0.001, r: [1, 0, 0], v: [0, 1, 0] }]);
const meta = [{ name: 'Sol', type: 'star', color: '#ffcc66' }, { name: 'P', type: 'planet', color: '#66ccff' }];

// 1) historial: guardar, mutar, restaurar → estado idéntico (bit a bit)
{
  const s = mkSys(), h = new History(100);
  const snaps = [];
  for (let k = 0; k < 50; k++) { s.step(0.01); h.push(takeSnapshot(s, meta, [], h.last())); snaps.push({ pos: s.pos.slice(), vel: s.vel.slice(), t: s.t }); }
  check('50 instantáneas', h.length === 50);
  let same = true;
  for (const i of [0, 17, 49]) { const a = h.at(i); same = same && a.t === snaps[i].t && a.pos.every((x, k) => x === snaps[i].pos[k]) && a.vel.every((x, k) => x === snaps[i].vel[k]); }
  check('las instantáneas conservan el estado exacto', same);
  check('la lista de metadatos se comparte si no cambia', h.at(3).meta === h.at(40).meta);
  // la instantánea es una COPIA: seguir integrando no la altera
  const p0 = h.at(10).pos[3]; for (let k = 0; k < 20; k++) s.step(0.01);
  check('la instantánea no cambia al seguir simulando', h.at(10).pos[3] === p0);
}
// 2) rebobinar y reanudar da la misma trayectoria (determinismo): el leapfrog es determinista
{
  const a = mkSys(), b = mkSys();
  for (let k = 0; k < 200; k++) a.step(0.01);
  for (let k = 0; k < 100; k++) b.step(0.01);
  const snap = takeSnapshot(b, meta, []);
  for (let k = 0; k < 40; k++) b.step(0.01);                // «el futuro» que se descarta
  const c = new NBodySystem({ eps: 0.01 }).load(snap.meta.map((m, i) => ({ m: snap.m[i], r: Array.from(snap.pos.subarray(3 * i, 3 * i + 3)), v: Array.from(snap.vel.subarray(3 * i, 3 * i + 3)) })));
  c.t = snap.t; for (let k = 0; k < 100; k++) c.step(0.01);
  const dmax = Math.max(...a.pos.map((x, k) => Math.abs(x - c.pos[k])));
  check('reanudar desde el pasado reproduce la misma trayectoria', dmax < 1e-12, `Δ=${dmax.toExponential(1)}`);
}
// 3) capacidad máxima y truncado
{
  const h = new History(5); const s = mkSys();
  for (let k = 0; k < 9; k++) { s.step(0.01); h.push(takeSnapshot(s, meta, [], h.last())); }
  check('se descartan las más antiguas al llenarse', h.length === 5 && Math.abs(h.at(0).t - 0.05) < 1e-12);
  h.truncate(2); check('truncate deja 0..i', h.length === 3);
  const t = h.last().t; h.push(takeSnapshot(Object.assign(mkSys(), { t }), meta, []));
  check('una edición sin avanzar el tiempo reemplaza la última', h.length === 3);
}
// 4) validación de escenas
const good = { format: 'nbody-scene', version: 1, title: 'x', bodies: [{ name: 'a', type: 'star', color: '#ffcc66', m: 1, r: [0, 0, 0], v: [0, 0, 0] }] };
check('escena válida', validateScene(good).ok);
check('rechaza otro formato', !validateScene({ format: 'otra', version: 1, bodies: [] }).ok);
check('rechaza masa negativa', !validateScene({ ...good, bodies: [{ ...good.bodies[0], m: -1 }] }).ok);
check('rechaza NaN en posición', !validateScene({ ...good, bodies: [{ ...good.bodies[0], r: [NaN, 0, 0] }] }).ok);
check('rechaza tipo desconocido', !validateScene({ ...good, bodies: [{ ...good.bodies[0], type: 'ovni' }] }).ok);
check('rechaza color con inyección', !validateScene({ ...good, bodies: [{ ...good.bodies[0], color: '#fff;x' }] }).ok);
check('rechaza lista vacía y no-objeto', !validateScene({ ...good, bodies: [] }).ok && !validateScene(null).ok && !validateScene('hola').ok);
check('acota parámetros absurdos', validateScene({ ...good, dt: 5, eps: 99, spf: 1e9 }).scene.dt === 0.1);
// 5) enlace: ida y vuelta, comprimido y sin comprimir
{
  const big = { ...good, bodies: Array.from({ length: 60 }, (_, i) => ({ name: `Fragmento ${i}`, type: 'debris', color: '#b5a48e', hidden: true, m: 1e-5 * (i + 1), r: [Math.sin(i), Math.cos(i), 0.1 * i], v: [0.1, -0.2, 0] })) };
  const code = await encodeScene(big);
  const back = await decodeScene(code);
  check('enlace: ida y vuelta idéntica', JSON.stringify(back) === JSON.stringify(big), `(${code[0]}, ${code.length} caracteres vs ${JSON.stringify(big).length} de JSON)`);
  const back2 = await decodeScene('j' + Buffer.from(JSON.stringify(big)).toString('base64url'));
  check('enlace sin comprimir también se lee', back2.bodies.length === 60);
  let threw = false; try { await decodeScene('zxx!!'); } catch (e) { threw = true; }
  check('un enlace dañado lanza error (la app lo captura)', threw);
}
console.log(fails ? `✗ ${fails} fallos` : '✓ todas las verificaciones superadas');
process.exit(fails ? 1 : 0);
