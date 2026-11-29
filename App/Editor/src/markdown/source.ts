// SourceMeta: BOM, Zeilenenden, Schlussumbruch und Konventionen der Datei (Neon-Plan 2, Vertrag B4).
import type { SourceMeta, BulletMarker, CodeFence } from '../schema';
import { DEFAULTS } from '../schema';

const BOM = String.fromCharCode(0xfeff);

/** Trennt BOM ab, erkennt Zeilenenden und Konventionen. text = Dateiinhalt wie gelesen. */
export function readSource(text: string): { meta: SourceMeta; norm: string } {
  const bom = text.charCodeAt(0) === 0xfeff;
  const t = bom ? text.slice(1) : text;
  const ends: ('\n' | '\r\n' | '\r')[] = [];
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    if (c === 13) { if (t.charCodeAt(i + 1) === 10) { ends.push('\r\n'); i++; } else ends.push('\r'); }
    else if (c === 10) ends.push('\n');
  }
  let crlf = 0, lf = 0, cr = 0;
  for (const e of ends) e === '\r\n' ? crlf++ : e === '\n' ? lf++ : cr++;
  const eol: '\n' | '\r\n' = crlf > lf ? '\r\n' : '\n';
  const gemischt = cr > 0 || (crlf > 0 && lf > 0);
  const norm = t.replace(/\r\n?/g, '\n');
  const meta: SourceMeta = {
    bom, eol, lineEndings: gemischt ? ends : null,
    trailingNewline: /[\r\n]$/.test(t),
    ...konventionen(norm),
  };
  return { meta, norm };
}

/** Häufigster Aufzählungs-Marker, Einrückung verschachtelter Listen, Fence-Art (für neue Blöcke). */
function konventionen(s: string): { bulletMarker: BulletMarker; indent: string; codeFence: Exclude<CodeFence, 'indented'> } {
  const zahl: Record<string, number> = { '-': 0, '*': 0, '+': 0 };
  for (const m of s.matchAll(/^[ \t]*([-*+])[ \t]+\S/gm)) zahl[m[1]]++;
  const bulletMarker = (Object.keys(zahl) as BulletMarker[]).reduce((a, b) => (zahl[b] > zahl[a] ? b : a), DEFAULTS.bulletMarker);
  const ein: Record<string, number> = {};
  for (const m of s.matchAll(/^([ \t]+)(?:[-*+]|\d{1,9}[.)])[ \t]+\S/gm)) {
    const w = m[1].startsWith('\t') ? '\t' : m[1].length >= 4 ? '    ' : '  ';
    ein[w] = (ein[w] || 0) + 1;
  }
  const indent = Object.keys(ein).reduce((a, b) => (ein[b] > (ein[a] || 0) ? b : a), DEFAULTS.indent as string);
  const bt = (s.match(/^ {0,3}```/gm) || []).length, tl = (s.match(/^ {0,3}~~~/gm) || []).length;
  return { bulletMarker, indent, codeFence: tl > bt ? '~~~' : '```' };
}

/** Normalisierten Text (LF) zurück in die Datei-Form: Zeilenenden, BOM. orig = normalisierter Ausgangstext. */
export function writeSource(md: string, meta: SourceMeta, orig: string): string {
  let out: string;
  if (meta.lineEndings) out = mitEnden(md, orig, meta.lineEndings, meta.eol);
  else out = meta.eol === '\r\n' ? md.replace(/\n/g, '\r\n') : md;
  return (meta.bom ? BOM : '') + out;
}

// Gemischte Enden: unveränderte Zeilen behalten ihr Original-Ende (Zeilen-Diff), neue bekommen eol.
function mitEnden(md: string, orig: string, ends: string[], eol: string): string {
  const a = orig.split('\n'), b = md.split('\n');
  const zu = md === orig ? b.map((_, i) => i) : zeilenZuordnung(a, b);
  let out = '';
  for (let i = 0; i < b.length; i++) {
    out += b[i];
    if (i < b.length - 1) { const j = zu[i]; out += j >= 0 && j < ends.length ? ends[j] : eol; }
  }
  return out;
}

/** Für jede Zeile in b die gleiche Zeile in a (oder -1): gemeinsamer Anfang/Schluss + Myers-Diff dazwischen. */
export function zeilenZuordnung(a: string[], b: string[]): number[] {
  const res = new Array<number>(b.length).fill(-1);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) { res[p] = p; p++; }
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) { res[b.length - 1 - s] = a.length - 1 - s; s++; }
  const A = a.slice(p, a.length - s), B = b.slice(p, b.length - s);
  if (!A.length || !B.length) return res;
  for (const [i, j] of myers(A, B, 2000)) res[p + j] = p + i;
  return res;
}

// Myers O(ND) mit Rückverfolgung; liefert Paare gleicher Zeilen. Über maxD: keine Paare (Mitte gilt als neu).
function myers(A: string[], B: string[], maxD: number): [number, number][] {
  const N = A.length, M = B.length, max = Math.min(N + M, maxD), off = max + 1;
  const V = new Int32Array(2 * max + 3);
  const spur: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    spur.push(V.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && V[off + k - 1] < V[off + k + 1]) ? V[off + k + 1] : V[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) { x++; y++; }
      V[off + k] = x;
      if (x >= N && y >= M) {
        const paare: [number, number][] = [];
        let cx = N, cy = M;
        for (let dd = d; dd >= 0; dd--) {
          const W = spur[dd], kk = cx - cy;
          const pk = kk === -dd || (kk !== dd && W[off + kk - 1] < W[off + kk + 1]) ? kk + 1 : kk - 1;
          const px = dd === 0 ? 0 : W[off + pk], py = dd === 0 ? 0 : px - pk;
          while (cx > px && cy > py) { cx--; cy--; paare.push([cx, cy]); }
          cx = px; cy = py;
        }
        return paare;
      }
    }
  }
  return [];
}
