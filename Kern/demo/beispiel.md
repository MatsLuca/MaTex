---
titel: Beispiel für MaTexKern
datum: 2026-11-28
---

# Beispiel für MaTexKern

Ein kurzer Rundgang durch alles, was der Kern darstellt. Inline-Mathe wie $e^{i\pi}+1=0$ oder \(a^2+b^2=c^2\) fließt im Text; Währung wie $5 und $10 bleibt Text.

## Formeln

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

\[
\sum_{k=1}^{n} k = \frac{n(n+1)}{2}
\]

\begin{align}
f(x) &= (x+1)^2 \\
     &= x^2 + 2x + 1
\end{align}

Mathe in Code bleibt Code: `$x^2$` und im Block:

```python
preis = "$5"   # kein $-Mathe hier
def f(x):
    return x**2
```

## Tabelle

| Größe  | Symbol | Wert        |
|--------|:------:|------------:|
| Masse  | $m$    | 1,5 kg      |
| Kraft  | $F$    | 12 N        |
| Energie| $E$    | 3,4 kJ      |

## Aufgaben

- [x] Renderer als Kern ausgelagert
- [ ] Matex auf den Kern umstellen
  - [ ] Vorschau-Kachel danach
- [ ] Demo ansehen

## Zitat und Text

> Gutes Layout fällt nicht auf. Es lässt den Text atmen.

Fett, *kursiv*, ~~durchgestrichen~~, <kbd>⌘</kbd> + <kbd>K</kbd>, ein [Link zur Überschrift](#diagramm) und H<sub>2</sub>O.

## Diagramm

```mermaid
flowchart LR
  A[Markdown] --> B(marked)
  B --> C{Mathe?}
  C -->|ja| D[KaTeX]
  C -->|nein| E[HTML]
  D --> E
```

## Bild

![Beispielbild](bild.svg)
