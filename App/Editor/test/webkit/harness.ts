// Etappe 5, Stufe B (Neon-Plan 6.1): dieselben Korpus-Prüfungen wie test/korpus/markdown-treue.test.ts, aber im echten
// WKWebView (JavaScriptCore statt V8). scripts/webkit-korpus.mjs baut diese Datei als eigenes Bündel, spritzt es über die
// Debug-Prüfhilfe (pruef2 js) in ein Matex-Fenster und ruft je Datei MaTexKorpus.pruefe(text, seed) auf.
import type { Node as PMNode } from 'prosemirror-model';
import { loadMarkdown, saveMarkdown, serializeFresh, isClean, pruefeGanz, canonicalEqual } from '../../src/markdown/index';
import { ARTEN, baueFolge, bereichsBefund, nurInGebieten, allesRueckgaengig, zufall, zustand } from '../markdown/edits';

export interface Befund { was: string; art?: string; info?: string }
export interface Ergebnis { nullDiff: boolean; frisch: boolean; idem: boolean; edits: number; fehler: Befund[]; ms: number }

const kinder = (d: PMNode) => { const c: PMNode[] = []; d.forEach(x => c.push(x)); return c; };

export function pruefe(s: string, seed: number): Ergebnis {
  const t0 = performance.now();
  const fehler: Befund[] = [];
  const L = loadMarkdown(s);
  // 1. Laden + Speichern ohne Änderung = byte-gleich
  const out0 = saveMarkdown(L.doc, L.baseline);
  const nullDiff = out0.text === s && out0.ok && out0.fresh === 0 && isClean(L.doc, L.baseline);
  if (!nullDiff) fehler.push({ was: 'nullDiff' });
  // 2. Frisch serialisiert besteht den Schreib-Prüfer und ist idempotent
  const f1 = serializeFresh(L.doc, { verify: 'full' });
  const frisch = f1.ok;
  let idem = false;
  if (!frisch) fehler.push({ was: 'frisch', info: JSON.stringify(f1.problems[0]).slice(0, 400) });
  else { idem = serializeFresh(loadMarkdown(f1.md).doc).md === f1.md; if (!idem) fehler.push({ was: 'frischIdem' }); }
  // 3. Alle Edit-Arten wie in Stufe A
  const st0 = zustand(L.doc);
  let edits = 0;
  ARTEN.forEach((art, ai) => {
    const r = zufall(seed * 31 + ai);
    const f = baueFolge(st0, L.baseline, art, r);
    if (!f || f.st1.doc.eq(st0.doc)) return;
    edits++;
    const out = saveMarkdown(f.st1.doc, L.baseline);
    const ganz = pruefeGanz(f.st1.doc, out.md);
    if (!out.ok || !ganz.ok) { fehler.push({ art, was: out.ok ? 'pruefeGanz' : 'abgelehnt' }); return; }
    const befunde = f.pruefung ?? [{ art, ok: true, bereich: bereichsBefund(L.baseline.src, out.md, f) }];
    for (const b of befunde) {
      if (!b.ok) fehler.push({ art, was: 'schritt abgelehnt' });
      else if (b.bereich === 'verletzt' || b.bereich === 'ohneBereich') fehler.push({ art, was: b.bereich });
    }
    if (f.kette !== undefined && f.kette !== out.md && !nurInGebieten(L.baseline.src, out.md, f.gebiete!)) fehler.push({ art, was: 'einmal außerhalb' });
    const L2 = loadMarkdown(out.text);
    if (saveMarkdown(L2.doc, L2.baseline).text !== out.text) fehler.push({ art, was: 'idem' });
    const g1 = serializeFresh(L2.doc);
    const L3 = g1.ok ? loadMarkdown(g1.md) : null;
    const g2 = L3 ? serializeFresh(L3.doc) : null;
    if (!(L3 && g2 && g2.md === g1.md && canonicalEqual(kinder(L2.doc), kinder(L3.doc)))) fehler.push({ art, was: 'frischFix' });
    const st2 = allesRueckgaengig(f.st1);
    const u = saveMarkdown(st2.doc, L.baseline);
    if (!(u.text === s && isClean(st2.doc, L.baseline) && u.fresh === 0)) fehler.push({ art, was: 'undo' });
  });
  return { nullDiff, frisch, idem, edits, fehler, ms: Math.round(performance.now() - t0) };
}

(globalThis as Record<string, unknown>).MaTexKorpus = { pruefe };
