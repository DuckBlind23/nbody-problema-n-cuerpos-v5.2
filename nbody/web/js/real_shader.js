/**
 * real_shader.js — Iluminación del MODO REALISTA (sólo se usa cuando «modo realista» está activo).
 *
 * En vez de las luces estándar, cada superficie calcula en su shader la luz de TODAS las estrellas (y del disco
 * de un agujero negro) con física sencilla pero correcta:
 *
 *   · Ley del inverso del cuadrado:  E = L / d²  por cada fuente (L ∝ m² de la estrella, color propio).
 *   · ECLIPSES ANALÍTICOS: desde cada punto se ve cada estrella como un disco de radio angular α_s = asin(R_s/d) y cada
 *     cuerpo que se interpone como otro disco α_o. La fracción de estrella visible es 1 − (área de solape)/(π α_s²):
 *     da sombra total (umbra), anular (antumbra) y PENUMBRA suave, sin mapas de sombras ni artefactos.
 *   · Planetas con atmósfera: terminador suave, dispersión de Rayleigh en el limbo (azul), enrojecimiento en el
 *     crepúsculo y, en océanos, reflejo especular del Sol (Blinn–Phong con Fresnel).
 *   · Cuerpos sin aire (cometas, fragmentos): ley de reflectancia lunar (Lommel–Seeliger): sin oscurecimiento en
 *     el borde, superficie muy oscura. El lado no iluminado es NEGRO puro.
 *   · Anillos: translucidez (se ven iluminados por detrás), bandas y la sombra del planeta sobre el anillo.
 *   · Estrellas: valores HDR (más de 1) con oscurecimiento del limbo y granulación; el «tone mapping» ACES de la
 *     cámara los comprime como una película, y el resplandor sale solo del exceso de brillo.
 *
 * Todo se calcula en lineal (HDR); la conversión a pantalla la hace Three.js con los includes de tonemapping y
 * colorspace al final de cada shader.
 */
export const MAXS = 8;    // fuentes de luz
export const MAXO = 16;   // cuerpos que pueden proyectar sombra

const COMMON = /* glsl */`
#define MAXS ${MAXS}
#define MAXO ${MAXO}
const float PI = 3.14159265359;
uniform int   uNS;
uniform vec3  uSPos[MAXS];
uniform vec3  uSCol[MAXS];   // color × luminosidad (E = col / d²)
uniform float uSRad[MAXS];   // radio de la fuente (0 = puntual)
uniform int   uNO;
uniform vec4  uO[MAXO];      // xyz = centro, w = radio de los cuerpos que ocultan
uniform vec3  uSelf;         // centro del propio cuerpo (no se oculta a sí mismo)
uniform float uTime;

// Fracción (0..1) del disco de la fuente que SIGUE visible desde P tras interponerse el disco (oPos, oR).
float visibleFrac(vec3 P, vec3 sPos, float sR, vec3 oPos, float oR) {
  vec3 Ls = sPos - P, Lo = oPos - P;
  float ds = length(Ls), dO = length(Lo);
  if (dO >= ds || dO <= oR * 1.0005 || sR <= 0.0) return 1.0;
  float a = asin(min(sR / ds, 1.0)), b = asin(min(oR / dO, 1.0));
  float d = acos(clamp(dot(Ls, Lo) / (ds * dO), -1.0, 1.0));
  if (d >= a + b) return 1.0;
  if (d <= b - a) return 0.0;                          // umbra: el disco oculta toda la fuente
  if (d <= a - b) return 1.0 - (b * b) / (a * a);      // antumbra (el cuerpo es más pequeño aparente que la fuente)
  float c1 = clamp((d * d + a * a - b * b) / (2.0 * d * a), -1.0, 1.0);
  float c2 = clamp((d * d + b * b - a * a) / (2.0 * d * b), -1.0, 1.0);
  float k = (-d + a + b) * (d + a - b) * (d - a + b) * (d + a + b);
  float area = a * a * acos(c1) + b * b * acos(c2) - 0.5 * sqrt(max(k, 0.0));
  return 1.0 - area / (PI * a * a);
}

// Visibilidad de la fuente i desde P considerando todos los cuerpos que pueden ocultarla.
float sourceVis(int i, vec3 P) {
  float v = 1.0;
  for (int j = 0; j < MAXO; j++) {
    if (j >= uNO) break;
    if (distance(uO[j].xyz, uSelf) < 1e-5 * (1.0 + uO[j].w)) continue;
    v *= visibleFrac(P, uSPos[i], uSRad[i], uO[j].xyz, uO[j].w);
  }
  return v;
}

// Luz difusa y especular en P (normal N, hacia la cámara V). wrap > 0 suaviza el terminador (atmósfera).
void lightAt(vec3 P, vec3 N, vec3 V, float wrap, float shin, out vec3 diff, out vec3 spec, out vec3 skyIn) {
  diff = vec3(0.0); spec = vec3(0.0); skyIn = vec3(0.0);
  for (int i = 0; i < MAXS; i++) {
    if (i >= uNS) break;
    vec3 L = uSPos[i] - P; float d = length(L); L /= d;
    float vis = sourceVis(i, P);
    vec3 E = uSCol[i] / (d * d) * vis;
    float nl = dot(N, L);
    diff += E * clamp((nl + wrap) / (1.0 + wrap), 0.0, 1.0);
    if (nl > 0.0 && shin > 0.0) {
      vec3 H = normalize(L + V);
      float f = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);   // Fresnel (Schlick)
      spec += E * pow(max(dot(N, H), 0.0), shin) * (shin + 8.0) / 25.0 * f * 4.0;
    }
    skyIn += E;                                                      // luz que llega a la atmósfera (sin ángulo)
  }
}

float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y);
  float b = mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y);
  return mix(a, b, f.z);
}
`;

const VERT = /* glsl */`
varying vec3 vW;
varying vec3 vN;
varying vec2 vUv;
varying vec3 vLocal;
varying vec3 vCol;
void main() {
  vUv = uv; vLocal = position;
  #ifdef USE_COLOR
  vCol = color;
  #else
  vCol = vec3(1.0);
  #endif
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

const FOOT = /* glsl */`
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

// ------------------------------------------------------------------ planetas (con textura)
const PLANET_FRAG = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying vec3 vLocal; varying vec3 vCol;
uniform sampler2D uMap;
uniform vec3  uAtm;       // color del cielo (Rayleigh)
uniform float uAtmAmt;    // 0 = sin atmósfera
uniform float uOcean;     // 1 = hay océanos con reflejo especular
${COMMON}
void main() {
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(vN);
  vec4 tx = texture2D(uMap, vUv);
  vec3 alb = tx.rgb;
  float wrap = 0.10 + 0.25 * uAtmAmt;
  float shin = 0.0;
  float oceanMask = 0.0;
  if (uOcean > 0.5) {
    oceanMask = smoothstep(0.0, 0.12, alb.b - max(alb.r * 1.05, alb.g * 0.92));
    shin = 140.0;
  }
  vec3 diff, spec, sky;
  lightAt(vW, N, V, wrap, shin, diff, spec, sky);
  vec3 col = alb * diff + spec * oceanMask;

  // Atmósfera vista desde fuera: dispersión de Rayleigh en el limbo, más intensa del lado iluminado y
  // con enrojecimiento donde el Sol está en el horizonte (crepúsculo).
  if (uAtmAmt > 0.0) {
    float rim = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.6);
    vec3 acc = vec3(0.0);
    for (int i = 0; i < MAXS; i++) {
      if (i >= uNS) break;
      vec3 L = uSPos[i] - vW; float d = length(L); L /= d;
      float nl = dot(N, L);
      float vis = sourceVis(i, vW);
      float day = smoothstep(-0.25, 0.6, nl);
      float twi = exp(-pow((nl - 0.02) / 0.22, 2.0));
      vec3 sc = mix(uAtm, vec3(1.0, 0.42, 0.14), clamp(twi * 0.85, 0.0, 1.0));
      acc += (uSCol[i] / (d * d)) * vis * sc * (day * 0.9 + twi * 0.35);
    }
    col += acc * rim * uAtmAmt * 0.9;
    // la atmósfera también aclara y azulea ligeramente el disco (velo atmosférico, sólo de día)
    col += sky * 0.0;
  }
  gl_FragColor = vec4(col, 1.0);
  ${FOOT}
}
`;

// ------------------------------------------------------------------ cuerpos rocosos sin aire
const ROCK_FRAG = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying vec3 vLocal; varying vec3 vCol;
${COMMON}
void main() {
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(cross(dFdx(vW), dFdy(vW)));          // caras planas
  if (dot(N, vW - uSelf) < 0.0) N = -N;
  vec3 alb = vCol * 0.9;
  vec3 col = vec3(0.0);
  for (int i = 0; i < MAXS; i++) {
    if (i >= uNS) break;
    vec3 L = uSPos[i] - vW; float d = length(L); L /= d;
    float mu0 = max(dot(N, L), 0.0), mu = max(dot(N, V), 0.02);
    float vis = sourceVis(i, vW);
    // Lommel–Seeliger: brillo ∝ μ0/(μ0+μ), con realce en oposición (fase pequeña) típico del regolito
    float phase = max(dot(L, V), 0.0);
    float surge = 1.0 + 0.6 * pow(phase, 24.0);
    col += alb * (uSCol[i] / (d * d)) * vis * (2.0 * mu0 / (mu0 + mu)) * mu0 * surge * 0.9;
  }
  gl_FragColor = vec4(col, 1.0);
  ${FOOT}
}
`;

// ------------------------------------------------------------------ anillo
const RING_FRAG = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying vec3 vLocal; varying vec3 vCol;
uniform float uIn; uniform float uOut;
${COMMON}
void main() {
  float r = length(vLocal.xy);
  float t = clamp((r - uIn) / (uOut - uIn), 0.0, 1.0);
  float bands = 0.55 + 0.35 * sin(t * 61.0) * sin(t * 17.0 + 1.3) + 0.2 * vnoise(vec3(t * 90.0, 0.5, 0.0));
  float gap = 1.0 - 0.85 * smoothstep(0.015, 0.0, abs(t - 0.62));          // división tipo Cassini
  float opac = clamp(bands * gap, 0.05, 0.95) * smoothstep(0.0, 0.04, t) * (1.0 - smoothstep(0.96, 1.0, t));
  vec3 V = normalize(cameraPosition - vW);
  vec3 Nn = vec3(0.0, 0.0, 1.0);
  vec3 Nw = normalize(mat3(modelMatrix) * Nn);
  vec3 alb = mix(vec3(0.62, 0.52, 0.38), vec3(0.78, 0.7, 0.56), bands);
  vec3 col = vec3(0.0);
  for (int i = 0; i < MAXS; i++) {
    if (i >= uNS) break;
    vec3 L = uSPos[i] - vW; float d = length(L); L /= d;
    float vis = sourceVis(i, vW);                         // sombra del planeta sobre el anillo (uSelf lejano)
    vec3 E = uSCol[i] / (d * d) * vis;
    float nl = dot(Nw, L), nv = dot(Nw, V);
    // lado iluminado visto de frente: reflexión; si el Sol y la cámara están en lados opuestos: transmisión (más tenue)
    float refl = abs(nl) * (nl * nv > 0.0 ? 1.0 : 0.35 * (1.0 - opac * 0.6));
    col += alb * E * refl;
  }
  gl_FragColor = vec4(col, opac);
  ${FOOT}
}
`;

// ------------------------------------------------------------------ cascarón atmosférico (resplandor del limbo)
const ATM_FRAG = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying vec3 vLocal; varying vec3 vCol;
uniform vec3  uC;        // centro del planeta
uniform float uRp;       // radio del planeta
uniform float uRa;       // radio de la atmósfera
uniform vec3  uAtm;
uniform float uAmt;
${COMMON}
void main() {
  vec3 ro = cameraPosition, rd = normalize(vW - cameraPosition);
  vec3 oc = ro - uC;
  float b = dot(oc, rd), c = dot(oc, oc) - uRa * uRa;
  float h = b * b - c;
  if (h <= 0.0) discard;
  float sh = sqrt(h), t0 = max(-b - sh, 0.0), t1 = -b + sh;
  float cp = dot(oc, oc) - uRp * uRp, hp = b * b - cp;
  if (hp > 0.0 && -b - sqrt(hp) > 0.0) t1 = min(t1, -b - sqrt(hp));      // el planeta tapa el resto del rayo
  float path = max(t1 - t0, 0.0);
  vec3 Pm = ro + rd * clamp(-b, t0, t1);                                    // punto del rayo más cercano al centro
  vec3 Nm = normalize(Pm - uC);
  float alt = clamp((length(Pm - uC) - uRp) / (uRa - uRp), 0.0, 1.0);       // 0 en la superficie, 1 en el borde
  float dens = exp(-3.2 * alt);
  float tau = path / (uRa - uRp) * dens * 0.55;
  vec3 col = vec3(0.0);
  for (int i = 0; i < MAXS; i++) {
    if (i >= uNS) break;
    vec3 L = uSPos[i] - Pm; float d = length(L); L /= d;
    float nl = dot(Nm, L);
    // ocultamiento del planeta: al otro lado del terminador la atmósfera ya no recibe luz directa
    float vis = sourceVis(i, Pm);
    float day = smoothstep(-0.3, 0.55, nl);
    float twi = exp(-pow((nl + 0.02) / 0.2, 2.0));
    vec3 sc = mix(uAtm, vec3(1.0, 0.38, 0.1), clamp(twi * 0.9, 0.0, 1.0));
    col += (uSCol[i] / (d * d)) * vis * sc * (day + 0.5 * twi);
  }
  float a = (1.0 - exp(-tau * 2.2)) * uAmt;
  gl_FragColor = vec4(col * a, a);
  ${FOOT}
}
`;

// ------------------------------------------------------------------ estrella (superficie emisiva HDR)
const STAR_FRAG = /* glsl */`
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec2 vUv; varying vec3 vLocal; varying vec3 vCol;
uniform vec3  uColor;
uniform float uHDR;
${COMMON}
void main() {
  vec3 V = normalize(cameraPosition - vW);
  vec3 N = normalize(vN);
  float mu = clamp(dot(N, V), 0.0, 1.0);
  float limb = 1.0 - 0.72 * (1.0 - mu);                       // oscurecimiento del limbo
  vec3 q = normalize(vLocal) * 9.0 + vec3(0.0, 0.0, uTime * 0.12);
  float gran = vnoise(q) * 0.6 + vnoise(q * 2.3 + 4.0) * 0.4;  // granulación
  float spot = smoothstep(0.78, 0.9, vnoise(normalize(vLocal) * 2.2 + 11.0));
  vec3 hot = mix(uColor, vec3(1.0), 0.45);
  vec3 col = mix(uColor * 0.9, hot, mu) * uHDR * limb * (0.86 + 0.28 * gran) * (1.0 - 0.45 * spot);
  gl_FragColor = vec4(col, 1.0);
  ${FOOT}
}
`;

/** Uniformes COMPARTIDOS por todos los materiales realistas (se rellenan una vez por fotograma). */
export function makeRealShared(THREE) {
  const V3 = () => new THREE.Vector3();
  return {
    uNS: { value: 0 },
    uSPos: { value: Array.from({ length: MAXS }, V3) },
    uSCol: { value: Array.from({ length: MAXS }, V3) },
    uSRad: { value: new Array(MAXS).fill(0) },
    uNO: { value: 0 },
    uO: { value: Array.from({ length: MAXO }, () => new THREE.Vector4()) },
    uTime: { value: 0 },
  };
}

function mk(THREE, S, frag, extra, opts = {}) {
  const uniforms = { ...S, uSelf: { value: new THREE.Vector3(1e9, 1e9, 1e9) }, ...extra };
  const m = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, ...opts });
  m.userSelf = uniforms.uSelf.value;
  return m;
}

export function makePlanetMat(THREE, S, { map, atm, atmAmt, ocean }) {
  return mk(THREE, S, PLANET_FRAG, { uMap: { value: map }, uAtm: { value: new THREE.Color(atm) }, uAtmAmt: { value: atmAmt }, uOcean: { value: ocean ? 1 : 0 } });
}
export function makeRockMat(THREE, S) { return mk(THREE, S, ROCK_FRAG, {}, { vertexColors: true }); }
export function makeRingMat(THREE, S, rin, rout) {
  return mk(THREE, S, RING_FRAG, { uIn: { value: rin }, uOut: { value: rout } }, { transparent: true, side: THREE.DoubleSide, depthWrite: false });
}
export function makeAtmMat(THREE, S, { atm, amt }) {
  return mk(THREE, S, ATM_FRAG, { uC: { value: new THREE.Vector3() }, uRp: { value: 1 }, uRa: { value: 1.12 }, uAtm: { value: new THREE.Color(atm) }, uAmt: { value: amt } },
    { transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
}
export function makeStarMat(THREE, S, color, hdr = 5) {
  return mk(THREE, S, STAR_FRAG, { uColor: { value: new THREE.Color(color) }, uHDR: { value: hdr } });
}

export const REAL_SOURCES = { COMMON, VERT, PLANET_FRAG, ROCK_FRAG, RING_FRAG, ATM_FRAG, STAR_FRAG };
