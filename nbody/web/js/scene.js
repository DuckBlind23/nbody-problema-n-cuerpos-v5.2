/**
 * scene.js — Escena Three.js con estética de «mapa de nave»: soles luminosos con corona,
 * planetas poligonales (flat shading) iluminados por los soles, cometas rocosos con dos colas
 * (iónica y de polvo), estelas finas como líneas de órbita, flechas de velocidad y trayectoria
 * prevista. No contiene física: sólo lee posiciones y velocidades.
 *
 * Iluminación: cada Sol es una PointLight SIN atenuación por distancia (decay = 0) para que el
 * brillo del hemisferio iluminado sea predecible; el hemisferio oscuro recibe sólo una luz
 * ambiente tenue y azulada, como en un mapa espacial.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Trail } from './trails.js';
import { BH_VERT, BH_FRAG } from './blackhole_shader.js';
import { MAXS, MAXO, makeRealShared, makePlanetMat, makeRockMat, makeRingMat, makeAtmMat, makeStarMat } from './real_shader.js';

export const TYPE_LABEL = { star: 'Sol', planet: 'Planeta', comet: 'Cometa', debris: 'Fragmento', blackhole: 'Agujero negro' };

/**
 * Estilo por tipo de objeto.
 *   base : radio visual como fracción del radio de vista del escenario
 *   glow : tamaño del halo (en radios) y su opacidad
 *   ref  : masa «típica» del tipo, como fracción de la masa mayor del escenario
 */
export const TYPE_STYLE = {
  star:   { base: 0.050, glow: 12,  glowOpacity: 1.0,  ref: 1 },
  planet: { base: 0.016, glow: 1,   glowOpacity: 0,    ref: 0.003 },
  comet:  { base: 0.009, glow: 6,   glowOpacity: 0.5,  ref: 1e-6 },
  debris: { base: 0.006, glow: 1,   glowOpacity: 0,    ref: 1e-5 },
  blackhole: { base: 0.01, glow: 1, glowOpacity: 0,    ref: 2.5 }, // el radio visual es el real: r_s = 2GM/c²
};

const MAX_LIGHTS = 8;
const MAX_LENSES = 3;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const hash = (n) => { const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); };
function strHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/** Resplandor circular suave (bloom) de las estrellas en modo realista. Sin destellos en cruz: la luz real no los produce. */
function makeGlareTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0.0, 'rgba(255,255,255,0.8)');
  grad.addColorStop(0.08, 'rgba(255,255,255,0.28)');
  grad.addColorStop(0.3, 'rgba(255,255,255,0.05)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/** Textura radial para el halo luminoso. */
function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0.0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.18, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.12)');
  grad.addColorStop(1.0, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

/**
 * Icosfera de pocas caras con color POR CARA (aspecto poligonal tipo «low-poly»).
 *  · «continentes»: ruido suave (suma de senos) sobre el centroide de cada cara → dos tonos.
 *  · `ice`  : casquetes polares claros.
 *  · `rough`: deforma la superficie (cometas/asteroides). La deformación es función de la posición,
 *             así los vértices duplicados de caras vecinas se desplazan igual y no aparecen grietas.
 * La geometría del icosaedro NO es indexada: cada triángulo tiene sus 3 vértices propios (9 floats).
 */
function makeRockGeometry(detail, seed, base, alt, { ice = false, rough = 0 } = {}) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const pos = g.attributes.position.array;
  if (rough > 0) {
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i], y = pos[i + 1], z = pos[i + 2];
      const d = 1 + (rough * (Math.sin(x * 3.1 + seed * 40) + Math.sin(y * 4.3 + seed * 70) + Math.sin(z * 3.7 + seed * 90))) / 3;
      pos[i] = x * d; pos[i + 1] = y * d; pos[i + 2] = z * d;
    }
    g.attributes.position.needsUpdate = true;
  }
  const col = new Float32Array(pos.length);
  const c = new THREE.Color();
  for (let i = 0; i + 8 < pos.length; i += 9) {
    const cx = (pos[i] + pos[i + 3] + pos[i + 6]) / 3;
    const cy = (pos[i + 1] + pos[i + 4] + pos[i + 7]) / 3;
    const cz = (pos[i + 2] + pos[i + 5] + pos[i + 8]) / 3;
    const n = Math.sin(cx * 2.3 + seed * 10) + Math.sin(cy * 2.9 + seed * 20 + 1.3) + Math.sin(cz * 2.1 + seed * 30 + 2.1)
      + 0.6 * Math.sin((cx + cy + cz) * 4.2 + seed * 7);
    c.copy(base);
    if (n > 0.5) c.lerp(alt, Math.min(1, (n - 0.5) * 0.9));
    if (ice && Math.abs(cz) / (Math.hypot(cx, cy, cz) || 1) > 0.88) c.set(0xe9f2ff);
    c.multiplyScalar(0.82 + 0.3 * hash(i * 0.37 + seed * 100));
    for (let k = 0; k < 3; k++) { col[i + 3 * k] = c.r; col[i + 3 * k + 1] = c.g; col[i + 3 * k + 2] = c.b; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}



/** Anillo fino y suave (onda de choque). */
function makeRingTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  grad.addColorStop(0, 'rgba(255,255,255,0)'); grad.addColorStop(0.82, 'rgba(255,255,255,0)');
  grad.addColorStop(0.93, 'rgba(255,255,255,0.9)'); grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

// ------------------------------------------------------------------ planetas ilustrados
function rng(seed) { let a = Math.floor(seed * 4294967296) >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Estilos de planeta: colores planos, estilo ilustración (sin degradados suaves). */
const PLANET_STYLES = [
  { id: 'earth',   kind: 'earth' },
  { id: 'jupiter', kind: 'bands', cols: ['#d9a066', '#f1d8b0', '#b8683a', '#e8c08a', '#9c5a3a', '#f4e3c3'], n: 11 },
  { id: 'saturn',  kind: 'bands', cols: ['#e8cf94', '#f4e6bd', '#d4b574', '#efd9a2'], n: 9, ring: true },
  { id: 'uranus',  kind: 'bands', cols: ['#8fe3e6', '#7ad4da', '#a5eef0', '#86dde0'], n: 5 },
  { id: 'mars',    kind: 'patch', base: '#c4573a', alt: '#8f3a28', ice: '#f1e6df' },
  { id: 'neptune', kind: 'bands', cols: ['#3a5fd9', '#2f4cb8', '#4f78f0', '#2a3f9a'], n: 7 },
];

function makePlanetTexture(style, seed) {
  const W = 256, H = 128, c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d'), R = rng(seed);
  if (style.kind === 'bands') {
    const n = style.n, cols = style.cols;
    for (let k = 0; k < n; k++) {
      const y0 = (k / n) * H, y1 = ((k + 1) / n) * H;
      g.fillStyle = cols[Math.floor(R() * cols.length)];
      g.beginPath(); g.moveTo(0, y0);
      for (let x = 0; x <= W; x += 8) g.lineTo(x, y0 + Math.sin(x * 0.09 + k * 2.1) * 2.2);
      for (let x = W; x >= 0; x -= 8) g.lineTo(x, y1 + Math.sin(x * 0.09 + (k + 1) * 2.1) * 2.2);
      g.closePath(); g.fill();
    }
    if (style.id === 'jupiter') { // gran mancha
      g.fillStyle = '#b04a30'; g.beginPath(); g.ellipse(W * 0.62, H * 0.62, 14, 8, 0, 0, 7); g.fill();
      g.fillStyle = '#d9825a'; g.beginPath(); g.ellipse(W * 0.62, H * 0.62, 7, 4, 0, 0, 7); g.fill();
    }
  } else if (style.kind === 'earth') {
    g.fillStyle = '#2c6fd0'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#3f86e0'; for (let i = 0; i < 10; i++) { g.beginPath(); g.ellipse(R() * W, R() * H, 20 + R() * 20, 6 + R() * 8, 0, 0, 7); g.fill(); }
    for (let i = 0; i < 6; i++) { // continentes: manchas verdes con interior ocre
      const x = R() * W, y = H * (0.2 + 0.6 * R()), rx = 14 + R() * 26, ry = 8 + R() * 14;
      g.fillStyle = '#3e9a4c'; g.beginPath(); g.ellipse(x, y, rx, ry, R() * 3, 0, 7); g.fill();
      g.fillStyle = '#7bbf55'; g.beginPath(); g.ellipse(x + 2, y - 1, rx * 0.55, ry * 0.5, R() * 3, 0, 7); g.fill();
      if (R() < 0.4) { g.fillStyle = '#c9b06a'; g.beginPath(); g.ellipse(x - 3, y + 2, rx * 0.25, ry * 0.3, 0, 0, 7); g.fill(); }
    }
    g.fillStyle = 'rgba(255,255,255,.85)'; for (let i = 0; i < 14; i++) { g.beginPath(); g.ellipse(R() * W, R() * H, 12 + R() * 22, 2 + R() * 3, 0, 0, 7); g.fill(); }
    g.fillStyle = '#eef5ff'; g.fillRect(0, 0, W, 9); g.fillRect(0, H - 9, W, 9);
  } else { // patch (rocoso)
    g.fillStyle = style.base; g.fillRect(0, 0, W, H);
    g.fillStyle = style.alt; for (let i = 0; i < 18; i++) { g.beginPath(); g.ellipse(R() * W, R() * H, 8 + R() * 22, 5 + R() * 10, R() * 3, 0, 7); g.fill(); }
    g.fillStyle = style.ice; g.fillRect(0, 0, W, 7); g.fillRect(0, H - 7, W, 7);
  }
  const tex = new THREE.CanvasTexture(c);
  if (THREE.SRGBColorSpace) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Trayectoria prevista: línea con degradado (brillante al inicio, tenue al final) cuyo buffer se
 * reescribe entero cada vez que cambia lo que estás editando.
 */
class PredictionLine {
  constructor(scene, maxPoints = 1300) {
    this.max = maxPoints;
    this.positions = new Float32Array(maxPoints * 3);
    this.colors = new Float32Array(maxPoints * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.material = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false,
    });
    this.line = new THREE.Line(this.geometry, this.material);
    this.line.frustumCulled = false;
    this.line.renderOrder = 6;
    this.line.visible = false;
    scene.add(this.line);
    this.base = new THREE.Color(0xffffff);
  }

  /** @param {Float32Array|number[]} pts posiciones x,y,z consecutivas  @param {number} count nº de puntos */
  set(pts, count, color = 0xffffff) {
    count = Math.min(count, this.max);
    this.base.set(color);
    for (let k = 0; k < count; k++) {
      this.positions[3 * k] = pts[3 * k]; this.positions[3 * k + 1] = pts[3 * k + 1]; this.positions[3 * k + 2] = pts[3 * k + 2];
      const f = 1 - 0.85 * (k / Math.max(1, count - 1));
      this.colors[3 * k] = this.base.r * f; this.colors[3 * k + 1] = this.base.g * f; this.colors[3 * k + 2] = this.base.b * f;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.color.needsUpdate = true;
    this.geometry.setDrawRange(0, count);
    this.line.visible = count > 1;
  }

  hide() { this.line.visible = false; }
}

/**
 * Cola de cometa: nube de partículas que parte del núcleo hacia una dirección dada.
 * Un cometa tiene dos: la cola IÓNICA (azulada, recta, siempre lejos del Sol) y la de POLVO
 * (amarillenta, más corta y curvada hacia atrás respecto al movimiento).
 */
class CometTail {
  constructor(scene, { n = 110, rgb = [0.55, 0.85, 1.0], size = 2.6 } = {}) {
    this.n = n;
    this.positions = new Float32Array(n * 3);
    const colors = new Float32Array(n * 3);
    this.jitter = new Float32Array(n * 3);
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1), f = Math.pow(1 - t, 1.6);
      colors.set([rgb[0] * f, rgb[1] * f, rgb[2] * f], 3 * k); // se apaga hacia la punta
      this.jitter.set([Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1], 3 * k);
    }
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.material = new THREE.PointsMaterial({
      size, sizeAttenuation: false, vertexColors: true, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.scene = scene;
    scene.add(this.points);
  }

  /** @param {ArrayLike<number>} p núcleo  @param {number[]} dir unitario  @param {number} L longitud */
  update(p, dir, L) {
    const n = this.n;
    for (let k = 0; k < n; k++) {
      const t = k / (n - 1);
      const along = L * Math.pow(t, 1.15), spread = L * 0.06 * t;
      for (let c = 0; c < 3; c++) this.positions[3 * k + c] = p[c] + dir[c] * along + this.jitter[3 * k + c] * spread;
    }
    this.geometry.attributes.position.needsUpdate = true;
  }

  setVisible(v) { this.points.visible = v; }

  dispose() {
    this.scene.remove(this.points);
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class SceneView {
  constructor(container) {
    this.container = container;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setClearColor(0x04060b, 1);
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(50, 1, 0.01, 2000);
    // IMPORTANTE: OrbitControls toma el eje «arriba» de camera.up en el momento de construirse.
    // Hay que fijarlo ANTES; si no, la cámara orbitaría alrededor del eje Y en vez del Z.
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.07;
    this.controls.zoomSpeed = 0.8;
    this.controls.addEventListener('start', () => { this._tween = null; }); // el usuario manda sobre la animación

    this.glowTex = makeGlowTexture();
    this.glareTex = makeGlareTexture();
    this.realShared = makeRealShared(THREE);
    this.exposure = 1;
    this.bodies = [];   // por cuerpo: ver addBodyVisual
    this.handles = [];  // punta de cada flecha de velocidad (el «asa» que se arrastra)
    this.viewRadius = 2;
    this.mScale = 1;
    this.trailLength = 1500;
    this.showGhosts = false;
    this.selected = -1;
    this.mapView = false;
    this.planetCount = 0;
    this.fabricGain = 1;
    this.G = 1; this.cLight = 5;     // para el radio de Schwarzschild r_s = 2GM/c²
    this.lensOn = true; this.lens = null; this.lensFailed = false; this.accFlare = 0;
    this.effects = [];
    this._tween = null;
    this._time = 0;
    this.pred = new PredictionLine(this.scene);
    this._tmpDir = new THREE.Vector3();
    this._v = new THREE.Vector3();

    // Luz ambiente tenue y azulada: el lado oscuro de los planetas casi no se ve (como en el mapa de la nave)
    this.ambient = new THREE.AmbientLight(0x8a93b0, 1.6);
    this.scene.add(this.ambient);
    this.realistic = false;   // «modo realista» (cinemático); el modo normal no cambia
    this.shadowsOn = true;

    this._buildStarfield();
    this._buildGrid();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
  }

  _buildStarfield() {
    // Cielo con banda tipo Vía Láctea: la mayoría de las estrellas se concentran cerca de un plano inclinado,
    // con tamaños y colores variados (azuladas, blancas, doradas) y puntos redondos suaves.
    const N = 7000;
    const pos = new Float32Array(N * 3), col = new Float32Array(N * 3), siz = new Float32Array(N);
    const nx = Math.sin(0.9) * Math.cos(0.5), ny = Math.sin(0.9) * Math.sin(0.5), nz = Math.cos(0.9);   // normal del plano galáctico
    const gauss = () => (Math.random() + Math.random() + Math.random() - 1.5) / 1.5;
    for (let i = 0; i < N; i++) {
      let x, y, z;
      if (Math.random() < 0.65) {                       // banda
        const a = Math.random() * Math.PI * 2, h = gauss() * 0.22;
        const ux = Math.cos(a), uy = Math.sin(a);       // círculo en el plano XY, luego se inclina
        let px = ux, py = uy, pz = h;
        // rotación que lleva Z a la normal (n)
        const k = Math.sqrt(nx * nx + ny * ny) || 1, cx = -ny / k, cy = nx / k, cz = 0, c = nz, s_ = k;
        const dot = cx * px + cy * py + cz * pz;
        const crx = cy * pz - cz * py, cry = cz * px - cx * pz, crz = cx * py - cy * px;
        x = px * c + crx * s_ + cx * dot * (1 - c); y = py * c + cry * s_ + cy * dot * (1 - c); z = pz * c + crz * s_ + cz * dot * (1 - c);
      } else {                                          // resto del cielo
        const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, q = Math.sqrt(1 - u * u);
        x = q * Math.cos(a); y = q * Math.sin(a); z = u;
      }
      const l = Math.hypot(x, y, z) || 1, r = 700 + Math.random() * 250;
      pos.set([r * x / l, r * y / l, r * z / l], 3 * i);
      const t = Math.random();
      const rgb = t < 0.25 ? [0.70, 0.80, 1.0] : t < 0.75 ? [1.0, 0.97, 0.92] : [1.0, 0.84, 0.62];
      const b = Math.pow(Math.random(), 2.2) * 0.9 + 0.1;
      col.set([rgb[0] * b, rgb[1] * b, rgb[2] * b], 3 * i);
      siz[i] = 1.0 + Math.pow(Math.random(), 6) * 2.6;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('size', new THREE.BufferAttribute(siz, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uOp: { value: 0.9 }, uPx: { value: Math.min(window.devicePixelRatio || 1, 2) } },
      vertexShader: 'attribute float size; attribute vec3 color; varying vec3 vC; uniform float uPx;\nvoid main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = size * 1.6 * uPx; gl_Position = projectionMatrix * mv; }',
      fragmentShader: 'precision highp float; varying vec3 vC; uniform float uOp;\nvoid main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); a *= a; gl_FragColor = vec4(vC * uOp * a * 1.6, a); }',
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    });
    this.stars = new THREE.Points(g, mat);
    this.stars.frustumCulled = false;
    this.scene.add(this.stars);
  }

  /**
   * «Tela» del espacio-tiempo: malla en el plano XY cuya altura es el potencial gravitatorio REAL del
   * simulador, con una única constante de escala κ para todos los cuerpos:
   *     z(x,y) = −κ · Σ_j m_j / √(r_j² + s_j²)        (Φ = −G Σ m/√(r²+ε²), con G = 1)
   * Por eso la pendiente de la malla en cualquier punto es proporcional a la aceleración gravitatoria real
   * en ese punto (∇z = κ·a): una bola rodando por la tela seguiría la dirección de la fuerza, y la tela se
   * hunde a cualquier distancia del sol (cae como 1/r, nunca es plana del todo). Las masas NO se comprimen,
   * así que un planeta ligero deja un hoyuelo diminuto. s_j sólo evita que el pozo sea infinito en el centro.
   * La malla crece (en saltos ×2) para cubrir siempre a todos los objetos y se desvanece hacia el borde.
   */
  _buildGrid(size = 20) {
    if (this.grid) { this.scene.remove(this.grid); this.grid.geometry.dispose(); this.grid.material.dispose(); }
    const N = 80, V = N + 1;
    this.fabric = { N, V, base: size, size, ux: new Float32Array(V * V), uy: new Float32Array(V * V), bx: new Float32Array(V * V), by: new Float32Array(V * V), fade: new Float32Array(V * V) };
    const pos = new Float32Array(V * V * 3), col = new Float32Array(V * V * 3);
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const k = j * V + i, u = i / N - 0.5, v = j / N - 0.5;
      this.fabric.ux[k] = u; this.fabric.uy[k] = v;
      const r = Math.hypot(u, v) / 0.5; // 0 en el centro, 1 en el borde de la circunferencia inscrita
      const t = Math.min(1, Math.max(0, (r - 0.55) / 0.45));
      this.fabric.fade[k] = 1 - t * t * (3 - 2 * t); // desvanecimiento suave hacia el borde
    }
    const idx = [];
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const k = j * V + i;
      if (i < N) idx.push(k, k + 1);
      if (j < N) idx.push(k, k + V);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(idx);
    this.grid = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.grid.frustumCulled = false;
    this.grid.visible = this.gridOn !== false && !this.realistic;
    this.scene.add(this.grid);
    this._fabricC0 = new THREE.Color(0x4a3720); this._fabricC1 = new THREE.Color(0xffb04a);
    this._fabricSizeStamp = -1;
  }

  /** Constante κ: el sol dominante se hunde ~0.6·(radio de vista) en su centro con curvatura ×1. */
  _fabricKappa() {
    const s0 = Math.max(0.09 * this.viewRadius, 1e-9);
    return (0.6 * this.viewRadius * s0) / this.mScale * this.fabricGain;
  }

  /** Recalcula la altura de cada vértice de la malla a partir de las posiciones actuales. */
  updateFabric(sys) {
    const F = this.fabric;
    if (!F || !this.grid.visible) return;
    const n = this.bodies.length, p = sys.pos;
    // Tamaño: potencia de 2 × tamaño base que cubra al objeto más lejano (en el plano) con holgura
    let rmax = 0;
    for (let j = 0; j < n; j++) rmax = Math.max(rmax, Math.abs(p[3 * j]), Math.abs(p[3 * j + 1]));
    const need = Math.max(1, (2.3 * rmax) / F.base);
    const size = F.base * Math.pow(2, Math.ceil(Math.log2(need)));
    if (size !== F.size || this._fabricSizeStamp < 0) {
      F.size = size; this._fabricSizeStamp = 1;
      for (let k = 0; k < F.V * F.V; k++) { F.bx[k] = F.ux[k] * size; F.by[k] = F.uy[k] * size; }
      const pos0 = this.grid.geometry.attributes.position.array;
      for (let k = 0; k < F.V * F.V; k++) { pos0[3 * k] = F.bx[k]; pos0[3 * k + 1] = F.by[k]; }
      this.grid.geometry.attributes.position.needsUpdate = true;
    }
    const wx = new Float64Array(n), wy = new Float64Array(n), ws = new Float64Array(n), wm = new Float64Array(n);
    for (let j = 0; j < n; j++) {
      wx[j] = p[3 * j]; wy[j] = p[3 * j + 1]; wm[j] = sys.m[j];
      ws[j] = this.bodies[j].type === 'blackhole' ? Math.max(0.5 * this.bodies[j].radius, 0.02 * this.viewRadius) : Math.max(this.bodies[j].radius * 2.2, 0.09 * this.viewRadius);
    }
    const kappa = this._fabricKappa(), maxD = 1.2 * this.viewRadius;
    const pos = this.grid.geometry.attributes.position.array, col = this.grid.geometry.attributes.color.array;
    const c0 = this._fabricC0, c1 = this._fabricC1;
    for (let k = 0; k < F.V * F.V; k++) {
      const x = F.bx[k], y = F.by[k];
      let phi = 0;
      for (let j = 0; j < n; j++) {
        const dx = x - wx[j], dy = y - wy[j];
        phi += wm[j] / Math.sqrt(dx * dx + dy * dy + ws[j] * ws[j]);
      }
      const z = maxD * Math.tanh((kappa * phi) / maxD); // saturación suave: un pozo muy profundo no se corta en seco
      pos[3 * k + 2] = -z;
      const t = Math.min(1, z / (0.45 * this.viewRadius) + 0.05), f = F.fade[k];
      col[3 * k] = (c0.r + (c1.r - c0.r) * t) * f; col[3 * k + 1] = (c0.g + (c1.g - c0.g) * t) * f; col[3 * k + 2] = (c0.b + (c1.b - c0.b) * t) * f;
    }
    this.grid.geometry.attributes.position.needsUpdate = true;
    this.grid.geometry.attributes.color.needsUpdate = true;
  }

  setGridVisible(v) { this.gridOn = v; this.grid.visible = v && !this.realistic; }

  resize() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    for (const k of ['lens', 'lensR']) if (this[k]) { for (const rt of [this[k].rtA, this[k].rtB, this[k].rtC]) rt.dispose(); this[k].depth.dispose(); this[k] = null; } // se recrean al tamaño nuevo
  }

  // ------------------------------------------------------------------ objetos del simulador
  /** Radio visual: depende del tipo (sol > planeta > cometa) y, suavemente, de la masa. */
  radiusFor(type, m) {
    if (type === 'blackhole') return (2 * this.G * m) / (this.cLight * this.cLight);
    const s = TYPE_STYLE[type] || TYPE_STYLE.planet;
    const f = clamp(Math.cbrt(m / (s.ref * this.mScale)), 0.6, 2.2);
    return s.base * this.viewRadius * f;
  }

  /** Crea todo lo visual de un cuerpo {name,type,m,color} y lo añade al final de `this.bodies`. */
  addBodyVisual(b) {
    const type = b.type in TYPE_STYLE ? b.type : 'planet';
    const style = TYPE_STYLE[type];
    const color = new THREE.Color(b.color);
    const seed = strHash(`${b.name}|${b.color}`);
    let mesh, glow, glow2 = null, atm = null, light = null, disk = null, lightBase = 0, real = null, glare = null, styleIdx;
    const RS = this.realShared;
    const tails = [];

    if (type === 'star') {
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshBasicMaterial({ color: color.clone().lerp(new THREE.Color(0xffffff), 0.45) }));
      const lightColor = color.clone().lerp(new THREE.Color(0xffffff), 0.55);
      if (this.bodies.filter((v) => v.light).length < MAX_LIGHTS) {
        light = new THREE.PointLight(lightColor, 2.6, 0, 0);
        light.shadow.mapSize.set(1024, 1024);       // sólo se usa en modo realista (castShadow se activa allí)
        light.shadow.camera.near = 0.02; light.shadow.camera.far = this.viewRadius * 14;
        light.shadow.bias = -0.0015; light.shadow.normalBias = 0.02;
        this.scene.add(light);
      }
      real = { mesh: makeStarMat(THREE, RS, color.clone().lerp(new THREE.Color(0xffffff), 0.2), 5) };
    } else if (type === 'blackhole') {
      // Horizonte (esfera negra) + disco plano aditivo: es el aspecto de RESPALDO; con la lente gravitatoria
      // activa se oculta y lo sustituye el trazado de rayos del shader (blackhole_shader.js).
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
      disk = new THREE.Mesh(new THREE.RingGeometry(3, 12, 96), new THREE.MeshBasicMaterial({ color: 0xff9a3c, transparent: true, opacity: 0.55, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
      mesh.add(disk);
      if (this.bodies.filter((v) => v.light).length < MAX_LIGHTS) {
        lightBase = 3.0 * Math.pow(0.35 * this.viewRadius, 2);
        light = new THREE.PointLight(0xffc58a, lightBase, 0, 2); // luz del disco de acreción, con caída 1/d²
        this.scene.add(light);
      }
    } else if (type === 'planet') {
      styleIdx = Number.isInteger(b.styleIdx) ? b.styleIdx % PLANET_STYLES.length : this.planetCount++ % PLANET_STYLES.length;   // se guarda para que un planeta conserve su aspecto al rebobinar o cargar
      const style = PLANET_STYLES[styleIdx];
      const tex = makePlanetTexture(style, seed);
      mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), new THREE.MeshLambertMaterial({ map: tex }));
      atm = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), new THREE.MeshBasicMaterial({ color: style.id === 'earth' ? 0x7fc4ff : color, transparent: true, opacity: 0.1, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false }));
      atm.scale.setScalar(1.12);
      mesh.add(atm);
      if (style.ring) {
        const ring = new THREE.Mesh(new THREE.RingGeometry(1.35, 2.2, 64), new THREE.MeshBasicMaterial({ color: 0xd9c08a, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false }));
        ring.rotation.x = Math.PI / 2; // anillo en el plano ecuatorial (los polos están en Y)
        mesh.add(ring); atm.userRing = ring;
      }
      mesh.userStyle = style.id;
      const ATM = { earth: [0x6fb4ff, 1.0], neptune: [0x5b8cff, 0.8], uranus: [0x8fe3ee, 0.7], mars: [0xd9a27a, 0.18], jupiter: [0xe3cfa8, 0.3], saturn: [0xe8d6a8, 0.3] };
      const [ac, aa] = ATM[style.id] || [color.getHex(), 0.4];
      real = { mesh: makePlanetMat(THREE, RS, { map: tex, atm: ac, atmAmt: aa, ocean: style.id === 'earth' }), atm: makeAtmMat(THREE, RS, { atm: ac, amt: aa }) };
      if (style.ring) real.ring = makeRingMat(THREE, RS, 1.35, 2.2);
    } else {
      const isDebris = type === 'debris';
      const rock = new THREE.Color(isDebris ? 0x8d7f6e : 0x9aa5b3), dark = new THREE.Color(isDebris ? 0x4b4238 : 0x4a525c);
      mesh = new THREE.Mesh(makeRockGeometry(1, seed, rock, dark, { rough: isDebris ? 0.45 : 0.35 }), new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }));
      real = { mesh: makeRockMat(THREE, RS) };
      if (!isDebris) tails.push(new CometTail(this.scene, { n: 120, rgb: [0.45, 0.8, 1.0], size: 2.6 }));   // iónica
      if (!isDebris) tails.push(new CometTail(this.scene, { n: 90, rgb: [1.0, 0.78, 0.5], size: 2.2 }));    // polvo
    }
    glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: style.glowOpacity }));
    if (!style.glowOpacity) glow.visible = false;
    if (type === 'star') {
      glow2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.32 }));
      this.scene.add(glow2);
    }

    const ghost = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.6 }));
    ghost.visible = false;
    const ghostTrail = new Trail(this.scene, 0xffffff, Math.floor(this.trailLength / 2));
    ghostTrail.line.visible = false;
    const trail = new Trail(this.scene, b.color, type === 'debris' ? Math.max(20, Math.floor(this.trailLength / 5)) : this.trailLength);

    // Flecha de velocidad: línea + punta cónica (la punta es el «asa» que se arrastra con el mouse)
    const arrow = new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), new THREE.Vector3(), 1, color, 0.2, 0.12);
    for (const part of [arrow.line, arrow.cone]) {
      part.material.depthTest = false; // siempre visible, aunque quede detrás de una esfera
      part.material.transparent = true;
      part.renderOrder = 8;
    }

    // Rotación propia: inclinación fija + giro lento (los soles no giran visiblemente)
    mesh.rotation.z = type === 'planet' ? (hash(seed * 99) - 0.5) * 0.8 : 0;
    if (type === 'comet' || type === 'debris') mesh.rotation.x = (hash(seed * 99) - 0.5) * 0.9;

    if (type === 'star') {
      glare = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glareTex, color: color.clone().lerp(new THREE.Color(0xffffff), 0.5), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55 }));
      glare.visible = false; this.scene.add(glare);
    }
    this.scene.add(mesh, glow, ghost, arrow);
    const vis = {
      type, m: b.m, radius: 0, color, seed, spin: 0.12 + 0.35 * hash(seed * 7),
      mesh, glow, glow2, atm, light, disk, lightBase, ghost, trail, ghostTrail, arrow, tails, real, glare, styleIdx,
    };
    this.bodies.push(vis);
    this._applySize(vis);
    this._applyLightMode(vis);
    return vis;
  }

  _applySize(b) {
    const style = TYPE_STYLE[b.type];
    const r = (b.radius = this.radiusFor(b.type, b.m));
    if (b.type === 'comet' || b.type === 'debris') b.mesh.scale.set(r * 1.3, r * 0.95, r * 0.8); else b.mesh.scale.setScalar(r);
    b.glow.scale.setScalar(r * style.glow);
    if (b.glow2) b.glow2.scale.setScalar(r * style.glow * 2.6);
    if (b.glare) b.glare.scale.setScalar(r * 22);
    b.ghost.scale.setScalar(r * 1.25);
  }

  _disposeBody(b) {
    this.scene.remove(b.mesh, b.glow, b.ghost, b.arrow);
    b.mesh.geometry.dispose(); b.mesh.material.dispose();
    if (b.atm) { b.atm.geometry.dispose(); b.atm.material.dispose(); }
    if (b.mesh.material.map) b.mesh.material.map.dispose?.();
    if (b.atm && b.atm.userRing) { b.atm.userRing.geometry.dispose(); b.atm.userRing.material.dispose(); }
    if (b.real) for (const k of ['mesh', 'atm', 'ring']) if (b.real[k]) b.real[k].dispose();
    if (b.glare) { this.scene.remove(b.glare); b.glare.material.dispose(); }
    if (b.normalMats) for (const k of ['mesh', 'atm', 'ring']) if (b.normalMats[k] && b.normalMats[k] !== (k === 'mesh' ? b.mesh.material : null)) b.normalMats[k].dispose?.();
    b.glow.material.dispose();
    if (b.glow2) { this.scene.remove(b.glow2); b.glow2.material.dispose(); }
    if (b.light) this.scene.remove(b.light);
    if (b.disk) { b.disk.geometry.dispose(); b.disk.material.dispose(); }
    b.ghost.geometry.dispose(); b.ghost.material.dispose();
    b.arrow.line.geometry.dispose(); b.arrow.line.material.dispose();
    b.arrow.cone.geometry.dispose(); b.arrow.cone.material.dispose();
    b.trail.dispose(); b.ghostTrail.dispose();
    b.tails.forEach((t) => t.dispose());
  }

  removeBodyVisual(i) {
    this._disposeBody(this.bodies[i]);
    this.bodies.splice(i, 1);
    this.handles.splice(i, 1);
  }

  /** (Re)construye todo para un escenario nuevo. */
  setBodies(bodies, viewRadius, mScale = 1) {
    this.clearBodies();
    this.planetCount = 0;
    this.viewRadius = viewRadius;
    this.mScale = mScale;
    this._buildGrid(Math.max(4, Math.ceil(viewRadius * 4)));
    bodies.forEach((b) => this.addBodyVisual(b));
    this.setSelected(-1);
    this.pred.hide();
    this.frameCamera(viewRadius);
  }

  /** Reconstruye los cuerpos (tras rebobinar o cargar) SIN mover la cámara ni la malla. */
  rebuildBodies(bodies) {
    this.clearBodies();
    this.planetCount = 0;
    bodies.forEach((b) => this.addBodyVisual(b));
    this.setSelected(-1);
    this.pred.hide();
  }

  clearBodies() {
    for (const b of this.bodies) this._disposeBody(b);
    this.bodies = []; this.handles = [];
  }




  // ------------------------------------------------------------- lente gravitatoria (agujeros negros)
  /**
   * Crea (una vez) los render targets y los pasos de pantalla completa. Cada agujero negro (hasta MAX_LENSES, los
   * de mayor radio) tiene SU PROPIO paso con SU shader, encadenados de más lejano a más cercano a la cámara:
   *   escena → rtA(+profundidad) → paso 1 → rtB → paso 2 → rtC → paso 3 → pantalla
   * así la lente de un agujero deforma también la imagen del que tiene detrás.
   */
  _ensureLens() {
    const slot = this.realistic ? 'lensR' : 'lens';       // en modo realista: buffers HDR (media precisión) + tone mapping al final
    if (this[slot]) return true;
    if (this.lensFailed) return false;
    try {
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      const depth = new THREE.DepthTexture(size.x, size.y);
      depth.minFilter = THREE.NearestFilter; depth.magFilter = THREE.NearestFilter;
      const opts = { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
      if (this.realistic) opts.type = THREE.HalfFloatType;
      const rtA = new THREE.WebGLRenderTarget(size.x, size.y, { ...opts, depthTexture: depth, depthBuffer: true });
      const rtB = new THREE.WebGLRenderTarget(size.x, size.y, { ...opts, depthBuffer: false });
      const rtC = new THREE.WebGLRenderTarget(size.x, size.y, { ...opts, depthBuffer: false });
      const V3 = () => new THREE.Vector3();
      const passes = [];
      for (let k = 0; k < MAX_LENSES; k++) {
        const uniforms = {
          tScene: { value: rtA.texture }, tDepth: { value: depth },
          uCamPos: { value: V3() }, uRight: { value: V3() }, uUp: { value: V3() }, uFwd: { value: V3() },
          uTanHalf: { value: 1 }, uAspect: { value: 1 }, uNear: { value: 0.01 }, uFar: { value: 2000 },
          uBH: { value: V3() }, uRs: { value: 1 }, uDiskN: { value: new THREE.Vector3(0, 0, 1) },
          uDiskIn: { value: 3 }, uDiskOut: { value: 16 }, uTime: { value: 0 }, uGlow: { value: 1 }, uDiskOn: { value: 1 },
        };
        const mat = new THREE.ShaderMaterial({ vertexShader: BH_VERT, fragmentShader: BH_FRAG, uniforms, depthTest: false, depthWrite: false, defines: this.realistic ? { REAL: 1 } : {} });
        const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
        quad.frustumCulled = false;
        const scene = new THREE.Scene(); scene.add(quad);
        passes.push({ uniforms, mat, scene });
      }
      this[slot] = { rtA, rtB, rtC, depth, passes, cam: new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1) };
      return true;
    } catch (err) {
      console.warn('Lente gravitatoria desactivada (no se pudo crear el render target):', err);
      this.lensFailed = true; this.lens = null; this.lensR = null;
      return false;
    }
  }

  setLens(on) { this.lensOn = on; }

  /** Destello de acreción: el disco brilla más (y decae solo) cuando un agujero negro traga masa. */
  addAccretionFlare(a) { this.accFlare = Math.min(3, this.accFlare + a); }

  /** Agujeros negros que tendrán lente este fotograma: los MAX_LENSES mayores, ordenados de más lejano a más cercano. */
  _lensedHoles() {
    const holes = this.bodies.filter((b) => b.type === 'blackhole').sort((a, b) => b.radius - a.radius).slice(0, MAX_LENSES);
    const c = this.camera.position;
    const dist = (b) => Math.hypot(b.mesh.position.x - c.x, b.mesh.position.y - c.y, b.mesh.position.z - c.z);
    return holes.sort((a, b) => dist(b) - dist(a));
  }

  /** Dibuja la escena en rtA y compone los agujeros negros (trazado de rayos) encadenando los pasos. */
  _renderWithLens(holes) {
    const L = this.realistic ? this.lensR : this.lens, cam = this.camera;
    cam.updateMatrixWorld();
    this.renderer.setRenderTarget(L.rtA);
    this.renderer.clear();
    this.renderer.render(this.scene, cam);
    const e = cam.matrixWorld.elements, now = performance.now() / 1000;
    let input = L.rtA.texture;
    holes.forEach((bh, k) => {
      const P = L.passes[k], u = P.uniforms, last = k === holes.length - 1;
      u.tScene.value = input;
      u.uCamPos.value.set(cam.position.x, cam.position.y, cam.position.z);
      u.uRight.value.set(e[0], e[1], e[2]); u.uUp.value.set(e[4], e[5], e[6]); u.uFwd.value.set(-e[8], -e[9], -e[10]);
      u.uTanHalf.value = Math.tan((cam.fov * Math.PI) / 360); u.uAspect.value = cam.aspect; u.uNear.value = cam.near; u.uFar.value = cam.far;
      u.uBH.value.copy(bh.mesh.position); u.uRs.value = Math.max(bh.radius, 1e-9);
      u.uTime.value = now; u.uGlow.value = 1 + this.accFlare;
      const target = last ? null : (k % 2 === 0 ? L.rtB : L.rtC);
      this.renderer.setRenderTarget(target);
      this.renderer.render(P.scene, L.cam);
      input = target && target.texture;
    });
    this.renderer.setRenderTarget(null);
  }


  // ------------------------------------------------------------------ MODO REALISTA (cinemático)
  /**
   * Modo realista: el universo está en COMPLETA OSCURIDAD salvo lo que ilumina una estrella.
   *   · sin luz ambiente y con fondo negro: el lado sin Sol de un planeta es negro puro; sin estrellas no se ve nada
   *     (salvo el disco de un agujero negro, que también emite luz)
   *   · cada estrella ilumina con la ley real del inverso del cuadrado (PointLight decay = 2). La intensidad se
   *     calibra para que a 0.5·(radio de vista) brille igual que en el modo normal: al doble de distancia, 4× menos
   *   · SOMBRAS reales (eclipses) de las dos primeras estrellas sobre planetas, cometas y fragmentos (opcional)
   *   · se quitan los adornos que no son físicos: malla, atmósferas y halos de cometas; las estelas quedan muy tenues;
   *     las colas de cometa se apagan con la distancia a la estrella como la luz que reflejan
   *   · las estrellas de fondo se atenúan (siguen ahí para que la lente gravitatoria tenga algo que deformar)
   * El modo normal no se toca: todo esto sólo ocurre si realistic = true.
   */
  _applyLightMode(b) {
    const real = this.realistic, style = TYPE_STYLE[b.type];
    if (b.light) b.light.visible = !real;                // en modo realista la luz la calculan los shaders (real_shader.js)
    if (b.type === 'star') {
      if (b.glow2) b.glow2.material.opacity = real ? 0.2 : 0.32;
      if (b.glare) b.glare.visible = real;
    } else b.glow.visible = !real && !!style.glowOpacity;
    if (b.real) {
      if (!b.normalMats) b.normalMats = { mesh: b.mesh.material, atm: b.atm && b.atm.material, ring: b.atm && b.atm.userRing && b.atm.userRing.material };
      b.mesh.material = real ? b.real.mesh : b.normalMats.mesh;
      if (b.atm) {
        b.atm.material = real && b.real.atm ? b.real.atm : b.normalMats.atm;
        b.atm.visible = real ? !!b.real.atm : true;
        if (b.atm.userRing) b.atm.userRing.material = real && b.real.ring ? b.real.ring : b.normalMats.ring;
      }
    }
    if (b.trailOp === undefined) b.trailOp = b.trail.line.material.opacity;
    b.trail.line.material.opacity = real ? 0.18 : b.trailOp;
  }

  /** Sombras: ya no se usan mapas de sombras de Three; los eclipses son analíticos (real_shader.js) y se activan con shadowsOn. */
  _applyShadows() {}

  /** Rellena los uniformes de luz de los shaders realistas (una vez por fotograma) y ajusta la exposición. */
  _updateRealUniforms() {
    const S = this.realShared, dref = 0.5 * this.viewRadius, mref = TYPE_STYLE.star.ref * this.mScale;
    S.uTime.value = performance.now() / 1000;
    let n = 0;
    const white = this._white || (this._white = new THREE.Color(0xffffff)), tmp = this._tmpC || (this._tmpC = new THREE.Color());
    const tgt = this.controls.target;
    let Efocus = 0;
    for (const b of this.bodies) {
      let lum = 0, col = null, rad = 0;
      if (b.type === 'star') {
        lum = (2.6 / Math.PI) * dref * dref * clamp(Math.pow(b.m / mref, 2), 0.02, 60);   // luminosidad ∝ m²
        col = tmp.copy(b.color).lerp(white, 0.45); rad = b.radius;
      } else if (b.type === 'blackhole' && b.lightBase) {
        lum = (b.lightBase * (1 + 0.6 * this.accFlare)) / Math.PI; col = tmp.setHex(0xffc58a);
      } else continue;
      if (n >= MAXS) break;
      S.uSPos.value[n].copy(b.mesh.position);
      S.uSCol.value[n].set(col.r * lum, col.g * lum, col.b * lum);
      S.uSRad.value[n] = rad;
      const d2 = Math.max(b.mesh.position.distanceToSquared(tgt), dref * dref);   // cerca de una estrella no se oscurece más de la cuenta
      Efocus += lum / d2;
      n++;
    }
    S.uNS.value = n;
    // cuerpos que pueden proyectar sombra: los de mayor radio (sin fragmentos ni agujeros negros)
    let no = 0;
    if (this.shadowsOn) {
      const occ = this.bodies.filter((b) => b.type !== 'debris' && b.type !== 'blackhole').sort((a, b) => b.radius - a.radius).slice(0, MAXO);
      for (const b of occ) S.uO.value[no++].set(b.mesh.position.x, b.mesh.position.y, b.mesh.position.z, b.radius);
    }
    S.uNO.value = no;
    for (const b of this.bodies) {
      if (!b.real) continue;
      b.real.mesh.userSelf.copy(b.mesh.position);
      if (b.real.atm) {
        b.real.atm.userSelf.copy(b.mesh.position);
        const u = b.real.atm.uniforms;
        u.uC.value.copy(b.mesh.position); u.uRp.value = b.radius; u.uRa.value = b.radius * 1.12;
      }
    }
    // «ojo» que se adapta: más exposición donde hay poca luz, menos cerca de una estrella
    const target = clamp(0.95 / Math.sqrt(Math.max(Efocus, 1e-3)), 0.8, 3.5);
    this.exposure += (target - this.exposure) * 0.04;
    this.renderer.toneMappingExposure = this.exposure;
  }

  setRealistic(on) {
    this.realistic = on;
    this.ambient.intensity = on ? 0 : 1.6;
    this.renderer.setClearColor(on ? 0x000000 : 0x04060b, 1);
    this.renderer.toneMapping = on ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1; this.exposure = 1;
    this.stars.material.uniforms.uOp.value = on ? 0.45 : 0.9;
    this.grid.visible = this.gridOn !== false && !on;
    for (const b of this.bodies) this._applyLightMode(b);
  }

  setShadows(on) { this.shadowsOn = on; }

  // ------------------------------------------------------------------ impactos (sólo visual)
  /**
   * Destello + chorro de escombros en el punto de una colisión. Es puramente decorativo: los escombros
   * NO son cuerpos de la simulación (no tienen masa ni atraen); se apagan en ~1.6 s de tiempo real.
   */
  addImpact(p, radius, color, power = 1) {
    radius *= power;
    const now = performance.now(), col = new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.5);
    const flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 1 }));
    flash.position.set(p[0], p[1], p[2]);
    flash.renderOrder = 7;
    this.scene.add(flash);
    const N = 70, pos = new Float32Array(N * 3), dir = new Float32Array(N * 3), spd = new Float32Array(N);
    for (let k = 0; k < N; k++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s2 = Math.sqrt(1 - u * u);
      dir.set([s2 * Math.cos(a), s2 * Math.sin(a), u], 3 * k);
      spd[k] = this.viewRadius * (0.15 + 0.7 * Math.random());
      pos.set(p, 3 * k);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ size: 3, sizeAttenuation: false, color: col, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 1 });
    const pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    this.scene.add(pts);
    this.effects.push({
      born: now, life: 1600,
      step: (u, t) => {
        const e = 1 - Math.pow(1 - u, 3);
        flash.scale.setScalar(radius * (3 + 16 * e));
        flash.material.opacity = Math.max(0, 1 - u * 1.4);
        for (let k = 0; k < N; k++) for (let c = 0; c < 3; c++) pos[3 * k + c] = p[c] + dir[3 * k + c] * spd[k] * (t / 1000) * (1 - 0.3 * u);
        geo.attributes.position.needsUpdate = true;
        mat.opacity = Math.max(0, 1 - u);
      },
      dispose: () => { this.scene.remove(flash, pts); flash.material.dispose(); geo.dispose(); mat.dispose(); },
    });
  }


  /**
   * EXPLOSIÓN estelar (visual): destello cegador, bola de fuego que se expande y se enfría (blanco → amarillo →
   * naranja → rojo), anillo de onda de choque, nube de gas con 450 partículas y sacudida de cámara. Dura ~5 s de
   * tiempo real; escala con `radius` (radio de la estrella) y `power`. El gas es decorativo (no son cuerpos).
   */
  addExplosion(p, radius, color, power = 1) {
    const now = performance.now(), R = radius * power;
    const mk = (c, op) => new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glowTex, color: c, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, opacity: op }));
    const flash = mk(0xffffff, 1), fire = mk(0xffb347, 1), ring = mk(0xffe2a8, 1);
    ring.material.map = this.ringTex || (this.ringTex = makeRingTexture());
    for (const sp of [flash, fire, ring]) { sp.position.set(p[0], p[1], p[2]); sp.renderOrder = 9; this.scene.add(sp); }
    const N = 450, pos = new Float32Array(N * 3), dir = new Float32Array(N * 3), spd = new Float32Array(N), col = new Float32Array(N * 3);
    for (let k = 0; k < N; k++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s2 = Math.sqrt(1 - u * u);
      dir.set([s2 * Math.cos(a), s2 * Math.sin(a), u], 3 * k);
      spd[k] = this.viewRadius * (0.08 + 0.55 * Math.pow(Math.random(), 0.7)) * power;
      pos.set(p, 3 * k);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.PointsMaterial({ size: 3.5, sizeAttenuation: false, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 1 });
    const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; this.scene.add(pts);
    const life = 5200, shake = this.viewRadius * 0.025 * Math.min(2, power);
    this.shake = { born: now, life: 1400, amp: shake };
    this.effects.push({
      born: now, life,
      step: (u, t) => {
        const ts = t / 1000, e = 1 - Math.pow(1 - Math.min(1, u * 1.6), 3);
        flash.scale.setScalar(R * (4 + 14 * Math.min(1, u * 6)));
        flash.material.opacity = Math.max(0, 1 - u * 7);
        fire.scale.setScalar(R * (3 + 22 * e));
        fire.material.opacity = Math.max(0, 1 - u * 1.25);
        fire.material.color.set(u < 0.15 ? 0xfff2c0 : u < 0.4 ? 0xffb347 : 0xff5a2a);
        ring.scale.setScalar(R * (2 + 55 * e));
        ring.material.opacity = Math.max(0, 0.9 * (1 - u * 1.5));
        for (let k = 0; k < N; k++) {
          const d = spd[k] * ts * (1 - 0.35 * u);
          for (let c = 0; c < 3; c++) pos[3 * k + c] = p[c] + dir[3 * k + c] * d;
          const heat = Math.max(0, 1 - u * 1.8 - 0.4 * (spd[k] / (this.viewRadius * power)));
          col[3 * k] = 1; col[3 * k + 1] = 0.35 + 0.65 * heat; col[3 * k + 2] = 0.1 + 0.8 * heat * heat;
        }
        geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
        mat.opacity = Math.max(0, 1 - Math.pow(u, 2));
      },
      dispose: () => { this.scene.remove(flash, fire, ring, pts); for (const sp of [flash, fire, ring]) sp.material.dispose(); geo.dispose(); mat.dispose(); },
    });
  }

  _updateEffects() {
    const now = performance.now();
    this.effects = this.effects.filter((e) => {
      const t = now - e.born, u = t / e.life;
      if (u >= 1) { e.dispose(); return false; }
      e.step(u, t);
      return true;
    });
  }

  // ------------------------------------------------------------------------------- cámara
  static DIR_OBLIQUE = [0.55, -0.75, 0.62];
  static DIR_MAP = [0.02, -0.2, 1]; // casi cenital, con una leve inclinación para que haya paralaje

  /** Encuadra la cámara con la vista oblicua por defecto. */
  frameCamera(viewRadius = this.viewRadius) {
    const d = viewRadius * 3.1, v = SceneView.DIR_OBLIQUE, L = Math.hypot(...v);
    this._tween = null; this.mapView = false;
    this.camera.position.set((v[0] / L) * d, (v[1] / L) * d, (v[2] / L) * d);
    this.controls.target.set(0, 0, 0);
    this.controls.minDistance = viewRadius * 0.2;
    this.controls.maxDistance = viewRadius * 40;
    this.controls.update();
  }

  /**
   * Cambia con una animación suave entre la vista de MAPA (desde arriba, como el mapa de la nave)
   * y la vista oblicua. Conserva la distancia actual al objetivo.
   */
  setMapView(on) {
    this.mapView = on;
    const t = this.controls.target, c = this.camera.position;
    const off = [c.x - t.x, c.y - t.y, c.z - t.z];
    const dist = Math.hypot(...off) || 1;
    const to = on ? SceneView.DIR_MAP : SceneView.DIR_OBLIQUE, L = Math.hypot(...to);
    this._tween = { t0: performance.now(), dur: 700, from: off.map((x) => x / dist), to: to.map((x) => x / L), dist };
  }

  _stepTween() {
    const tw = this._tween;
    if (!tw) return;
    const u = clamp((performance.now() - tw.t0) / tw.dur, 0, 1), e = u * u * (3 - 2 * u);
    const d = tw.from.map((a, k) => a + (tw.to[k] - a) * e), L = Math.hypot(...d) || 1;
    const t = this.controls.target;
    this.camera.position.set(t.x + (d[0] / L) * tw.dist, t.y + (d[1] / L) * tw.dist, t.z + (d[2] / L) * tw.dist);
    if (u >= 1) this._tween = null;
  }

  setMass(i, m) {
    const b = this.bodies[i]; if (!b) return;
    b.m = m;
    this._applySize(b);
  }

  setSelected(i) { this.selected = i; }

  setTrailLength(n) {
    this.trailLength = n;
    for (const b of this.bodies) { b.trail.resize(n); b.ghostTrail.resize(Math.max(2, Math.floor(n / 2))); }
  }

  clearTrails() { for (const b of this.bodies) { b.trail.clear(); b.ghostTrail.clear(); } }

  // --------------------------------------------------------------- proyección a pantalla
  /** Punto del mundo → píxeles del contenedor. `ok` es false si queda detrás de la cámara. */
  toScreen(x, y, z) {
    const v = this._v.set(x, y, z).project(this.camera);
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, ok: v.z > -1 && v.z < 1 };
  }

  /** Radio aparente (px) del cuerpo i. */
  radiusPx(i) {
    const b = this.bodies[i], p = b.mesh.position, cam = this.camera;
    const dist = Math.hypot(p.x - cam.position.x, p.y - cam.position.y, p.z - cam.position.z) || 1;
    const h = this.container.clientHeight || 1;
    return (b.radius * h) / (2 * dist * Math.tan((cam.fov * Math.PI) / 360));
  }

  // --------------------------------------------------------------------- sincronización
  /** Copia posiciones del sistema físico a mallas, halos, luces y colas; anima giro y brillo. */
  syncMeshes(sys, time) {
    if (time !== undefined) this._time = time;
    const t = this._time, p = sys.pos;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i], m = b.mesh;
      m.position.set(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
      b.glow.position.copy(m.position);
      if (b.glow2) b.glow2.position.copy(m.position);
      if (b.glare) b.glare.position.copy(m.position);
      if (b.light) { b.light.position.copy(m.position); if (b.type === 'blackhole') b.light.intensity = b.lightBase * (1 + 0.6 * this.accFlare); }
      if (b.type !== 'star' && b.type !== 'blackhole') m.rotation.y = t * b.spin;
      else {
        const pulse = 1 + 0.035 * Math.sin(t * 1.7 + b.seed * 6.28); // la corona «respira»
        b.glow.scale.setScalar(b.radius * TYPE_STYLE.star.glow * pulse);
      }
    }
    this._updateTails(sys);
    this.updateFabric(sys);
  }

  /** Orienta las colas lejos del Sol más influyente; la de polvo se curva hacia atrás del movimiento. */
  _updateTails(sys) {
    const p = sys.pos, m = sys.m, v = sys.vel;
    const suns = [];
    this.bodies.forEach((b, j) => { if (b.type === 'star') suns.push(j); });
    for (let i = 0; i < this.bodies.length; i++) {
      const tails = this.bodies[i].tails;
      if (!tails.length) continue;
      let best = -1, bv = -Infinity, bx = 0, by = 0, bz = 0, br2 = 1;
      for (const j of suns) {
        if (j === i) continue;
        const dx = p[3 * i] - p[3 * j], dy = p[3 * i + 1] - p[3 * j + 1], dz = p[3 * i + 2] - p[3 * j + 2];
        const r2 = dx * dx + dy * dy + dz * dz + 1e-12, w = m[j] / r2;
        if (w > bv) { bv = w; best = j; bx = dx; by = dy; bz = dz; br2 = r2; }
      }
      if (best < 0) { tails.forEach((t) => t.setVisible(false)); continue; }
      const r = Math.sqrt(br2);
      const L = this.viewRadius * 0.25 * clamp((0.5 * this.viewRadius) / r, 0.2, 1.5);
      const away = [bx / r, by / r, bz / r];
      const o = [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
      // Dirección de la cola de polvo: «lejos del Sol» mezclada con «contra el movimiento relativo al Sol»
      const vr = [v[3 * i] - v[3 * best], v[3 * i + 1] - v[3 * best + 1], v[3 * i + 2] - v[3 * best + 2]];
      const vl = Math.hypot(...vr) || 1;
      const dust = [away[0] - 0.7 * vr[0] / vl, away[1] - 0.7 * vr[1] / vl, away[2] - 0.7 * vr[2] / vl];
      const dl = Math.hypot(...dust) || 1;
      // En modo realista la cola brilla con la luz reflejada: se apaga como 1/r² con la distancia al Sol
      const op = this.realistic ? clamp(Math.pow((0.5 * this.viewRadius) / r, 2), 0.08, 1) : 1;
      tails.forEach((t) => { t.material.opacity = op; });
      tails[0].setVisible(true); tails[0].update(o, away, L);
      if (tails[1]) { tails[1].setVisible(true); tails[1].update(o, dust.map((x) => x / dl), L * 0.75); }
    }
  }

  syncGhosts(twin) {
    if (twin && twin.n !== this.bodies.length) twin = null; // protección si cambió el nº de cuerpos
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      b.ghost.visible = !!twin && this.showGhosts;
      b.ghostTrail.line.visible = !!twin && this.showGhosts;
      if (twin) b.ghost.position.set(twin.pos[3 * i], twin.pos[3 * i + 1], twin.pos[3 * i + 2]);
    }
  }

  pushTrailPoints(sys) {
    for (let i = 0; i < this.bodies.length; i++) {
      this.bodies[i].trail.push(sys.pos[3 * i], sys.pos[3 * i + 1], sys.pos[3 * i + 2]);
    }
  }

  pushGhostTrailPoints(twin) {
    for (let i = 0; i < this.bodies.length; i++) {
      this.bodies[i].ghostTrail.push(twin.pos[3 * i], twin.pos[3 * i + 1], twin.pos[3 * i + 2]);
    }
  }

  // ------------------------------------------------------------ flechas de velocidad
  /**
   * Dibuja, para cada cuerpo, una flecha que sale de él con longitud = |v| · velScale. La punta es el
   * «asa» que el mouse puede arrastrar (ver interaction.js). Si la velocidad es casi 0 se muestra una
   * flecha corta mínima para que siempre haya algo que agarrar.
   */
  updateArrows(sys, velScale, selected, hoverIdx, show) {
    const minLen = 0.07 * this.viewRadius;
    this.handles.length = this.bodies.length;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i], arrow = b.arrow;
      arrow.visible = show && b.type !== 'debris';
      if (!arrow.visible) continue;
      const px = sys.pos[3 * i], py = sys.pos[3 * i + 1], pz = sys.pos[3 * i + 2];
      const vx = sys.vel[3 * i] * velScale, vy = sys.vel[3 * i + 1] * velScale, vz = sys.vel[3 * i + 2] * velScale;
      const len = Math.hypot(vx, vy, vz);
      let dx, dy, dz, drawLen;
      if (len < minLen) { // velocidad ≈ 0: flecha mínima (hacia +x si no hay dirección)
        drawLen = minLen;
        if (len > 1e-9) { dx = vx / len; dy = vy / len; dz = vz / len; } else { dx = 1; dy = 0; dz = 0; }
      } else { drawLen = len; dx = vx / len; dy = vy / len; dz = vz / len; }

      const isSel = i === selected, isHover = i === hoverIdx;
      const headLen = clamp(0.18 * drawLen, 0.045 * this.viewRadius, 0.12 * this.viewRadius) * (isSel || isHover ? 1.3 : 1);
      arrow.position.set(px, py, pz);
      arrow.setDirection(this._tmpDir.set(dx, dy, dz));
      arrow.setLength(drawLen, headLen, headLen * 0.55);
      arrow.setColor(isHover ? 0xffffff : b.color);
      arrow.line.material.opacity = arrow.cone.material.opacity = isSel || isHover ? 1 : 0.55;
      this.handles[i] = [px + dx * drawLen, py + dy * drawLen, pz + dz * drawLen];
    }
  }

  setPrediction(points, count, color) { this.pred.set(points, count, color); }
  hidePrediction() { this.pred.hide(); }

  /** Mantiene el objetivo de la cámara sobre un punto, desplazando la cámara con él (sin cambiar el encuadre). */
  followPoint(c, k = 0.15) {
    const t = this.controls.target;
    const dx = (c[0] - t.x) * k, dy = (c[1] - t.y) * k, dz = (c[2] - t.z) * k;
    t.x += dx; t.y += dy; t.z += dz;
    this.camera.position.x += dx; this.camera.position.y += dy; this.camera.position.z += dz;
  }

  render() {
    this._stepTween();
    this._updateEffects();
    this.controls.update();
    this.stars.position.copy(this.camera.position); // las estrellas «en el infinito»
    if (this.realistic) this._updateRealUniforms();
    let sx = 0, sy = 0, sz = 0;
    if (this.shake) { // sacudida de cámara que decae
      const u = (performance.now() - this.shake.born) / this.shake.life;
      if (u >= 1) this.shake = null;
      else { const a = this.shake.amp * (1 - u) * (1 - u); sx = (Math.random() - 0.5) * a; sy = (Math.random() - 0.5) * a; sz = (Math.random() - 0.5) * a; }
    }
    this.camera.position.x += sx; this.camera.position.y += sy; this.camera.position.z += sz;
    this.accFlare *= 0.985; if (this.accFlare < 1e-3) this.accFlare = 0;
    let holes = [];
    if (this.lensOn && this.bodies.some((b) => b.type === 'blackhole') && this._ensureLens()) holes = this._lensedHoles();
    for (const b of this.bodies) if (b.type === 'blackhole') b.mesh.visible = !holes.includes(b);
    if (holes.length) this._renderWithLens(holes);
    else this.renderer.render(this.scene, this.camera);
    this.camera.position.x -= sx; this.camera.position.y -= sy; this.camera.position.z -= sz;
  }
}
