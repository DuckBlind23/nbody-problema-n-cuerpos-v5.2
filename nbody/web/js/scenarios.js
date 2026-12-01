/**
 * scenarios.js — Escenarios preconfigurados (G = 1). Réplica exacta de python/scenarios.py.
 *
 * Cada escenario devuelve:
 *   { id, label, group, description, eps, dt, stepsPerFrame, viewRadius, bodies:[{name,m,r,v,color}] }
 * `viewRadius` sirve para encuadrar la cámara y dimensionar esferas y estelas.
 */

const COLORS = ['#ffb347', '#5cc8ff', '#ff6b9d', '#9dff7a'];

/** Lleva una lista de cuerpos al marco del centro de masas. */
function toCOM(bodies) {
  let M = 0;
  const c = [0, 0, 0], p = [0, 0, 0];
  for (const b of bodies) {
    M += b.m;
    for (let k = 0; k < 3; k++) { c[k] += b.m * b.r[k]; p[k] += b.m * b.v[k]; }
  }
  for (const b of bodies) {
    b.r = b.r.map((x, k) => x - c[k] / M);
    b.v = b.v.map((x, k) => x - p[k] / M);
  }
  return bodies;
}

/**
 * Añade nombre, color y TIPO a cada cuerpo. El tipo ('star' | 'planet' | 'comet') decide cómo se dibuja
 * (tamaño, halo, cola de cometa) y qué masa/velocidad se sugiere al añadir objetos nuevos.
 * `types` puede ser un texto (todos iguales) o una lista (uno por cuerpo).
 */
function withMeta(bodies, names = ['Cuerpo 1', 'Cuerpo 2', 'Cuerpo 3'], types = 'star') {
  return bodies.map((b, i) => ({
    name: names[i], color: COLORS[i % COLORS.length],
    type: Array.isArray(types) ? types[i] : types, ...b,
  }));
}

/** Órbita kepleriana de dos cuerpos que parte del apoastro (marco del CM). */
function kepler({ e, m1 = 1, m2 = 0.3, a = 1, G = 1 }) {
  const M = m1 + m2;
  const rApo = a * (1 + e);
  const vApo = Math.sqrt((G * M / a) * (1 - e) / (1 + e));
  return toCOM([
    { m: m1, r: [-(m2 / M) * rApo, 0, 0], v: [0, -(m2 / M) * vApo, 0] },
    { m: m2, r: [(m1 / M) * rApo, 0, 0], v: [0, (m1 / M) * vApo, 0] },
  ]);
}

export const SCENARIOS = [
  {
    id: 'one_body', group: '1 cuerpo', label: 'Un cuerpo aislado',
    description: 'Sin otros cuerpos no hay fuerza: movimiento rectilíneo uniforme (1ª ley de Newton). Energía, momento lineal y angular constantes.',
    eps: 0.02, dt: 0.02, stepsPerFrame: 2, viewRadius: 6,
    bodies: () => withMeta([{ m: 1, r: [-4, -1.5, -0.5], v: [0.4, 0.15, 0.05] }], ['Cuerpo'], 'planet'),
  },
  {
    id: 'kepler_circ', group: '2 cuerpos', label: 'Dos cuerpos — órbita circular',
    description: 'Problema de Kepler integrable. Ambos cuerpos giran en círculos alrededor del centro de masas. λ = 0.',
    eps: 0.005, dt: 0.01, stepsPerFrame: 3, viewRadius: 1.8,
    bodies: () => withMeta(kepler({ e: 0, m1: 1, m2: 0.3 }), ['Estrella', 'Planeta'], ['star', 'planet']),
  },
  {
    id: 'kepler_ecc', group: '2 cuerpos', label: 'Dos cuerpos — elipse excéntrica (e = 0.6)',
    description: 'Órbita elíptica cerrada: la energía y el momento angular se conservan; la 3ª ley de Kepler fija el periodo T = 2π√(a³/GM).',
    eps: 0.005, dt: 0.005, stepsPerFrame: 3, viewRadius: 2.4,
    bodies: () => withMeta(kepler({ e: 0.6, m1: 1, m2: 0.3 }), ['Estrella', 'Planeta'], ['star', 'planet']),
  },
  {
    id: 'figure8', group: '3 cuerpos', label: 'Tres cuerpos — «ocho» de Chenciner–Montgomery',
    description: 'Solución periódica exacta (T ≈ 6.3259) con tres masas iguales persiguiéndose sobre una figura en ocho. Estable pero frágil: modifica una masa y desaparece.',
    eps: 0.001, dt: 0.004, stepsPerFrame: 4, viewRadius: 1.6, period: 6.32591398,
    bodies: () => withMeta([
      { m: 1, r: [-0.97000436, 0.24308753, 0], v: [0.466203685, 0.43236573, 0] },
      { m: 1, r: [0.97000436, -0.24308753, 0], v: [0.466203685, 0.43236573, 0] },
      { m: 1, r: [0, 0, 0], v: [-0.93240737, -0.86473146, 0] },
    ]),
  },
  {
    id: 'lagrange', group: '3 cuerpos', label: 'Tres cuerpos — triángulo de Lagrange (inestable)',
    description: 'Triángulo equilátero rotante: solución exacta, pero con masas iguales es inestable. El error de redondeo la destruye tras unas vueltas: la sensibilidad en acción.',
    eps: 0.001, dt: 0.004, stepsPerFrame: 4, viewRadius: 1.2,
    bodies: () => {
      const L = 1, R = L / Math.sqrt(3), w = Math.sqrt(3 / (L ** 3));
      return withMeta([90, 210, 330].map((deg) => {
        const a = (deg * Math.PI) / 180;
        return { m: 1, r: [R * Math.cos(a), R * Math.sin(a), 0], v: [-w * R * Math.sin(a), w * R * Math.cos(a), 0] };
      }));
    },
  },
  {
    id: 'chaotic', group: '3 cuerpos', label: 'Tres cuerpos — caos general en 3D (λ ≈ 0.26)',
    description: 'Condiciones iniciales ligadas y genéricas. Dos copias que difieren en 10⁻⁸ divergen exponencialmente (λ ≈ 0.26, medido en Python). Pulsa «Lanzar gemelo perturbado».',
    eps: 0.02, dt: 0.002, stepsPerFrame: 6, viewRadius: 2.2,
    bodies: () => withMeta(toCOM([
      { m: 1, r: [-0.0295, 0.4784, 0.7457], v: [0.2488, -0.1257, 0.1108] },
      { m: 1, r: [0.5551, 0.9366, -0.812], v: [-0.7695, -0.0666, -0.3802] },
      { m: 1, r: [-0.5256, -1.415, 0.0663], v: [0.5207, 0.1923, 0.2695] },
    ])),
  },
  {
    id: 'pythagorean', group: '3 cuerpos', label: 'Tres cuerpos — problema pitagórico (3-4-5)',
    description: 'Burrau (1913): masas 3, 4 y 5 en reposo en los vértices de un triángulo 3-4-5. Encuentros cercanos y expulsión final de un cuerpo. Se recomienda dt adaptativo.',
    eps: 0.03, dt: 0.002, stepsPerFrame: 6, viewRadius: 3.2, adaptive: true,
    bodies: () => withMeta(toCOM([
      { m: 3, r: [1, 3, 0], v: [0, 0, 0] },
      { m: 4, r: [-2, -1, 0], v: [0, 0, 0] },
      { m: 5, r: [1, -1, 0], v: [0, 0, 0] },
    ]), ['m = 3', 'm = 4', 'm = 5']),
  },

  // ----------------------------------------------------------------- soles, planetas y cometas
  {
    id: 'sandbox', group: 'Soles, planetas y cometas', label: 'Lienzo libre — un Sol solo',
    description: 'Un Sol y nada más. Usa «Añadir objetos»: haz clic en la escena para colocar un planeta o un cometa y arrastra antes de soltar para lanzarlo con una velocidad.',
    eps: 0.005, dt: 0.01, stepsPerFrame: 4, viewRadius: 4,
    bodies: () => withMeta([{ m: 1, r: [0, 0, 0], v: [0, 0, 0], color: '#ffcf6b' }], ['Sol'], 'star'),
  },
  {
    id: 'solar', group: 'Soles, planetas y cometas', label: 'Mini sistema solar con cometa retrógrado',
    description: 'Un Sol, tres planetas en órbitas casi circulares y un cometa en una elipse muy alargada e inclinada que gira al revés. Su cola siempre apunta lejos del Sol y crece al acercarse.',
    eps: 0.005, dt: 0.008, stepsPerFrame: 4, viewRadius: 5.5,
    bodies: () => withMeta(toCOM([
      { m: 1, r: [0, 0, 0], v: [0, 0, 0], color: '#ffcf6b' },
      { m: 0.002, r: [1, 0, 0], v: [0, 1, 0], color: '#5cc8ff' },                        // v circular = √(GM/r)
      { m: 0.004, r: [0, 1.8, 0], v: [-0.7454, 0, 0], color: '#ff6b9d' },
      { m: 0.001, r: [-3, 0, 0], v: [0, -0.5774, 0], color: '#9dff7a' },
      { m: 1e-6, r: [4.5, 0, 0], v: [0, -0.2356, 0.1099], color: '#d6f1ff' },            // e ≈ 0.72, inclinado 25°
    ]), ['Sol', 'Planeta A', 'Planeta B', 'Planeta C', 'Cometa'], ['star', 'planet', 'planet', 'planet', 'comet']),
  },
  {
    id: 'binary_comet', group: 'Soles, planetas y cometas', label: 'Dos soles y un cometa',
    description: 'Dos soles de masas distintas giran uno alrededor del otro. Un cometa cae hacia ellos y los soles lo desvían, o incluso lo expulsan, de forma muy sensible: mueve el cometa o su flecha un poco y el resultado cambia por completo.',
    eps: 0.01, dt: 0.005, stepsPerFrame: 6, viewRadius: 6,
    bodies: () => withMeta([
      ...kepler({ e: 0, m1: 1, m2: 0.6, a: 1.2 }).map((b, i) => ({ ...b, color: ['#ffb347', '#9fd3ff'][i] })),
      { m: 1e-6, r: [6, 1, 0.5], v: [-0.22, 0.32, 0.02], color: '#d6f1ff' },
    ], ['Sol A', 'Sol B', 'Cometa'], ['star', 'star', 'comet']),
  },
  // ------------------------------------------------------------------------- agujeros negros
  // Unidades: G = 1, c = 5 → r_s = 2GM/c² (M = 4 → r_s = 0.32; ISCO = 3 r_s = 0.96). Potencial de Paczyński–Wiita.
  // Velocidad circular a distancia r:  v = √(G M r)/(r − r_s).
  {
    id: 'blackhole', group: 'Agujeros negros', label: 'Agujero negro y su sistema',
    description: 'Un agujero negro de 4 masas solares con su disco de acreción, una estrella en órbita, dos planetas y un cometa en caída casi radial. Observa la sombra, el anillo de Einstein, el disco curvado y la lente sobre las estrellas de fondo (gira la cámara a ras del disco). El cometa cruzará el horizonte y el agujero crecerá.',
    eps: 0.005, dt: 0.004, stepsPerFrame: 6, viewRadius: 5, adaptive: true,
    // El agujero negro se queda en el origen con una pequeña velocidad que anula el momento total (órbitas medidas respecto a él).
    bodies: () => withMeta([
      { m: 4, r: [0, 0, 0], v: [0, -0.1189, 0], color: '#c8a2ff' },
      { m: 0.5, r: [4.5, 0, 0], v: [0, 0.9511, 0], color: '#ffcf6b' },
      { m: 0.003, r: [0, 2.4, 0], v: [-1.49, -0.1189, 0], color: '#5cc8ff' },
      { m: 0.004, r: [-1.9, 0, 0], v: [0, -1.8639, 0], color: '#ff6b9d' },
      { m: 1e-6, r: [3.2, 3.2, 0.3], v: [-0.4, 0.0611, 0], color: '#d6f1ff' },
    ], ['Agujero negro', 'Sol', 'Planeta A', 'Planeta B', 'Cometa'], ['blackhole', 'star', 'planet', 'planet', 'comet']),
  },
  {
    id: 'tde', group: 'Agujeros negros', label: 'Destrucción por marea de un planeta',
    description: 'Un planeta cae desde lejos con muy poco momento angular y su periapsis queda DENTRO del límite de Roche pero fuera del horizonte: las mareas lo desgarran en fragmentos que se estiran en una corriente y caen al agujero negro, cuyo disco se enciende. Otro planeta, más lejos, sobrevive.',
    eps: 0.005, dt: 0.004, stepsPerFrame: 6, viewRadius: 6, adaptive: true,
    bodies: () => withMeta(toCOM([
      { m: 4, r: [0, 0, 0], v: [0, 0, 0], color: '#c8a2ff' },
      { m: 0.01, r: [5, 0, 0], v: [0, 0.66 * 0.9776, 0], color: '#5cc8ff' }, // 0.66·v_circ(5): periapsis ≈ 0.85 < r_Roche
      { m: 0.003, r: [-3.2, 0, 0], v: [0, -1.3, 0], color: '#9dff7a' },
      { m: 0.5, r: [0, 8, 0], v: [-0.74, 0, 0], color: '#ffcf6b' },
    ]), ['Agujero negro', 'Planeta condenado', 'Planeta lejano', 'Sol'], ['blackhole', 'planet', 'planet', 'star']),
  },
];

export function getScenario(id) {
  const s = SCENARIOS.find((x) => x.id === id);
  if (!s) throw new Error(`Escenario desconocido: ${id}`);
  return { ...s, bodies: s.bodies() };
}
