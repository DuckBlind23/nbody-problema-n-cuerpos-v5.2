/**
 * blackhole_shader.js — Pantalla completa que dibuja un agujero negro de Schwarzschild sobre la escena.
 *
 * Idea: para cada píxel se traza hacia atrás el RAYO DE LUZ que llega a la cámara, integrando la ecuación
 * de la geodésica nula de Schwarzschild en su plano orbital (ecuación de Binet, unidades r_s = 1, u = 1/r):
 *
 *        d²u/dφ² = −u + (3/2) u²        con        (du/dφ)² = 1/b² − u²(1 − u)
 *
 * (b = parámetro de impacto). Según adónde acabe el rayo:
 *   · cae al horizonte (u ≥ 1)  → negro: la SOMBRA (radio crítico b_c = 3√3/2 r_s ≈ 2.6 r_s) con el anillo de fotones
 *   · cruza el plano del disco  → emisión del DISCO DE ACRECIÓN (varios cruces = imágenes secundarias que dan la
 *                                  típica «curvatura» del disco por encima y por debajo del agujero)
 *   · escapa al infinito        → se muestrea la escena (estrellas, planetas…) en la dirección DESVIADA:
 *                                  LENTE GRAVITATORIA (anillo de Einstein, imágenes múltiples)
 *
 * Disco: temperatura de Shakura–Sunyaev  T ∝ r^(-3/4) (1 − √(r_in/r))^(1/4), borde interno en el ISCO = 3 r_s,
 * velocidad orbital pseudo-newtoniana β = √(r/2)/(r−1) (c = 1, r en r_s), corrimiento Doppler relativista +
 * corrimiento al rojo gravitatorio √(1−1/r): el lado que se acerca es mucho más brillante y azulado.
 *
 * Los objetos más cercanos a la cámara que el agujero negro (leídos del buffer de profundidad) se dibujan SIN
 * deformar, encima del agujero. Fuera de b = 30 r_s se usa la fórmula analítica de desviación débil.
 */
export const BH_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const BH_FRAG = /* glsl */`
precision highp float;
varying vec2 vUv;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform vec3 uCamPos;
uniform vec3 uRight;
uniform vec3 uUp;
uniform vec3 uFwd;
uniform float uTanHalf;
uniform float uAspect;
uniform float uNear;
uniform float uFar;
uniform vec3 uBH;        // posición del agujero negro (mundo)
uniform float uRs;       // radio de Schwarzschild (mundo)
uniform vec3 uDiskN;     // normal del plano del disco (unitario)
uniform float uDiskIn;   // borde interno del disco, en r_s (ISCO = 3)
uniform float uDiskOut;  // borde externo, en r_s
uniform float uTime;
uniform float uGlow;     // brillo extra por acreción reciente (1 = normal)
uniform float uDiskOn;   // 1 = dibujar disco

const float PI = 3.14159265359;
const int   NSTEPS = 150;
const float DPHI = 0.07;
const float BMAX = 30.0;

float hash31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash31(i), hash31(i + vec3(1,0,0)), f.x), mix(hash31(i + vec3(0,1,0)), hash31(i + vec3(1,1,0)), f.x), f.y);
  float b = mix(mix(hash31(i + vec3(0,0,1)), hash31(i + vec3(1,0,1)), f.x), mix(hash31(i + vec3(0,1,1)), hash31(i + vec3(1,1,1)), f.x), f.y);
  return mix(a, b, f.z);
}
float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; } return s; }

// Color de cuerpo negro aproximado: t = 0 (rojo oscuro) … 1 (naranja) … 2 (blanco) … 3 (azul-blanco)
vec3 blackbody(float t) {
  vec3 c0 = vec3(0.35, 0.04, 0.0), c1 = vec3(1.0, 0.42, 0.08), c2 = vec3(1.0, 0.86, 0.62), c3 = vec3(0.72, 0.84, 1.0);
  if (t < 1.0) return mix(c0, c1, clamp(t, 0.0, 1.0));
  if (t < 2.0) return mix(c1, c2, t - 1.0);
  return mix(c2, c3, clamp(t - 2.0, 0.0, 1.0));
}

// Escena en la dirección dir (muestreo en pantalla); negro si cae detrás de la cámara.
vec3 sceneDir(vec3 dir) {
  float z = dot(dir, uFwd);
  if (z < 1e-3) return vec3(0.0);
  vec2 ndc = vec2(dot(dir, uRight) / (z * uTanHalf * uAspect), dot(dir, uUp) / (z * uTanHalf));
  return texture2D(tScene, ndc * 0.5 + 0.5).rgb;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 sceneHere = texture2D(tScene, vUv).rgb;
  vec3 d = normalize(uFwd + ndc.x * uTanHalf * uAspect * uRight + ndc.y * uTanHalf * uUp);

  // Objetos más cercanos que el agujero negro: sin deformar
  float zn = texture2D(tDepth, vUv).r * 2.0 - 1.0;
  float viewDepth = 2.0 * uNear * uFar / (uFar + uNear - zn * (uFar - uNear));
  float dBH = dot(uBH - uCamPos, uFwd);
  bool inFront = viewDepth < dBH - 0.6 * uRs;

  vec3 r0v = (uCamPos - uBH) / uRs;
  float r0 = length(r0v);
  vec3 e1 = r0v / r0;
  float cosOut = dot(d, e1);

  vec3 result = sceneHere;
  if (!inFront && cosOut < 0.0 && r0 > 1.2) {
    vec3 tang = d - cosOut * e1;
    float sinPsi = length(tang);
    float b = r0 * sinPsi;
    vec3 e2 = tang / max(sinPsi, 1e-6);
    float psi = asin(clamp(sinPsi, 0.0, 1.0));

    if (b >= BMAX) {
      // Desviación débil analítica: α = 2 r_s/b + (15π/16)(r_s/b)²
      float alpha = 2.0 / b + 0.9817 / (b * b);
      float ph = PI - psi + alpha;
      result = sceneDir(cos(ph) * e1 + sin(ph) * e2);
    } else {
      float u = 1.0 / r0;
      float v = sqrt(max(0.0, 1.0 / (b * b) - u * u * (1.0 - u)));
      float phi = 0.0;
      float aN = dot(e1, uDiskN), bN = dot(e2, uDiskN);
      float fPrev = aN;                     // altura sobre el plano del disco (salvo factor r)
      vec3 col = vec3(0.0);
      float trans = 1.0;
      int state = 0;                        // 0 en vuelo, 1 horizonte, 2 escapó
      float phiEnd = 0.0;
      for (int i = 0; i < NSTEPS; i++) {
        // RK4 para u'' = −u + 1.5 u²
        float k1u = v,                          k1v = -u + 1.5 * u * u;
        float u2 = u + 0.5 * DPHI * k1u, v2 = v + 0.5 * DPHI * k1v;
        float k2u = v2,                         k2v = -u2 + 1.5 * u2 * u2;
        float u3 = u + 0.5 * DPHI * k2u, v3 = v + 0.5 * DPHI * k2v;
        float k3u = v3,                         k3v = -u3 + 1.5 * u3 * u3;
        float u4 = u + DPHI * k3u,       v4 = v + DPHI * k3v;
        float k4u = v4,                         k4v = -u4 + 1.5 * u4 * u4;
        float un = u + DPHI / 6.0 * (k1u + 2.0 * k2u + 2.0 * k3u + k4u);
        float vn = v + DPHI / 6.0 * (k1v + 2.0 * k2v + 2.0 * k3v + k4v);
        float phin = phi + DPHI;

        // ¿cruza el plano del disco?
        float fNew = cos(phin) * aN + sin(phin) * bN;
        if (uDiskOn > 0.5 && fPrev * fNew < 0.0) {
          float t = fPrev / (fPrev - fNew);
          float uc = mix(u, un, t);
          float rc = 1.0 / max(uc, 1e-4);
          if (rc > uDiskIn * 0.98 && rc < uDiskOut) {
            float pc = phi + DPHI * t;
            vec3 P = cos(pc) * e1 + sin(pc) * e2;            // dirección del punto de emisión
            vec3 tdir = normalize(cross(uDiskN, P));         // sentido de giro del disco
            float beta = sqrt(0.5 * rc) / (rc - 1.0);
            float gam = inversesqrt(max(1.0 - beta * beta, 0.05));
            float cth = dot(tdir, -d);                       // fotón hacia el observador ≈ −d
            float dop = 1.0 / (gam * (1.0 - beta * cth));
            float g = dop * sqrt(max(1.0 - 1.0 / rc, 0.02)); // Doppler × corrimiento al rojo gravitatorio
            float ratio = rc / uDiskIn;
            float temp = pow(ratio, -0.75) * pow(max(1.0 - sqrt(1.0 / ratio), 0.0), 0.25) / 0.488; // normalizado (máx ≈ 1)
            // estructura: nubes y filamentos que giran con el disco (rotación diferencial)
            float omega = beta / rc;
            float ang = atan(dot(P, cross(uDiskN, e1)) , dot(P, e1)); // ángulo en el plano del disco (referencia e1)
            float th = ang - omega * uTime * 1.3;
            vec3 q = vec3(cos(th), sin(th), 0.0) * 3.0 * (0.5 + 0.12 * rc) + vec3(0.0, 0.0, rc * 0.55);
            float n1 = fbm(q), n2 = fbm(q * vec3(1.0, 1.0, 3.5) + 9.1);
            float dens = clamp(0.45 + 1.1 * (n1 - 0.45) + 0.35 * (n2 - 0.5), 0.0, 1.0);
            float edgeIn = smoothstep(uDiskIn * 0.98, uDiskIn * 1.25, rc);
            float edgeOut = 1.0 - smoothstep(uDiskOut * 0.55, uDiskOut, rc);
            float alpha = clamp(dens * 1.15, 0.0, 0.97) * edgeIn * edgeOut;
            float inten = pow(max(g, 0.0), 3.2) * pow(temp, 1.6) * (0.35 + 0.9 * dens) * 2.1 * uGlow;
            vec3 em = blackbody(temp * g * 1.35 + 0.05) * inten;
            col += trans * alpha * em;
            trans *= (1.0 - alpha);
          }
        }
        fPrev = fNew;
        u = un; v = vn; phi = phin;
        if (u >= 1.0) { state = 1; break; }
        if (v < 0.0 && u < 0.005) { phiEnd = phi + u / max(-v, 1e-4); state = 2; break; }
        if (trans < 0.02) { state = 1; break; }
      }
      vec3 bg = vec3(0.0);
      if (state == 2) bg = sceneDir(cos(phiEnd) * e1 + sin(phiEnd) * e2);
      #ifdef REAL
      col *= 0.9;                               // modo realista: el disco queda en HDR y lo comprime el tone mapping ACES de la cámara
      #else
      col = 1.0 - exp(-1.35 * col);            // compresión suave (tone mapping) del disco
      #endif
      result = col + trans * bg;
    }
  }
  gl_FragColor = vec4(result, 1.0);
  #ifdef REAL
  #include <tonemapping_fragment>
  #endif
  #include <colorspace_fragment>
}
`;
