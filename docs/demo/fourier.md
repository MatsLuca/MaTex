# Fourier series

Every square-integrable, $2\pi$-periodic function can be written as a sum of sines and cosines:

$$
f(x) = \frac{a_0}{2} + \sum_{n=1}^{\infty} \bigl( a_n \cos nx + b_n \sin nx \bigr)
$$

The coefficients are projections onto the basis functions:

$$
a_n = \frac{1}{\pi} \int_{-\pi}^{\pi} f(x) \cos(nx)\,dx, \qquad b_n = \frac{1}{\pi} \int_{-\pi}^{\pi} f(x) \sin(nx)\,dx
$$

Parseval's identity links the coefficients to the energy of the signal: $\frac{1}{\pi}\int_{-\pi}^{\pi} |f|^2\,dx = \frac{a_0^2}{2} + \sum_n \left(a_n^2 + b_n^2\right)$.

## Square wave

Only odd harmonics remain, and their amplitude falls off like $1/n$:

$$
\operatorname{sq}(x) = \frac{4}{\pi} \sum_{k=0}^{\infty} \frac{\sin\bigl((2k+1)\,x\bigr)}{2k+1}
$$
