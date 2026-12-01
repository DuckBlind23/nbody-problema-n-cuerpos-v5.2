/**
 * trails.js — Estelas históricas con buffers de geometría de tamaño fijo.
 *
 * Cada estela es una `THREE.Line` cuyo `BufferGeometry` reserva `maxPoints` vértices una sola
 * vez (sin reasignar memoria por fotograma). El punto más NUEVO está siempre al final del buffer:
 * al llegar un punto se desplaza el contenido con `copyWithin` (barato para ~10³ puntos) y se
 * escribe el nuevo al final. Así el degradado de color (precalculado, de oscuro a brillante)
 * siempre queda alineado con la antigüedad de cada punto, y `setDrawRange(start, count)` oculta
 * la parte aún sin rellenar.
 */
import * as THREE from 'three';

export class Trail {
  /**
   * @param {THREE.Scene} scene
   * @param {string|number} color  color base de la estela
   * @param {number} maxPoints     longitud máxima (nº de vértices)
   */
  constructor(scene, color, maxPoints = 1500) {
    this.scene = scene;
    this.maxPoints = maxPoints;
    this.count = 0;
    this.base = new THREE.Color(color);

    this.positions = new Float32Array(maxPoints * 3);
    this.colors = new Float32Array(maxPoints * 3);
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.material = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.line = new THREE.Line(this.geometry, this.material);
    this.line.frustumCulled = false; // la caja envolvente cambia en cada fotograma
    scene.add(this.line);
    this._paintGradient();
    this._applyRange();
  }

  /** Degradado: el vértice i (0 = más viejo) se oscurece con (i/N)^1.6 para un desvanecimiento suave. */
  _paintGradient() {
    const N = this.maxPoints;
    for (let i = 0; i < N; i++) {
      const f = Math.pow(i / (N - 1), 1.6);
      this.colors[3 * i] = this.base.r * f;
      this.colors[3 * i + 1] = this.base.g * f;
      this.colors[3 * i + 2] = this.base.b * f;
    }
    this.geometry.attributes.color.needsUpdate = true;
  }

  _applyRange() {
    this.geometry.setDrawRange(this.maxPoints - this.count, this.count);
  }

  /** Añade un punto nuevo al final (el más reciente). */
  push(x, y, z) {
    const P = this.positions, N = this.maxPoints;
    if (this.count < N) this.count++;
    // Desplaza todo un vértice hacia el inicio y escribe el nuevo al final.
    P.copyWithin(0, 3);
    P[3 * (N - 1)] = x; P[3 * (N - 1) + 1] = y; P[3 * (N - 1) + 2] = z;
    this.geometry.attributes.position.needsUpdate = true;
    this._applyRange();
  }

  /** Vacía la estela (p. ej. al cambiar de escenario). */
  clear() {
    this.count = 0;
    this._applyRange();
  }

  /** Cambia la longitud máxima en caliente, conservando los puntos más recientes. */
  resize(newMax) {
    newMax = Math.max(2, Math.floor(newMax));
    if (newMax === this.maxPoints) return;
    const keep = Math.min(this.count, newMax);
    const newPos = new Float32Array(newMax * 3);
    // Copiar los `keep` puntos más recientes al final del nuevo buffer.
    newPos.set(this.positions.subarray(3 * (this.maxPoints - keep), 3 * this.maxPoints), 3 * (newMax - keep));
    this.geometry.dispose();
    this.maxPoints = newMax;
    this.positions = newPos;
    this.colors = new Float32Array(newMax * 3);
    this.count = keep;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geometry.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    this.line.geometry = this.geometry;
    this._paintGradient();
    this._applyRange();
  }

  setColor(color) {
    this.base.set(color);
    this._paintGradient();
  }

  dispose() {
    this.scene.remove(this.line);
    this.geometry.dispose();
    this.material.dispose();
  }
}
