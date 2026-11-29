// Befehle (exec aus dem Format-Menü), Tippregeln und Tastenbelegung des Editors.
// Format-Kürzel (⌘B, ⌥⌘1 …) bindet das Menü (Vertrag C6) und seit der ersten Probe zusätzlich editor.ts (formatTasten);
// die Keymap hier kennt Enter, Tab, Rückschritt, Esc usw.
import { EditorState, Selection, TextSelection, NodeSelection, AllSelection, type Command, type Transaction } from 'prosemirror-state';
import { liftTarget } from 'prosemirror-transform';
import type { Node as PMNode, NodeType, ResolvedPos, MarkType, Attrs } from 'prosemirror-model';
import {
  toggleMark, setBlockType, wrapIn, lift, chainCommands, newlineInCode, createParagraphNear, liftEmptyBlock, splitBlock,
} from 'prosemirror-commands';
import { wrapInList, splitListItem, liftListItem, sinkListItem } from 'prosemirror-schema-list';
import { inputRules, wrappingInputRule, textblockTypeInputRule, InputRule, undoInputRule } from 'prosemirror-inputrules';
import { undo, redo } from 'prosemirror-history';
import { schema, type SourceMeta } from '../schema';

const N = schema.nodes, M = schema.marks;

/** Konventionen der Datei für neu angelegte Blöcke (aus SourceMeta). */
export interface Konvention { bulletMarker: SourceMeta['bulletMarker']; codeFence: SourceMeta['codeFence'] }
export const STANDARD: Konvention = { bulletMarker: '-', codeFence: '```' };

/** Nächster Vorfahr eines Typs (Tiefe) oder -1. */
function vorfahr($p: ResolvedPos, pred: (n: PMNode) => boolean): number {
  for (let d = $p.depth; d > 0; d--) if (pred($p.node(d))) return d;
  return -1;
}
const istListe = (n: PMNode) => n.type === N.bullet_list || n.type === N.ordered_list;

// ---------------------------------------------------------------- Überschriften

export function ueberschrift(level: number): Command {
  return level <= 0 ? setBlockType(N.paragraph) : setBlockType(N.heading, { level: Math.min(6, level), style: 'atx' });
}

/** Rückschritt am Anfang einer Überschrift macht sie zum Absatz (Neon-Plan 5, Szene 5). */
const ueberschriftZuAbsatz: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parentOffset > 0 || $cursor.parent.type !== N.heading) return false;
  return setBlockType(N.paragraph)(state, dispatch);
};

// ---------------------------------------------------------------- Listen

/** Aufzählung / nummerierte Liste / Aufgabenliste umschalten. */
export function liste(art: 'bullet' | 'ordered' | 'task', k: Konvention): Command {
  return (state, dispatch) => {
    const { $from, $to } = state.selection;
    const typ = art === 'ordered' ? N.ordered_list : N.bullet_list;
    const d = vorfahr($from, istListe);
    if (d > 0) {
      const lst = $from.node(d), pos = $from.before(d);
      const itemD = d + 1;
      if (art === 'task') {
        // in einer Liste: Häkchen an den markierten Punkten an- bzw. ausschalten
        const item = $from.node(itemD);
        const an = item.attrs.checked === null;
        if (!dispatch) return true;
        const tr = state.tr;
        if (lst.type !== N.bullet_list) tr.setNodeMarkup(pos, N.bullet_list, { marker: k.bulletMarker, tight: lst.attrs.tight, indent: lst.attrs.indent });
        state.doc.nodesBetween($from.pos, $to.pos, (n, p) => {
          if (n.type === N.list_item && state.doc.resolve(p).depth === d) tr.setNodeMarkup(p, null, { ...n.attrs, checked: an ? false : null });
          return n.type !== N.list_item;
        });
        dispatch(tr.scrollIntoView());
        return true;
      }
      const hatHaken = (() => { let h = false; lst.forEach(c => { if (c.attrs.checked !== null) h = true; }); return h; })();
      if (lst.type === typ && !hatHaken) return liftListItem(N.list_item)(state, dispatch);
      if (!dispatch) return true;
      const tr = state.tr;
      const attrs = typ === N.ordered_list ? { start: 1, delim: '.', tight: lst.attrs.tight, indent: lst.attrs.indent } : { marker: k.bulletMarker, tight: lst.attrs.tight, indent: lst.attrs.indent };
      tr.setNodeMarkup(pos, typ, attrs);
      lst.forEach((c, o) => { if (c.attrs.checked !== null) tr.setNodeMarkup(pos + 1 + o, null, { ...c.attrs, checked: null }); });
      dispatch(tr.scrollIntoView());
      return true;
    }
    const attrs: Attrs = typ === N.ordered_list ? { start: 1, delim: '.', tight: true } : { marker: k.bulletMarker, tight: true };
    if (art !== 'task') return wrapInList(typ, attrs)(state, dispatch);
    let tr: Transaction | null = null;
    if (!wrapInList(typ, attrs)(state, t => { tr = t; })) return false;
    if (!dispatch) return true;
    const t = tr as unknown as Transaction;
    const von = t.mapping.map($from.pos), bis = t.mapping.map($to.pos);
    t.doc.nodesBetween(von, bis, (n, p) => { if (n.type === N.list_item && n.attrs.checked === null) t.setNodeMarkup(p, null, { ...n.attrs, checked: false }); return true; });
    dispatch(t.scrollIntoView());
    return true;
  };
}

/** Rückschritt am Anfang eines Absatzes in einer Liste (wie Typora/Notion, erste Probe 29.11.):
 *  - erster Absatz eines Punkts: Punkt eine Ebene herausheben (oberste Ebene → normaler Absatz hinter der Liste),
 *  - weiterer Absatz eines Punkts (eingerückt, ohne Aufzählungszeichen): ganz aus der Liste an den linken Rand.
 *  Ohne diese Regel verband ProseMirrors joinBackward den Absatz mit dem Punkt davor – er blieb eingerückt. */
export const listenRueckschritt: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parentOffset > 0 || !$cursor.parent.isTextblock || $cursor.parent.type.spec.code) return false;
  const d = $cursor.depth - 1;
  if (d < 1 || $cursor.node(d).type !== N.list_item) return false;
  if ($cursor.index(d) === 0) return liftListItem(N.list_item)(state, dispatch);
  if (!dispatch) return true;
  const tr = state.tr;
  // Absatz so oft heben, bis kein Listenpunkt mehr um ihn liegt (prosemirror-transform teilt Punkt und Liste dabei)
  for (let i = 0; i < 12; i++) {
    const $p = tr.doc.resolve(tr.mapping.map($cursor.pos));
    if (vorfahr($p, n => n.type === N.list_item) < 0) break;
    const r = $p.blockRange();
    const ziel = r && liftTarget(r);
    if (!r || ziel == null) break;
    tr.lift(r, ziel);
  }
  if (!tr.docChanged) return false;
  dispatch(tr.scrollIntoView());
  return true;
};

/** Rückschritt am Anfang eines Absatzes direkt hinter einer Liste: Text an den letzten Punkt anhängen (wie Typora).
 *  Der Standard (joinBackward) machte daraus einen eingerückten zweiten Absatz im letzten Punkt. */
export const anListeAnhaengen: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parentOffset > 0 || $cursor.parent.type !== N.paragraph) return false;
  const d = $cursor.depth;
  const i = $cursor.index(d - 1);
  if (i === 0) return false;
  const vor = $cursor.node(d - 1).child(i - 1);
  if (!istListe(vor)) return false;
  const $ende = Selection.near(state.doc.resolve($cursor.before(d)), -1).$head;
  const tb = $ende.parent;
  if (!tb.isTextblock || tb.type.spec.code || $ende.parentOffset !== tb.content.size || $ende.pos >= $cursor.pos) return false;
  if (!dispatch) return true;
  const inhalt = $cursor.parent.content;
  const tr = state.tr.delete($cursor.before(d), $cursor.after(d));
  tr.insert($ende.pos, inhalt);
  tr.setSelection(TextSelection.create(tr.doc, $ende.pos));
  dispatch(tr.scrollIntoView());
  return true;
};

/** Esc ohne offenes Feld (erste Probe): gewählter Knoten → Cursor dahinter; sonst Schreibcursor ausblenden (Editor gibt den
 *  Fokus ab, Auswahl und Lesestelle bleiben im Zustand; Klick oder Tippen setzt ihn wieder). */
export const escRaus: Command = (state, dispatch, view) => {
  const sel = state.selection;
  if (sel instanceof NodeSelection) {
    dispatch?.(state.tr.setSelection(Selection.near(state.doc.resolve(sel.to), 1)).scrollIntoView());
    return true;
  }
  if (view && dispatch) {
    (view.dom as HTMLElement).blur();
    const ds = typeof getSelection === 'function' ? getSelection() : null;
    if (ds && ds.rangeCount && view.dom.contains(ds.anchorNode)) ds.removeAllRanges();
  }
  return true;
};

/** Enter im Listenpunkt: neuer Punkt; in einer Aufgabenliste ein offener Punkt. */
const punktTeilen: Command = (state, dispatch) => {
  const { $from } = state.selection;
  const d = vorfahr($from, n => n.type === N.list_item);
  if (d < 0) return false;
  const item = $from.node(d);
  return splitListItem(N.list_item, item.attrs.checked === null ? undefined : { checked: false })(state, dispatch);
};

// ---------------------------------------------------------------- Blöcke

const umschalten = (typ: NodeType, attrs?: Attrs): Command => (state, dispatch) => {
  const { $from } = state.selection;
  if (vorfahr($from, n => n.type === typ) > 0) return lift(state, dispatch);
  return wrapIn(typ, attrs)(state, dispatch);
};

function codeBlock(k: Konvention): Command {
  return (state, dispatch) => {
    if (state.selection.$from.parent.type === N.code_block) return setBlockType(N.paragraph)(state, dispatch);
    return setBlockType(N.code_block, { lang: '', info: '', fence: k.codeFence, fenceLen: 3 })(state, dispatch);
  };
}

const trennlinie: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return false;
  if (!dispatch) return true;
  const hr = N.horizontal_rule.create({ marker: '---' });
  const leer = $from.parent.content.size === 0 && $from.parent.type === N.paragraph;
  const tr = state.tr;
  if (leer) {
    tr.replaceWith($from.before(), $from.after(), [hr, N.paragraph.create()]);
    tr.setSelection(TextSelection.create(tr.doc, $from.before() + hr.nodeSize + 1));
  } else {
    const nach = $from.after();
    tr.insert(nach, [hr, N.paragraph.create()]);
    tr.setSelection(TextSelection.create(tr.doc, nach + hr.nodeSize + 1));
  }
  dispatch(tr.scrollIntoView());
  return true;
};

/** Formel aus markiertem Text (Etappe 2: ohne Popover; das baut Welle 3A). Ohne Auswahl: false (Piepton). */
const formel = (block: boolean): Command => (state, dispatch) => {
  const { from, to, empty } = state.selection;
  if (empty || !(state.selection instanceof TextSelection)) return false;
  const tex = state.doc.textBetween(from, to, '\n');
  if (!tex.trim()) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  if (block) {
    const $f = state.selection.$from;
    if ($f.parent.type === N.paragraph && $f.parentOffset === 0 && to === $f.end() && $f.sameParent(state.selection.$to)) {
      tr.replaceWith($f.before(), $f.after(), N.math_block.create({ tex, delim: '$$' }));
    } else tr.replaceSelectionWith(N.math_block.create({ tex, delim: '$$' }));
  } else tr.replaceSelectionWith(N.math_inline.create({ tex, delim: '$' }), false);
  dispatch(tr.scrollIntoView());
  return true;
};

/** Reiner Text einsetzen (⇧⌘V): Zeilen werden Absätze, nichts wird als Markdown gelesen. */
export function einfachEinsetzen(text: string): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const { $from } = state.selection;
    if ($from.parent.type.spec.code) { dispatch(state.tr.insertText(text).scrollIntoView()); return true; }
    const zeilen = text.replace(/\r\n?/g, '\n').split('\n');
    const tr = state.tr;
    if (zeilen.length === 1) { dispatch(tr.insertText(zeilen[0]).scrollIntoView()); return true; }
    tr.deleteSelection();
    zeilen.forEach((z, i) => {
      if (i > 0) tr.split(tr.selection.from);
      if (z) tr.insertText(z);
    });
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Alle exec-Befehle (Vertrag C). 'link' öffnet das Link-Feld und kommt deshalb aus editor.ts. */
export function befehl(cmd: string, arg: unknown, k: Konvention): Command | null {
  switch (cmd) {
    case 'undo': return undo;
    case 'redo': return redo;
    case 'bold': return toggleMark(M.strong);
    case 'italic': return toggleMark(M.em);
    case 'strike': return toggleMark(M.strike);
    case 'code': return toggleMark(M.code);
    case 'mathInline': return formel(false);
    case 'mathBlock': return formel(true);
    case 'heading': return ueberschrift(Number(arg) || 0);
    case 'bulletList': return liste('bullet', k);
    case 'orderedList': return liste('ordered', k);
    case 'taskList': return liste('task', k);
    case 'blockquote': return umschalten(N.blockquote);
    case 'codeBlock': return codeBlock(k);
    case 'horizontalRule': return trennlinie;
    case 'pastePlain': return einfachEinsetzen(String(arg ?? ''));
    case 'selectAll': return (state, dispatch) => { dispatch?.(state.tr.setSelection(new AllSelection(state.doc))); return true; };
    default: return null; // 'table' kommt mit Welle 3B
  }
}

// ---------------------------------------------------------------- Tippregeln

/** Systemersetzung (intelligente Anführungszeichen und Gedankenstriche) zurück zu dem, was getippt wurde.
 *  Für Code und TeX: dort ist „ “ ‚ ‘ — – fast immer eine Ersetzung von " ' -- -. Verbindlich für die Formel-Tippregel
 *  aus Etappe 3A (VERTRAEGE.md, Etappe 2 · Tipphilfen). */
export function typoAscii(s: string): string {
  return s.replace(/[„“”«»]/g, '"').replace(/[‚‘’‹›]/g, "'").replace(/—/g, '--').replace(/–/g, '-');
}

function markRegel(re: RegExp, typ: MarkType, L: number, ascii = false): InputRule {
  return new InputRule(re, (state, m, start, end) => {
    const inhalt = m[1];
    // Treffer und Dokument müssen gleich lang sein. Ersetzt WebKit beim Tippen des Schluss-Markers zugleich „--“ durch „—“,
    // ist der Treffer kürzer als der Text im Dokument – dann nicht anwenden (sonst fiele ein Zeichen weg).
    if (m[0].length - (end - start) !== 1) return null;
    const vor = m[0].length - inhalt.length - 2 * L;   // Leerzeichen/Klammer vor dem Marker bleibt
    const mStart = start + vor;
    const textEnde = mStart + L + inhalt.length;
    const tr = state.tr;
    // Schluss-Marker (der zuletzt getippte steht noch nicht im Dokument) und Anfangs-Marker entfernen
    if (textEnde < end) tr.delete(textEnde, end);
    tr.delete(mStart, mStart + L);
    tr.addMark(mStart, mStart + inhalt.length, typ.create());
    if (ascii) {
      // Code: Ersetzungen der Systemeinstellung im Inhalt zurücknehmen (von hinten, Längen ändern sich bei —)
      const txt = tr.doc.textBetween(mStart, mStart + inhalt.length, null, '\u{fffc}');
      for (let i = txt.length - 1; i >= 0; i--) {
        const z = typoAscii(txt[i]);
        if (z !== txt[i]) tr.insertText(z, mStart + i, mStart + i + 1);
      }
    }
    tr.removeStoredMark(typ);
    return tr;
  });
}

export function tippregeln(k: Konvention) {
  const regeln: InputRule[] = [
    textblockTypeInputRule(/^(#{1,6})\s$/, N.heading, m => ({ level: m[1].length, style: 'atx' })),
    wrappingInputRule(/^\s{0,3}>\s$/, N.blockquote),
    wrappingInputRule(/^(\d{1,9})([.)])\s$/, N.ordered_list, m => ({ start: +m[1], delim: m[2], tight: true }),
      (m, node) => node.childCount + node.attrs.start === +m[1]),
    wrappingInputRule(/^\s{0,3}([-+*])\s$/, N.bullet_list, m => ({ marker: m[1] || k.bulletMarker, tight: true })),
    // [ ] oder [x] am Anfang eines Punkts (auch direkt nach „- “) macht ihn zur Aufgabe
    new InputRule(/^\[([ xX])\]\s$/, (state, m, start, end) => {
      const $s = state.doc.resolve(start);
      if ($s.parent.type !== N.paragraph || $s.parentOffset !== 0) return null;
      const d = $s.depth - 1;
      const tr = state.tr.delete(start, end);
      const haken = m[1] !== ' ';
      if (d > 0 && $s.node(d).type === N.list_item && $s.index(d) === 0) {
        const item = $s.node(d);
        if (item.attrs.checked !== null) return null;
        tr.setNodeMarkup($s.before(d), null, { ...item.attrs, checked: haken });
        return tr;
      }
      const range = tr.doc.resolve(tr.mapping.map(start)).blockRange();
      if (!range) return null;
      const st = EditorState.create({ doc: tr.doc, selection: TextSelection.create(tr.doc, tr.mapping.map(start)) });
      let w: Transaction | null = null;
      if (!wrapInList(N.bullet_list, { marker: k.bulletMarker, tight: true })(st, t => { w = t; })) return null;
      const wt = w as unknown as Transaction;
      for (const s of wt.steps) tr.step(s);
      const p = tr.mapping.map(start);
      const $p = tr.doc.resolve(p);
      for (let dd = $p.depth; dd > 0; dd--) if ($p.node(dd).type === N.list_item) { tr.setNodeMarkup($p.before(dd), null, { ...$p.node(dd).attrs, checked: haken }); break; }
      return tr;
    }),
    textblockTypeInputRule(/^(```|~~~)([\w+#-]*)\s$/, N.code_block, m => ({ lang: m[2] || '', info: m[2] || '', fence: m[1], fenceLen: 3 })),
    // ---, *** oder ___ allein im Absatz → Trennlinie
    new InputRule(/^([-*_])\1\1$/, (state, m, start) => {
      const $s = state.doc.resolve(start);
      if ($s.parent.type !== N.paragraph || $s.parentOffset !== 0 || $s.parent.content.size !== 2) return null;
      const hr = N.horizontal_rule.create({ marker: m[1].repeat(3) });
      const tr = state.tr.replaceWith($s.before(), $s.after(), [hr, N.paragraph.create()]);
      tr.setSelection(TextSelection.create(tr.doc, $s.before() + hr.nodeSize + 1));
      return tr;
    }),
    markRegel(/(?:^|[\s(])\*\*([^*\s](?:[^*]*[^*\s])?)\*\*$/, M.strong, 2),
    markRegel(/(?:^|[\s(])`([^`\s](?:[^`]*[^`\s])?)`$/, M.code, 1, true),
  ];
  return inputRules({ rules: regeln });
}

// ---------------------------------------------------------------- Tasten

/** Enter in einem Absatz, der nur aus ```lang besteht: Code-Block (Tippregel greift nur mit Leerzeichen). */
const zaunEnter: Command = (state, dispatch) => {
  const { $cursor } = state.selection as TextSelection;
  if (!$cursor || $cursor.parent.type !== N.paragraph) return false;
  const m = /^(```|~~~)([\w+#-]*)$/.exec($cursor.parent.textContent);
  if (!m || $cursor.parentOffset !== $cursor.parent.content.size) return false;
  if (!dispatch) return true;
  const tr = state.tr.replaceWith($cursor.before(), $cursor.after(), N.code_block.create({ lang: m[2], info: m[2], fence: m[1], fenceLen: 3 }));
  tr.setSelection(TextSelection.create(tr.doc, $cursor.before() + 1));
  dispatch(tr.scrollIntoView());
  return true;
};

const harterUmbruch: Command = (state, dispatch) => {
  const { $from } = state.selection;
  if ($from.parent.type.spec.code) return false;
  if (!$from.parent.inlineContent) return false;
  dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create({ style: 'backslash' })).scrollIntoView());
  return true;
};

const tabImCode: Command = (state, dispatch) => {
  if (!state.selection.$from.parent.type.spec.code) return false;
  dispatch?.(state.tr.insertText('\t').scrollIntoView());
  return true;
};

/** Tab ohne Ziel schlucken: sonst springt WebKit aus dem Editor heraus. */
const schlucken: Command = () => true;

/** Blöcke/Inline-Knoten mit Inhalt, die (noch) nicht im Editor bearbeitbar sind: Rückschritt/Entf wählt sie erst. */
export const ERST_WAEHLEN = new Set(['math_inline', 'raw_html_inline', 'math_block', 'mermaid_block', 'raw_html_block', 'table',
  'frontmatter', 'link_def', 'raw_markdown_fallback']);

/** Rückschritt (-1) bzw. Entf (1) direkt neben einer Formel, Tabelle, HTML …: erster Druck wählt sie (NodeSelection),
 *  erst der zweite löscht – wie bei Word/Typora kein versehentlicher Verlust. */
export function atomErstWaehlen(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    if (!(sel instanceof TextSelection) || !sel.empty) return false;
    const $c = sel.$from;
    const waehle = (pos: number) => { dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, pos)).scrollIntoView()); return true; };
    // Inline: Formel/HTML direkt vor bzw. hinter dem Cursor
    const inl = dir < 0 ? $c.nodeBefore : $c.nodeAfter;
    if (inl) return ERST_WAEHLEN.has(inl.type.name) ? waehle(dir < 0 ? $c.pos - inl.nodeSize : $c.pos) : false;
    // Block: Cursor am Rand eines nicht leeren Textblocks, Nachbar auf derselben Ebene ist atomar.
    // (Leerer Absatz: der Standard löscht nur den Absatz und wählt den Block – nichts geht verloren.)
    if (!$c.parent.isTextblock || $c.parent.content.size === 0) return false;
    const d = $c.depth;
    const eltern = $c.node(d - 1), i = $c.index(d - 1);
    const j = i + dir;
    if (j < 0 || j >= eltern.childCount) return false;
    const nb = eltern.child(j);
    if (!ERST_WAEHLEN.has(nb.type.name)) return false;
    return waehle(dir < 0 ? $c.before(d) - nb.nodeSize : $c.after(d));
  };
}

export function tasten(): Record<string, Command> {
  return {
    'Enter': chainCommands(newlineInCode, zaunEnter, punktTeilen, createParagraphNear, liftEmptyBlock, splitBlock),
    'Shift-Enter': harterUmbruch,
    'Backspace': chainCommands(undoInputRule, ueberschriftZuAbsatz, listenRueckschritt, anListeAnhaengen, atomErstWaehlen(-1)),
    'Delete': atomErstWaehlen(1),
    'Ctrl-h': chainCommands(undoInputRule, ueberschriftZuAbsatz, listenRueckschritt, anListeAnhaengen, atomErstWaehlen(-1)),
    'Escape': escRaus,
    'Ctrl-d': atomErstWaehlen(1),
    'Tab': chainCommands(tabImCode, sinkListItem(N.list_item), schlucken),
    'Shift-Tab': chainCommands(liftListItem(N.list_item), schlucken),
  };
}

/** Auswahl in einem atomar gezeigten Block (Tabelle, Etappe 2) → ganzen Block wählen. */
export function atomareAuswahl(state: EditorState, atomar: Set<string>): Transaction | null {
  const sel = state.selection;
  if (sel instanceof NodeSelection) return null;
  for (const $p of [sel.$from, sel.$to]) {
    for (let d = 1; d <= $p.depth; d++) {
      if (atomar.has($p.node(d).type.name)) {
        const pos = $p.before(d);
        return state.tr.setSelection(NodeSelection.create(state.doc, pos));
      }
    }
  }
  return null;
}
