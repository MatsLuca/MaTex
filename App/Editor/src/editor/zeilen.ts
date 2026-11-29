// Zeilen der Quelle je Top-Level-Block: Grundlage für die Lesestelle beim Wechsel Ansicht ↔ Quelle (⌘E),
// die Gliederung und Startzeilen. Gleiche Logik wie App.topPos/scrollToPos der alten app.js (Block l..e deckt [l, e+1) ab).
import type { Node as PMNode } from 'prosemirror-model';
import type { Baseline } from '../markdown';

/** Zeilenbereich [l, e] (1-basiert, inklusiv) je Top-Level-Kind des Dokuments, in Dokument-Reihenfolge. */
export type ZeilenKarte = { l: number; e: number }[];

/** 1-basierte Zeile eines Offsets im LF-Text (Binärsuche über die Umbruch-Positionen). */
export function zeilenZaehler(text: string): (off: number) => number {
  const nl: number[] = [];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) nl.push(i);
  return (off: number) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (nl[m] < off) lo = m + 1; else hi = m; }
    return lo + 1;
  };
}

/** Karte aus einer Baseline, deren Einträge zu den Kindern von doc gehören (direkt nach dem Laden oder neu geladen).
 *  Leere Absätze (schreibt der Serializer nicht) bekommen die Zeile hinter dem vorigen Block. null = passt nicht. */
export function karteAusBaseline(doc: PMNode, b: Baseline): ZeilenKarte | null {
  const zeile = zeilenZaehler(b.src);
  const es = b.root.entries;
  const out: ZeilenKarte = [];
  let k = 0, letzte = 0;
  let fehlt = false;
  doc.forEach((n, _o, i) => {
    if (i === 0 && n.type.name === 'frontmatter') {
      const fl = Math.max(1, (b.frontRaw ?? '').split('\n').length - 1);
      out.push({ l: 1, e: fl }); letzte = fl; return;
    }
    const leer = (x: PMNode) => x.type.name === 'paragraph' && x.content.size === 0;
    if (leer(n) && !(k < es.length && leer(es[k].origNode))) {
      out.push({ l: letzte + 1, e: letzte + 1 }); return;
    }
    const e = es[k++];
    if (!e || e.from < 0) { fehlt = true; out.push({ l: letzte + 1, e: letzte + 1 }); return; }
    const l = zeile(e.from), en = Math.max(l, zeile(Math.max(e.from, e.to - 1)));
    out.push({ l, e: en }); letzte = en;
  });
  if (fehlt || k !== es.length) return null;
  return out;
}

/** Notbehelf ohne passende Baseline: Zeilen gleichmäßig nach Blockindex verteilen. */
export function karteGeschaetzt(doc: PMNode, zeilen: number): ZeilenKarte {
  const n = Math.max(1, doc.childCount), out: ZeilenKarte = [];
  for (let i = 0; i < doc.childCount; i++) {
    const l = 1 + Math.floor(i * zeilen / n), e = Math.max(l, Math.floor((i + 1) * zeilen / n));
    out.push({ l, e });
  }
  return out;
}
