// Etappe 3A: Formeln im Editor. Inline- und Block-NodeViews (faul gezeichnet, KaTeX-HTML- und Größen-Zwischenspeicher),
// Formelfeld (Popover: LaTeX in Monospace, Live-KaTeX, Fehler), Tippregeln für alle Begrenzer, Befehle Formel/Formelblock.
// Alle Bearbeitungen sind ProseMirror-Transaktionen: ein Undo-Stapel; Begrenzer und Rohtext bleiben (Baseline, serMathe).
import { Plugin, PluginKey, NodeSelection, TextSelection, Selection, type EditorState, type Command, type Transaction } from 'prosemirror-state';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from 'prosemirror-model';
import { GapCursor } from 'prosemirror-gapcursor';
import type { EditorView, NodeView, NodeViewConstructor } from 'prosemirror-view';
import { InputRule, inputRules } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { schema } from '../schema';
import { kern } from '../kern';
import { typoAscii } from '../editor/befehle';
import { Faul, VERANKERT } from './faul';
import { serializeFresh } from '../markdown';

const N = schema.nodes;
const OBJ = '\u{fffc}';

// ---------------------------------------------------------------- Zwischenspeicher

/** LRU: gleiche Formeln ($x$, $t_s$) nur einmal rendern bzw. messen. */
export class LRU<V> {
  private m = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.m.get(k);
    if (v !== undefined) { this.m.delete(k); this.m.set(k, v); }
    return v;
  }
  set(k: string, v: V) {
    this.m.delete(k);
    this.m.set(k, v);
    if (this.m.size > this.max) this.m.delete(this.m.keys().next().value as string);
  }
  get size() { return this.m.size; }
}

const htmlCache = new LRU<string>(6000);
/** Gemessene Größe gezeichneter Formeln: Platzhalter bekommen sie, Zurückscrollen springt nicht. */
const groesse = new LRU<{ w: number; h: number }>(8000);

const schluessel = (tex: string, display: boolean) => (display ? 'D' : 'I') + tex;

export function katexHTML(tex: string, display: boolean): string {
  const k = schluessel(tex, display);
  let h = htmlCache.get(k);
  if (h === undefined) { h = kern().renderKatex(tex, display); htmlCache.set(k, h); }
  return h;
}

/** Fehlertext aus KaTeX-HTML (KaTeX: .katex-error mit title; Kern: .math-error). */
function fehlerAus(el: HTMLElement): string {
  const e = el.querySelector('.katex-error, .math-error') as HTMLElement | null;
  return e ? (e.getAttribute('title') || 'Fehler in der Formel').replace(/^KaTeX parse error: /, '') : '';
}

// ---------------------------------------------------------------- Stil (eigenes <style>, app.css bleibt unberührt)

const STIL = [
  '.mk .pm-math-inline[data-faul] { color: var(--mk-dim); font: .84em/1 var(--mk-font-mono); }',
  '.mk .pm-math-inline[data-faul][data-mass] { display: inline-block; vertical-align: bottom; }',
  '.mk .math-block, .mk .pm-math-inline { cursor: pointer; }',
  '.mk .math-block:hover, .mk .pm-math-inline:hover { background: var(--mk-ground); }',
  '.mk .pm-leer-formel { color: var(--mk-dim); font: .9em var(--mk-font-body); }',
  '.mk .math-block.pm-leer-formel { padding: .8em 0; text-align: center; }',
  '.pm-formel { position: absolute; z-index: 30; box-sizing: border-box; width: min(560px, calc(100vw - 32px)); padding: 7px;',
  '  background: var(--mk-bg); border: .5px solid var(--mk-faint); border-radius: 10px; box-shadow: 0 6px 24px rgba(0,0,0,.16);',
  '  font: 11.5px/1.35 -apple-system, system-ui, sans-serif; color: var(--mk-dim); }',
  '.pm-formel textarea { display: block; width: 100%; box-sizing: border-box; margin: 0; resize: none; outline: none; border: 0;',
  '  border-radius: 6px; padding: 6px 8px; font: 13px/1.5 var(--mk-font-mono); color: var(--mk-fg); background: var(--mk-code-bg);',
  '  white-space: pre-wrap; overflow-wrap: anywhere; overflow: auto; tab-size: 4; }',   // lange Formeln umbrechen sichtbar (Etappe 5)
  '.pm-formel-vorschau { color: var(--mk-fg); padding: 6px 4px 0; max-height: 38vh; overflow: auto; font-size: 15px; }',
  '.pm-formel-vorschau:empty { display: none; }',
  '.pm-formel-vorschau .katex-display { margin: .3em 0; }',
  '.pm-formel-vorschau { counter-reset: katexEqnNo mmlEqnNo; }',
  '.pm-formel-fehler { color: #e5534b; padding: 4px 4px 0; }',
  '.pm-formel-fehler:empty { display: none; }',
  '.pm-formel-tipp { padding: 5px 4px 0; opacity: .85; }',
].join('\n');

let stilDa = false;
export function stil() {
  if (stilDa || typeof document === 'undefined') return;
  stilDa = true;
  const s = document.createElement('style');
  s.id = 'mk-formeln';
  // Ohne Scroll-Verankerung des Browsers gleicht Faul selbst aus; dann darf der Browser nicht zusätzlich verschieben
  s.textContent = STIL + (VERANKERT ? '' : '\nhtml { overflow-anchor: none; }');
  document.head.appendChild(s);
}

// ---------------------------------------------------------------- NodeViews

/** Grobe Höhe eines noch nicht gezeichneten Formelblocks (px): Zeilen zählen, Brüche und Summen etwas höher. */
function blockSchaetzung(tex: string): number {
  const zeilen = (tex.match(/\\\\/g) || []).length + 1;
  return Math.round(58 + (zeilen - 1) * 27 + (/\\d?frac|\\sum|\\int|\\begin\{[pbvB]?matrix/.test(tex) ? 14 : 0));
}

/** Wie viele automatische Gleichungsnummern KaTeX für diesen Block vergibt (align, gather, equation …; ohne Stern,
 *  abzüglich \nonumber, \notag, \tag). Platzhalter zählen sie per CSS-Zähler mit, sonst stimmten die Nummern
 *  späterer Formeln erst, wenn alles darüber gezeichnet ist. */
export function autoNummern(tex: string): number {
  let n = 0;
  for (const m of tex.matchAll(/\\begin\{(align|gather|alignat|flalign|equation|multline)\}([\s\S]*?)\\end\{\1\}/g)) {
    const zeilen = m[1] === 'equation' || m[1] === 'multline' ? 1 : m[2].split(/\\\\/).filter(z => z.trim()).length;
    const ohne = (m[2].match(/\\(?:nonumber|notag|tag\*?)(?![a-zA-Z])/g) || []).length;
    n += Math.max(0, zeilen - ohne);
  }
  return n;
}

export function matheAnsichten(faul: Faul): Record<string, NodeViewConstructor> {
  stil();

  function ansicht(node: PMNode, block: boolean): NodeView {
    const dom = document.createElement(block ? 'div' : 'span');
    dom.className = block ? 'math-block pm-atom' : 'pm-math-inline pm-atom';
    dom.contentEditable = 'false';
    dom.setAttribute('spellcheck', 'false');
    let aktuell = node;
    let gezeichnet = false;
    const display = () => block || aktuell.attrs.delim === '$$';
    const tex = () => String(aktuell.attrs.tex);

    const zeichne = () => {
      gezeichnet = true;
      delete dom.dataset.faul; delete dom.dataset.mass;
      dom.style.minHeight = ''; dom.style.width = ''; dom.style.height = ''; dom.style.counterIncrement = '';
      const t = tex();
      if (!t.trim()) { dom.classList.add('pm-leer-formel'); dom.textContent = block ? 'Leere Formel' : ' Formel '; dom.title = ''; return; }
      dom.classList.remove('pm-leer-formel');
      dom.innerHTML = katexHTML(t, display());
      dom.title = fehlerAus(dom);
    };
    const gemessen = () => {
      if (!dom.isConnected || !tex().trim()) return;
      const k = schluessel(tex(), display());
      if (block) { groesse.set(k, { w: 0, h: dom.offsetHeight }); return; }
      const r = dom.getClientRects();
      if (r.length === 1) groesse.set(k, { w: r[0].width, h: r[0].height });
    };
    const platzhalter = () => {
      gezeichnet = false;
      dom.dataset.faul = '';
      const g = groesse.get(schluessel(tex(), display()));
      if (block) {
        dom.textContent = '';
        dom.style.minHeight = (g ? g.h : blockSchaetzung(tex())) + 'px';
        const z = autoNummern(tex());
        if (z) dom.style.counterIncrement = 'katexEqnNo ' + z;
      } else if (g) {
        dom.dataset.mass = '';
        dom.textContent = '';
        dom.style.width = g.w + 'px'; dom.style.height = g.h + 'px';
      } else {
        // Leer: billigstes erstes Layout; gezeichnet wird ohnehin 800 px bevor die Formel ins Fenster kommt
        dom.textContent = '';
      }
    };
    const ziel = { el: dom, zeichne, gemessen };
    if (faul.faul) { platzhalter(); faul.anmelden(ziel); } else zeichne();

    return {
      dom,
      update(n) {
        if (n.type !== aktuell.type) return false;
        const gleich = n.attrs.tex === aktuell.attrs.tex && n.attrs.delim === aktuell.attrs.delim;
        aktuell = n;
        if (gleich) return true;
        // Geänderte Formel: steht sie schon, sofort neu zeichnen, sonst Platzhalter mit neuer Größe
        if (gezeichnet) { zeichne(); gemessen(); } else platzhalter();
        return true;
      },
      ignoreMutation: () => true,
      destroy() { faul.abmelden(ziel); },
    };
  }

  return {
    math_inline: node => ansicht(node, false),
    math_block: node => ansicht(node, true),
  };
}

// ---------------------------------------------------------------- Formelfeld (Popover)

export interface FeldArt {
  /** Attribut mit dem Quelltext. */
  attr: 'tex' | 'code';
  /** Mehrzeilig: Enter = neue Zeile; ⌘Enter, Esc, ↓ in der letzten Zeile verlassen. */
  mehrzeilig: boolean;
  /** Vorschau zeichnen; liefert Fehlertext oder ''. */
  vorschau(el: HTMLElement, text: string, node: PMNode): string | Promise<string>;
  /** Weitere Attribute aus dem neuen Text (z. B. envName). */
  attrs?(text: string, node: PMNode): Record<string, unknown>;
  tipp: string;
  /** Enter verlässt das Feld statt einer neuen Zeile (Mermaid: Cursor in einer Knoten- oder Kantenbeschriftung). */
  enterFertig?(text: string, cursor: number): boolean;
  /** Vorschau entprellen (ms), z. B. Mermaid. */
  verzoegerung?: number;
  /** Attribute für neuen Text samt Prüfung, ob er so speicherbar ist (Formeln: Begrenzer wählen). */
  wahl?(doc: PMNode, pos: number, node: PMNode, text: string, ur: string): Wahl;
}

// ---------------------------------------------------------------- Begrenzer, die den Text tragen

export interface Wahl {
  attrs: Record<string, unknown>;
  /** Text lässt sich mit keinem passenden Begrenzer speichern (Feld zeigt das; das Sichern hielte den Block an). */
  fehler: string;
  /** Begrenzer gewechselt, damit der Text speicherbar bleibt. */
  hinweis: string;
}

const ZEICHEN: Record<string, string> = { '$': '$…$', '\\(': '\\(…\\)', '$$': '$$…$$', '\\[': '\\[…\\]', env: '\\begin{…}…\\end{…}', fence: '\x60\x60\x60math' };
/** Ausweich-Begrenzer, wenn der ursprüngliche den Text nicht trägt (gleiche Darstellung: inline bleibt inline). */
const AUSWEICH_INLINE: Record<string, string[]> = { '$': ['\\('], '\\(': ['$'], '$$': [] };
const AUSWEICH_BLOCK: Record<string, string[]> = { env: ['$$', '\\['], '$$': ['\\['], '\\[': ['$$'], fence: ['$$', '\\['] };

/** Prüf-Dokument, klein genug für jeden Anschlag: der Pfad von oben bis zur Formel, jeder Vorfahr nur mit dem Kind auf dem
 *  Pfad (Listenpunkt zusätzlich mit seinem ersten Kind, sonst schriebe er sich anders; Tabelle mit Kopf- und eigener Zeile).
 *  Inline-Formeln mit ihrem ganzen Textblock (Nachbarn zählen: $x$5 ist keine Formel). Der ganze Top-Level-Block wäre
 *  genauer, kostet bei langen Listen aber bis zu Sekunden je Anschlag. */
function pruefDoc(doc: PMNode, pos: number): PMNode {
  const $p = doc.resolve(pos);
  const n = doc.nodeAt(pos)!;
  let innen: PMNode = n.isInline ? $p.parent : n;
  for (let d = n.isInline ? $p.depth - 1 : $p.depth; d >= 1; d--) {
    const a = $p.node(d);
    const rolle = a.type.spec.tableRole;
    if (rolle === 'row') continue;   // Zeile bleibt ganz (siehe Tabelle)
    if (rolle === 'cell' || rolle === 'header_cell') { innen = $p.node(d - 1); continue; }
    if (rolle === 'table') { const kopf = a.firstChild!; innen = a.copy(Fragment.from(kopf === innen ? [innen] : [kopf, innen])); continue; }
    const erstes = a.firstChild!, kind = d < $p.depth ? $p.node(d + 1) : n;
    innen = a.copy(Fragment.from(a.type.name === 'list_item' && erstes !== kind && erstes.isTextblock ? [erstes, innen] : [innen]));
  }
  return doc.copy(Fragment.from(innen));
}

/** Wie beim Sichern: frisch schreiben und mit dem Schreib-Prüfer zurücklesen. */
function speicherbar(doc: PMNode, pos: number): boolean {
  try { return serializeFresh(pruefDoc(doc, pos)).ok; } catch { /* Umfeld nicht nachbaubar: Formel allein */ }
  try {
    const n = doc.nodeAt(pos)!;
    return serializeFresh(N.doc.create(null, n.isInline ? N.paragraph.create(null, n.mark([])) : n)).ok;
  } catch { return true; }
}

/** Formelfeld: neuen Text übernehmen. Trägt der ursprüngliche Begrenzer ihn nicht ($ im TeX, \\ am Ende, \\) in \\(…\\),
 *  \\begin/\\end passen nicht), wird auf einen tragenden gewechselt; sonst meldet das Feld den Fehler. */
export function formelWahl(doc: PMNode, pos: number, node: PMNode, text: string, ur: string): Wahl {
  const block = node.type === N.math_block;
  const tex = block ? text : text.replace(/\r?\n/g, ' ');
  const kandidaten = [ur, node.attrs.delim as string, ...((block ? AUSWEICH_BLOCK : AUSWEICH_INLINE)[ur] || [])]
    .filter((d, i, a) => a.indexOf(d) === i);
  const attrsFuer = (d: string): Record<string, unknown> => {
    const a: Record<string, unknown> = { tex, delim: d };
    if (block) {
      if (tex.includes('\n')) a.multiline = true;
      if (d === 'env') { const m = /^\s*\\begin\{([a-zA-Z*]+)\}/.exec(tex); if (m) a.envName = m[1]; }
    }
    return a;
  };
  if (!tex.trim()) return { attrs: attrsFuer(ur === 'env' ? '$$' : ur), fehler: '', hinweis: '' };
  for (const d of kandidaten) {
    const a = attrsFuer(d);
    const n2 = node.type.create({ ...node.attrs, ...a }, null, node.marks);
    if (speicherbar(doc.replace(pos, pos + node.nodeSize, new Slice(Fragment.from(n2), 0, 0)), pos)) return { attrs: a, fehler: '', hinweis: d === ur ? '' : 'Wird als ' + ZEICHEN[d] + ' gespeichert.' };
  }
  const grund = ur === 'env' ? '\\begin{…} und \\end{…} müssen zusammenpassen'
    : block ? 'der Text enthält den Schluss-Begrenzer'
    : 'Formel ohne $ am Rand, ohne \\ am Ende, ohne \\) im Text';
  return { attrs: attrsFuer(ur), fehler: 'So nicht speicherbar (' + grund + ').', hinweis: '' };
}

const FELDER = new Map<string, FeldArt>();
export function feldArt(typ: string, art: FeldArt) { FELDER.set(typ, art); }

feldArt('math_inline', {
  attr: 'tex', mehrzeilig: false,
  vorschau(el, t, n) { if (!t.trim()) { el.textContent = ''; return ''; } el.innerHTML = katexHTML(t, n.attrs.delim === '$$'); return fehlerAus(el); },
  wahl: formelWahl,
  tipp: 'Enter oder Esc: fertig · ⌘Z nimmt zurück',
});
feldArt('math_block', {
  attr: 'tex', mehrzeilig: true,
  vorschau(el, t) { if (!t.trim()) { el.textContent = ''; return ''; } el.innerHTML = katexHTML(t, true); return fehlerAus(el); },
  wahl: formelWahl,
  tipp: 'Enter: neue Zeile · ⌘Enter oder Esc: fertig · ⌘Z nimmt zurück',
});

interface FeldZustand { /** Feld fokussieren, sobald es steht (Zähler). */ fokus: number }
export const feldSchluessel = new PluginKey<FeldZustand>('formelfeld');

/** Transaktion soll das Feld der gewählten Formel öffnen und ihm die Tastatur geben. */
export function mitFokus(tr: Transaction): Transaction { return tr.setMeta(feldSchluessel, { fokus: true }); }

/** Hat das Formelfeld gerade die Tastatur? (exec soll den Fokus dann nicht in den Editor ziehen.) */
export function feldHatFokus(): boolean {
  const a = typeof document !== 'undefined' ? document.activeElement : null;
  return !!a && !!(a as HTMLElement).closest?.('.pm-formel');
}

function gewaehlt(state: EditorState): { pos: number; node: PMNode; art: FeldArt } | null {
  const s = state.selection;
  if (!(s instanceof NodeSelection)) return null;
  const art = FELDER.get(s.node.type.name);
  return art ? { pos: s.from, node: s.node, art } : null;
}

/** Cursor neben einer Stelle zwischen Blöcken: angrenzender Textblock, sonst Lückencursor (nie die nächste Formel wählen). */
function neben($z: ResolvedPos, dir: -1 | 1): Selection {
  const doc = $z.doc;
  if ($z.parent.inlineContent) return TextSelection.create(doc, $z.pos);
  const nb = dir > 0 ? $z.nodeAfter : $z.nodeBefore;
  if (nb && nb.isTextblock) return TextSelection.create(doc, dir > 0 ? $z.pos + 1 : $z.pos - 1);
  const zu = (n: PMNode | null) => !n || n.isAtom || !!n.type.spec.isolating;
  if (zu($z.nodeBefore) && zu($z.nodeAfter) && $z.parent.type.spec.content !== undefined) return new GapCursor($z);
  return Selection.findFrom($z, dir, true) ?? Selection.near($z, dir);
}

class Feld {
  dom: HTMLDivElement;
  ta: HTMLTextAreaElement;
  vor: HTMLDivElement;
  fehler: HTMLDivElement;
  tipp: HTMLDivElement;
  pos = -1;
  typ = '';
  fokusGesehen = 0;
  vorUhr: ReturnType<typeof setTimeout> | null = null;
  /** Begrenzer beim Öffnen: wird bevorzugt, sobald er den Text wieder trägt. */
  ur = '';
  /** Aus der Begrenzer-Wahl: nicht speicherbar bzw. Begrenzer gewechselt. */
  speicherFehler = '';
  wahlHinweis = '';
  private katexFehler = '';
  private letzte: { pos: number; typ: string } | null = null;

  constructor(private view: EditorView) {
    stil();
    this.dom = document.createElement('div');
    this.dom.className = 'pm-formel';
    this.dom.style.display = 'none';
    this.ta = document.createElement('textarea');
    for (const [k, v] of [['spellcheck', 'false'], ['autocorrect', 'off'], ['autocapitalize', 'off'], ['autocomplete', 'off'], ['aria-label', 'LaTeX']]) this.ta.setAttribute(k, v);
    this.vor = document.createElement('div'); this.vor.className = 'pm-formel-vorschau';
    this.fehler = document.createElement('div'); this.fehler.className = 'pm-formel-fehler';
    this.tipp = document.createElement('div'); this.tipp.className = 'pm-formel-tipp';
    this.dom.append(this.ta, this.vor, this.fehler, this.tipp);
    this.dom.addEventListener('mousedown', e => e.stopPropagation());
    this.ta.addEventListener('input', () => this.eingabe());
    this.ta.addEventListener('keydown', e => this.taste(e));
    this.ta.addEventListener('blur', () => setTimeout(() => this.verlassen(), 0));
    document.body.appendChild(this.dom);
  }

  offen() { return this.dom.style.display !== 'none'; }

  update(state: EditorState) {
    const g = gewaehlt(state);
    if (!g) { this.schliessen(); return; }
    const neu = !this.offen() || g.pos !== this.pos || g.node.type.name !== this.typ;
    this.pos = g.pos; this.typ = g.node.type.name;
    if (neu) { this.ur = String(g.node.attrs.delim ?? ''); this.speicherFehler = ''; this.wahlHinweis = ''; }
    const text = String(g.node.attrs[g.art.attr]);
    if (neu || text !== this.ta.value) {
      // Von außen geändert (Öffnen, ⌘Z): Text übernehmen, Cursor so nah wie möglich
      const c = Math.min(this.ta.selectionStart ?? text.length, text.length);
      this.ta.value = text;
      if (!neu) this.ta.setSelectionRange(c, c);
      this.zeilen(g.art);
      this.vorschau(g.art, g.node, true);
    }
    this.tipp.textContent = (this.wahlHinweis ? this.wahlHinweis + ' · ' : '') + g.art.tipp;
    this.dom.style.display = '';
    this.lage();
    const f = feldSchluessel.getState(state);
    if (f && f.fokus !== this.fokusGesehen) {
      this.fokusGesehen = f.fokus;
      this.fokus(g.art.mehrzeilig ? this.mitteZeile(text) : text.length);
    }
  }

  /** Bei \begin{x}…\end{x}: Cursor in die leere Zeile zwischen Kopf und Schluss. */
  private mitteZeile(t: string): number {
    const m = /^\\begin\{[^}]*\}\n/.exec(t);
    return m && t.slice(m[0].length).startsWith('\n\\end{') ? m[0].length : t.length;
  }

  fokus(c?: number) {
    this.ta.focus({ preventScroll: true });
    if (c !== undefined) this.ta.setSelectionRange(c, c);
    this.lage(true);
  }

  private zeilen(art: FeldArt) {
    const n = this.ta.value.split('\n').length;
    this.ta.rows = art.mehrzeilig ? Math.min(16, Math.max(3, n + 1)) : Math.min(6, Math.max(1, n));
  }

  private vorschau(art: FeldArt, node: PMNode, sofort = false) {
    const los = () => {
      this.vorUhr = null;
      const r = art.vorschau(this.vor, this.ta.value, node);
      if (typeof r === 'string') { this.katexFehler = r; this.zeigeFehler(); }
      else r.then(t => { this.katexFehler = t; this.zeigeFehler(); this.lage(); }, () => {});
    };
    if (this.vorUhr) clearTimeout(this.vorUhr);
    if (art.verzoegerung && !sofort) this.vorUhr = setTimeout(los, art.verzoegerung);
    else los();
  }

  private zeigeFehler() {
    this.fehler.textContent = [this.speicherFehler, this.katexFehler].filter(Boolean).join(' · ');
  }

  /** Feld unter die Formel legen (passt es nicht, darüber). */
  lage(insBild = false) {
    if (!this.offen()) return;
    const d = this.view.nodeDOM(this.pos) as HTMLElement | null;
    if (!d || !d.getBoundingClientRect) return;
    const r = d.getBoundingClientRect();
    const b = this.dom.offsetWidth || 560, h = this.dom.offsetHeight || 120;
    const x = Math.max(12, Math.min(r.left, innerWidth - b - 12));
    let y = r.bottom + 6;
    if (y + h > innerHeight - 8 && r.top - h - 6 > 8) y = r.top - h - 6;
    this.dom.style.left = (x + scrollX) + 'px';
    this.dom.style.top = (y + scrollY) + 'px';
    if (insBild) {
      if (y + h > innerHeight) scrollBy(0, y + h - innerHeight + 12);
      else if (y < 0) scrollBy(0, y - 12);
    }
  }

  private eingabe() {
    const g = gewaehlt(this.view.state);
    if (!g) return;
    let v = this.ta.value;
    // Inline-Formel: eine Zeile (eingefügte Zeilenumbrüche werden Leerzeichen, Cursor bleibt)
    if (!g.art.mehrzeilig && /[\r\n]/.test(v)) {
      const c = this.ta.selectionStart;
      v = v.replace(/\r?\n|\r/g, ' ');
      this.ta.value = v;
      this.ta.setSelectionRange(c, c);
    }
    this.zeilen(g.art);
    const w = g.art.wahl?.(this.view.state.doc, g.pos, g.node, v, this.ur || String(g.node.attrs.delim ?? ''));
    this.speicherFehler = w ? w.fehler : '';
    this.wahlHinweis = w ? w.hinweis : '';
    this.vorschau(g.art, g.node);
    this.zeigeFehler();
    const attrs: Record<string, unknown> = w ? w.attrs : { [g.art.attr]: v, ...(g.art.attrs?.(v, g.node) || {}) };
    const tr = this.view.state.tr;
    for (const [k, x] of Object.entries(attrs)) if (g.node.attrs[k] !== x) tr.setNodeAttribute(g.pos, k, x);
    if (tr.docChanged) this.view.dispatch(tr);
    else this.tipp.textContent = (this.wahlHinweis ? this.wahlHinweis + ' · ' : '') + g.art.tipp;
  }

  private taste(e: KeyboardEvent) {
    const g = gewaehlt(this.view.state);
    if (!g || e.isComposing) return;
    const ta = this.ta;
    const amEnde = ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length;
    const amAnfang = ta.selectionStart === 0 && ta.selectionEnd === 0;
    const letzteZeile = !ta.value.slice(ta.selectionEnd).includes('\n');
    const ersteZeile = !ta.value.slice(0, ta.selectionStart).includes('\n');
    let raus: -1 | 1 | 0 = 0;
    if (e.key === 'Escape') raus = 1;
    else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !g.art.mehrzeilig)) raus = 1;
    else if (e.key === 'Enter' && !e.shiftKey && ta.selectionStart === ta.selectionEnd && g.art.enterFertig?.(ta.value, ta.selectionStart)) raus = 1;
    else if (e.key === 'ArrowDown' && letzteZeile && !e.shiftKey) raus = 1;
    else if (e.key === 'ArrowUp' && ersteZeile && !e.shiftKey) raus = -1;
    else if (e.key === 'ArrowRight' && amEnde && !g.art.mehrzeilig && !e.shiftKey) raus = 1;
    else if (e.key === 'ArrowLeft' && amAnfang && !g.art.mehrzeilig && !e.shiftKey) raus = -1;
    else if (e.key === 'Tab' && g.art.mehrzeilig && !e.shiftKey && !e.metaKey) {
      e.preventDefault();
      ta.setRangeText('\t', ta.selectionStart, ta.selectionEnd, 'end');
      this.eingabe();
      return;
    }
    if (!raus) return;
    e.preventDefault();
    this.hinaus(raus);
  }

  /** Feld verlassen: Cursor hinter (1) bzw. vor (-1) die Formel; eine leere Formel entfällt. */
  hinaus(dir: -1 | 1) {
    const v = this.view;
    const g = gewaehlt(v.state);
    if (!g) { v.focus(); return; }
    const tr = v.state.tr;
    const leer = !String(g.node.attrs[g.art.attr]).trim();
    let ziel = dir > 0 ? g.pos + g.node.nodeSize : g.pos;
    if (leer) { tr.delete(g.pos, g.pos + g.node.nodeSize); ziel = g.pos; }
    const $z = tr.doc.resolve(Math.min(ziel, tr.doc.content.size));
    tr.setSelection(neben($z, dir)).scrollIntoView();
    this.letzte = null;
    v.dispatch(tr);
    v.focus();
  }

  /** Fokus ging woandershin: leere Formel entfernen, sobald sie nicht mehr gewählt ist. */
  private verlassen() {
    if (feldHatFokus()) return;
    this.leereEntfernen();
  }

  private leereEntfernen() {
    const l = this.letzte;
    if (!l) return;
    const v = this.view;
    const n = v.state.doc.nodeAt(l.pos);
    const art = FELDER.get(l.typ);
    const s = v.state.selection;
    if (s instanceof NodeSelection && s.from === l.pos) return;
    this.letzte = null;
    if (!n || !art || n.type.name !== l.typ || String(n.attrs[art.attr]).trim()) return;
    v.dispatch(v.state.tr.delete(l.pos, l.pos + n.nodeSize).setMeta('addToHistory', false));
  }

  schliessen() {
    if (!this.offen()) return;
    this.letzte = this.pos >= 0 ? { pos: this.pos, typ: this.typ } : null;
    this.dom.style.display = 'none';
    this.pos = -1; this.typ = '';
    if (this.vorUhr) { clearTimeout(this.vorUhr); this.vorUhr = null; }
    setTimeout(() => this.leereEntfernen(), 0);
  }

  destroy() { this.dom.remove(); }
}

// ---------------------------------------------------------------- Plugin (Feld, Klick, Tasten)

let zaehler = 0;

export function formelPlugin(faul: Faul): Plugin {
  return new Plugin<FeldZustand>({
    key: feldSchluessel,
    state: {
      init: () => { faul.zahlen.zustand = performance.now(); return { fokus: 0 }; },
      apply: (tr, alt) => (tr.getMeta(feldSchluessel)?.fokus ? { fokus: ++zaehler } : alt),
    },
    view(view) {
      faul.wurzel = view.dom;
      const feld = new Feld(view);
      // Neu geladen: was im Fenster steht, gleich zeichnen (erste Seite fertig, bevor der Editor „gerendert“ meldet)
      faul.sofort();
      feld.update(view.state);
      const neuLage = () => feld.lage();
      addEventListener('resize', neuLage);
      return {
        update(v) { faul.wurzel = v.dom; feld.update(v.state); },
        destroy() { removeEventListener('resize', neuLage); feld.destroy(); },
      };
    },
    props: {
      // Klick auf eine Formel: wählen und Feld mit Tastatur öffnen
      handleClickOn(view, _pos, node, nodePos, _e, direkt) {
        if (!direkt || !FELDER.has(node.type.name) || !view.editable) return false;
        view.dispatch(mitFokus(view.state.tr.setSelection(NodeSelection.create(view.state.doc, nodePos))));
        return true;
      },
      handleKeyDown(view, e) {
        const g = gewaehlt(view.state);
        if (!g || e.metaKey || e.ctrlKey || e.isComposing) return false;
        // Formel gewählt: Enter öffnet das Feld; ein Zeichen kommt ans Ende des Quelltexts (statt die Formel zu ersetzen)
        if (e.key === 'Enter') { e.preventDefault(); view.dispatch(mitFokus(view.state.tr)); return true; }
        if (e.key.length === 1 && !e.altKey) {
          e.preventDefault();
          const t = String(g.node.attrs[g.art.attr]) + e.key;
          const tr = view.state.tr;
          const w = g.art.wahl?.(view.state.doc, g.pos, g.node, t, String(g.node.attrs.delim ?? ''));
          for (const [k, x] of Object.entries(w ? w.attrs : { [g.art.attr]: t })) if (g.node.attrs[k] !== x) tr.setNodeAttribute(g.pos, k, x);
          view.dispatch(mitFokus(tr));
          return true;
        }
        return false;
      },
    },
  });
}

// ---------------------------------------------------------------- Tippregeln

/** Pandoc-Regel aus kern.js (mathInlineDollar): kein Leerraum innen an den Rändern, kein \ vor dem Schluss. */
const DOLLAR = /^\$(?!\s)((?:\\.|[^\$\n\\])+?)(?<![\s\\])\$$/;

function imCode(state: EditorState, pos: number): boolean {
  const $p = state.doc.resolve(pos);
  return !!$p.parent.type.spec.code || $p.marks().some(m => m.type === schema.marks.code);
}

/** Formel-Regel: m[1] ist der Inhalt, m[0] beginnt mit höchstens einem Zeichen vor dem Anfangs-Begrenzer. */
function formelRegel(re: RegExp, bau: (tex: string, ganzerAbsatz: boolean, zelle: boolean) => PMNode | null, pruefe?: (tex: string) => boolean): InputRule {
  return new InputRule(re, (state, m, start, end) => {
    // Systemersetzung zugleich mit dem Schluss-Zeichen: Treffer kürzer als der Text im Dokument → nicht anwenden
    if (m[0].length - (end - start) !== 1) return null;
    const roh = m[1];
    if (roh.includes(OBJ) || imCode(state, start)) return null;
    const vor = m[0].search(/[$\\]/);   // Zeichen vor dem Anfangs-Begrenzer (bleibt stehen)
    const von = start + Math.max(0, vor);
    // Verbindlich (VERTRAEGE, Etappe 2 · Tipphilfen): Systemersetzungen im TeX zurücknehmen
    const tex = typoAscii(roh);
    if (pruefe && !pruefe(tex)) return null;
    const $v = state.doc.resolve(von);
    // In einer Tabellenzelle gibt es keine Blockformel (VERTRAEGE, Etappe 3B): dort Inline-$$
    const rolle = $v.depth > 0 ? $v.node(-1).type.spec.tableRole : null;
    const zelle = rolle === 'cell' || rolle === 'header_cell';
    const ganz = !zelle && $v.parent.type === N.paragraph && $v.parentOffset === 0 && end === $v.end();
    const n = bau(tex, ganz, zelle && $v.parentOffset === 0 && end === $v.end());
    if (!n) return null;
    if (n.isBlock) {
      const tr = state.tr.replaceWith($v.before(), $v.after(), n);
      const nach = $v.before() + n.nodeSize;
      if (!tr.doc.resolve(nach).nodeAfter?.isTextblock) tr.insert(nach, N.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, nach + 1));
      return tr;
    }
    return state.tr.replaceWith(von, end, n.mark($v.marks()));
  });
}

export const FORMEL_REGELN: InputRule[] = [
  // $$…$$: allein im Absatz → Blockformel (eine Zeile), sonst Inline-$$
  formelRegel(/(?:^|[^$\\])\$\$([^$\n]*[^$\s][^$\n]*)\$\$$/, (tex, ganz) =>
    ganz ? N.math_block.create({ tex: tex.trim(), delim: '$$', multiline: false }) : N.math_inline.create({ tex: tex.trim(), delim: '$$' })),
  // $…$ nach der Pandoc-Regel aus kern.js („$5 und $“ bleibt Text: Leerzeichen vor dem Schluss)
  formelRegel(/(?:^|[^$\\])\$([^\s$](?:[^$\n]*[^\s$\\])?)\$$/, tex => N.math_inline.create({ tex, delim: '$' }),
    tex => DOLLAR.test('$' + tex + '$')),
  // \(…\)
  formelRegel(/(?:^|[^\\])\\\(((?:(?!\\[()]).)+)\\\)$/, tex => (tex.trim() ? N.math_inline.create({ tex, delim: '\\(' }) : null)),
  // \[…\] in einer Zeile, allein im Absatz → Blockformel
  formelRegel(/^\\\[((?:(?!\\[[\]]).)+)\\\]$/, (tex, ganz, zelle) => (!tex.trim() ? null
    : ganz ? N.math_block.create({ tex: tex.trim(), delim: '\\[', multiline: false })
    : zelle ? N.math_inline.create({ tex: tex.trim(), delim: '$$' }) : null)),
];

export function formelTippregeln() {
  return inputRules({ rules: FORMEL_REGELN });
}

const ZAUN_MERMAID = /^(\x60{3}|~~~)mermaid$/;

/** Enter in einem Absatz, der nur aus $$, \[, \begin{name} oder einem Mermaid-Zaun besteht: leerer Block mit offenem Feld. */
export const blockEnter: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parent.type !== N.paragraph || $cursor.parentOffset !== $cursor.parent.content.size) return false;
  const t = $cursor.parent.textContent.replace(/[ \t]+$/, '');
  let n: PMNode | null = null;
  if (t === '$$') n = N.math_block.create({ tex: '', delim: '$$', multiline: true });
  else if (t === '\\[') n = N.math_block.create({ tex: '', delim: '\\[', multiline: true });
  else {
    const m = /^\\begin\{([a-zA-Z]+\*?)\}$/.exec(t);
    if (m) n = N.math_block.create({ tex: '\\begin{' + m[1] + '}\n\n\\end{' + m[1] + '}', delim: 'env', envName: m[1], multiline: true });
    else if (ZAUN_MERMAID.test(t)) n = N.mermaid_block.create({ code: '', fence: t.slice(0, 3), fenceLen: 3 });
  }
  if (!n) return false;
  if (!dispatch) return true;
  const tr = state.tr.replaceWith($cursor.before(), $cursor.after(), n);
  tr.setSelection(NodeSelection.create(tr.doc, $cursor.before()));
  dispatch(mitFokus(tr).scrollIntoView());
  return true;
};

export function formelTasten() {
  return keymap({ Enter: blockEnter });
}

// ---------------------------------------------------------------- Befehle (Format-Menü: Formel ⌘L, Formelblock ⇧⌘L, Vertrag C6)

/** Formel einfügen bzw. aus markiertem Text machen; das Feld öffnet sich mit der Tastatur. */
export function formelBefehl(block: boolean): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    if (sel instanceof NodeSelection && FELDER.has(sel.node.type.name)) { dispatch?.(mitFokus(state.tr)); return true; }
    if (!(sel instanceof TextSelection)) return false;
    const $f = sel.$from;
    if ($f.parent.type.spec.code || !$f.parent.inlineContent || !$f.sameParent(sel.$to)) return false;
    const tex = typoAscii(state.doc.textBetween(sel.from, sel.to, '\n', '')).trim();
    if (!dispatch) return true;
    const tr = state.tr;
    if (!block) {
      tr.replaceWith(sel.from, sel.to, N.math_inline.create({ tex, delim: '$' }).mark($f.marks()));
      // Markierter Text mit $ oder \ am Ende: Begrenzer, der ihn trägt
      const w = formelWahl(tr.doc, sel.from, tr.doc.nodeAt(sel.from)!, tex, '$');
      for (const [k, x] of Object.entries(w.attrs)) if (tr.doc.nodeAt(sel.from)!.attrs[k] !== x) tr.setNodeAttribute(sel.from, k, x);
      tr.setSelection(NodeSelection.create(tr.doc, sel.from));
      dispatch(mitFokus(tr).scrollIntoView());
      return true;
    }
    const n = N.math_block.create({ tex, delim: '$$', multiline: true });
    const ganz = $f.parentOffset === 0 && sel.to === $f.end();
    if ($f.parent.type === N.paragraph && (ganz || $f.parent.content.size === 0)) {
      tr.replaceWith($f.before(), $f.after(), n);
      tr.setSelection(NodeSelection.create(tr.doc, $f.before()));
    } else {
      // Textblock an der Auswahl teilen, Block dazwischen
      tr.delete(sel.from, sel.to).split(sel.from);
      tr.insert(sel.from + 1, n);
      tr.setSelection(NodeSelection.create(tr.doc, sel.from + 1));
    }
    dispatch(mitFokus(tr).scrollIntoView());
    return true;
  };
}
