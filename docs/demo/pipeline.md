# Signal pipeline

How a vibration measurement turns into a spectrum.

```mermaid
flowchart LR
  S[Accelerometer] --> A[ADC<br/>48 kHz]
  A --> W[Window<br/>Hann]
  W --> F[FFT]
  F --> P{Peak above<br/>threshold?}
  P -->|yes| R[Report resonance]
  P -->|no| L[Log spectrum]
```
