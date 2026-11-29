# Damped harmonic oscillator

A mass $m$ on a spring of stiffness $k$, slowed down by viscous damping $c$. Newton's second law gives the equation of motion

$$
m\ddot{x} + c\dot{x} + kx = 0
$$

Dividing by $m$ and writing $\omega_0 = \sqrt{k/m}$ for the natural frequency and $\zeta = c / (2\sqrt{mk})$ for the damping ratio:

\begin{align}
\ddot{x} + 2\zeta\omega_0\,\dot{x} + \omega_0^2\,x &= 0 \\
x(t) &= A\,e^{-\zeta\omega_0 t}\cos\left(\omega_d t - \varphi\right)
\end{align}

with the damped frequency $\omega_d = \omega_0\sqrt{1-\zeta^2}$.

## Regimes

| Damping ratio | Regime | Behavior |
|:--|:--|:--|
| $\zeta < 1$ | underdamped | decaying oscillation |
| $\zeta = 1$ | critically damped | fastest return, no overshoot |
| $\zeta > 1$ | overdamped | slow return, no oscillation |

## Energy

The total energy $E = \tfrac{1}{2} m\dot{x}^2 + \tfrac{1}{2} k x^2$ can only decrease:

$$
\frac{dE}{dt} = -c\,\dot{x}^2 \le 0
$$
