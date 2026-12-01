"""
nbody_core.py — Motor físico del problema de los N cuerpos (referencia en Python).

Unidades adimensionales con G = 1 (las unidades de longitud, masa y tiempo
son arbitrarias pero consistentes). Todo el estado vive en arreglos NumPy:

    pos : (N, 3)   posiciones
    vel : (N, 3)   velocidades
    m   : (N,)     masas

Ecuación de movimiento (gravitación de Newton con suavizado de Plummer):

    r_i'' = G * sum_{j != i} m_j (r_j - r_i) / ( |r_j - r_i|^2 + eps^2 )^(3/2)

El suavizado `eps` elimina la singularidad 1/r^2 en colisiones directas. La
energía potencial consistente con esa fuerza es

    U = - G * sum_{i<j} m_i m_j / sqrt( |r_ij|^2 + eps^2 )

por lo que con eps > 0 la energía total sigue siendo exactamente conservada
por la dinámica continua (el sistema suavizado es hamiltoniano).

Integradores disponibles:
    * leapfrog   — Kick-Drift-Kick (Störmer-Verlet), simpléctico, orden 2.
    * yoshida4   — composición simpléctica de orden 4 (Yoshida 1990).
    * rk4        — Runge-Kutta clásico de paso fijo, orden 4 (NO simpléctico).
    * rk4_adapt  — RK4 con paso adaptativo por doble paso (extrapolación de Richardson).
"""
from __future__ import annotations

from dataclasses import dataclass, field
import numpy as np

G_DEFAULT = 1.0


# --------------------------------------------------------------------------- #
#  Estado del sistema
# --------------------------------------------------------------------------- #
@dataclass
class State:
    """Estado completo de un sistema de N cuerpos."""
    m: np.ndarray      # (N,)
    pos: np.ndarray    # (N, 3)
    vel: np.ndarray    # (N, 3)
    t: float = 0.0
    G: float = G_DEFAULT
    eps: float = 0.0   # suavizado (softening)

    def copy(self) -> "State":
        return State(self.m.copy(), self.pos.copy(), self.vel.copy(), self.t, self.G, self.eps)

    @property
    def n(self) -> int:
        return len(self.m)


# --------------------------------------------------------------------------- #
#  Fuerzas, energía y cantidades conservadas
# --------------------------------------------------------------------------- #
def accelerations(pos: np.ndarray, m: np.ndarray, G: float = G_DEFAULT, eps: float = 0.0) -> np.ndarray:
    """Aceleración gravitatoria de cada cuerpo (suma directa O(N^2), vectorizada)."""
    # d[i, j] = r_j - r_i
    d = pos[None, :, :] - pos[:, None, :]
    r2 = np.einsum("ijk,ijk->ij", d, d) + eps * eps
    np.fill_diagonal(r2, 1.0)            # evita 0**-1.5; la diagonal se anula después
    inv_r3 = r2 ** -1.5
    np.fill_diagonal(inv_r3, 0.0)        # un cuerpo no se atrae a sí mismo
    return G * np.einsum("ij,j,ijk->ik", inv_r3, m, d)


def kinetic_energy(s: State) -> float:
    return 0.5 * float(np.sum(s.m * np.einsum("ij,ij->i", s.vel, s.vel)))


def potential_energy(s: State) -> float:
    n = s.n
    if n < 2:
        return 0.0
    d = s.pos[None, :, :] - s.pos[:, None, :]
    r = np.sqrt(np.einsum("ijk,ijk->ij", d, d) + s.eps ** 2)
    iu = np.triu_indices(n, 1)
    return float(-s.G * np.sum(s.m[iu[0]] * s.m[iu[1]] / r[iu]))


def total_energy(s: State) -> float:
    return kinetic_energy(s) + potential_energy(s)


def angular_momentum(s: State) -> np.ndarray:
    """L = sum_i m_i (r_i x v_i)  (vector, respecto al origen)."""
    return np.sum(s.m[:, None] * np.cross(s.pos, s.vel), axis=0)


def linear_momentum(s: State) -> np.ndarray:
    return np.sum(s.m[:, None] * s.vel, axis=0)


def center_of_mass(s: State) -> np.ndarray:
    return np.sum(s.m[:, None] * s.pos, axis=0) / np.sum(s.m)


def to_com_frame(s: State) -> State:
    """Traslada y boostea el sistema al marco del centro de masas."""
    M = np.sum(s.m)
    s.pos = s.pos - center_of_mass(s)
    s.vel = s.vel - linear_momentum(s) / M
    return s


# --------------------------------------------------------------------------- #
#  Integradores
# --------------------------------------------------------------------------- #
def step_leapfrog(s: State, dt: float, acc: np.ndarray | None = None) -> np.ndarray:
    """
    Leapfrog KDK (velocity-Verlet). Orden 2, simpléctico y reversible en el tiempo.
    Recibe/devuelve la aceleración para reutilizarla entre pasos (1 evaluación de
    fuerza por paso).
    """
    if acc is None:
        acc = accelerations(s.pos, s.m, s.G, s.eps)
    s.vel += 0.5 * dt * acc            # kick  (medio paso)
    s.pos += dt * s.vel                # drift (paso completo)
    acc = accelerations(s.pos, s.m, s.G, s.eps)
    s.vel += 0.5 * dt * acc            # kick  (medio paso)
    s.t += dt
    return acc


# Coeficientes de Yoshida (orden 4): composición de tres pasos leapfrog.
_W1 = 1.0 / (2.0 - 2.0 ** (1.0 / 3.0))
_W0 = -(2.0 ** (1.0 / 3.0)) * _W1
_YC = np.array([_W1 / 2, (_W0 + _W1) / 2, (_W0 + _W1) / 2, _W1 / 2])  # drifts
_YD = np.array([_W1, _W0, _W1])                                        # kicks


def step_yoshida4(s: State, dt: float) -> None:
    """Integrador simpléctico de 4º orden (Yoshida). 3 evaluaciones de fuerza por paso."""
    for i in range(3):
        s.pos += _YC[i] * dt * s.vel
        a = accelerations(s.pos, s.m, s.G, s.eps)
        s.vel += _YD[i] * dt * a
    s.pos += _YC[3] * dt * s.vel
    s.t += dt


def _deriv(y: np.ndarray, m: np.ndarray, G: float, eps: float) -> np.ndarray:
    n = len(m)
    pos, vel = y[: 3 * n].reshape(n, 3), y[3 * n:].reshape(n, 3)
    return np.concatenate([vel.ravel(), accelerations(pos, m, G, eps).ravel()])


def step_rk4(s: State, dt: float) -> None:
    """Runge-Kutta clásico de 4º orden (no simpléctico: la energía deriva secularmente)."""
    n = s.n
    y = np.concatenate([s.pos.ravel(), s.vel.ravel()])
    f = lambda yy: _deriv(yy, s.m, s.G, s.eps)
    k1 = f(y)
    k2 = f(y + 0.5 * dt * k1)
    k3 = f(y + 0.5 * dt * k2)
    k4 = f(y + dt * k3)
    y = y + dt / 6.0 * (k1 + 2 * k2 + 2 * k3 + k4)
    s.pos = y[: 3 * n].reshape(n, 3)
    s.vel = y[3 * n:].reshape(n, 3)
    s.t += dt


def step_rk4_adaptive(s: State, dt: float, tol: float = 1e-10,
                      dt_min: float = 1e-8, dt_max: float = 1.0) -> float:
    """
    Un paso RK4 adaptativo por doble paso: compara un paso de tamaño h contra dos
    de tamaño h/2. El error local estimado es |y2 - y1| / 15. Devuelve el `dt`
    sugerido para el siguiente paso. Avanza `s` con la solución extrapolada.
    """
    n = s.n
    while True:
        a, b = s.copy(), s.copy()
        step_rk4(a, dt)
        step_rk4(b, dt / 2)
        step_rk4(b, dt / 2)
        ya = np.concatenate([a.pos.ravel(), a.vel.ravel()])
        yb = np.concatenate([b.pos.ravel(), b.vel.ravel()])
        err = np.max(np.abs(yb - ya)) / 15.0
        if err <= tol or dt <= dt_min:
            y = yb + (yb - ya) / 15.0          # extrapolación de Richardson
            s.pos = y[: 3 * n].reshape(n, 3)
            s.vel = y[3 * n:].reshape(n, 3)
            s.t += dt
            fac = 0.9 * (tol / max(err, 1e-300)) ** 0.2
            return float(np.clip(dt * np.clip(fac, 0.2, 5.0), dt_min, dt_max))
        dt = max(dt * max(0.9 * (tol / err) ** 0.2, 0.2), dt_min)


# --------------------------------------------------------------------------- #
#  Bucle de integración con registro de diagnósticos
# --------------------------------------------------------------------------- #
@dataclass
class Trajectory:
    t: list = field(default_factory=list)
    pos: list = field(default_factory=list)
    E: list = field(default_factory=list)
    L: list = field(default_factory=list)
    P: list = field(default_factory=list)

    def arrays(self):
        return (np.array(self.t), np.array(self.pos), np.array(self.E),
                np.array(self.L), np.array(self.P))


def _record(tr: Trajectory, s: State) -> None:
    tr.t.append(s.t)
    tr.pos.append(s.pos.copy())
    tr.E.append(total_energy(s))
    tr.L.append(angular_momentum(s))
    tr.P.append(linear_momentum(s))


def integrate(s0: State, t_end: float, dt: float, method: str = "leapfrog",
              record_every: int = 1, tol: float = 1e-10) -> tuple[State, Trajectory]:
    """Integra hasta `t_end` y devuelve (estado_final, trayectoria con diagnósticos)."""
    s = s0.copy()
    tr = Trajectory()
    _record(tr, s)
    acc = None
    k = 0
    h = dt
    t_target = s.t + t_end
    while s.t < t_target - 1e-12:
        if method == "rk4_adapt":
            h = step_rk4_adaptive(s, min(h, t_target - s.t), tol=tol)
        else:
            step = min(dt, t_target - s.t)
            if method == "leapfrog":
                acc = step_leapfrog(s, step, acc if step == dt else None)
            elif method == "yoshida4":
                step_yoshida4(s, step)
            elif method == "rk4":
                step_rk4(s, step)
            else:
                raise ValueError(f"método desconocido: {method}")
        k += 1
        if k % record_every == 0:
            _record(tr, s)
    return s, tr
