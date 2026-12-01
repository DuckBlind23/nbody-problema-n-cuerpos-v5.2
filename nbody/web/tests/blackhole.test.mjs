// Pruebas del potencial pseudo-newtoniano (Paczyński–Wiita) del agujero negro.
import { NBodySystem } from '../js/physics.js';
let fails = 0;
const check = (name, ok, info = '') => { console.log(`${ok ? '✓' : '✗'} ${name} ${info}`); if (!ok) fails++; };

const M = 4, c = 5, G = 1, rs = 2 * G * M / (c * c);        // r_s = 0.32
const mk = (r, vt, vr = 0, m = 1e-6) => new NBodySystem({ G, eps: 1e-6, c }).load([
  { m: M, r: [0, 0, 0], v: [0, 0, 0], bh: true },
  { m, r: [r, 0, 0], v: [vr, vt, 0] },
]);
const vcirc = (r) => Math.sqrt(G * M * r) / (r - rs);        // v² = GM r / (r − r_s)²
const run = (s, T, dt, f) => { const n = Math.round(T / dt); for (let k = 0; k < n; k++) { s.step(dt, 'yoshida4'); f && f(s); } };

check('r_s = 2GM/c²', Math.abs(new NBodySystem({ G, c }).load([{ m: M, r: [0, 0, 0], v: [0, 0, 0], bh: true }]).horizonRadius(0) - rs) < 1e-15, `r_s=${rs}`);

// 1) órbita circular estable (r = 6 r_s > ISCO = 3 r_s): el radio se mantiene
{
  const r0 = 6 * rs, s = mk(r0, vcirc(r0)); let rmin = 1e9, rmax = 0;
  const P = 2 * Math.PI * r0 / vcirc(r0);
  run(s, 5 * P, P / 4000, (q) => { const r = Math.hypot(q.pos[3], q.pos[4]); rmin = Math.min(rmin, r); rmax = Math.max(rmax, r); });
  check('órbita circular a 6 r_s se mantiene', (rmax - rmin) / r0 < 1e-4, `Δr/r=${((rmax - rmin) / r0).toExponential(1)}`);
}
// 2) energía conservada con el potencial PW (órbita excéntrica)
{
  const r0 = 12 * rs, s = mk(r0, 0.85 * vcirc(r0)); const E0 = s.totalEnergy(); let emax = 0;
  run(s, 30, 1e-4, (q) => { emax = Math.max(emax, Math.abs((q.totalEnergy() - E0) / E0)); });
  check('energía conservada (PW, Yoshida)', emax < 1e-6, `max|ΔE/E|=${emax.toExponential(1)}`);
  // momento angular
  const L = s.angularMomentum()[2]; check('L_z conservado', Math.abs(L - (1e-6 * 12 * rs * 0.85 * vcirc(12 * rs))) / L < 1e-6);
}
// 3) ISCO: por debajo de 3 r_s una órbita circular perturbada cae; por encima sigue ligada
{
  const test = (k) => { const r0 = k * rs, s = mk(r0, vcirc(r0) * 0.995); let rmin = 1e9, fell = false;
    run(s, 6, 2e-5, (q) => { const r = Math.hypot(q.pos[3], q.pos[4]); rmin = Math.min(rmin, r); if (r < rs) fell = true; });
    return { fell, rmin: rmin / rs }; };
  const a = test(2.4), b = test(4.5);
  check('bajo el ISCO (2.4 r_s) una pequeña perturbación cae al horizonte', a.fell, `r_min=${a.rmin.toFixed(2)} r_s`);
  check('sobre el ISCO (4.5 r_s) la órbita sigue ligada', !b.fell && b.rmin > 3, `r_min=${b.rmin.toFixed(2)} r_s`);
}
// 4) caída radial → captura detectada por findCaptures
{
  const s = mk(2.0, 0); let hit = -1;
  for (let k = 0; k < 400000 && hit < 0; k++) { s.step(2e-5, 'yoshida4'); if (s.findCaptures().length) hit = k; }
  check('caída radial cruza el horizonte (captura)', hit >= 0 && s.findCaptures()[0][1] === 1, `t=${s.t.toFixed(3)}`);
}
// 5) límite newtoniano lejos del agujero negro: a(r) ≈ GM/r² (error ~ 2 r_s / r)
{
  const s = mk(50, 0), a = new Float64Array(6); s.computeAcc(s.pos, a);
  const aN = G * M / 2500, rel = Math.abs(Math.hypot(a[3], a[4]) / aN - 1);
  check('lejos del agujero negro la gravedad es newtoniana', rel < 2.5 * rs / 50, `desv=${rel.toExponential(1)} (≈2r_s/r=${(2 * rs / 50).toExponential(1)})`);
}
// 6) momento lineal conservado en un sistema BH + 2 cuerpos
{
  const s = new NBodySystem({ G, eps: 1e-4, c }).load([
    { m: M, r: [0, 0, 0], v: [0, 0, 0], bh: true }, { m: 0.01, r: [2, 0, 0], v: [0, 1.2, 0] }, { m: 0.02, r: [-1.5, 0.5, 0], v: [0.1, -1.1, 0.2] }]);
  const P0 = s.linearMomentum(); run(s, 5, 1e-4);
  const P1 = s.linearMomentum(); check('momento lineal conservado', Math.hypot(P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]) < 1e-12);
}
// 7) el clon conserva marca de agujero negro, y quitar/añadir reindexa
{
  const s = mk(2, 1); const c2 = s.clone(); const n = s.addBody({ m: 1e-3, r: [0, 3, 0], v: [0, 0, 0] });
  check('clone/addBody conservan la marca BH', c2.isBlackHole(0) && !c2.isBlackHole(1) && s.isBlackHole(0) && !s.isBlackHole(n));
  s.removeBody(0); check('removeBody actualiza bhCount', s.bhCount === 0);
}
// ---- guardia del horizonte: un cuerpo que se precipita no sale disparado por el otro lado
{
  const sys = new NBodySystem({ G: 1, eps: 0.01, c: 5 }).load([{ m: 4, r: [0, 0, 0], v: [0, 0, 0], bh: true }, { m: 0.01, r: [3, 0.2, 0], v: [-0.3, 0.05, 0] }]);
  let vmax = 0, captured = false;
  for (let k = 0; k < 20000 && !captured; k++) {
    sys.step(Math.min(0.01, sys.suggestDt(0.01, 0.03)), 'leapfrog');
    for (let i = 0; i < sys.n; i++) vmax = Math.max(vmax, Math.hypot(sys.vel[3 * i], sys.vel[3 * i + 1], sys.vel[3 * i + 2]));
    captured = sys.findCaptures().length > 0;
  }
  const p0 = sys.m[0] * sys.vel[0] + sys.m[1] * sys.vel[3];
  check('el cuerpo que se precipita es capturado', captured, ` vmax=${vmax.toFixed(2)} (c=5)`);
  // tras la captura ambos cuerpos coinciden y siguen juntos aunque se siga integrando
  const d0 = Math.hypot(sys.pos[0] - sys.pos[3], sys.pos[1] - sys.pos[4]);
  for (let k = 0; k < 2000; k++) sys.step(0.005, 'leapfrog');
  let vm2 = 0; for (let i = 0; i < sys.n; i++) vm2 = Math.max(vm2, Math.hypot(sys.vel[3 * i], sys.vel[3 * i + 1], sys.vel[3 * i + 2]));
  check('tras la captura nadie sale disparado', vm2 < 1, `vmax=${vm2.toFixed(3)}`);
}

console.log(fails ? `✗ ${fails} fallos` : '✓ todas las verificaciones superadas');
process.exit(fails ? 1 : 0);

