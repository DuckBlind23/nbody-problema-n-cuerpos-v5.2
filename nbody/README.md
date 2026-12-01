# Planetario N-Cuerpos — de 1 cuerpo al caos de 3 cuerpos

Simulador gravitacional newtoniano en 3D con (a) un laboratorio de validación en Python y (b) una
aplicación web interactiva con Three.js. Ambos usan **las mismas ecuaciones, integradores y
condiciones iniciales**, y se validan entre sí (el motor JS reproduce al de Python hasta ~10⁻¹³).

## Estructura

```
nbody/
├── README.md
├── python/                       ← laboratorio de validación científica
│   ├── requirements.txt          (numpy, matplotlib)
│   ├── nbody_core.py             motor: fuerzas, energía, L, integradores (leapfrog, Yoshida4, RK4, RK4 adaptativo)
│   ├── scenarios.py              condiciones iniciales (1 cuerpo, Kepler, ocho, Lagrange, caótico, pitagórico)
│   ├── verify_conservation.py    21 verificaciones: E, L, P, periodo de Kepler, orden de convergencia, deriva
│   └── lyapunov.py               exponente de Lyapunov: trayectorias paralelas + algoritmo de Benettin
├── results/                      figuras generadas por los scripts de Python
└── web/                          ← aplicación interactiva
    ├── index.html                maqueta, panel de control, importmap de Three.js (CDN)
    ├── css/style.css             estética «planetario» (paneles de vidrio, tema oscuro)
    ├── js/
    │   ├── physics.js            motor físico (réplica de nbody_core.py), gemelo perturbado
    │   ├── scenarios.js          escenarios (réplica de scenarios.py) + metadatos de vista
    │   ├── trails.js             estelas: BufferGeometry de tamaño fijo con degradado
    │   ├── overlay.js            marcadores HTML (retícula, nombre, datos) sobre la escena
│   ├── scene.js              renderer, cámara, soles/planetas/cometas (con cola), flechas de velocidad, trayectoria prevista
    │   ├── interaction.js        mouse: arrastrar objetos, arrastrar la flecha de velocidad, colocar objetos nuevos
    │   ├── charts.js             gráficos canvas con eje log + ajuste exponencial
    │   ├── ui.js                 sliders dinámicos, formato, avisos
    │   └── main.js               orquestador y bucle de animación
    └── tests/                    physics.test.mjs y bodies.test.mjs (Node, sin dependencias)
```

## Ejecución

```bash
# 1) Validación científica (genera figuras en results/)
cd python && pip install -r requirements.txt
python verify_conservation.py        # 21/21 verificaciones
python lyapunov.py                   # figura de divergencia + veredicto

# 2) Pruebas del motor JS
node web/tests/physics.test.mjs
node web/tests/bodies.test.mjs

# 3) Aplicación (los módulos ES no funcionan con file://, hace falta un servidor local)
#    Opción fácil: Visual Studio Code + extensión «Live Server» → clic derecho en web/index.html → «Open with Live Server»
#    Opción terminal:
cd web && python -m http.server 8000     # abrir http://localhost:8000
```

La aplicación carga Three.js r165 desde el CDN de jsDelivr, por lo que necesita conexión a Internet
la primera vez. Para uso offline, descarga `three.module.js` y `examples/jsm/` a `web/vendor/` y
ajusta el `importmap` de `index.html`.

## Física

Aceleración con suavizado de Plummer (G = 1):

    r_i'' = Σ_{j≠i} m_j (r_j − r_i) / (|r_j − r_i|² + ε²)^{3/2},     U = −Σ_{i<j} m_i m_j / √(r_ij² + ε²)

La energía potencial es la consistente con la fuerza suavizada, así que el sistema con ε > 0 sigue
siendo hamiltoniano y la energía exacta se conserva (en el continuo).

| Integrador | Orden | Simpléctico | Uso recomendado |
|---|---|---|---|
| Leapfrog KDK | 2 | sí | simulaciones largas, 1 fuerza/paso |
| Yoshida | 4 | sí | máxima precisión con pasos grandes |
| RK4 | 4 | **no** | contraste didáctico: la energía deriva |
| RK4 adaptativo (Python) | 4 | no | referencias de alta precisión |

## Resultados de la validación

| Comprobación | Resultado |
|---|---|
| 1 cuerpo: ΔE, Δ‖L‖, Δ‖P‖ | 0 a precisión de máquina |
| 2 cuerpos (e = 0.6): ‖ΔL‖/‖L‖ con leapfrog/Yoshida | ~10⁻¹⁴ |
| 2 cuerpos: cierre de órbita tras 1 periodo (Kepler III) | 1.6·10⁻⁸ |
| Orden de convergencia medido (leapfrog / Yoshida / RK4) | 2.00 / 3.89 / 4.23 |
| Envolvente de ΔE en 200 periodos | leapfrog: constante (acotada); RK4: crece linealmente |
| Órbita en ocho: ΔE/E en 10 periodos | 1.2·10⁻¹¹ |
| Motor JS vs Python (trayectorias, t = 10 caótico) | 6·10⁻¹⁴ |
| **λ caótico** (Benettin, t = 60) | **0.264 ± 0.007** |
| λ regulares (Kepler, ocho) | residuo finito-tiempo ≈ 0.03 (decae como ln t / t) |

### Notas metodológicas (importantes para interpretar bien los números)

* **Muestreo de la energía.** Muestrear una vez por periodo puede dar la falsa impresión de deriva en
  leapfrog: el punto muestreado se desliza por la órbita y barre el periapsis. La verificación
  registra cada paso.
* **Exponente de Lyapunov.** El estimador `S(t)/t` converge como `ln K / t`; se usa la *pendiente*
  de `S(t) = Σ ln(dₖ/d₀)` descartando el transitorio. Los sistemas regulares dan un residuo ≈ 0.03 a
  t = 60 que decae con t; el caótico da ≈ 0.26, unas 8 veces más y con error pequeño. Es un
  exponente de **tiempo finito**: orienta, no es un valor asintótico.
* **Escenario caótico.** Se obtuvo por barrido sistemático (semilla 12; redondeado a 4 decimales). Una
  configuración elegida a mano resultó *no* ser caótica en ese horizonte; no se usó.
* **dt adaptativo** (web) rompe la simplecticidad exacta: reduce el error en encuentros cercanos a
  costa de perder la acotación eterna de la energía. Úsalo en el problema pitagórico.
* La divergencia del gemelo satura al tamaño del sistema; el ajuste exponencial sólo usa el tramo
  `30·δ₀ < d < 2 % del tamaño`.

## Cómo se conectan los módulos (web)

```
 scenarios.js ──► NBodySystem.load()            (condiciones iniciales)
 ui.js sliders ─► setMass / setBodyState / ...  (cambios en caliente → se reinicia la línea base de E, L)
 main.js bucle:  sys.advance(dt·pasos, …twin) ─► onSample ─► Trail.push()   (estelas)
                 SceneView.syncMeshes / syncGhosts ─► render
                 diagnósticos (E, L, P) ─► LineChart       gemelo ─► phaseDistance ─► fitExponential ─► λ
```

## Interacción con el mouse (v2)

| Acción | Cómo |
|---|---|
| Mover un objeto | arrastrarlo (queda fijado mientras lo sostienes, pero sigue atrayendo a los demás) |
| Cambiar su velocidad | arrastrar la **punta de su flecha**; su longitud es proporcional a |v| |
| Mover en altura (eje z) | mantener **Shift** mientras arrastras (por defecto se mueve en el plano de la rejilla) |
| Añadir Sol / Planeta / Cometa | botón del panel → clic en la escena; si arrastras antes de soltar, ese vector es su velocidad inicial |
| Borrar | tecla **Supr** o botón 🗑 |
| Girar la cámara | arrastrar el fondo |

Mientras arrastras se dibuja la **trayectoria prevista** (integrando una copia del sistema; no altera la
simulación). Al soltar se reinicia la línea base de energía, porque tu intervención cambia E y L.
Los cometas tienen cola que apunta lejos del Sol que más los atrae. Las masas se ajustan en escala
logarítmica (un cometa pesa ~10⁻⁶ veces lo que un Sol). Nuevos escenarios: lienzo libre, mini sistema
solar con cometa retrógrado, y dos soles con un cometa.

## Estilo «computadora de nave» (v3)

Diseño original inspirado en los mapas de nave de ciencia ficción retro (sin recursos de ningún juego):
azul noche + ámbar, esquinas rectas, rótulos en mayúsculas espaciadas y reloj `T+`.

* **Soles** con núcleo brillante, halo que «respira» y una luz real que ilumina a los demás.
* **Planetas** poligonales (flat shading) con casquetes polares y atmósfera; solo se ve el lado iluminado.
* **Cometas** rocosos con dos colas: iónica (azul, lejos del Sol) y de polvo (curvada hacia atrás).
* **Marcadores** con retícula y nombre sobre cada objeto; el seleccionado muestra distancia y velocidad.
* **Cámara**: `F` o doble clic centra en un objeto (la cámara lo sigue), `C` vuelve al centro de masas,
  `M` alterna el **modo mapa** (vista desde arriba, con transición suave).

Nuevo módulo: `js/overlay.js`. Las pruebas de navegador usan un Three.js simulado; el aspecto real
en WebGL no se pudo comprobar en el entorno de desarrollo.

## Malla espacio-tiempo (v3.3, exacta)

La rejilla es una «lámina de goma» cuya altura es el **potencial gravitatorio real** del simulador, con una
única constante de escala κ para todos los cuerpos (sin comprimir masas):

    z(x,y) = −κ · Σ_j m_j / √(r_j² + s_j²)

Consecuencias comprobadas con una prueba numérica: la pendiente de la malla es proporcional a la aceleración
real (∇z = −κ·a; razón 0.98–0.99 y misma dirección en puntos lejanos), la tela se hunde a cualquier distancia
(cae como 1/r), crece en saltos ×2 para cubrir siempre a todos los objetos y se desvanece hacia el borde.
Un planeta ligero deja un hoyuelo diminuto porque su masa lo es. `s_j` sólo evita el pozo infinito en el
centro. Es una representación visual del potencial newtoniano, no la métrica de la relatividad general.
Slider «Curvatura» = multiplica κ.

## Colisiones realistas (v3.5)

Con la casilla **colisiones**, el contacto (distancia < suma de radios) se resuelve según
`x = v_rel / v_esc` (v_esc = √(2G(m₁+m₂)/(R₁+R₂))), la razón de masas `q` y el tipo de cuerpo:

| Caso | Resultado |
|---|---|
| Sol + Sol | **explosión** (bola de fuego, onda de choque, nube de gas y sacudida de cámara); sale 3 %–40 % de la masa como gas (crece con x y q) |
| Sol + otro | el objeto cae en la estrella y es absorbido |
| q < 0.02 | impacto menor: se incrusta (cráter) |
| x < 0.9 | acreción suave sin pérdidas |
| x ≥ 0.9 | **gran impacto**: remanente + nube de **fragmentos** (cuerpos reales, 6 %–65 % de la masa; x ≳ 2.5 casi disrupción total) |

Se conservan masa (salvo el gas estelar), momento lineal y centro de masas (comprobado a ~10⁻¹⁸). Los fragmentos
no chocan con su remanente hasta separarse (evita cascadas) y pueden volver a atraerse y chocar. Máximo 24 cuerpos.
Modelo simplificado: sin mareas ni fragmentación térmica.

## Agujero negro (v4)

**Física** (`physics.js`, probada en `tests/blackhole.test.mjs`): potencial pseudo-newtoniano de Paczyński–Wiita,
`Φ = −G M /(r − r_s)`, `r_s = 2GM/c²` (G = 1, c = 5 → un agujero de masa 4 tiene r_s = 0.32). Reproduce el horizonte,
la **última órbita circular estable (ISCO = 3 r_s)** y la caída inevitable por debajo de ella, y es conservativo
(energía y momento angular se conservan; comprobado). Lejos del agujero recupera a Newton.

| Fenómeno | Modelo |
|---|---|
| Captura | un cuerpo que cruza r < r_s desaparece; el agujero gana su masa y momento, **r_s crece** y el disco se ilumina |
| Mareas | dentro del límite de Roche `r_t = 2.44·R·(M/m)^{1/3}` (y fuera del horizonte) el cuerpo se **desgarra** en fragmentos reales que la cizalla kepleriana estira en una corriente |
| Fusión de agujeros negros | el menor es tragado por el mayor (masa y momento conservados) |

**Imagen** (`blackhole_shader.js`): para cada píxel se integra la **geodésica nula de Schwarzschild**
(`d²u/dφ² = −u + 3/2 u²`, RK4) en un shader de pantalla completa. Resultado: sombra (radio crítico 3√3/2 r_s ≈ 2.6 r_s),
anillo de Einstein y **lente gravitatoria** sobre estrellas, planetas y estelas; disco de acreción de Shakura–Sunyaev
(T ∝ r^{-3/4}) con **efecto Doppler relativista y corrimiento al rojo gravitatorio** (el lado que se acerca es
más brillante y azul), imágenes secundarias del disco por encima y debajo del agujero y rotación diferencial.
Los objetos más cercanos a la cámara que el agujero se dibujan sin deformar (se lee el buffer de profundidad).
Se puede apagar con «lente gravitatoria» (entonces se dibuja una esfera negra con un disco plano).

Escenarios nuevos: «Agujero negro y su sistema» y «Destrucción por marea de un planeta». Botón «Agujero» para añadir uno.

**Limitaciones honestas:** PW no es la relatividad general (no hay rotación de Kerr, ni ondas gravitatorias, ni precesión
exacta); el disco es una lámina delgada en el plano z = 0 de la simulación y no interactúa con la materia que cae;
el render usa un target sin MSAA (bordes algo dentados con el efecto activo); sólo el agujero más masivo tiene lente.

## Varios agujeros negros y modo realista (v4.1)

**Varios agujeros negros.** Antes sólo el mayor tenía lente y los demás se dibujaban como una esfera negra con un
disco plano, que además la lente del primero deformaba mal («se bugueaba»). Ahora cada agujero negro (hasta 3, los de
mayor radio) tiene su propio paso de trazado de rayos, encadenados de más lejano a más cercano:
`escena → rtA → paso 1 → rtB → paso 2 → rtC → paso 3 → pantalla`, de modo que la lente de uno deforma también la imagen
del que tiene detrás. A partir del cuarto, vuelve el dibujo de respaldo.

**Modo realista** (casilla en «Vista» o tecla **V**; el modo normal NO cambia y se restaura exactamente al salir):
cinemático, no didáctico. Todo está a oscuras salvo lo que ilumina una estrella:
* sin luz ambiente y con fondo negro: el lado sin Sol es negro puro; sin estrellas no se ve nada (sólo el disco de un agujero negro, que emite luz);
* cada estrella ilumina con la ley real del inverso del cuadrado (`decay = 2`), calibrada para igualar el modo normal a 0.5·(radio de vista);
* **sombras reales / eclipses** de las dos primeras estrellas sobre planetas, cometas y fragmentos (casilla aparte para desactivarlas);
* se ocultan adornos no físicos (malla, atmósferas, halos de cometas, etiquetas), las estelas quedan tenues y las colas de cometa se apagan con 1/r²;
* las estrellas de fondo se atenúan, pero siguen para que la lente gravitatoria tenga algo que deformar.

## v4.2 — fragmentos ocultos y luz realista mejorada

**Fragmentos.** Los fragmentos de un choque o de una disrupción de marea ya no aparecen en la lista de masas, ni en los
marcadores, ni se pueden agarrar con el mouse: no son editables, pero se simulan por completo (gravedad, colisiones, captura
por agujeros negros). Límite: 24 objetos tuyos + hasta 90 cuerpos en total (fragmentos incluidos). Si un fragmento choca con
otro cuerpo se absorbe en silencio (sin avisos ni cascadas).

**Modo realista (solo luz; el modo normal no cambia)** — `js/real_shader.js`:
- Cada superficie calcula la luz de todas las estrellas en su shader: ley 1/d², luminosidad ∝ m², color de cada estrella.
- **Eclipses analíticos** (casilla «sombras»): fracción visible del disco de la estrella tras el disco del cuerpo que se
  interpone → umbra, antumbra y penumbra suaves, sin mapas de sombras. Hasta 16 cuerpos ocultadores y 8 fuentes.
- Planetas: terminador suave, dispersión de Rayleigh en el limbo, crepúsculo anaranjado, brillo especular del Sol en los océanos.
- Cometas/fragmentos: reflectancia lunar (Lommel–Seeliger), lado sin luz negro puro.
- Anillos con translucidez, bandas y sombra del planeta. Cascarón atmosférico con trazado analítico del espesor.
- Estrellas HDR con oscurecimiento del limbo, granulación y un halo circular suave (sin destellos en cruz); tone mapping ACES con exposición que se
  adapta a la luz que hay donde miras. El disco del agujero negro también pasa por ACES (buffers de media precisión).

## v4.3 — corrección de velocidades absurdas y del halo

- **Halo realista:** se quitaron los destellos en cruz de las estrellas (parecían astigmatismo); queda un bloom circular suave.
- **Agujeros negros:** un cuerpo que cruzaba el horizonte atravesaba el pozo del potencial y salía por el otro lado a cientos de
  veces c. Ahora `NBodySystem._horizonGuard()` funde cuerpo y agujero negro (estado del centro de masas, momento conservado) en
  CADA paso de integración, no sólo al final del fotograma. Prueba: `tests/blackhole.test.mjs` (sin la guardia: v ≈ 290; con ella: 0.001).
- **Grandes impactos:** los fragmentos salen a 0.2–0.8·v_escape del remanente (antes hasta 1.6×, no ligados) y la nube tiene momento
  neto cero, así que el remanente ya no sale despedido. Se conserva el momento exactamente (comprobado en el navegador).

## v4.4 — rebobinar el tiempo y escenas guardadas

**Rebobinar** (`js/state.js`, `App._recordHistory / restoreSnapshot`).
- Cada fotograma simulado guarda una instantánea completa (hasta 4000, ≈ 1 min): cuerpos, masas, posiciones, velocidades y
  metadatos. Funciona a través de choques: las fusiones y los fragmentos se deshacen porque se restaura la lista de cuerpos.
- Botón «⏪ Rebobinar» o tecla **B** (el tiempo corre hacia atrás al doble de velocidad); la barra «Historial» salta a cualquier
  instante; con la simulación en pausa, **,** retrocede y **.** avanza una instantánea.
- Si reanudas desde el pasado se descarta el «futuro» (nueva línea temporal). Reanudar reproduce la misma trayectoria (el
  integrador es determinista; comprobado con diferencia 0).
- Al saltar en el tiempo se borran las estelas y el gemelo de Lyapunov.

**Guardar / cargar** (panel «Escenas»).
- *Guardar*: descarga un `.json` con todo (cuerpos, masas, posiciones, velocidades, tiempo, ajustes, cámara, aspecto de los planetas).
- *Cargar*: abre ese archivo; queda en pausa. «Reiniciar» (o R) vuelve a la escena tal como se cargó.
- *Enlace*: copia una URL con la escena comprimida dentro (`#s=…`, sin servidor). Abrirla en otra pestaña la reconstruye.
- Se valida todo al cargar (formato, versión, tipos, números finitos, colores `#rrggbb`, rangos): un archivo dañado o ajeno
  muestra un aviso y no cambia nada.
- Pruebas: `tests/state.test.mjs` (historial, validación, enlaces) y, en el navegador, rebobinar a través de un choque, guardar →
  cargar → misma escena, y abrir un enlace.

## v4.5/4.6 — colisiones por tipo de escenario y encuentros cercanos precisos

- **Dinámica pura (1, 2 y 3 cuerpos):** los cuerpos son puntos y las **colisiones vienen desactivadas**, para no alterar las demostraciones
  (el «ocho», Lagrange, el caos, el problema pitagórico necesitan que los cuerpos se crucen). La descripción del escenario lo avisa
  y la casilla «colisiones» las activa si se quiere.
- **Soles, planetas, cometas y agujeros negros:** colisiones **activadas** (los cuerpos tienen tamaño y se fusionan, con fragmentos o explosión).
- **Causa de los «disparos»:** con colisiones apagadas y paso fijo, un encuentro cercano (ε = 0.001) lanzaba un cuerpo por *error del
  integrador* (la energía total cambiaba ×13 en el «ocho» perturbado). Los escenarios de 3 cuerpos usan ahora por defecto
  **paso adaptativo + Yoshida de 4.º orden + tolerancia η = 0.01** (`App.eta`): el mismo caso conserva la energía con error ≈ 3·10⁻⁷, y las
  velocidades altas que quedan son dispersión gravitatoria genuina. Antes: 13; ahora: 3·10⁻⁷.
- **Efecto túnel** (con colisiones activas): cada fotograma se divide en hasta 24 tramos si los cuerpos pueden atravesarse entre comprobaciones.
- Las escenas guardadas incluyen `eta`. Pruebas: `bt_fig8` y `bt_ghost` (navegador de pruebas).

## v5.0 — Panel rediseñado ("Centro de mando")
(v5.1: secciones plegables, textos largos quitados, botones con identidad propia: Play lleno, Paso/Reiniciar discretos, cámara como control segmentado, tarjetas con glifo para Sol/Planeta/Cometa/Agujero.)
- **Rebobinar**: una sola barra para moverte en el tiempo (teclas `,` y `.`). Se quitó el botón B.
- **Velocidad**: único control para acelerar. Se quitó el slider de dt.
- **Integrador y dt adaptativo**: automáticos (Yoshida 4.º orden + paso adaptativo; leapfrog si hay más de 40 cuerpos).
- **Colisiones**: interruptor. **Cámara**: Mapa, Centrar, CM, Re-encuadrar. **Gemelo** se mantiene.
- **Configuración** (⚙ o tecla `G`): Vista, Física (ε, escala de v, pausar al arrastrar), Escenas (guardar/cargar/enlace) y atajos.

## v5.2
- Cielo nuevo: banda tipo Vía Láctea, 7000 estrellas con tamaños y colores variados (puntos redondos suaves, shader propio).
- Configuración con el mismo estilo del panel (interruptores, secciones plegables, textos más cortos).
