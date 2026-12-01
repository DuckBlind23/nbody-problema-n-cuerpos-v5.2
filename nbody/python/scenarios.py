"""
scenarios.py — Condiciones iniciales preconfiguradas (G = 1).

Las mismas configuraciones están replicadas en web/js/scenarios.js para que la
validación en Python y la simulación visual describan exactamente los mismos sistemas.
"""
from __future__ import annotations
import numpy as np
from nbody_core import State, to_com_frame


def one_body(v=(0.4, 0.2, 0.1), m=1.0) -> State:
    """Un cuerpo aislado: movimiento rectilíneo uniforme (1ª ley de Newton)."""
    return State(m=np.array([m]), pos=np.zeros((1, 3)), vel=np.array([v], float))


def kepler_two_body(e=0.6, m1=1.0, m2=0.3, a=1.0, G=1.0, incl_deg=0.0) -> State:
    """
    Órbita kepleriana de 2 cuerpos con excentricidad `e` y semieje mayor `a`
    (de la órbita relativa), empezando en el apoastro, en el marco del CM.
    """
    M = m1 + m2
    r_apo = a * (1 + e)
    v_apo = np.sqrt(G * M / a * (1 - e) / (1 + e))
    r_rel = np.array([r_apo, 0.0, 0.0])
    v_rel = np.array([0.0, v_apo, 0.0])
    if incl_deg:
        c, s = np.cos(np.radians(incl_deg)), np.sin(np.radians(incl_deg))
        R = np.array([[1, 0, 0], [0, c, -s], [0, s, c]])
        v_rel = R @ v_rel
    pos = np.array([-m2 / M * r_rel, m1 / M * r_rel])
    vel = np.array([-m2 / M * v_rel, m1 / M * v_rel])
    return to_com_frame(State(np.array([m1, m2]), pos, vel, G=G))


def kepler_period(a=1.0, M=1.3, G=1.0) -> float:
    return 2 * np.pi * np.sqrt(a ** 3 / (G * M))


def figure_eight() -> State:
    """Órbita en «ocho» de Chenciner–Montgomery (2000), con condiciones de Moore/Simó. T ≈ 6.32591398."""
    x1 = np.array([-0.97000436, 0.24308753, 0.0])
    v3 = np.array([-0.93240737, -0.86473146, 0.0])
    pos = np.array([x1, -x1, np.zeros(3)])
    vel = np.array([-v3 / 2, -v3 / 2, v3])
    return State(np.ones(3), pos, vel)


FIGURE_EIGHT_PERIOD = 6.32591398


def lagrange_equilateral(L=1.0) -> State:
    """Solución de Lagrange: triángulo equilátero rotante (masas iguales; inestable)."""
    m = np.ones(3)
    R = L / np.sqrt(3)
    omega = np.sqrt(np.sum(m) / L ** 3)
    ang = np.array([90, 210, 330]) * np.pi / 180
    pos = np.stack([R * np.cos(ang), R * np.sin(ang), np.zeros(3)], axis=1)
    vel = omega * np.stack([-R * np.sin(ang), R * np.cos(ang), np.zeros(3)], axis=1)
    return State(m, pos, vel)


def chaotic_general() -> State:
    """
    Configuración 3D genérica, ligada y caótica (masas iguales, softening eps = 0.02).

    Condiciones iniciales encontradas por barrido sistemático de configuraciones aleatorias
    (semilla 12, posiciones ~N(0, 0.8²), velocidades ~N(0, 0.35²), redondeadas a 4 decimales)
    y seleccionadas por: E < 0 (ligada), sin escape en t = 40 y exponente de Lyapunov
    claramente > 0 (λ ≈ 0.2–0.3, frente a ≈ 0.03 de residuo en sistemas regulares).
    """
    m = np.ones(3)
    pos = np.array([[-0.0295, 0.4784, 0.7457], [0.5551, 0.9366, -0.8120], [-0.5256, -1.4150, 0.0663]])
    vel = np.array([[0.2488, -0.1257, 0.1108], [-0.7695, -0.0666, -0.3802], [0.5207, 0.1923, 0.2695]])
    return to_com_frame(State(m, pos, vel, eps=0.02))


def pythagorean() -> State:
    """Problema pitagórico de Burrau (masas 3,4,5 en un triángulo 3-4-5, en reposo)."""
    m = np.array([3.0, 4.0, 5.0])
    pos = np.array([[1.0, 3.0, 0.0], [-2.0, -1.0, 0.0], [1.0, -1.0, 0.0]])
    return to_com_frame(State(m, pos, np.zeros((3, 3))))


SCENARIOS = {
    "one_body": one_body,
    "kepler": kepler_two_body,
    "figure8": figure_eight,
    "lagrange": lagrange_equilateral,
    "chaotic": chaotic_general,
    "pythagorean": pythagorean,
}
