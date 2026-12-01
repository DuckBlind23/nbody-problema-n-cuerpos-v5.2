"""
verify_conservation.py — Verificación científica del motor numérico.

Comprueba, con criterios de aceptación explícitos, que:
  1. (1 cuerpo)  E, L y P se conservan al nivel del error de redondeo.
  2. (2 cuerpos) E y L se conservan; el periodo numérico coincide con la 3ª ley de
                 Kepler T = 2π sqrt(a³/GM) y la órbita se cierra.
  3. (orden)     Los integradores convergen con el orden teórico (pendiente 2 / 4 / 4
                 en el gráfico log-log error vs dt).
  4. (símplectico vs RK4) La energía de leapfrog/Yoshida oscila acotada, mientras que
                 la de RK4 deriva secularmente.
  5. (ocho)      La solución de Chenciner–Montgomery vuelve a su estado inicial tras un periodo.

Uso:  python verify_conservation.py          (guarda figuras en ../results/)
"""
from pathlib import Path
import sys
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

import nbody_core as nb
import scenarios as sc

OUT = Path(__file__).resolve().parent.parent / "results"
OUT.mkdir(exist_ok=True)

results = []   # (nombre, valor, umbral, ok)


def check(name, value, threshold):
    ok = bool(value <= threshold)
    results.append((name, value, threshold, ok))
    print(f"  [{'OK ' if ok else 'FALLA'}] {name}: {value:.3e}  (umbral {threshold:.1e})")


def rel_err(x, x0):
    return np.abs((x - x0) / x0)


# ------------------------------------------------------------------ 1 cuerpo
def test_one_body():
    print("\n[1] Un cuerpo (movimiento libre)")
    s0 = sc.one_body()
    _, tr = nb.integrate(s0, t_end=100.0, dt=0.01, method="leapfrog", record_every=100)
    t, pos, E, L, P = tr.arrays()
    check("deriva relativa de E", np.max(rel_err(E, E[0])), 1e-13)
    check("deriva de |L|", np.max(np.linalg.norm(L - L[0], axis=1)), 1e-13)
    check("deriva de |P|", np.max(np.linalg.norm(P - P[0], axis=1)), 1e-13)
    # posición analítica r = r0 + v t
    exact = s0.pos[0] + s0.vel[0] * t[-1]
    check("error de posición vs solución exacta", np.linalg.norm(pos[-1, 0] - exact), 1e-11)


# ----------------------------------------------------------------- 2 cuerpos
def test_two_body():
    print("\n[2] Dos cuerpos (Kepler, e = 0.6)")
    s0 = sc.kepler_two_body(e=0.6, m1=1.0, m2=0.3)
    a, M = 1.0, 1.3
    T = sc.kepler_period(a, M)
    n_per = 50
    runs = {
        "leapfrog (dt=T/500)": ("leapfrog", T / 500),
        "yoshida4 (dt=T/100)": ("yoshida4", T / 100),
        "rk4 (dt=T/500)": ("rk4", T / 500),
        "rk4 adaptativo": ("rk4_adapt", T / 500),
    }
    fig, ax = plt.subplots(1, 2, figsize=(12, 4.2))
    # Umbrales de |ΔE/E| elegidos con ~2x de margen sobre lo medido. Con paso fijo y e=0.6 el
    # error se concentra en el periapsis (la órbita se recorre ~6x más rápido que en el apoapsis),
    # por eso leapfrog con T/500 llega a ~1e-3 aunque sea perfectamente estable (ver prueba 4).
    thr_E = {"leapfrog": 2.5e-3, "yoshida4": 1.2e-3, "rk4": 1e-5, "rk4_adapt": 1e-8}
    for label, (method, dt) in runs.items():
        # Muestreo denso (~100 muestras/periodo): un muestreo grueso puede no ver el pico del periapsis.
        sf, tr = nb.integrate(s0, n_per * T, dt, method, record_every=max(1, int(T / dt) // 100), tol=1e-11)
        t, pos, E, L, P = tr.arrays()
        dE = rel_err(E, E[0])
        dL = np.linalg.norm(L - L[0], axis=1) / np.linalg.norm(L[0])
        ax[0].semilogy(t / T, dE + 1e-17, label=label)
        ax[1].semilogy(t / T, dL + 1e-17, label=label)
        print(f"  -- {label}")
        check("   max |ΔE/E|", dE.max(), thr_E[method])
        check("   max |ΔL|/|L|", dL.max(), 1e-9 if method in ("leapfrog", "yoshida4") else 1e-4)
    ax[0].set(xlabel="tiempo [periodos]", ylabel="|ΔE/E₀|", title="Conservación de la energía (2 cuerpos)")
    ax[1].set(xlabel="tiempo [periodos]", ylabel="|ΔL|/|L₀|", title="Conservación del momento angular")
    for a_ in ax:
        a_.grid(alpha=.3, which="both"); a_.legend(fontsize=8)
    fig.tight_layout(); fig.savefig(OUT / "conservacion_2_cuerpos.png", dpi=140); plt.close(fig)

    # Periodo y cierre de la órbita (leapfrog)
    sf, _ = nb.integrate(s0, T, T / 2000, "yoshida4")
    check("cierre de órbita tras 1 periodo (Kepler III)", np.linalg.norm(sf.pos - s0.pos), 1e-5)


# ------------------------------------------------------------ orden de convergencia
def test_convergence():
    print("\n[3] Orden de convergencia (error de posición tras 1 periodo)")
    s0 = sc.kepler_two_body(e=0.5)
    T = sc.kepler_period(1.0, 1.3)
    ref, _ = nb.integrate(s0, T, T / 20000, "yoshida4")      # solución de referencia muy fina
    fig, ax = plt.subplots(figsize=(6.2, 4.4))
    expected = {"leapfrog": 2, "yoshida4": 4, "rk4": 4}
    ns = {"leapfrog": [100, 200, 400, 800, 1600],
          "yoshida4": [50, 100, 200, 400],
          "rk4": [100, 200, 400, 800]}
    for method, order in expected.items():
        dts, errs = [], []
        for n in ns[method]:
            sf, _ = nb.integrate(s0, T, T / n, method)
            dts.append(T / n); errs.append(np.linalg.norm(sf.pos - ref.pos))
        slope = np.polyfit(np.log(dts), np.log(errs), 1)[0]
        ax.loglog(dts, errs, "o-", label=f"{method}  (pendiente {slope:.2f})")
        print(f"  {method}: pendiente medida {slope:.2f} (teórica {order})")
        results.append((f"orden {method}", abs(slope - order), 0.4, abs(slope - order) <= 0.4))
    ax.set(xlabel="dt", ylabel="error de posición", title="Convergencia (log-log)")
    ax.grid(alpha=.3, which="both"); ax.legend()
    fig.tight_layout(); fig.savefig(OUT / "convergencia.png", dpi=140); plt.close(fig)


# ------------------------------------- simpléctico vs no simpléctico, largo plazo
def test_long_term_drift():
    print("\n[4] Deriva a largo plazo: leapfrog vs RK4 (e = 0.6, 200 periodos, dt = T/200)")
    s0 = sc.kepler_two_body(e=0.6)
    T = sc.kepler_period(1.0, 1.3)
    n = 200
    fig, ax = plt.subplots(figsize=(6.6, 4.4))
    env = {}
    for method in ("leapfrog", "rk4"):
        # IMPORTANTE: se registra CADA paso. Con muestreo de ~1 punto por periodo el punto
        # muestreado se desliza por la órbita (el periodo numérico != T) y barre el periapsis,
        # lo que parece una deriva aunque el integrador sea perfectamente acotado.
        _, tr = nb.integrate(s0, 200 * T, T / n, method, record_every=1)
        t, _, E, _, _ = tr.arrays()
        dE = (E - E[0]) / abs(E[0])
        ax.plot(t / T, dE, lw=0.6, label=method)
        q = len(dE) // 4
        env[method] = [np.abs(dE[i * q:(i + 1) * q]).max() for i in range(4)]
        print(f"  {method}: envolvente |ΔE/E| por cuartos de tiempo = "
              + ", ".join(f"{x:.2e}" for x in env[method]))
    ax.set(xlabel="tiempo [periodos]", ylabel="ΔE/|E₀|", title="Leapfrog (acotada) vs RK4 (deriva secular)")
    ax.grid(alpha=.3); ax.legend()
    fig.tight_layout(); fig.savefig(OUT / "deriva_largo_plazo.png", dpi=140); plt.close(fig)
    growth_lf = max(env["leapfrog"][2:]) / max(env["leapfrog"][:2])
    growth_rk = max(env["rk4"][2:]) / max(env["rk4"][:2])
    check("leapfrog: envolvente estacionaria, |ratio(2ª/1ª mitad) - 1|", abs(growth_lf - 1.0), 0.1)
    # RK4 debe crecer claramente (≈2x si la deriva es lineal): exigimos ratio >= 1.5
    check("RK4: deriva secular, 1.5 / ratio(2ª/1ª mitad)  (<=1 si ratio>=1.5)", 1.5 / growth_rk, 1.0)


# ---------------------------------------------------------------- figura en ocho
def test_figure_eight():
    print("\n[5] Órbita en ocho (Chenciner–Montgomery)")
    s0 = sc.figure_eight()
    T = sc.FIGURE_EIGHT_PERIOD
    sf, tr = nb.integrate(s0, 10 * T, T / 4000, "yoshida4", record_every=40)
    t, pos, E, L, P = tr.arrays()
    check("max |ΔE/E| en 10 periodos", np.max(rel_err(E, E[0])), 1e-8)
    check("|L| (debe ser 0 por simetría)", np.max(np.linalg.norm(L, axis=1)), 1e-9)
    s1, _ = nb.integrate(s0, T, T / 8000, "yoshida4")
    check("retorno al estado inicial tras 1 periodo", np.linalg.norm(s1.pos - s0.pos), 1e-6)
    fig, ax = plt.subplots(figsize=(5.2, 3.8))
    for i in range(3):
        ax.plot(pos[:, i, 0], pos[:, i, 1], lw=1)
    ax.set_aspect("equal"); ax.set_title("Solución en «ocho»"); ax.grid(alpha=.3)
    fig.tight_layout(); fig.savefig(OUT / "figura_ocho.png", dpi=140); plt.close(fig)


if __name__ == "__main__":
    test_one_body()
    test_two_body()
    test_convergence()
    test_long_term_drift()
    test_figure_eight()
    n_ok = sum(r[3] for r in results)
    print(f"\n==== {n_ok}/{len(results)} verificaciones superadas ====")
    sys.exit(0 if n_ok == len(results) else 1)
