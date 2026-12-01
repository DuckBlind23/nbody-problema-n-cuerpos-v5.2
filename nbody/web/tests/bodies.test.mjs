/**
 * bodies.test.mjs — Pruebas de añadir / quitar / fijar cuerpos en el motor JS.
 *   Ejecutar:  node web/tests/bodies.test.mjs
 */
import { NBodySystem } from '../js/physics.js';
import { getScenario } from '../js/scenarios.js';

let fails = 0;
const check = (name, value, thr) => {
  const ok = value <= thr;
  if (!ok) fails++;
  console.log(`  [${ok ? 'OK ' : 'FALLA'}] ${name}: ${value.toExponential(2)} (umbral ${thr.toExponential(0)})`);
};
const maxDiff = (a, b) => a.reduce((s, x, i) => Math.max(s, Math.abs(x - b[i])), 0);

console.log('\n[1] Añadir un cometa en caliente conserva E y L');
{
  const sc = getScenario('solar');
  const sys = new NBodySystem({ eps: sc.eps }).load(sc.bodies);
  const n0 = sys.n;
  sys.advance(5, 0.005, 'leapfrog');
  const i = sys.addBody({ m: 1e-6, r: [3, 3, 0.5], v: [-0.2, 0.15, 0] });
  check('índice del cuerpo nuevo (= n anterior)', Math.abs(i - n0), 0);
  check('n aumenta en 1', Math.abs(sys.n - (n0 + 1)), 0);
  const E0 = sys.totalEnergy(), L0 = sys.angularMomentum();
  sys.advance(20, 0.005, 'yoshida4');
  check('ΔE/E tras añadir (t = 20)', Math.abs((sys.totalEnergy() - E0) / E0), 1e-6);
  check('Δ|L|/|L|', Math.hypot(...sys.angularMomentum().map((x, k) => x - L0[k])) / Math.hypot(...L0), 1e-9);
}

console.log('\n[2] Quitar un cuerpo equivale a no haberlo tenido');
{
  const sc = getScenario('chaotic');
  const a = new NBodySystem({ eps: sc.eps }).load(sc.bodies);
  a.removeBody(1);
  const keep = [sc.bodies[0], sc.bodies[2]];
  const b = new NBodySystem({ eps: sc.eps }).load(keep);
  check('estado inicial idéntico (pos)', maxDiff(Array.from(a.pos), Array.from(b.pos)), 0);
  check('estado inicial idéntico (m)', maxDiff(Array.from(a.m), Array.from(b.m)), 0);
  for (let k = 0; k < 2000; k++) { a.step(0.002, 'yoshida4'); b.step(0.002, 'yoshida4'); }
  check('trayectorias idénticas tras 2000 pasos', maxDiff(Array.from(a.pos), Array.from(b.pos)), 1e-13);
}

console.log('\n[3] Cuerpo fijado: no se mueve, conserva su velocidad y SIGUE atrayendo a los demás');
{
  const sys = new NBodySystem({ eps: 0.001 }).load([
    { m: 1, r: [0, 0, 0], v: [0, 0, 0] },          // «Sol» que fijaremos
    { m: 1e-6, r: [1, 0, 0], v: [0, 1, 0] },       // planeta en órbita circular (v = √(GM/r) = 1)
  ]);
  sys.pin(0);
  const p0 = Array.from(sys.pos.slice(0, 3));
  let rmin = 9, rmax = 0;
  for (let k = 0; k < 6283; k++) { // ≈ 1 órbita con dt = 0.001
    sys.step(0.001, 'leapfrog');
    const r = Math.hypot(sys.pos[3], sys.pos[4], sys.pos[5]);
    rmin = Math.min(rmin, r); rmax = Math.max(rmax, r);
  }
  check('el Sol fijado no se mueve', maxDiff(Array.from(sys.pos.slice(0, 3)), p0), 0);
  check('el planeta sigue en órbita circular (|r−1| máx)', Math.max(Math.abs(rmin - 1), Math.abs(rmax - 1)), 1e-3);
  sys.setBodyState(0, null, [0.3, 0, 0]);      // cambiar velocidad mientras está fijado
  sys.step(0.001, 'leapfrog');
  check('la velocidad asignada se conserva mientras está fijado', Math.abs(sys.vel[0] - 0.3), 0);
  sys.unpin(0);
  const x0 = sys.pos[0];
  for (let k = 0; k < 100; k++) sys.step(0.001, 'leapfrog');
  check('al soltarlo se mueve con esa velocidad (Δx ≈ 0.03)', Math.abs(sys.pos[0] - x0 - 0.03), 1e-3);
}

console.log('\n[4] Atractor dominante y clon libre');
{
  const sys = new NBodySystem({ eps: 0.01 }).load([
    { m: 1, r: [0, 0, 0], v: [0, 0, 0] },
    { m: 0.001, r: [1, 0, 0], v: [0, 1, 0] },
    { m: 1e-6, r: [1.1, 0, 0], v: [0, 1, 0] },     // el planeta está más cerca pero pesa mucho menos
  ]);
  check('el cometa es atraído sobre todo por el Sol (índice 0)', Math.abs(sys.dominantAttractor(2) - 0), 0);
  check('con filtro «sólo índice 1»', Math.abs(sys.dominantAttractor(2, (j) => j === 1) - 1), 0);
  sys.pin(1);
  const c = sys.clone();
  check('el clon no hereda las fijaciones', c.pinCount, 0);
}

console.log(fails ? `\n✗ ${fails} verificaciones fallidas` : '\n✓ todas las verificaciones superadas');
process.exit(fails ? 1 : 0);
