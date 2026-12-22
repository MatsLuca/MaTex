// Weiche Umbrüche (Etappe 5, Szene 10 der Vergleichsseite): ein '\n' im Absatz bleibt im Dokument (Datei-Treue, Zeilen-
// Patch), wird aber wie in Word als Leerzeichen gezeigt – der Absatz fließt in voller Breite. Dafür liegt jedes '\n' in einer
// Inline-Dekoration (.weich, white-space: normal in app.css); das Elternelement bleibt break-spaces. Harte Umbrüche
// (hard_break: zwei Leerzeichen, Backslash, <br>) bleiben sichtbare Zeilenwechsel.
//
// Durchsicht Runde 1: WebKit gleicht in white-space: normal Leerzeichen aus und ersetzt dabei das '\n' selbst durch U+00A0,
// sobald direkt daneben getippt oder gelöscht wird (gemessen: 'foo\nbar', Tippen am Anfang der 2. Zeile → 'foo\u00a0abar').
// Darum (1) beforeinput an einem '\n' abfangen und als Transaktion selbst ausführen, (2) was trotzdem durchkommt (IME,
// unbekannte Eingabearten) danach reparieren: ein verlorenes '\n' samt neuer NBSP wird wieder '\n' bzw. ' '.
// Durchsicht Runde 2: geprüft werden nur Transaktionen aus dem DOM-Lesen (readDOMChange) – externe Änderungen, Laden,
// Einfügen und Ablegen bringen ihr NBSP gewollt mit und dürfen nicht „repariert“ werden.
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import { ReplaceStep } from 'prosemirror-transform';
import type { Node as PMNode } from 'prosemirror-model';

export const weichSchluessel = new PluginKey<DecorationSet>('weich');
/** Meta für Transaktionen, deren Text gewollt ist (applyExternal); sie werden nie auf WebKits Muster geprüft. */
export const WEICH_EXTERN = 'weich-extern';
const offenSchluessel = new PluginKey<Bereich[]>('weich-offen');
const NBSP = '\u00a0';

/** Ein Bereich (im aktuellen Dokument), in dem WebKit k '\n' durch NBSP ersetzt hat. */
interface Bereich { von: number; bis: number; k: number }

/** Dekorationen für die '\n' eines Absatzes; pos = Position vor dem Absatz. */
function imAbsatz(block: PMNode, pos: number, out: Decoration[]) {
  if (block.type.name !== 'paragraph') return;
  block.forEach((c, o) => {
    if (!c.isText) return;
    const t = c.text!;
    for (let i = t.indexOf('\n'); i >= 0; i = t.indexOf('\n', i + 1)) {
      const p = pos + 1 + o + i;
      out.push(Decoration.inline(p, p + 1, { class: 'weich' }));
    }
  });
}

/** Dekorationen eines Textblocks nach out; pos = Position vor dem Block. */
export type ImBlock = (block: PMNode, pos: number, out: Decoration[]) => void;

export function blockDekorationen(doc: PMNode, imBlock: ImBlock): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((n, pos) => { if (n.isTextblock) { imBlock(n, pos, out); return false; } return !n.isAtom; });
  return DecorationSet.create(doc, out);
}
export const weicheDekorationen = (doc: PMNode) => blockDekorationen(doc, imAbsatz);

/** Nach einer Änderung nur die berührten Textblöcke neu bestimmen (Tippen in der Formelsammlung bleibt billig). */
export function nachziehen(tr: Transaction, alt: DecorationSet, imBlock: ImBlock = imAbsatz): DecorationSet {
  const doc = tr.doc;
  let set = alt.map(tr.mapping, doc);
  const maps = tr.mapping.maps;
  const bereiche: [number, number][] = [];
  maps.forEach((m, i) => m.forEach((_a, _b, von, bis) => {
    const rest = tr.mapping.slice(i + 1);
    bereiche.push([rest.map(von, -1), rest.map(bis, 1)]);
  }));
  const groesse = doc.content.size;
  for (const [a, b] of bereiche) {
    const von = Math.max(0, Math.min(a, b) - 1), bis = Math.min(groesse, Math.max(a, b) + 1);
    if (bis - von > groesse / 2) return blockDekorationen(doc, imBlock);   // großer Umbau (Laden, ganz()): einmal alles
    doc.nodesBetween(von, bis, (n, pos) => {
      if (!n.isTextblock) return !n.isAtom;
      set = set.remove(set.find(pos, pos + n.nodeSize));
      const out: Decoration[] = [];
      imBlock(n, pos, out);
      if (out.length) set = set.add(doc, out);
      return false;
    });
  }
  return set;
}

const zaehle = (s: string, c: string) => { let n = 0; for (const x of s) if (x === c) n++; return n; };
const OBJ = '\ufffc';

/** Liegt [von, bis] in einem Absatz und grenzt an ein '\n' oder enthält eins? */
export function amWeichen(doc: PMNode, von: number, bis: number): boolean {
  const $a = doc.resolve(von), $b = doc.resolve(bis);
  if (!$a.sameParent($b) || $a.parent.type.name !== 'paragraph') return false;
  const p = $a.parent, s = $a.start();
  return p.textBetween(Math.max(0, von - s - 1), Math.min(p.content.size, bis - s + 1), OBJ, OBJ).includes('\n');
}

/** Bereiche, in denen ein Schritt '\n' entfernt und dafür NBSP eingesetzt hat (Muster des WebKit-Ausgleichs). */
function verdaechtig(tr: Transaction): Bereich[] {
  const out: Bereich[] = [];
  tr.steps.forEach((st, i) => {
    if (!(st instanceof ReplaceStep)) return;
    const vor = tr.docs[i];
    const $a = vor.resolve(st.from);
    if (!$a.sameParent(vor.resolve(st.to)) || $a.parent.type.name !== 'paragraph') return;
    const alt = vor.textBetween(st.from, st.to, OBJ, OBJ);
    const neu = st.slice.content.textBetween(0, st.slice.content.size, OBJ, OBJ);
    const k = Math.min(zaehle(alt, '\n') - zaehle(neu, '\n'), zaehle(neu, NBSP) - zaehle(alt, NBSP));
    if (k <= 0 || zaehle(alt, NBSP) > 0) return;
    const rest = tr.mapping.slice(i + 1);
    out.push({ von: rest.map(st.from, -1), bis: rest.map(st.from + st.slice.size, 1), k });
  });
  return out;
}

/** Reparatur: in jedem Bereich die ersten k NBSP zurück zu '\n', weitere neue NBSP zu ' ' (Marken bleiben). */
function reparatur(s: EditorState, offen: Bereich[]): Transaction | null {
  const tr = s.tr;
  for (const b of offen) {
    let k = b.k;
    s.doc.nodesBetween(b.von, b.bis, (n, pos) => {
      if (!n.isText) return true;
      const t = n.text!;
      for (let i = 0; i < t.length; i++) {
        const p = pos + i;
        if (t[i] !== NBSP || p < b.von || p >= b.bis) continue;
        tr.replaceWith(p, p + 1, s.schema.text(k-- > 0 ? '\n' : ' ', n.marks));
      }
      return false;
    });
  }
  return tr.docChanged ? tr.setMeta(offenSchluessel, []) : null;
}

const EINFUEGEN = new Set(['insertText', 'insertReplacementText']);
const LOESCHEN = new Set(['deleteContentBackward', 'deleteContentForward', 'deleteWordBackward', 'deleteWordForward',
  'deleteSoftLineBackward', 'deleteSoftLineForward', 'deleteHardLineBackward', 'deleteHardLineForward', 'deleteByCut']);

/** beforeinput an einem weichen Umbruch selbst ausführen (WebKit würde das '\n' in NBSP verwandeln). */
function eingabe(view: EditorView, e: InputEvent): boolean {
  if (view.composing || !(EINFUEGEN.has(e.inputType) || LOESCHEN.has(e.inputType))) return false;
  const s = view.state;
  let von = s.selection.from, bis = s.selection.to;
  const r = e.getTargetRanges?.()[0];
  if (r) {
    try { von = view.posAtDOM(r.startContainer, r.startOffset); bis = view.posAtDOM(r.endContainer, r.endOffset); }
    catch { return false; }
    if (von > bis) [von, bis] = [bis, von];
  } else if (LOESCHEN.has(e.inputType)) return false;   // ohne Zielbereich: WebKit machen lassen, die Reparatur fängt es
  if (!amWeichen(s.doc, von, bis)) return false;
  if (LOESCHEN.has(e.inputType)) {
    if (von === bis) return false;
    e.preventDefault();
    view.dispatch(s.tr.delete(von, bis).scrollIntoView());
    return true;
  }
  const text = e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
  if (!text || /[\r\n]/.test(text)) return false;
  e.preventDefault();
  // Wie prosemirror-view beim Tastendruck: erst handleTextInput (Tippregeln, Tabellen), sonst einfach einfügen
  const deflt = () => view.state.tr.insertText(text, von, bis).scrollIntoView();
  if (!view.someProp('handleTextInput', f => f(view, von, bis, text, deflt))) view.dispatch(deflt());
  return true;
}

/** Kann tr WebKits Ausgleich enthalten? Nie bei externen, verlaufslosen, eingefügten oder abgelegten Transaktionen. */
function fremd(tr: Transaction): boolean {
  const ui = tr.getMeta('uiEvent');
  return !!tr.getMeta(WEICH_EXTERN) || tr.getMeta('addToHistory') === false || !!tr.getMeta('paste')
    || ui === 'paste' || ui === 'drop' || ui === 'cut';
}

type MitEingabe = EditorView & { input?: { domChangeCount?: number } };

export function weicheUmbrueche(): Plugin[] {
  let ansicht: EditorView | null = null;
  // readDOMChange zählt input.domChangeCount hoch und dispatcht gleich danach: nur die erste Transaktion nach einem
  // neuen Zählerstand stammt aus dem DOM. Ohne Ansicht (reine State-Tests) wird jede Transaktion geprüft.
  let gesehen = 0;
  const ausDom = () => {
    if (!ansicht) return true;
    const z = (ansicht as MitEingabe).input?.domChangeCount ?? 0;
    if (z === gesehen) return false;
    gesehen = z;
    return true;
  };
  const deko = new Plugin<DecorationSet>({
    key: weichSchluessel,
    state: {
      init: (_c, s) => weicheDekorationen(s.doc),
      apply: (tr, alt) => (tr.docChanged ? nachziehen(tr, alt) : alt),
    },
    props: { decorations: s => weichSchluessel.getState(s) },
  });
  const schutz = new Plugin<Bereich[]>({
    key: offenSchluessel,
    state: {
      init: () => [],
      apply(tr, alt) {
        const dom = ausDom();   // Zählerstand bei jeder Transaktion mitführen
        const m = tr.getMeta(offenSchluessel) as Bereich[] | undefined;
        if (m) return m;
        if (!tr.docChanged) return alt;
        const gemappt = alt.map(b => ({ ...b, von: tr.mapping.map(b.von, -1), bis: tr.mapping.map(b.bis, 1) }));
        if (!dom || fremd(tr)) return gemappt;
        const neu = verdaechtig(tr);
        return neu.length ? gemappt.concat(neu) : gemappt;
      },
    },
    // Während einer IME-Eingabe nicht eingreifen (würde die Komposition zerreißen); danach per compositionend nachholen
    appendTransaction: (_trs, _alt, s) => {
      const offen = offenSchluessel.getState(s)!;
      return offen.length && !ansicht?.composing ? reparatur(s, offen) : null;
    },
    view(v) { ansicht = v; gesehen = (v as MitEingabe).input?.domChangeCount ?? 0; return { destroy() { ansicht = null; } }; },
    props: {
      handleDOMEvents: {
        beforeinput: (v, e) => eingabe(v, e as InputEvent),
        compositionend: v => {
          setTimeout(() => {
            const offen = offenSchluessel.getState(v.state);
            if (v.composing || !offen?.length) return;
            v.dispatch(reparatur(v.state, offen) ?? v.state.tr.setMeta(offenSchluessel, []));
          }, 0);
          return false;
        },
      },
    },
  });
  return [deko, schutz];
}
