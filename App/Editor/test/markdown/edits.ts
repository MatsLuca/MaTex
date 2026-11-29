// Simulierte Bearbeitungen wie in der App: echte ProseMirror-Transaktionen mit History (Undo).
import { EditorState, type Transaction } from 'prosemirror-state';
import { history, undo, undoDepth } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../../src/schema';
import { loadMarkdown, saveMarkdown, rebaseline, type Baseline } from '../../src/markdown/index';

export type EditArt = 'wort' | 'fett' | 'haken' | 'formel' | 'blockformel' | 'zelle' | 'absatz_neu' | 'block_weg' | 'tippen_sonder'
  | 'teilen' | 'verbinden' | 'verschieben' | 'einfuegen_mehr' | 'code_tippen' | 'inline_code_tippen' | 'link_tippen' | 'formel_tex'
  | 'folge_tippen' | 'folge_gemischt';
export const ARTEN: EditArt[] = ['wort', 'fett', 'haken', 'formel', 'blockformel', 'zelle', 'absatz_neu', 'block_weg', 'tippen_sonder',
  'teilen', 'verbinden', 'verschieben', 'einfuegen_mehr', 'code_tippen', 'inline_code_tippen', 'link_tippen', 'formel_tex',
  'folge_tippen', 'folge_gemischt'];
/** Einzelschritte, aus denen 'folge_gemischt' 3–5 hintereinander baut (jeweils auf dem vorigen Zustand). */
const FOLGE_ARTEN: EditArt[] = ['wort', 'tippen_sonder', 'fett', 'formel', 'absatz_neu', 'block_weg', 'teilen', 'verbinden', 'verschieben', 'einfuegen_mehr',
  'code_tippen', 'inline_code_tippen', 'link_tippen', 'formel_tex'];
/** Tippen in Code (Block und Spanne), auch Tab: marked liest Tabs im Listenpunkt als vier Leerzeichen. */
export const CODE_TIPPEN = ['X', '\t', ' ', '\tX', '{}', '*_', '`'];
/** Zusätzlich nur im Code-Block: Zeilenumbruch (neue Zeile, eingerückt). */
const CODE_ZEILE = ['\n', '\n\t', '\nx := 1'];
/** Neue TeX-Fassungen einer Inline-Formel (alt = bisherige). */
const TEX_NEU: ((alt: string) => string)[] = [a => a + ' + 1', a => '\\alpha_{' + a + '}', () => 'x^2', a => a.replace(/^./, '\\beta '), a => '\\frac{' + a + '}{2}'];
/** Getippte Sonderzeichen und -stücke (einschließlich Adressen, die GFM sonst zu Autolinks macht). */
export const SONDER_TIPPEN = ['*', '_', '`', '[x]', '#', '$', '\\', '<b>', '|', '~', '&', '&amp;', '&#42;', '1. ', '- ', '> ', '!', '**', ' * ', '$5', '\\(', '](',
  ' https://b.de ', 'https://b.de/x?y=1', 'www.beispiel.de', ' a@b.de', 'vorname.name@example.org', 'ftp://f.de', ':', '@', '\t', 'a\tb'];

/** Deterministischer Zufall (LCG). */
export function zufall(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return (n: number) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return n <= 0 ? 0 : s % n; };
}

export interface Edit {
  art: EditArt;
  tr: Transaction;
  /** Bereich [from, to) im normalisierten Original, außerhalb dessen sich kein Byte ändern darf (innerster Eintrag:
   *  Listenpunkt, Absatz im Zitat …); null, wenn sich der Ort nicht ins Original zurückrechnen lässt (zählt als Fehler). */
  bereich: [number, number] | null;
  /** Wie oben, aber nur der Top-Level-Block (gröbere Schranke, nur Statistik). */
  bereichTop: [number, number] | null;
  /** Nur beim Löschen/Verschieben: der Block, der an die neue Naht rückt (darf Marker bzw. Fence wechseln). */
  nachbar?: [number, number];
  /** Gelöschter Block war eine Referenz-Definition: Blöcke, die sie nutzen, schreiben ihre Links aus (außerhalb erlaubt). */
  defWeg?: boolean;
}

export function zustand(doc: PMNode): EditorState { return EditorState.create({ doc, plugins: [history()] }); }

export function rueckgaengig(st: EditorState): EditorState {
  let out = st;
  undo(st, tr => { out = st.apply(tr); });
  return out;
}

/** Alles rückgängig (Folgen: mehrere History-Ereignisse). */
export function allesRueckgaengig(st: EditorState): EditorState {
  let out = st;
  for (let n = 0; n < 50 && undoDepth(out) > 0; n++) out = rueckgaengig(out);
  return out;
}

interface Ort { pos: number; node: PMNode; top: number; kette: PMNode[] }

/** Alle Textblöcke mit Position, Top-Level-Index und Vorfahren. */
function textbloecke(doc: PMNode): Ort[] {
  const out: Ort[] = [];
  doc.forEach((top, off, ti) => {
    if (top.isTextblock) { out.push({ pos: off, node: top, top: ti, kette: [top] }); return; }
    const kette: PMNode[] = [top];
    const lauf = (n: PMNode, p: number) => {
      n.forEach((c, o) => {
        const cp = p + 1 + o;
        if (c.isTextblock) out.push({ pos: cp, node: c, top: ti, kette: kette.concat(c) });
        else if (!c.isAtom) { kette.push(c); lauf(c, cp); kette.pop(); }
      });
    };
    lauf(top, off);
  });
  return out;
}

/** Lage des raw eines verschachtelten Eintrags (Koordinaten des Behälter-Inhalts: ohne '>', ausgerückt) im Original:
 *  die raw-Zeilen müssen genau einmal als Zeilen-Enden aufeinanderfolgender Original-Zeilen in [from, to) stehen. */
function verfeinere(src: string, [from, to]: [number, number], raw: string): [number, number] | null {
  const R = raw.split('\n');
  const zeilen: { s: number; t: string }[] = [];
  let p = from;
  for (const t of src.slice(from, to).split('\n')) { zeilen.push({ s: p, t }); p += t.length + 1; }
  let treffer: [number, number] | null = null, n = 0;
  for (let s = 0; s + R.length <= zeilen.length; s++) {
    let ok = true;
    for (let k = 0; k < R.length && ok; k++) ok = zeilen[s + k].t.endsWith(R[k]) && (R[k] !== '' || /^[ \t>]*$/.test(zeilen[s + k].t));
    if (!ok) continue;
    n++;
    const a = zeilen[s], b = zeilen[s + R.length - 1];
    treffer = [a.s + a.t.length - R[0].length, b.s + b.t.length];
  }
  return n === 1 ? treffer : null;
}

/** Bereich: innerster Eintrag, dessen Lage sich im Original bestimmen lässt (Top-Level-Offsets, darunter per Zeilen-Enden). */
function bereichFuer(base: Baseline, kette: PMNode[]): { fein: [number, number]; top: [number, number] } | null {
  const topE = base.map.get(kette[0]);
  if (!topE || topE.from < 0) return null;
  let fein: [number, number] = [topE.from, topE.to];
  for (const n of kette.slice(1)) {
    const e = base.map.get(n);
    if (!e) break; // ohne eigenen Eintrag (Tabellenzelle): Bereich des Eintrags darüber
    const v: [number, number] | null = e.from >= 0 ? [e.from, e.to] : verfeinere(base.src, fein, e.raw);
    if (!v) break;
    fein = v;
  }
  return { fein, top: [topE.from, topE.to] };
}

function inTabelle(o: Ort) { return o.kette.some(n => n.type.name === 'table'); }
function inFallback(o: Ort) { return o.kette.some(n => n.type.name === 'raw_markdown_fallback'); }

/** Wählt für eine Art eine passende Stelle und baut die Transaktion; null, wenn das Dokument keine bietet. */
export function baueEdit(st: EditorState, base: Baseline, art: EditArt, r: (n: number) => number, inFolge = false): Edit | null {
  const doc = st.doc;
  const tb = textbloecke(doc).filter(o => !inFallback(o) && o.node.type.name !== 'code_block');
  const wahl = <T>(a: T[]) => (a.length ? a[r(a.length)] : null);
  const mit = (o: Ort, tr: Transaction): Edit => { const b = bereichFuer(base, o.kette); return { art, tr, bereich: b?.fein ?? null, bereichTop: b?.top ?? null }; };
  switch (art) {
    case 'wort': case 'tippen_sonder': {
      // Stelle mitten in einem Textknoten (gleiche Marks links und rechts)
      const kand: { o: Ort; at: number }[] = [];
      for (const o of tb) {
        if (inTabelle(o) && art === 'wort') continue;
        let p = o.pos + 1;
        o.node.forEach(c => { if (c.isText && c.text!.length >= 2 && !c.marks.some(m => m.type.name === 'code' || m.type.name === 'link')) kand.push({ o, at: p + 1 + r(c.text!.length - 1) }); p += c.nodeSize; });
      }
      const k = wahl(kand);
      if (!k) return null;
      const txt = art === 'wort' ? ' Wort' : wahl(SONDER_TIPPEN)!;
      return mit(k.o, st.tr.insertText(txt, k.at));
    }
    case 'fett': {
      const kand: { o: Ort; from: number; to: number }[] = [];
      for (const o of tb) {
        if (inTabelle(o)) continue;
        let p = o.pos + 1;
        o.node.forEach(c => {
          if (c.isText && !c.marks.length) for (const m of c.text!.matchAll(/(?<=^|\s)\p{L}{3,}(?=\s|$)/gu)) kand.push({ o, from: p + m.index!, to: p + m.index! + m[0].length });
          p += c.nodeSize;
        });
      }
      const k = wahl(kand);
      return k ? mit(k.o, st.tr.addMark(k.from, k.to, schema.marks.strong.create())) : null;
    }
    case 'haken': {
      const kand: { pos: number; n: PMNode; kette: PMNode[] }[] = [];
      const lauf = (n: PMNode, p: number, kette: PMNode[]) => n.forEach((c, o) => {
        const cp = p + o;
        if (c.type.name === 'list_item' && c.attrs.checked !== null) kand.push({ pos: cp, n: c, kette: kette.concat(c) });
        if (!c.isTextblock && !c.isAtom) lauf(c, cp + 1, kette.concat(c));
      });
      lauf(doc, 0, []);
      const k = wahl(kand);
      if (!k) return null;
      const b = bereichFuer(base, k.kette);
      return { art, tr: st.tr.setNodeMarkup(k.pos, undefined, { ...k.n.attrs, checked: !k.n.attrs.checked }), bereich: b?.fein ?? null, bereichTop: b?.top ?? null };
    }
    case 'formel': {
      const kand: { o: Ort; at: number }[] = [];
      for (const o of tb) {
        if (inTabelle(o)) continue;
        let p = o.pos + 1;
        o.node.forEach(c => { if (c.isText && !c.marks.length) for (const m of c.text!.matchAll(/ (?=\p{L})/gu)) kand.push({ o, at: p + m.index! + 1 }); p += c.nodeSize; });
      }
      const k = wahl(kand);
      if (!k) return null;
      const tr = st.tr.insert(k.at, [schema.node('math_inline', { tex: 'x^2', delim: '$' }), schema.text(' ')]);
      return mit(k.o, tr);
    }
    case 'blockformel': {
      const kand: { pos: number; n: PMNode; kette: PMNode[] }[] = [];
      const lauf = (n: PMNode, p: number, kette: PMNode[]) => n.forEach((c, o) => {
        const cp = p + o;
        if (c.type.name === 'math_block') kand.push({ pos: cp, n: c, kette: kette.concat(c) });
        else if (!c.isTextblock && !c.isAtom) lauf(c, cp + 1, kette.concat(c));
      });
      lauf(doc, 0, []);
      const k = wahl(kand);
      if (!k) return null;
      const b = bereichFuer(base, k.kette);
      // Umgebung (\begin{…}…\end{…}): tex ist der ganze Block, also vor \end einfügen
      const alt = String(k.n.attrs.tex), ende = k.n.attrs.delim === 'env' ? alt.lastIndexOf('\\end{') : -1;
      const tex = ende > 0 ? alt.slice(0, ende).replace(/\s*$/, '') + ' + 1\n' + alt.slice(ende) : alt + ' + 1';
      return { art, tr: st.tr.setNodeMarkup(k.pos, undefined, { ...k.n.attrs, tex }), bereich: b?.fein ?? null, bereichTop: b?.top ?? null };
    }
    case 'zelle': {
      const kand = tb.filter(inTabelle);
      const o = wahl(kand);
      if (!o) return null;
      const end = o.pos + 1 + o.node.content.size;
      return mit(o, st.tr.insert(end, [schema.text(' '), schema.node('math_inline', { tex: '|x|', delim: '$' })]));
    }
    case 'absatz_neu': {
      if (doc.childCount < 2) return null;
      const i = r(doc.childCount);
      const n = doc.child(i);
      if (n.type.name === 'frontmatter') return null;
      const p = nachKind(doc, i);
      const e = top(base, n, doc), next = i + 1 < doc.childCount ? top(base, doc.child(i + 1), doc) : null;
      const b: [number, number] | null = e && (next || i + 1 === doc.childCount) ? [e.to, next ? next.from : base.src.length] : null;
      return { art, tr: st.tr.insert(p, schema.node('paragraph', null, [schema.text('Neuer Absatz von Hand.')])), bereich: b, bereichTop: b };
    }
    case 'block_weg': {
      const kids: number[] = [];
      doc.forEach((n, _o, i) => { if (n.type.name !== 'frontmatter') kids.push(i); });
      if (kids.length < 3) return null;
      const i = kids[1 + r(kids.length - 2)];
      const p = vorKind(doc, i);
      const n = doc.child(i), e = top(base, n, doc);
      const vor = top(base, doc.child(i - 1), doc), nach = top(base, doc.child(i + 1), doc);
      // Bereich: der gelöschte Block samt beiden Trennzeichen (die neue Naht darf eine Leerzeile brauchen);
      // nachbar: der folgende Block darf Listen-Marker bzw. Fence wechseln (sonst verschmölzen die Nachbarn)
      const b: [number, number] | null = e && vor && nach ? [vor.to, nach.from] : null;
      return { art, tr: st.tr.delete(p, p + n.nodeSize), bereich: b, bereichTop: b, nachbar: nach ? [nach.from, nach.to] : undefined, defWeg: n.type.name === 'link_def' };
    }
    case 'teilen': {
      // Enter mitten im Text; im Listenpunkt teilt Enter den Punkt (wie splitListItem)
      const kand: { o: Ort; at: number }[] = [];
      for (const o of tb) {
        if (inTabelle(o)) continue;
        let p = o.pos + 1;
        o.node.forEach(c => { if (c.isText && c.text!.length >= 2 && !c.marks.length) kand.push({ o, at: p + 1 + r(c.text!.length - 1) }); p += c.nodeSize; });
      }
      const k = wahl(kand);
      if (!k) return null;
      const eltern = k.o.kette[k.o.kette.length - 2];
      const imPunkt = !!eltern && eltern.type.name === 'list_item' && eltern.firstChild === k.o.node;
      const kette = imPunkt ? k.o.kette.slice(0, -1) : k.o.kette;
      const b = bereichFuer(base, kette);
      return { art, tr: st.tr.split(k.at, imPunkt ? 2 : 1), bereich: b?.fein ?? null, bereichTop: b?.top ?? null };
    }
    case 'verbinden': {
      // Rückschritt am Anfang eines Absatzes: mit dem Textblock davor verbinden (Top-Level)
      const kand: number[] = [];
      doc.forEach((n, _o, i) => { if (i > 0 && n.type.name === 'paragraph' && doc.child(i - 1).isTextblock && doc.child(i - 1).type.name !== 'code_block' && doc.child(i - 1).type.name !== 'frontmatter' && n.content.size) kand.push(i); });
      const i = wahl(kand);
      if (i === null) return null;
      const a = top(base, doc.child(i - 1), doc), c = top(base, doc.child(i), doc);
      const b: [number, number] | null = a && c ? [a.from, c.to] : null;
      return { art, tr: st.tr.join(vorKind(doc, i)), bereich: b, bereichTop: b };
    }
    case 'verschieben': {
      // Block mit dem folgenden tauschen (Ziehen am Griff)
      const kand: number[] = [];
      doc.forEach((n, _o, i) => { if (n.type.name !== 'frontmatter' && i + 1 < doc.childCount) kand.push(i); });
      const i = wahl(kand);
      if (i === null) return null;
      const n = doc.child(i), m = doc.child(i + 1);
      const p = vorKind(doc, i);
      const tr = st.tr.delete(p, p + n.nodeSize);
      tr.insert(p + m.nodeSize, n);
      const vor = i > 0 ? top(base, doc.child(i - 1), doc) : null, a = top(base, n, doc), c = top(base, m, doc);
      const nn = i + 2 < doc.childCount ? top(base, doc.child(i + 2), doc) : null;
      const vorOk = i === 0 || doc.child(i - 1).type.name === 'frontmatter' || !!vor;
      const von = vor ? vor.to : base.frontRaw ? base.frontRaw.length : 0;
      const bis = nn ? nn.from : base.src.length;
      const b: [number, number] | null = a && c && vorOk && (nn || i + 2 >= doc.childCount) ? [von, bis] : null;
      return { art, tr, bereich: b, bereichTop: b, nachbar: nn ? [nn.from, nn.to] : undefined };
    }
    case 'einfuegen_mehr': {
      // mehrere Blöcke mitten in einen Absatz einfügen (Zwischenablage: Anfang und Ende verschmelzen mit dem Absatz)
      const kand: { o: Ort; at: number }[] = [];
      for (const o of tb) {
        if (o.node.type.name !== 'paragraph' || inTabelle(o)) continue;
        let p = o.pos + 1;
        o.node.forEach(c => { if (c.isText && c.text!.length >= 2 && !c.marks.length) kand.push({ o, at: p + 1 + r(c.text!.length - 1) }); p += c.nodeSize; });
      }
      const k = wahl(kand);
      if (!k) return null;
      const snip = loadMarkdown(EINFUEG_MD[r(EINFUEG_MD.length)]).doc;
      const slice = snip.slice(1, snip.content.size - 1);
      // neue Blöcke werden Geschwister des Absatzes: innerster Eintrag ist der Behälter (Listenpunkt, Zitat), oben der Absatz
      const b = bereichFuer(base, k.o.kette.length > 1 ? k.o.kette.slice(0, -1) : k.o.kette);
      return { art, tr: st.tr.replace(k.at, k.at, slice), bereich: b?.fein ?? null, bereichTop: b?.top ?? null };
    }
    case 'code_tippen': {
      // in einen Code-Block tippen (bevorzugt im Listenpunkt, dort liest marked Tabs als Leerzeichen)
      const alle = textbloecke(doc).filter(o => !inFallback(o) && o.node.type.name === 'code_block');
      const imPunkt = alle.filter(o => o.kette.some(n => n.type.name === 'list_item'));
      const o = wahl(imPunkt.length && r(2) ? imPunkt : alle);
      if (!o) return null;
      const at = o.pos + 1 + r(o.node.content.size + 1);
      const txt = r(4) === 0 ? wahl(CODE_ZEILE)! : wahl(CODE_TIPPEN)!;
      return mit(o, st.tr.insertText(txt, at));
    }
    case 'inline_code_tippen': case 'link_tippen': {
      // in eine Code-Spanne bzw. einen Link-Text tippen (bevorzugt im Listenpunkt)
      const mark = art === 'inline_code_tippen' ? 'code' : 'link';
      const kand: { o: Ort; at: number; punkt: boolean; marks: readonly import('prosemirror-model').Mark[] }[] = [];
      for (const o of tb) {
        let p = o.pos + 1;
        const punkt = o.kette.some(n => n.type.name === 'list_item');
        o.node.forEach(c => {
          // Link: nicht in Autolinks (deren Text ist die Adresse) und nicht in Code im Link
          if (c.isText && c.text!.length >= 1 && c.marks.some(m => m.type.name === mark && !(mark === 'link' && m.attrs.autolink)) && (mark === 'code' || !c.marks.some(m => m.type.name === 'code')))
            kand.push({ o, at: p + r(c.text!.length + 1), punkt, marks: c.marks });
          p += c.nodeSize;
        });
      }
      const imPunkt = kand.filter(k => k.punkt);
      const k = wahl(imPunkt.length && r(2) ? imPunkt : kand);
      if (!k) return null;
      // in Folgen ohne Backtick: zwei Code-Spannen mit ungerader Backtick-Zahl im selben Absatz sind eine bekannte Grenze
      const txt = art === 'inline_code_tippen' ? wahl(inFolge ? CODE_TIPPEN.filter(x => x !== '`') : CODE_TIPPEN)! : wahl(['X', ' Wort', '*', '_', '[', '](', '`', '$'])!;
      // auch am Rand der Spanne: der Text bekommt deren Marks (wie Tippen mitten darin)
      return mit(k.o, st.tr.replaceWith(k.at, k.at, schema.text(txt, k.marks)));
    }
    case 'formel_tex': {
      // TeX einer Inline-Formel ändern (Formel-Editor)
      const kand: { o: Ort; pos: number; n: PMNode }[] = [];
      for (const o of tb) { let p = o.pos + 1; o.node.forEach(c => { if (c.type.name === 'math_inline') kand.push({ o, pos: p, n: c }); p += c.nodeSize; }); }
      const k = wahl(kand);
      if (!k) return null;
      const alt = String(k.n.attrs.tex);
      let tex = wahl(TEX_NEU)!(alt);
      // Tabellenzelle: | in TeX ist dort eine bekannte Grenze (VERTRAEGE.md), also ohne
      if (inTabelle(k.o)) tex = tex.replace(/\|/g, '');
      if (!tex.trim() || tex === alt) return null;
      return mit(k.o, st.tr.setNodeMarkup(k.pos, undefined, { ...k.n.attrs, tex }));
    }
    case 'folge_tippen': case 'folge_gemischt': return null; // siehe baueFolge
  }
}

const EINFUEG_MD = [
  'Eingefügt mit **fett** und $a+b$.\n\n- Punkt eins\n- Punkt zwei\n\n> Zitat mit https://c.de\n\nSchluss *kursiv*',
  'Erste Zeile\n\n| a | b |\n|---|---|\n| 1 | $|x|$ |\n\n```js\nlet x = 1;\n```\n\nLetzte Zeile mit a@b.de',
  'Kopf\n\n## Überschrift\n\n1. eins\n2. zwei\n\n$$\nE = mc^2\n$$\n\nEnde',
];

function top(base: Baseline, n: PMNode, doc?: PMNode): { from: number; to: number } | null {
  const e = base.map.get(n);
  if (e && e.from >= 0) return e;
  // leerer Absatz ohne Eintrag (Platzhalter, wird nicht geschrieben): Breite 0 hinter dem Block davor
  if (doc && !e && n.type.name === 'paragraph' && n.content.size === 0) {
    let i = -1;
    doc.forEach((c, _o, k) => { if (c === n) i = k; });
    for (let k = i - 1; k >= 0; k--) { const v = base.map.get(doc.child(k)); if (v && v.from >= 0) return { from: v.to, to: v.to }; if (doc.child(k).type.name === 'frontmatter') break; }
    if (i >= 0) { const x = base.frontRaw ? base.frontRaw.length : 0; return { from: x, to: x }; }
  }
  return null;
}
function vorKind(doc: PMNode, i: number) { let p = 0; for (let k = 0; k < i; k++) p += doc.child(k).nodeSize; return p; }
function nachKind(doc: PMNode, i: number) { return vorKind(doc, i + 1); }

/** Prüfung eines Einzelschritts einer Folge gegen den gespeicherten Stand davor (Baseline nach saved(rev), C1). */
export interface Schritt { art: EditArt; ok: boolean; bereich: 'ausserhalb' | 'nachbarWechsel' | 'defAufgeloest' | 'ohneBereich' | 'verletzt'; info?: string }

export interface Folge {
  st1: EditorState; bereich: [number, number] | null; nachbar?: [number, number]; defWeg?: boolean; schritte: EditArt[];
  /** Nur Folgen: jeder Schritt einzeln gespeichert und geprüft (Bereich auf dem jeweils aktuellen Stand). */
  pruefung?: Schritt[];
  /** Nur Folgen: Text nach dem letzten Einzelschritt (Speichern nach jedem Schritt). */
  kette?: string;
  /** Nur Folgen: Gebiete im Original, in denen die Schritte zusammen Bytes ändern durften (Bereiche der Schritte,
   *  zurückgerechnet über die Längenänderungen). Speichern der ganzen Folge auf einmal darf nur dort abweichen. */
  gebiete?: [number, number][];
}

interface Gebiet { c0: number; c1: number; o0: number; o1: number }

/** Bereich [f, t) des aktuellen Stands wurde ersetzt (Länge ändert sich um d): Gebiete (aktuell ↔ Original) fortschreiben. */
function gebietDazu(gs: Gebiet[], f: number, t: number, d: number): Gebiet[] {
  // Stelle im Original; mitten in einem Gebiet: dessen Anfang bzw. Ende
  const zuOrig = (x: number, ende: boolean) => {
    let off = 0;
    for (const g of gs) { if (g.c1 <= x) off = g.o1 - g.c1; else { if (g.c0 < x) return ende ? g.o1 : g.o0; break; } }
    return x + off;
  };
  const neu: Gebiet = { c0: f, c1: t + d, o0: zuOrig(f, false), o1: zuOrig(t, true) };
  const out: Gebiet[] = [];
  for (const g of gs) {
    if (g.c1 < f) out.push(g);
    else if (g.c0 > t) out.push({ c0: g.c0 + d, c1: g.c1 + d, o0: g.o0, o1: g.o1 });
    else { // überlappt oder berührt: zusammenlegen
      if (g.c0 < neu.c0) { neu.c0 = g.c0; neu.o0 = g.o0; }
      if (g.c1 + d > neu.c1) { neu.c1 = g.c1 + d; neu.o1 = g.o1; }
      neu.o0 = Math.min(neu.o0, g.o0); neu.o1 = Math.max(neu.o1, g.o1);
    }
  }
  out.push(neu);
  return out.sort((a, b) => a.c0 - b.c0);
}

/** Ändert sich neu gegenüber orig nur in den Gebieten (sortiert, disjunkt)? Die Stücke dazwischen müssen der Reihe nach
 *  unverändert vorkommen (erst Anfang und Schluss fest, dazwischen frühestmöglich). */
export function nurInGebieten(orig: string, neu: string, gebiete: [number, number][]): boolean {
  if (!gebiete.length) return orig === neu;
  const vorn = orig.slice(0, gebiete[0][0]), hinten = orig.slice(gebiete[gebiete.length - 1][1]);
  if (!neu.startsWith(vorn) || !neu.endsWith(hinten) || vorn.length + hinten.length > neu.length) return false;
  let p = vorn.length;
  const ende = neu.length - hinten.length;
  for (let i = 0; i + 1 < gebiete.length; i++) {
    const stueck = orig.slice(gebiete[i][1], gebiete[i + 1][0]);
    const k = neu.indexOf(stueck, p);
    if (k < 0 || k + stueck.length > ende) return false;
    p = k + stueck.length;
  }
  return true;
}

/** Bereichsprüfung eines gespeicherten Edits (Bereich, sonst erlaubter Nachbar-Wechsel, sonst aufgelöste Definition). */
export function bereichsBefund(src: string, md: string, e: { bereich: [number, number] | null; nachbar?: [number, number]; defWeg?: boolean }): Schritt['bereich'] {
  if (!e.bereich) return 'ohneBereich';
  if (nurImBereich(src, md, e.bereich)) return 'ausserhalb';
  if (e.nachbar && nurNachbarWechsel(src, md, e.bereich, e.nachbar)) return 'nachbarWechsel';
  if (e.defWeg) return 'defAufgeloest';
  return 'verletzt';
}

/** Eine Bearbeitung (Folgen: 3–5 Schritte hintereinander, jeder auf dem Zustand davor) → Endzustand. Bei Folgen wird
 *  jeder Schritt wie in der App nach dem Sichern geprüft: Baseline = rebaseline(Editor-Baum, gespeicherter Text), Bereich
 *  des Schritts auf diesem Stand, Speichern, Bereichsprüfung, dann neue Baseline für den nächsten Schritt. */
export function baueFolge(st0: EditorState, base: Baseline, art: EditArt, r: (n: number) => number): Folge | null {
  if (art !== 'folge_tippen' && art !== 'folge_gemischt') {
    const e = baueEdit(st0, base, art, r);
    return e ? { st1: st0.apply(e.tr), bereich: e.bereich, nachbar: e.nachbar, defWeg: e.defWeg, schritte: [art] } : null;
  }
  let st = st0;
  let b: Baseline | null = base;
  const schritte: EditArt[] = [];
  const pruefung: Schritt[] = [];
  const anzahl = art === 'folge_tippen' ? 3 : 3 + r(3);
  let letzter = -1;
  let kette = base.src;
  let gs: Gebiet[] = [];
  for (let s = 0; s < anzahl; s++) {
    let e: Edit | null;
    const bb: Baseline = b ?? base;
    if (art === 'folge_tippen') e = tippeBuchstabe(st, bb, r, letzter, x => { letzter = x; });
    else e = baueEdit(st, bb, FOLGE_ARTEN[r(FOLGE_ARTEN.length)], r, true);
    if (!e) continue;
    // getrennte History-Ereignisse wie beim echten Tippen mit Pausen
    e.tr.setTime(e.tr.time + (s + 1) * 10000);
    const st2 = st.apply(e.tr);
    if (st2.doc.eq(st.doc)) continue;
    st = st2;
    schritte.push(e.art);
    if (!b) { pruefung.push({ art: e.art, ok: false, bereich: 'ohneBereich', info: 'keine Baseline nach dem Schritt davor' }); continue; }
    const out = saveMarkdown(st.doc, b);
    const befund = out.ok ? bereichsBefund(b.src, out.md, e) : 'ohneBereich';
    pruefung.push({ art: e.art, ok: out.ok, bereich: befund, info: befund === 'verletzt' || !out.ok ? JSON.stringify({ bereich: e.bereich, schritt: s, md: out.md.slice(0, 300) }) : undefined });
    // Gebiet des Schritts im Stand davor: Bereich, beim Nachbar-Wechsel samt Nachbar, sonst (Definition aufgelöst,
    // Fehler) die ganze Datei
    const [f, t0] = befund === 'ausserhalb' ? e.bereich! : befund === 'nachbarWechsel' ? [e.bereich![0], e.nachbar![1]] : [0, b.src.length];
    // Leerraum am Zeilenende direkt dahinter gehört zur Zeile des Bereichs (marked legt ihn ins Trennzeichen davor/danach)
    let t = t0;
    while (t < b.src.length && (b.src[t] === ' ' || b.src[t] === '\t')) t++;
    gs = gebietDazu(gs, f, t, out.md.length - b.src.length);
    kette = out.md;
    b = out.ok ? rebaseline(st.doc, out.text) : null;
  }
  if (schritte.length < 2) return null;
  return { st1: st, bereich: null, schritte, pruefung, kette, gebiete: gs.map(g => [g.o0, g.o1] as [number, number]) };
}

/** Ein 'X' in einen Textblock tippen; jedes zweite Mal in einen Nachbarblock des vorigen (enge Nachbarschaft). */
function tippeBuchstabe(st: EditorState, base: Baseline, r: (n: number) => number, letzter: number, merke: (i: number) => void): Edit | null {
  const tb = textbloecke(st.doc).filter(o => !inFallback(o) && o.node.type.name !== 'code_block' && o.node.content.size > 0);
  if (!tb.length) return null;
  let i = r(tb.length);
  if (letzter >= 0 && r(2) === 0) i = Math.min(tb.length - 1, Math.max(0, letzter + (r(2) ? 1 : -1) * (1 + r(2))));
  merke(i);
  const o = tb[i];
  const kand: number[] = [];
  let p = o.pos + 1;
  o.node.forEach(c => { if (c.isText && c.text!.length >= 2 && !c.marks.some(m => m.type.name === 'code' || m.type.name === 'link')) kand.push(p + 1 + r(c.text!.length - 1)); p += c.nodeSize; });
  if (!kand.length) return null;
  const b = bereichFuer(base, o.kette);
  return { art: 'folge_tippen', tr: st.tr.insertText('X', kand[r(kand.length)]), bereich: b?.fein ?? null, bereichTop: b?.top ?? null };
}

/** Nach Löschen/Verschieben: neu = orig[0,from) + M + X + orig[nachTo,…) mit beliebigem M (der bearbeitete Bereich) und X =
 *  der Nachbar-Block orig[nachFrom,nachTo), der nur den Listen-Marker am Zeilenanfang gewechselt hat oder als eingezäunter
 *  statt eingerückter Code dasteht. */
export function nurNachbarWechsel(orig: string, neu: string, [from, to]: [number, number], [nachFrom, nachTo]: [number, number]): boolean {
  if (to !== nachFrom || !neu.startsWith(orig.slice(0, from)) || !neu.endsWith(orig.slice(nachTo))) return false;
  const mitte = neu.slice(from, neu.length - (orig.length - nachTo));
  const alt = orig.slice(nachFrom, nachTo);
  const norm = (s: string) => s.replace(/^([ \t]*)[-*+](?=[ \t]|$)/gm, '$1-').replace(/^([ \t]*\d{1,9})[.)](?=[ \t]|$)/gm, '$1.');
  const x = mitte.slice(Math.max(0, mitte.length - alt.length));
  if (x !== alt && norm(x) === norm(alt) && (mitte.length === alt.length || mitte[mitte.length - alt.length - 1] === '\n')) return true;
  const a = loadMarkdown(alt).doc.firstChild;
  if (!a || a.type.name !== 'code_block' || a.attrs.fence !== 'indented') return false;
  const m = /(?:^|\n)((`{3,}|~{3,})[^\n]*\n[\s\S]*\n\2)$/.exec(mitte);
  const b = m ? loadMarkdown(m[1]).doc : null;
  return !!b && b.childCount === 1 && b.firstChild!.type.name === 'code_block' && b.firstChild!.textContent === a.textContent;
}

/** Ändert sich außerhalb von [from, to) kein Byte? (neu = orig[0,from) + X + orig[to,…)) */
export function nurImBereich(orig: string, neu: string, [from, to]: [number, number]): boolean {
  const rest = orig.length - to;
  return neu.length >= from + rest && neu.startsWith(orig.slice(0, from)) && neu.endsWith(orig.slice(to)) ;
}
