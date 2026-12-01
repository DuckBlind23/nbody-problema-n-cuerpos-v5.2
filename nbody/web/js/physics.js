/**
 * physics.js — Motor físico N-cuerpos en JavaScript (sin dependencias).
 *
 * Es el equivalente exacto de python/nbody_core.py: mismas ecuaciones, mismo suavizado de
 * Plummer, mismos integradores, de modo que ambos módulos se pueden validar entre sí.
 *
 *   r_i'' = G Σ_{j≠i} m_j (r_j − r_i) / ( |r_j − r_i|² + ε² )^{3/2}
 *
 * Todo el estado vive en Float64Array planos (x0,y0,z0,x1,y1,z1,…) para evitar asignaciones
 * dentro del bucle caliente y reducir la presión sobre el recolector de basura.
 */

// Coeficientes de Yoshida (orden 4): composición simétrica de tres pasos leapfrog.
const CBRT2 = Math.cbrt(2);
const W1 = 1 / (2 - CBRT2);
const W0 = -CBRT2 * W1;
const YC = [W1 / 2, (W0 + W1) / 2, (W0 + W1) / 2, W1 / 2]; // «drifts»
const YD = [W1, W0, W1];                                    // «kicks»

export const METHODS = {
  leapfrog: 'Leapfrog (simpléctico, orden 2)',
  yoshida4: 'Yoshida (simpléctico, orden 4)',
  rk4: 'Runge-Kutta 4 (no simpléctico)',
};

export class NBodySystem {
  /**
   * @param {object} opts  { G, eps }
   */
  constructor({ G = 1, eps = 0.02, c = 5 } = {}) {
    this.G = G;
    this.eps = eps;
    this.c = c;          // velocidad de la luz en unidades de simulación (sólo afecta a los agujeros negros)
    this.bh = new Uint8Array(0);
    this.bhCount = 0;
    this.n = 0;
    this.t = 0;
    this.accValid = false;
  }

  /** Carga cuerpos: [{m, r:[x,y,z], v:[vx,vy,vz]}, …] */
  load(bodies) {
    const n = (this.n = bodies.length);
    this.m = new Float64Array(n);
    this.pos = new Float64Array(3 * n);
    this.vel = new Float64Array(3 * n);
    this.acc = new Float64Array(3 * n);
    this.bh = new Uint8Array(n);
    this.bhCount = 0;
    bodies.forEach((b, i) => {
      if (b.bh) { this.bh[i] = 1; this.bhCount++; }
      this.m[i] = b.m;
      this.pos.set(b.r, 3 * i);
      this.vel.set(b.v, 3 * i);
    });
    this.t = 0;
    this._allocRK();
    this._allocPins();
    this.accValid = false;
    return this;
  }

  _allocRK() {
    const d = 6 * this.n;
    this._y = new Float64Array(d);
    this._k1 = new Float64Array(d);
    this._k2 = new Float64Array(d);
    this._k3 = new Float64Array(d);
    this._k4 = new Float64Array(d);
    this._ytmp = new Float64Array(d);
    this._atmp = new Float64Array(3 * this.n);
  }

  clone() {
    const c = new NBodySystem({ G: this.G, eps: this.eps, c: this.c });
    c.bh = this.bh.slice(); c.bhCount = this.bhCount;
    c.n = this.n;
    c.t = this.t;
    c.m = this.m.slice();
    c.pos = this.pos.slice();
    c.vel = this.vel.slice();
    c.acc = this.acc.slice();
    c._allocRK();
    c._allocPins(); // el clon NO hereda las fijaciones: es un cuerpo libre (útil para «predecir»)
    c.accValid = this.accValid;
    return c;
  }

  // ------------------------------------------------- cuerpos fijados (arrastre con el mouse)
  _allocPins() {
    this.pinned = new Uint8Array(this.n);
    this.pinPos = new Float64Array(3 * this.n);
    this.pinVel = new Float64Array(3 * this.n);
    this.pinCount = 0;
  }

  /**
   * Fija un cuerpo: mientras esté fijado se queda donde lo pongas (pos = pinPos, vel = pinVel
   * después de cada paso) pero SIGUE atrayendo a los demás. Al soltarlo (`unpin`) continúa con
   * la velocidad que tenga en ese momento.
   */
  pin(i) {
    if (!this.pinned[i]) { this.pinned[i] = 1; this.pinCount++; }
    for (let k = 0; k < 3; k++) {
      this.pinPos[3 * i + k] = this.pos[3 * i + k];
      this.pinVel[3 * i + k] = this.vel[3 * i + k];
    }
  }

  unpin(i) {
    if (this.pinned[i]) { this.pinned[i] = 0; this.pinCount--; }
    this.accValid = false;
  }

  isPinned(i) { return !!this.pinned[i]; }

  /** Mueve un cuerpo fijado a una posición nueva. */
  movePinned(i, p) {
    for (let k = 0; k < 3; k++) { this.pinPos[3 * i + k] = p[k]; this.pos[3 * i + k] = p[k]; }
    this.accValid = false;
  }

  _applyPins() {
    if (!this.pinCount) return;
    for (let i = 0; i < this.n; i++) {
      if (!this.pinned[i]) continue;
      for (let k = 0; k < 3; k++) {
        this.pos[3 * i + k] = this.pinPos[3 * i + k];
        this.vel[3 * i + k] = this.pinVel[3 * i + k];
      }
    }
    this.accValid = false; // la posición restaurada invalida la aceleración en caché
  }

  // ---------------------------------------------------- añadir / quitar cuerpos en caliente
  /** Añade un cuerpo {m, r:[x,y,z], v:[vx,vy,vz]} y devuelve su índice. */
  addBody({ m, r, v = [0, 0, 0], bh = false }) {
    const n = this.n, N = n + 1;
    const grow = (a, k) => { const b = new Float64Array(N * k); b.set(a); return b; };
    this.m = grow(this.m, 1);
    this.pos = grow(this.pos, 3);
    this.vel = grow(this.vel, 3);
    this.acc = grow(this.acc, 3);
    this.pinPos = grow(this.pinPos, 3);
    this.pinVel = grow(this.pinVel, 3);
    const pinned = new Uint8Array(N); pinned.set(this.pinned); this.pinned = pinned;
    const bhf = new Uint8Array(N); bhf.set(this.bh); this.bh = bhf;
    if (bh) { this.bh[n] = 1; this.bhCount++; }
    this.m[n] = m;
    this.pos.set(r, 3 * n);
    this.vel.set(v, 3 * n);
    this.n = N;
    this._allocRK();
    this.accValid = false;
    return n;
  }

  /** Elimina el cuerpo i (los índices posteriores bajan una posición). */
  removeBody(i) {
    const n = this.n, N = n - 1;
    const drop = (a, k) => {
      const b = new a.constructor(N * k);
      b.set(a.subarray(0, i * k));
      b.set(a.subarray((i + 1) * k), i * k);
      return b;
    };
    this.m = drop(this.m, 1);
    this.pos = drop(this.pos, 3);
    this.vel = drop(this.vel, 3);
    this.acc = drop(this.acc, 3);
    this.pinPos = drop(this.pinPos, 3);
    this.pinVel = drop(this.pinVel, 3);
    this.pinned = drop(this.pinned, 1);
    this.pinCount = this.pinned.reduce((s, x) => s + x, 0);
    this.bh = drop(this.bh, 1);
    this.bhCount = this.bh.reduce((s, x) => s + x, 0);
    this.n = N;
    this._allocRK();
    this.accValid = false;
  }

  /**
   * Índice del cuerpo que más atrae a i (máximo de m_j / r²), o −1 si no hay candidato.
   * `accept(j)` permite filtrar (p. ej. sólo soles).
   */
  dominantAttractor(i, accept = null) {
    let best = -1, bestV = -Infinity;
    for (let j = 0; j < this.n; j++) {
      if (j === i || (accept && !accept(j))) continue;
      const dx = this.pos[3 * j] - this.pos[3 * i], dy = this.pos[3 * j + 1] - this.pos[3 * i + 1], dz = this.pos[3 * j + 2] - this.pos[3 * i + 2];
      const v = this.m[j] / (dx * dx + dy * dy + dz * dz + 1e-12);
      if (v > bestV) { bestV = v; best = j; }
    }
    return best;
  }

  // ----------------------------------------------------------------------- fuerzas
  /**
   * Aceleraciones por suma directa O(N²) usando la 3ª ley de Newton: cada par se evalúa una vez
   * y la fuerza se aplica con signo opuesto. Así el momento lineal se conserva a nivel de redondeo.
   */
  computeAcc(pos, out) {
    const { n, m, G } = this;
    const eps2 = this.eps * this.eps;
    out.fill(0);
    for (let i = 0; i < n; i++) {
      const ix = 3 * i;
      for (let j = i + 1; j < n; j++) {
        const jx = 3 * j;
        const dx = pos[jx] - pos[ix];
        const dy = pos[jx + 1] - pos[ix + 1];
        const dz = pos[jx + 2] - pos[ix + 2];
        let r2 = dx * dx + dy * dy + dz * dz + eps2; // suavizado: evita la singularidad r → 0
        let inv;
        if (this.bhCount && (this.bh[i] || this.bh[j])) {
          // Potencial de Paczyński–Wiita: Φ = −G M / (r − r_s), con r_s = 2GM/c². Reproduce el horizonte (r_s),
          // la órbita circular estable más interna (ISCO = 3 r_s) y la esfera de fotones aproximada.
          const r = Math.sqrt(r2), dd = Math.max(r - this._rsPair(i, j), 0.02 * this._rsPair(i, j));
          inv = G / (dd * dd * r);
        } else inv = G / (r2 * Math.sqrt(r2));       // G / (r² + ε²)^{3/2}
        const fi = m[j] * inv;
        const fj = m[i] * inv;
        out[ix] += fi * dx;     out[ix + 1] += fi * dy;     out[ix + 2] += fi * dz;
        out[jx] -= fj * dx;     out[jx + 1] -= fj * dy;     out[jx + 2] -= fj * dz;
      }
    }
  }

  // ------------------------------------------------------- agujeros negros (potencial pseudo-newtoniano)
  /** Radio de Schwarzschild del cuerpo i: r_s = 2 G m / c². */
  horizonRadius(i) { return (2 * this.G * this.m[i]) / (this.c * this.c); }

  /** Suma de radios de horizonte de los agujeros negros del par (i, j). */
  _rsPair(i, j) { return (this.bh[i] ? this.horizonRadius(i) : 0) + (this.bh[j] ? this.horizonRadius(j) : 0); }

  setBlackHole(i, flag = true) {
    if (!!this.bh[i] === flag) return;
    this.bh[i] = flag ? 1 : 0; this.bhCount += flag ? 1 : -1; this.accValid = false;
  }

  isBlackHole(i) { return !!this.bh[i]; }

  /** Pares (agujero negro, cuerpo) con el cuerpo dentro del horizonte: [[bhIndex, bodyIndex], …]. */
  findCaptures() {
    const out = [];
    if (!this.bhCount) return out;
    for (let i = 0; i < this.n; i++) {
      if (!this.bh[i]) continue;
      const rs = this.horizonRadius(i);
      for (let j = 0; j < this.n; j++) {
        if (j === i) continue;
        if (this.bh[j] && this.m[j] > this.m[i]) continue; // el menor es tragado por el mayor
        const rsum = this.bh[j] ? rs + this.horizonRadius(j) : rs;
        const d = Math.hypot(this.pos[3 * i] - this.pos[3 * j], this.pos[3 * i + 1] - this.pos[3 * j + 1], this.pos[3 * i + 2] - this.pos[3 * j + 2]);
        if (d < rsum) out.push([i, j]);
      }
    }
    return out;
  }

  // ------------------------------------------------------------------ integradores
  /** Leapfrog KDK (velocity-Verlet): simpléctico, reversible, 1 evaluación de fuerza por paso. */
  stepLeapfrog(dt) {
    const { pos, vel, acc } = this;
    const N3 = 3 * this.n;
    if (!this.accValid) { this.computeAcc(pos, acc); this.accValid = true; }
    const h = 0.5 * dt;
    for (let k = 0; k < N3; k++) vel[k] += h * acc[k];   // kick
    for (let k = 0; k < N3; k++) pos[k] += dt * vel[k];  // drift
    this.computeAcc(pos, acc);
    for (let k = 0; k < N3; k++) vel[k] += h * acc[k];   // kick
    this.t += dt;
  }

  /** Yoshida 4: tres pasos leapfrog con coeficientes (w1, w0, w1). Orden 4, simpléctico. */
  stepYoshida4(dt) {
    const { pos, vel } = this;
    const a = this._atmp;
    const N3 = 3 * this.n;
    for (let s = 0; s < 3; s++) {
      for (let k = 0; k < N3; k++) pos[k] += YC[s] * dt * vel[k];
      this.computeAcc(pos, a);
      for (let k = 0; k < N3; k++) vel[k] += YD[s] * dt * a[k];
    }
    for (let k = 0; k < N3; k++) pos[k] += YC[3] * dt * vel[k];
    this.t += dt;
    this.accValid = false;
  }

  /** Derivada del sistema de primer orden y = [pos, vel]. */
  _deriv(y, out) {
    const N3 = 3 * this.n;
    const a = this._atmp;
    this.computeAcc(y.subarray(0, N3), a);
    for (let k = 0; k < N3; k++) {
      out[k] = y[N3 + k];  // r' = v
      out[N3 + k] = a[k];  // v' = a(r)
    }
  }

  /** Runge-Kutta clásico de orden 4. NO simpléctico: la energía deriva secularmente. */
  stepRK4(dt) {
    const N3 = 3 * this.n, D = 2 * N3;
    const { _y: y, _k1: k1, _k2: k2, _k3: k3, _k4: k4, _ytmp: yt } = this;
    y.set(this.pos, 0); y.set(this.vel, N3);
    this._deriv(y, k1);
    for (let i = 0; i < D; i++) yt[i] = y[i] + 0.5 * dt * k1[i];
    this._deriv(yt, k2);
    for (let i = 0; i < D; i++) yt[i] = y[i] + 0.5 * dt * k2[i];
    this._deriv(yt, k3);
    for (let i = 0; i < D; i++) yt[i] = y[i] + dt * k3[i];
    this._deriv(yt, k4);
    const c = dt / 6;
    for (let i = 0; i < D; i++) y[i] += c * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    this.pos.set(y.subarray(0, N3));
    this.vel.set(y.subarray(N3));
    this.t += dt;
    this.accValid = false;
  }

  step(dt, method = 'leapfrog') {
    if (method === 'yoshida4') this.stepYoshida4(dt);
    else if (method === 'rk4') this.stepRK4(dt);
    else this.stepLeapfrog(dt);
    this._applyPins(); // los cuerpos fijados (arrastrados con el mouse) no se mueven por la dinámica
    if (this.bhCount) this._horizonGuard();
  }

  /**
   * Guardia del horizonte, en CADA paso (no sólo al final del fotograma): un cuerpo que cruza r_s se funde físicamente con
   * el agujero negro (ambos pasan al estado del centro de masas del par, conservando masa y momento) y queda a la espera de
   * que la app lo trague. Sin esto el cuerpo atravesaba el pozo del potencial y salía por el otro lado a velocidades absurdas.
   */
  _horizonGuard() {
    const { pos, vel, m } = this;
    for (const [i, j] of this.findCaptures()) {
      const M = m[i] + m[j];
      for (let k = 0; k < 3; k++) {
        const r = (m[i] * pos[3 * i + k] + m[j] * pos[3 * j + k]) / M, v = (m[i] * vel[3 * i + k] + m[j] * vel[3 * j + k]) / M;
        pos[3 * i + k] = pos[3 * j + k] = r; vel[3 * i + k] = vel[3 * j + k] = v;
      }
      this.accValid = false;
    }
  }

  // ------------------------------------------------------------------- paso adaptativo
  /**
   * Paso sugerido por la escala de tiempo local más corta del sistema:
   *   τ_caída  = sqrt( r³ / (G (m_i+m_j)) )     (tiempo dinámico del par)
   *   τ_cruce  = r / |v_rel|                     (tiempo de cruce)
   *   dt = η · min_{i<j} min(τ_caída, τ_cruce)
   * NOTA: variar dt rompe la simplecticidad exacta (la energía deja de estar acotada para
   * siempre) pero reduce mucho el error en encuentros cercanos. Es un compromiso estándar.
   */
  suggestDt(dtMax, eta = 0.03) {
    const { n, m, pos, vel, G } = this;
    const eps2 = this.eps * this.eps;
    let tmin = Infinity;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[3 * j] - pos[3 * i], dy = pos[3 * j + 1] - pos[3 * i + 1], dz = pos[3 * j + 2] - pos[3 * i + 2];
        let r2 = dx * dx + dy * dy + dz * dz + eps2;
        let r = Math.sqrt(r2);
        if (this.bhCount && (this.bh[i] || this.bh[j])) { // cerca de un agujero negro la escala útil es r − r_s
          const rs = this._rsPair(i, j); r = Math.max(r - rs, 0.05 * rs); r2 = r * r;
        }
        const dvx = vel[3 * j] - vel[3 * i], dvy = vel[3 * j + 1] - vel[3 * i + 1], dvz = vel[3 * j + 2] - vel[3 * i + 2];
        const v = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz) + 1e-12;
        const tff = Math.sqrt(r2 * r / (G * (m[i] + m[j])));
        tmin = Math.min(tmin, tff, r / v);
      }
    }
    return Math.min(dtMax, eta * tmin);
  }

  /**
   * Avanza `simTime` unidades de tiempo de simulación con pasos ≤ dt.
   * Si `adaptive` es false se usan exactamente round(simTime/dt) pasos de tamaño dt.
   * Si se pasa `twin`, ese sistema avanza con la MISMA secuencia de pasos (imprescindible
   * para medir la divergencia de trayectorias vecinas con el método del gemelo perturbado).
   * `onSample(stepIndex)` se invoca cada `sampleEvery` pasos (para alimentar las estelas).
   * @returns {number} número de pasos realizados
   */
  advance(simTime, dt, method, { adaptive = false, eta = 0.03, twin = null, sampleEvery = 0, onSample = null, maxSteps = 4000 } = {}) {
    let steps = 0;
    if (!adaptive) {
      const nSteps = Math.max(1, Math.round(simTime / dt));
      for (let s = 0; s < nSteps; s++) {
        this.step(dt, method);
        if (twin) twin.step(dt, method);
        steps++;
        if (onSample && sampleEvery && steps % sampleEvery === 0) onSample(steps);
      }
      return steps;
    }
    let remaining = simTime;
    while (remaining > 1e-12 && steps < maxSteps) {
      const h = Math.min(this.suggestDt(dt, eta), remaining);
      this.step(h, method);
      if (twin) twin.step(h, method);
      remaining -= h;
      steps++;
      if (onSample && sampleEvery && steps % sampleEvery === 0) onSample(steps);
    }
    return steps;
  }

  // ----------------------------------------------------- invariantes y diagnósticos
  kineticEnergy() {
    let K = 0;
    for (let i = 0; i < this.n; i++) {
      const vx = this.vel[3 * i], vy = this.vel[3 * i + 1], vz = this.vel[3 * i + 2];
      K += 0.5 * this.m[i] * (vx * vx + vy * vy + vz * vz);
    }
    return K;
  }

  /** U = −G Σ_{i<j} m_i m_j / sqrt(r² + ε²)  (consistente con la fuerza suavizada; con agujero negro, Paczyński–Wiita). */
  potentialEnergy() {
    const { n, m, pos, G } = this;
    const eps2 = this.eps * this.eps;
    let U = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const dx = pos[3 * j] - pos[3 * i], dy = pos[3 * j + 1] - pos[3 * i + 1], dz = pos[3 * j + 2] - pos[3 * i + 2];
        if (this.bhCount && (this.bh[i] || this.bh[j])) {
          const rs = this._rsPair(i, j), r = Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
          U -= G * m[i] * m[j] / Math.max(r - rs, 0.02 * rs); // Paczyński–Wiita (consistente con la fuerza)
        } else U -= G * m[i] * m[j] / Math.sqrt(dx * dx + dy * dy + dz * dz + eps2);
      }
    }
    return U;
  }

  totalEnergy() { return this.kineticEnergy() + this.potentialEnergy(); }

  /** L = Σ m_i (r_i × v_i) */
  angularMomentum() {
    const L = [0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      const x = this.pos[3 * i], y = this.pos[3 * i + 1], z = this.pos[3 * i + 2];
      const vx = this.vel[3 * i], vy = this.vel[3 * i + 1], vz = this.vel[3 * i + 2];
      L[0] += this.m[i] * (y * vz - z * vy);
      L[1] += this.m[i] * (z * vx - x * vz);
      L[2] += this.m[i] * (x * vy - y * vx);
    }
    return L;
  }

  linearMomentum() {
    const P = [0, 0, 0];
    for (let i = 0; i < this.n; i++) {
      for (let c = 0; c < 3; c++) P[c] += this.m[i] * this.vel[3 * i + c];
    }
    return P;
  }

  centerOfMass() {
    const c = [0, 0, 0];
    let M = 0;
    for (let i = 0; i < this.n; i++) {
      M += this.m[i];
      for (let k = 0; k < 3; k++) c[k] += this.m[i] * this.pos[3 * i + k];
    }
    return c.map((v) => v / M);
  }

  /** Distancia mínima entre pares (para avisar de encuentros cercanos). */
  minSeparation() {
    let r2min = Infinity;
    for (let i = 0; i < this.n; i++) {
      for (let j = i + 1; j < this.n; j++) {
        const dx = this.pos[3 * j] - this.pos[3 * i], dy = this.pos[3 * j + 1] - this.pos[3 * i + 1], dz = this.pos[3 * j + 2] - this.pos[3 * i + 2];
        r2min = Math.min(r2min, dx * dx + dy * dy + dz * dz);
      }
    }
    return Math.sqrt(r2min);
  }

  /** Cambia una masa en caliente; invalida la aceleración en caché. */
  setMass(i, mass) { this.m[i] = mass; this.accValid = false; }
  setEps(eps) { this.eps = eps; this.accValid = false; }

  /** Multiplica todas las velocidades (cambio en caliente de la energía cinética). */
  scaleVelocities(f) { for (let k = 0; k < this.vel.length; k++) this.vel[k] *= f; }

  setBodyState(i, pos, vel) {
    if (pos) { this.pos.set(pos, 3 * i); if (this.pinned[i]) this.pinPos.set(pos, 3 * i); }
    if (vel) { this.vel.set(vel, 3 * i); if (this.pinned[i]) this.pinVel.set(vel, 3 * i); }
    this.accValid = false;
  }

  /** Lleva el sistema al marco del centro de masas (pos y vel del CM = 0). */
  toCOMFrame() {
    const c = this.centerOfMass();
    const P = this.linearMomentum();
    let M = 0;
    for (let i = 0; i < this.n; i++) M += this.m[i];
    for (let i = 0; i < this.n; i++) {
      for (let k = 0; k < 3; k++) {
        this.pos[3 * i + k] -= c[k];
        this.vel[3 * i + k] -= P[k] / M;
      }
    }
    this.accValid = false;
  }
}

// ------------------------------------------------------------ utilidades para el gemelo
/** Distancia euclídea en el espacio de fases (6N dimensiones) entre dos sistemas. */
export function phaseDistance(a, b) {
  let s = 0;
  for (let k = 0; k < a.pos.length; k++) {
    const dp = a.pos[k] - b.pos[k], dv = a.vel[k] - b.vel[k];
    s += dp * dp + dv * dv;
  }
  return Math.sqrt(s);
}

/** Copia de `sys` desplazada una distancia d0 en una dirección aleatoria del espacio de fases. */
export function makePerturbedTwin(sys, d0, rng = Math.random) {
  const twin = sys.clone();
  const n3 = sys.pos.length;
  const dx = new Float64Array(2 * n3);
  let norm = 0;
  for (let k = 0; k < 2 * n3; k++) {
    // Box–Muller para una dirección uniforme sobre la esfera de 6N dimensiones
    const u = Math.max(rng(), 1e-12), v = rng();
    dx[k] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    norm += dx[k] * dx[k];
  }
  norm = Math.sqrt(norm);
  for (let k = 0; k < n3; k++) {
    twin.pos[k] += (d0 * dx[k]) / norm;
    twin.vel[k] += (d0 * dx[n3 + k]) / norm;
  }
  twin.accValid = false;
  return twin;
}
