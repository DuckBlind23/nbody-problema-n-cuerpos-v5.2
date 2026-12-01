/**
 * physics.test.mjs — Pruebas autónomas del motor JS (Node ≥ 18, sin dependencias).
 *   Ejecutar:  node web/tests/physics.test.mjs
 * Replica en JavaScript las comprobaciones clave de python/verify_conservation.py.
 */
import { NBodySystem, makePerturbedTwin, phaseDistance } from '../js/physics.js';
import { getScenario } from '../js/scenarios.js';

let fails = 0;
const check = (name, value, thr) => {
  const ok = value <= thr;
  if (!ok) fails++;
  console.log(`  [${ok ? 'OK ' : 'FALLA'}] ${name}: ${value.toExponential(2)} (umbral ${thr.toExponential(0)})`);
};
const make = (id, eps) => { const sc = getScenario(id); return { sc, sys: new NBodySystem({ eps: eps ?? sc.eps }).load(sc.bodies) }; };
const norm = (v) => Math.hypot(...v);

console.log('\n[1] Un cuerpo');
{
  const { sys } = make('one_body');
  const E0 = sys.totalEnergy(), L0 = sys.angularMomentum(), P0 = sys.linearMomentum();
  sys.advance(100, 0.01, 'leapfrog');
  check('ΔE/E', Math.abs((sys.totalEnergy() - E0) / E0), 1e-13);
  check('Δ|L|', norm(sys.angularMomentum().map((x, i) => x - L0[i])), 1e-13);
  check('Δ|P|', norm(sys.linearMomentum().map((x, i) => x - P0[i])), 1e-13);
}

console.log('\n[2] Dos cuerpos (Kepler e=0.6): conservación y 3ª ley (T = 2π√(a³/GM))');
{
  const T = 2 * Math.PI * Math.sqrt(1 / 1.3);
  for (const [m, dt, thrE] of [['leapfrog', T / 500, 2.5e-3], ['yoshida4', T / 100, 1.2e-3]]) {
    const { sys } = make('kepler_ecc', 0);
    const E0 = sys.totalEnergy(), L0 = sys.angularMomentum(), p0 = sys.pos.slice();
    let maxE = 0;
    for (let k = 0; k < 20 * 500; k++) { sys.step(dt, m); if (k % 5 === 0) maxE = Math.max(maxE, Math.abs((sys.totalEnergy() - E0) / E0)); }
    check(`${m}: max|ΔE/E| en 20 periodos`, maxE, thrE);
    check(`${m}: Δ|L|/|L|`, norm(sys.angularMomentum().map((x, i) => x - L0[i])) / norm(L0), 1e-12);
  }
  const { sys } = make('kepler_ecc', 0), p0 = sys.pos.slice();
  const n = 4000;
  for (let k = 0; k < n; k++) sys.step(T / n, 'yoshida4');
  check('cierre de órbita tras 1 periodo', norm(Array.from(sys.pos).map((x, i) => x - p0[i])), 1e-5);
}

console.log('\n[3] Simpléctico vs RK4 (e=0.6, 100 periodos, dt=T/200)');
{
  const T = 2 * Math.PI * Math.sqrt(1 / 1.3), dt = T / 200;
  const env = {};
  for (const m of ['leapfrog', 'rk4']) {
    const { sys } = make('kepler_ecc', 0);
    const E0 = sys.totalEnergy();
    let e1 = 0, e2 = 0;
    for (let k = 0; k < 100 * 200; k++) {
      sys.step(dt, m);
      const d = Math.abs((sys.totalEnergy() - E0) / E0);
      if (k < 50 * 200) e1 = Math.max(e1, d); else e2 = Math.max(e2, d);
    }
    env[m] = e2 / e1;
    console.log(`  ${m}: envolvente 1ª mitad ${e1.toExponential(2)}, 2ª mitad ${e2.toExponential(2)}  (ratio ${env[m].toFixed(2)})`);
  }
  check('leapfrog acotado: |ratio − 1|', Math.abs(env.leapfrog - 1), 0.1);
  check('RK4 deriva (1.5/ratio ≤ 1)', 1.5 / env.rk4, 1);
}

console.log('\n[4] Órbita en ocho: 1 periodo y energía en 10 periodos');
{
  const T = 6.32591398;
  const { sys } = make('figure8', 0), p0 = sys.pos.slice(), E0 = sys.totalEnergy();
  let maxE = 0;
  const n = 8000;
  for (let k = 0; k < 10 * n; k++) { sys.step(T / n, 'yoshida4'); if (k % 80 === 0) maxE = Math.max(maxE, Math.abs((sys.totalEnergy() - E0) / E0)); }
  check('max|ΔE/E| en 10 periodos', maxE, 1e-8);
  // tras 10 periodos exactos sigue sobre la órbita (error de fase acumulado pequeño)
  check('retorno tras 10 periodos', norm(Array.from(sys.pos).map((x, i) => x - p0[i])), 1e-5);
  check('|L| (=0 por simetría)', norm(sys.angularMomentum()), 1e-12);
}

console.log('\n[5] Momento lineal conservado a nivel de redondeo (3ª ley de Newton en el bucle de fuerzas)');
{
  const { sys } = make('chaotic');
  sys.advance(10, 0.002, 'yoshida4');
  check('|P| tras t=10 en el caso caótico', norm(sys.linearMomentum()), 1e-12);
}

console.log('\n[6] Gemelo perturbado: caos vs regular (horizonte t = 60, δ₀ = 1e-8)');
{
  // PRNG determinista para reproducibilidad
  let s = 12345; const rng = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const growth = {};
  for (const id of ['kepler_ecc', 'figure8', 'chaotic']) {
    const { sys } = make(id);
    const twin = makePerturbedTwin(sys, 1e-8, rng);
    const dt = 0.002;
    let dmax = 0;
    for (let k = 0; k < 60 / dt; k++) {
      sys.step(dt, 'yoshida4'); twin.step(dt, 'yoshida4');
      if (k % 50 === 0) dmax = Math.max(dmax, phaseDistance(sys, twin));
    }
    growth[id] = dmax / 1e-8;
    console.log(`  ${id.padEnd(11)} separación máxima / δ₀ = ${growth[id].toExponential(2)}`);
  }
  check('regulares permanecen < 10³·δ₀ (1e3/ratio ≥ 1)', 1e3 / Math.max(growth.kepler_ecc, growth.figure8) > 1 ? 0 : 1, 0);
  check('caótico supera 10⁴·δ₀ (1e4/ratio ≤ 1)', 1e4 / growth.chaotic, 1);
}

console.log(fails ? `\n✗ ${fails} verificaciones fallidas` : '\n✓ todas las verificaciones superadas');
process.exit(fails ? 1 : 0);
