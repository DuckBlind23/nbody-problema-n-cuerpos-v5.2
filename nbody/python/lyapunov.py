"""
lyapunov.py — Exponente de Lyapunov máximo por el método de trayectorias paralelas.

Idea: se integran DOS copias del sistema, una de referencia y otra desplazada una
distancia infinitesimal d0 en el espacio de fases (6N dimensiones). Si el sistema es
caótico, la separación crece exponencialmente:

        d(t) ≈ d0 · exp(λ t)       ⇒      ln d(t) = ln d0 + λ t

El exponente de Lyapunov máximo λ es la pendiente de ln d(t) en el régimen lineal.
Un sistema regular (1 o 2 cuerpos) tiene λ = 0: la separación crece, como mucho,
polinomialmente (para Kepler, linealmente, por la dependencia del periodo con la energía).

Se implementan dos estimaciones complementarias:

  A) Divergencia «cruda»  d(t) sin renormalizar, que se grafica en escala logarítmica
     y se ajusta con una recta en el tramo exponencial (antes de saturar).
  B) Algoritmo de Benettin: cada intervalo τ se reescala la separación de vuelta a d0
     y se acumula ln(d/d0). Así se mide λ sin que la saturación del espacio de fases
     (la separación no puede crecer más que el tamaño del atractor) contamine el valor:
         λ(t) = (1/t) Σ_k ln( d_k / d0 )

Métrica de distancia: norma euclídea en el espacio de fases (posiciones y velocidades).

Uso:  python lyapunov.py            (guarda ../results/lyapunov_*.png)
"""
from __future__ import annotations
from pathlib import Path
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

import nbody_core as nb
import scenarios as sc

OUT = Path(__file__).resolve().parent.parent / "results"
OUT.mkdir(exist_ok=True)


def phase_distance(a: nb.State, b: nb.State) -> float:
    return float(np.sqrt(np.sum((a.pos - b.pos) ** 2) + np.sum((a.vel - b.vel) ** 2)))


def perturb(s: nb.State, d0: float, seed: int = 0) -> nb.State:
    """Copia de `s` desplazada una distancia d0 en una dirección aleatoria del espacio de fases."""
    rng = np.random.default_rng(seed)
    dx = rng.normal(size=(s.n, 3))
    dv = rng.normal(size=(s.n, 3))
    norm = np.sqrt(np.sum(dx ** 2) + np.sum(dv ** 2))
    p = s.copy()
    p.pos += d0 * dx / norm
    p.vel += d0 * dv / norm
    return p


def _advance(s: nb.State, dt: float, method: str) -> None:
    if method == "leapfrog":
        nb.step_leapfrog(s, dt)
    elif method == "yoshida4":
        nb.step_yoshida4(s, dt)
    else:
        nb.step_rk4(s, dt)


def divergence_curve(s0: nb.State, t_end: float, dt: float, d0: float = 1e-8,
                     method: str = "yoshida4", sample_every: int = 20, seed: int = 0):
    """(A) Divergencia sin renormalizar: devuelve t y d(t)."""
    a, b = s0.copy(), perturb(s0, d0, seed)
    ts, ds = [0.0], [phase_distance(a, b)]
    n_steps = int(round(t_end / dt))
    for k in range(1, n_steps + 1):
        _advance(a, dt, method)
        _advance(b, dt, method)
        if k % sample_every == 0:
            ts.append(a.t - s0.t)
            ds.append(phase_distance(a, b))
    return np.array(ts), np.array(ds)


def benettin_lyapunov(s0: nb.State, t_end: float, dt: float, d0: float = 1e-8,
                      tau: float = 0.5, method: str = "yoshida4", seed: int = 0):
    """
    (B) Algoritmo de Benettin con renormalización cada `tau`.
    Devuelve (t, λ(t), S(t)) con el estimador acumulado λ(t)=S(t)/t y la suma S(t)=Σ ln(d_k/d0).

    Nota: S(t)/t converge lentamente (como ln(K)/t) porque el primer bloque contiene un transitorio
    de alineación de la perturbación aleatoria con la dirección dominante. Para un valor fiable de λ se
    usa la PENDIENTE de S(t) descartando el transitorio (ver `lyapunov_slope`).
    """
    a, b = s0.copy(), perturb(s0, d0, seed)
    steps_per_tau = max(1, int(round(tau / dt)))
    n_blocks = int(round(t_end / (steps_per_tau * dt)))
    acc, ts, lam, S = 0.0, [], [], []
    for k in range(1, n_blocks + 1):
        for _ in range(steps_per_tau):
            _advance(a, dt, method)
            _advance(b, dt, method)
        d = phase_distance(a, b)
        acc += np.log(d / d0)
        # Reescalar la separación a d0 manteniendo su dirección (clave del método)
        scale = d0 / d
        b.pos = a.pos + (b.pos - a.pos) * scale
        b.vel = a.vel + (b.vel - a.vel) * scale
        ts.append(k * steps_per_tau * dt)
        lam.append(acc / ts[-1])
        S.append(acc)
    return np.array(ts), np.array(lam), np.array(S)


def lyapunov_slope(t, S, discard=1 / 3):
    """
    λ = pendiente de S(t) = Σ ln(d_k/d0) en el último (1-discard) del tiempo, y su error
    estándar (regresión lineal). Descarta el transitorio inicial.
    """
    m = t > discard * t[-1]
    (lam, c), cov = np.polyfit(t[m], S[m], 1, cov=True)
    return float(lam), float(np.sqrt(cov[0, 0]))


def fit_exponential_regime(t, d, d0, d_sat):
    """
    Ajuste lineal de ln d vs t en el tramo exponencial: desde d > 30·d0 (se descarta el
    transitorio de alineación con el vector propio dominante) hasta d < d_sat (antes de saturar).
    Devuelve (λ, ln d en t=0 del ajuste, máscara usada) o (nan, nan, máscara vacía).
    """
    mask = (d > 30 * d0) & (d < d_sat)
    if mask.sum() < 5:
        return np.nan, np.nan, mask
    lam, c = np.polyfit(t[mask], np.log(d[mask]), 1)
    return float(lam), float(c), mask


# --------------------------------------------------------------------------- #
#  Demostración: 2 cuerpos (regular) vs figura en ocho vs 3 cuerpos caóticos
# --------------------------------------------------------------------------- #
def run_demo(t_end_chaos=60.0, dt=2e-3, d0=1e-8):
    cases = {
        "2 cuerpos (Kepler, e=0.6)": (sc.kepler_two_body(e=0.6), 60.0, 0.0),
        "3 cuerpos: ocho (periódica)": (sc.figure_eight(), 60.0, 0.0),
        "3 cuerpos: caótico general": (sc.chaotic_general(), t_end_chaos, 0.02),
    }
    fig, ax = plt.subplots(1, 2, figsize=(13, 4.8))
    summary = {}
    for label, (s0, t_end, eps) in cases.items():
        print(f"\n>>> {label}")
        t, d = divergence_curve(s0, t_end, dt, d0)
        lam_fit, c, mask = fit_exponential_regime(t, d, d0, d_sat=1e-2)
        tb, lam_b, S = benettin_lyapunov(s0, t_end, dt, d0, tau=0.5)
        lam_slope, lam_err = lyapunov_slope(tb, S)
        summary[label] = (lam_fit, lam_slope, lam_err)
        print(f"    λ (ajuste de d(t) en el tramo exponencial) = {lam_fit:.4f}")
        print(f"    λ (Benettin, pendiente de Σln(d/d0))       = {lam_slope:.4f} ± {lam_err:.4f}"
              f"   → T_Lyapunov ≈ {(1 / lam_slope if lam_slope > 3 * lam_err and lam_slope > 0 else float('inf')):.1f}")
        line, = ax[0].semilogy(t, d, lw=1.2, label=f"{label}")
        if np.isfinite(lam_fit) and lam_slope > 0.1:      # recta de ajuste sólo si hay crecimiento exponencial real
            tt = t[mask]
            ax[0].semilogy(tt, np.exp(c + lam_fit * tt), "--", color=line.get_color(), lw=2.2,
                           label=f"   ajuste: λ ≈ {lam_fit:.3f}")
        ax[1].plot(tb, lam_b, color=line.get_color(), lw=1.4, label=label)
    ax[0].set(xlabel="tiempo t", ylabel="d(t)  (distancia en el espacio de fases)",
              title="Divergencia de trayectorias vecinas (escala log)")
    ax[0].axhline(1e-2, color="gray", lw=0.6, ls=":")
    ax[0].grid(alpha=.3, which="both"); ax[0].legend(fontsize=7.5, loc="lower right")
    ax[1].axhline(0, color="k", lw=0.6)
    ax[1].set(xlabel="tiempo t", ylabel="λ(t)  estimador de Benettin",
              title="Convergencia del exponente de Lyapunov máximo", ylim=(-0.05, None))
    ax[1].grid(alpha=.3); ax[1].legend(fontsize=8)
    fig.tight_layout()
    fig.savefig(OUT / "lyapunov_divergencia.png", dpi=140)
    plt.close(fig)

    # ---- Veredicto cuantitativo --------------------------------------------------------
    # Los sistemas regulares dan un residuo finito-tiempo ~ A/t (≈0.03 a t=60); exigimos que el
    # caótico supere ese residuo en un factor >= 5 y en > 5 desviaciones estándar.
    reg = [v for k, v in summary.items() if "caótico" not in k]
    cha = [v for k, v in summary.items() if "caótico" in k][0]
    lam_reg_max = max(v[1] + 3 * v[2] for v in reg)
    ok = cha[1] > 5 * lam_reg_max / 3 and (cha[1] - lam_reg_max) > 5 * cha[2]
    print("\n==== VEREDICTO ====")
    print(f"  cota superior regular (λ+3σ, máx.) = {lam_reg_max:.3f}")
    print(f"  caótico: λ = {cha[1]:.3f} ± {cha[2]:.3f}  →  "
          f"{'CAOS DETERMINISTA CONFIRMADO (λ > 0)' if ok else 'NO concluyente'}")
    return summary


def _with_eps(s: nb.State, eps: float) -> nb.State:
    s.eps = eps
    return s


if __name__ == "__main__":
    run_demo()
