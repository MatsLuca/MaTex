// Etappe 4: externe Änderungen (Agenten) minimal in den Editor bringen. Aus altem und neuem Baum werden wenige
// Ersetzungen berechnet: Blöcke per LCS (eq), gleich gebaute Behälter rekursiv, Textblöcke zeichenweise. So bleiben
// Cursor, NodeViews und die eigenen Rückgängig-Schritte (über addToHistory: false) erhalten.
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import { AttrStep, Mapping, ReplaceStep, type Step, type Transform } from 'prosemirror-transform';
import type { Baseline } from '../markdown';

/** Ersetzung im alten Dokument: [von, bis) wird durch inhalt ersetzt (flaches Fragment, offen 0/0). Mit attrs: nur die
 *  Attribute des Knotens an von ändern (Liste eng → locker, Überschriftenebene), sein Inhalt wird eigens verglichen. */
export interface Ersatz {
  von: number; bis: number; inhalt: Fragment; attrs?: Record<string, unknown>;
  /** Tiefere, offene Ersetzung (Liste geteilt, Punkt eingeschoben); passt sie nicht, gilt die flache (von/bis/inhalt). */
  tief?: { von: number; bis: number; slice: Slice };
}

/** Hunk aus dem Diff zweier Folgen: a[aVon, aBis) → b[bVon, bBis). */
export interface Stueck { aVon: number; aBis: number; bVon: number; bBis: number }

/** Myers-Diff über zwei Folgen mit Gleichheitsfunktion; ab grenze Schritten ein Hunk über den Mittelteil. */
export function folgenDiff<T>(a: T[], b: T[], gleich: (x: T, y: T) => boolean, grenze = 400): Stueck[] {
  let vorn = 0;
  while (vorn < a.length && vorn < b.length && gleich(a[vorn], b[vorn])) vorn++;
  let hinten = 0;
  while (hinten < a.length - vorn && hinten < b.length - vorn && gleich(a[a.length - 1 - hinten], b[b.length - 1 - hinten])) hinten++;
  const n = a.length - vorn - hinten, m = b.length - vorn - hinten;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ aVon: vorn, aBis: vorn + n, bVon: vorn, bBis: vorn + m }];
  const max = n + m, off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const spur: Int32Array[] = [];
  let gefunden = -1;
  aussen: for (let d = 0; d <= max && d <= grenze; d++) {
    spur.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = (k === -d || (k !== d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && gleich(a[vorn + x], b[vorn + y])) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { gefunden = d; break aussen; }
    }
  }
  if (gefunden < 0) return [{ aVon: vorn, aBis: vorn + n, bVon: vorn, bBis: vorn + m }];
  // Rückweg: Operationen sammeln (0 gleich, 1 löschen, 2 einfügen)
  const ops: number[] = [];
  let x = n, y = m;
  for (let d = gefunden; d > 0; d--) {
    const w = spur[d];
    const k = x - y;
    const vorK = (k === -d || (k !== d && w[off + k - 1] < w[off + k + 1])) ? k + 1 : k - 1;
    const vx = w[off + vorK], vy = vx - vorK;
    const sx = vorK === k + 1 ? vx : vx + 1;
    while (x > sx && y > sx - k) { ops.push(0); x--; y--; }
    ops.push(vorK === k + 1 ? 2 : 1);
    x = vx; y = vy;
  }
  while (x > 0 && y > 0) { ops.push(0); x--; y--; }
  const aus: Stueck[] = [];
  let ax = vorn, by = vorn;
  let offen: Stueck | null = null;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (op === 0) { if (offen) { aus.push(offen); offen = null; } ax++; by++; continue; }
    if (!offen) offen = { aVon: ax, aBis: ax, bVon: by, bBis: by };
    if (op === 1) { ax++; offen.aBis = ax; } else { by++; offen.bBis = by; }
  }
  if (offen) aus.push(offen);
  return aus;
}

/** Inline-Einheiten eines Textblocks: jedes UTF-16-Zeichen mit seinen Marks, jeder Inline-Knoten einzeln (Größe 1). */
interface Einheit { c: string | null; n: PMNode }
function einheiten(tb: PMNode): Einheit[] {
  const out: Einheit[] = [];
  tb.forEach(ch => {
    if (ch.isText) { const t = ch.text!; for (let i = 0; i < t.length; i++) out.push({ c: t[i], n: ch }); }
    else out.push({ c: null, n: ch });
  });
  return out;
}
const einheitGleich = (x: Einheit, y: Einheit) =>
  x.c !== null ? (y.c === x.c && (x.n === y.n || sameMarks(x.n, y.n))) : (y.c === null && (x.n === y.n || x.n.eq(y.n)));
function sameMarks(a: PMNode, b: PMNode): boolean {
  if (a.marks.length !== b.marks.length) return false;
  for (let i = 0; i < a.marks.length; i++) if (!a.marks[i].eq(b.marks[i])) return false;
  return true;
}

/** Darf in b hinein verglichen werden statt b ganz zu ersetzen? Gleicher Typ und gleiche Marks, kein Atom (Attribute
 *  dürfen abweichen, sie werden eigens gesetzt). */
const vergleichbar = (a: PMNode, b: PMNode) => a.type === b.type && !a.isAtom && !a.isLeaf && sameMarks(a, b);

/** Ersetzungen alt → neu für die Kinder zweier Behälter; start = Position des ersten Kinds im Dokument. */
function behaelterDiff(a: PMNode, b: PMNode, start: number, out: Ersatz[]) {
  if (a.isTextblock) {
    const ea = einheiten(a), eb = einheiten(b);
    for (const h of folgenDiff(ea, eb, einheitGleich, 600))
      out.push({ von: start + h.aVon, bis: start + h.aBis, inhalt: b.content.cut(h.bVon, h.bBis) });
    return;
  }
  const ka: PMNode[] = [], kb: PMNode[] = [];
  a.forEach(c => ka.push(c)); b.forEach(c => kb.push(c));
  const pa: number[] = [];
  let p = start;
  for (const c of ka) { pa.push(p); p += c.nodeSize; }
  pa.push(p);
  for (const h of folgenDiff(ka, kb, (x, y) => x === y || x.eq(y), 300)) {
    const la = h.aBis - h.aVon, lb = h.bBis - h.bVon;
    let paarweise = la === lb && la > 0;
    for (let i = 0; paarweise && i < la; i++) if (!vergleichbar(ka[h.aVon + i], kb[h.bVon + i])) paarweise = false;
    if (paarweise) {
      for (let i = 0; i < la; i++) {
        const x = ka[h.aVon + i], y = kb[h.bVon + i];
        if (!x.hasMarkup(y.type, y.attrs)) out.push({ von: pa[h.aVon + i], bis: pa[h.aVon + i], inhalt: Fragment.empty, attrs: y.attrs });
        behaelterDiff(x, y, pa[h.aVon + i] + 1, out);
      }
    } else {
      const e: Ersatz = { von: pa[h.aVon], bis: pa[h.aBis], inhalt: Fragment.fromArray(kb.slice(h.bVon, h.bBis)) };
      if (la > 0 && lb > 0) {
        // Wie ProseMirror beim Lesen des DOM: erste und letzte abweichende Stelle in der Tiefe, dazwischen ein offenes Stück.
        // So bleibt z. B. eine Liste, die durch einen eingeschobenen Absatz geteilt wird, bis auf die Naht unangetastet.
        const fa = Fragment.fromArray(ka.slice(h.aVon, h.aBis)), fb = e.inhalt;
        const s = fa.findDiffStart(fb), d = fa.findDiffEnd(fb);
        if (s != null && d) {
          let ea = d.a, eb = d.b;
          const ueber = s - Math.min(ea, eb);
          if (ueber > 0) { ea += ueber; eb += ueber; }
          if (eb >= s && ea >= s && (ea - s) + (eb - s) < fa.size + fb.size) {
            try { e.tief = { von: pa[h.aVon] + s, bis: pa[h.aVon] + ea, slice: b.type.create(b.attrs, fb).slice(s, eb) }; } catch { /* flach */ }
          }
        }
      }
      out.push(e);
    }
  }
}

/** Minimale Ersetzungen, die alt in neu überführen (aufsteigend, überlappungsfrei, Positionen in alt). */
export function ersetzungen(alt: PMNode, neu: PMNode): Ersatz[] {
  const out: Ersatz[] = [];
  behaelterDiff(alt, neu, 0, out);
  return out;
}

/** Haben die lokalen Schritte seit alt (ueber) etwas verändert, das eine Ersetzung überschreiben würde? Dann darf nicht
 *  angewandt werden (die letzten eigenen Anschläge gingen verloren); Swift mergt neu (Status 'stale'). */
export function ueberlappt(alt: PMNode, jetzt: PMNode, liste: Ersatz[], ueber: Mapping): boolean {
  for (const e of liste) {
    if (e.attrs) {
      // Attributänderung (Ebene, eng/locker): der Knoten muss noch da sein und gleich aussehen wie beim Abholen, sonst
      // träfe der AttrStep nichts oder einen fremden Knoten (Abschluss-Durchsicht: Tippen ging sonst still verloren).
      const vorher = alt.nodeAt(e.von);
      const r = ueber.mapResult(e.von, 1);
      if (!vorher || r.deletedAfter || r.pos > jetzt.content.size) return true;
      const nun = jetzt.nodeAt(r.pos);
      if (!nun || !nun.hasMarkup(vorher.type, vorher.attrs, vorher.marks)) return true;
      continue;
    }
    const { von, bis } = e.tief ?? e;
    if (bis <= von) continue;
    const a = ueber.map(von, -1), b = ueber.map(bis, 1);
    if (b - a !== bis - von || !jetzt.slice(a, b).eq(alt.slice(von, bis))) return true;
  }
  return false;
}

/** Ersetzungen auf tr anwenden. ueber: Abbildung von alt (Stand des Diffs) auf tr.doc (lokale Schritte seither).
 *  Von hinten nach vorn, damit jede Ersetzung mit Positionen in alt auskommt. Gibt die neuen Bereiche (in tr.doc nach
 *  allen Schritten) zurück; null, wenn ein Schritt nicht passte (Aufrufer fällt zurück). */
export function anwenden(tr: Transform, liste: Ersatz[], ueber?: Mapping): { von: number; bis: number }[] | null {
  const m = ueber ? ueber.slice() : new Mapping();
  const bereiche: { von: number; bis: number; schritt: number }[] = [];
  for (let i = liste.length - 1; i >= 0; i--) {
    const e = liste[i];
    if (e.attrs) {
      // Attribute einzeln (AttrStep ändert nichts an Positionen)
      const alt = tr.doc.resolve(Math.min(m.map(e.von, 1), tr.doc.content.size)).nodeAfter;
      if (!alt) return null;
      for (const [k, v] of Object.entries(e.attrs)) {
        if (alt.attrs[k] === v) continue;
        const s: Step | null = new AttrStep(e.von, k, v).map(m);
        if (!s || tr.maybeStep(s).failed) return null;
      }
      continue;
    }
    let s: Step | null = null;
    if (e.tief) {
      const t = new ReplaceStep(e.tief.von, e.tief.bis, e.tief.slice).map(m);
      if (t && !tr.maybeStep(t).failed) s = t;
    }
    if (!s) {
      s = new ReplaceStep(e.von, e.bis, new Slice(e.inhalt, 0, 0)).map(m);
      if (!s || tr.maybeStep(s).failed) return null;
    }
    m.appendMap(s.getMap());
    const rs = s as ReplaceStep;
    bereiche.push({ von: rs.from, bis: rs.from + rs.slice.size, schritt: tr.steps.length });
  }
  // Bereiche durch die späteren Schritte ins Enddokument abbilden
  return bereiche.map(b => {
    const rest = tr.mapping.slice(b.schritt);
    return { von: rest.map(b.von, -1), bis: rest.map(b.bis, 1) };
  }).filter(b => b.bis > b.von).sort((x, y) => x.von - y.von);
}

/** Baseline-Einträge des neu geladenen Baums n auf die gleichwertigen Editor-Knoten e umhängen (wie ganz()). Nur gleiche
 *  Teilbäume (eq); ein geänderter Behälter bleibt ohne Eintrag (der Serializer erbt dann wie bei einer Bearbeitung). */
export function haengeUm(b: Baseline, n: PMNode, e: PMNode) {
  const tief = (x: PMNode, y: PMNode) => {
    b.umhaengen(x, y);
    if (!x.isTextblock && !x.isAtom) for (let i = 0; i < x.childCount; i++) tief(x.child(i), y.child(i));
  };
  if (n.eq(e)) { tief(n, e); return; }
  if (n.type !== e.type || n.isTextblock || n.isAtom || n.isLeaf) return;
  const kn: PMNode[] = [], ke: PMNode[] = [];
  n.forEach(c => kn.push(c)); e.forEach(c => ke.push(c));
  let i = 0, j = 0;
  for (const h of [...folgenDiff(kn, ke, (x, y) => x === y || x.eq(y), 300), { aVon: kn.length, aBis: kn.length, bVon: ke.length, bBis: ke.length }]) {
    while (i < h.aVon && j < h.bVon) { tief(kn[i], ke[j]); i++; j++; }
    if (h.aBis - h.aVon === h.bBis - h.bVon) for (let k = 0; k < h.aBis - h.aVon; k++) haengeUm(b, kn[h.aVon + k], ke[h.bVon + k]);
    i = h.aBis; j = h.bBis;
  }
}
