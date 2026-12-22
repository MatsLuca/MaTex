// Etappe 3B: Tabellen im Editor (prosemirror-tables) – GFM-Schutz, Zell-Navigation, schwebende Leiste, Formeln in Zellen.
// Gespeichert wird über src/markdown (serTabelle, Pipe-Escaping); hier wird nur dafür gesorgt, dass der Baum GFM bleibt.
import { Plugin, PluginKey, TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from 'prosemirror-model';
import { AttrStep, Mapping, ReplaceStep, ReplaceAroundStep } from 'prosemirror-transform';
import { isHistoryTransaction } from 'prosemirror-history';
import type { EditorView, NodeViewConstructor } from 'prosemirror-view';
import { keymap } from 'prosemirror-keymap';
import {
  tableEditing, isInTable, selectedRect, goToNextCell, addRow, addRowBefore, addRowAfter, addColumnBefore, addColumnAfter,
  deleteRow, deleteColumn, deleteTable, TableMap, CellSelection,
} from 'prosemirror-tables';
import { schema, type CellAlign } from '../schema';

const N = schema.nodes;

// ---------------------------------------------------------------- Formeln in Zellen

/** TeX für eine Formel in einer Tabellenzelle. GFM teilt Zellen an jedem `|` mit gerader Zahl Backslashes davor und macht
 *  aus `\\|` ein `|` – ein `|` mit ungerader Backslash-Folge davor (TeX-Norm `\\|`) ist in einer Zelle nicht schreibbar.
 *  Gleichwertig in KaTeX: `\\Vert`. Alle anderen `|` maskiert der Serializer (`$|x|$` → `$\\|x\\|$`). */
export function zellTex(tex: string): string {
  return tex.replace(/\\+\|/g, (m: string, off: number, s: string) => {
    const k = m.length - 1;
    if (k % 2 === 0) return m;
    const nach = s[off + m.length];
    return '\\'.repeat(k - 1) + '\\Vert' + (nach !== undefined && /[A-Za-z]/.test(nach) ? ' ' : '');
  });
}

// ---------------------------------------------------------------- GFM-Schutz

/** Positionen aller Tabellen, die eine der Transaktionen berührt hat (im Dokument nach allen Transaktionen). */
function beruehrteTabellen(trs: readonly Transaction[], doc: PMNode): number[] {
  const bereiche: [number, number][] = [];
  trs.forEach((tr, i) => {
    if (!tr.docChanged) return;
    const spaeter = (p: number, seite: number) => {
      for (let t = i + 1; t < trs.length; t++) p = trs[t].mapping.map(p, seite);
      return p;
    };
    tr.steps.forEach((step, j) => {
      const rest = tr.mapping.slice(j + 1);
      if (step instanceof AttrStep) {
        const p = spaeter(rest.map(step.pos, 1), 1);
        bereiche.push([p, p + 1]);
        return;
      }
      tr.mapping.maps[j].forEach((_a, _b, ns, ne) => bereiche.push([spaeter(rest.map(ns, -1), -1), spaeter(rest.map(ne, 1), 1)]));
    });
  });
  const tabs = new Set<number>();
  const max = doc.content.size;
  for (const [a0, b0] of bereiche) {
    const a = Math.max(0, Math.min(a0, max)), b = Math.max(a, Math.min(b0, max));
    for (const p of [a, b]) {
      const $p = doc.resolve(p);
      for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === N.table) { tabs.add($p.before(d)); break; }
    }
    if (b > a) doc.nodesBetween(a, b, (n, pos) => {
      if (n.type === N.table) { tabs.add(pos); return false; }
      return !n.isTextblock;
    });
  }
  return [...tabs].sort((x, y) => x - y);
}

/** Verstößt eine Tabelle gegen GFM (verbundene Zellen)? */
function hatSpannen(table: PMNode): boolean {
  let ja = false;
  table.forEach(row => row.forEach(c => { if (c.attrs.colspan !== 1 || c.attrs.rowspan !== 1) ja = true; }));
  return ja;
}

/** Ausrichtung je Spalte. Ausdrücklich (ausrichten, Undo/Redo): aus der Kopfzeile. Sonst ersetzt eine Kopfzelle ohne
 *  Ausrichtung nichts: ProseMirror baut angeschnittene Kopfzellen neu (Auswahl von vor der Tabelle hinein) und
 *  addRowBefore legt eine neue Kopfzeile ohne an. Dann gilt die Kopfzeile der alten Tabelle (gleiche Spaltenzahl),
 *  sonst die erste Datenzelle der Spalte mit Ausrichtung. */
function spaltenAusrichtung(table: PMNode, ausdruecklich: boolean, alt: PMNode | null): CellAlign[] {
  const align: CellAlign[] = [];
  table.firstChild?.forEach(c => align.push((c.attrs.align ?? null) as CellAlign));
  if (ausdruecklich) return align;
  const altKopf = alt && alt.firstChild && alt.firstChild.childCount === align.length ? alt.firstChild : null;
  return align.map((a, c) => {
    if (a !== null) return a;
    const v = altKopf?.child(c).attrs.align ?? null;
    if (v !== null) return v as CellAlign;
    for (let r = 1; r < table.childCount; r++) {
      const d = table.child(r).maybeChild(c)?.attrs.align ?? null;
      if (d !== null) return d as CellAlign;
    }
    return null;
  });
}

/** Erste Zeile Kopfzellen, sonst Datenzellen; Ausrichtung je Spalte (spaltenAusrichtung); keine Spaltenbreiten; TeX schreibbar. */
function normalisieren(tr: Transaction, pos: number, table: PMNode, align: CellAlign[]): void {
  let rp = pos + 1;
  table.forEach((row, _o, r) => {
    let cp = rp + 1;
    row.forEach((cell, _o2, c) => {
      const typ = r === 0 ? N.table_header : N.table_cell;
      const al = c < align.length ? align[c] : null;
      if (cell.type !== typ || (cell.attrs.align ?? null) !== al || cell.attrs.colwidth !== null) {
        tr.setNodeMarkup(cp, typ, { ...cell.attrs, align: al, colwidth: null });
      }
      cell.descendants((n, p) => {
        if (n.type === N.math_inline) {
          const t = zellTex(String(n.attrs.tex));
          if (t !== n.attrs.tex) tr.setNodeMarkup(cp + 1 + p, undefined, { ...n.attrs, tex: t });
        }
        return !n.isLeaf;
      });
      cp += cell.nodeSize;
    });
    rp += row.nodeSize;
  });
}

/** Verbundene Zellen aus eingefügtem HTML auflösen (fixTables füllt fehlende Zellen auf). */
function ohneSpannen(f: Fragment): Fragment {
  const out: PMNode[] = [];
  f.forEach(n => {
    if (n.type === N.table_cell || n.type === N.table_header) {
      out.push(n.type.create({ ...n.attrs, colspan: 1, rowspan: 1, colwidth: null }, ohneSpannen(n.content), n.marks));
    } else out.push(n.isLeaf ? n : n.copy(ohneSpannen(n.content)));
  });
  return Fragment.from(out);
}

/** Tiefe der Zelle um $p oder -1. */
function zellTiefe($p: ResolvedPos): number {
  for (let d = $p.depth; d > 0; d--) { const t = $p.node(d).type; if (t === N.table_cell || t === N.table_header) return d; }
  return -1;
}

/** Ein Schritt innerhalb einer Zelle darf die Tabelle nicht umbauen. Sonst „passt“ ProseMirror Blöcke ein, indem es Zelle,
 *  Zeile und Tabelle schließt und dahinter neu öffnet – die Tabelle zerfällt in zwei (z. B. Blockformel-Tippregel oder
 *  Einfügen mehrerer Absätze in eine Zelle). */
function zerbrichtTabelle(tr: Transaction): boolean {
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i];
    if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) continue;
    const vor = tr.docs[i];
    const nach = i + 1 < tr.docs.length ? tr.docs[i + 1] : tr.doc;
    // Jedes Ende des Schritts, das in einer Zelle liegt: dessen Tabelle behält Zeilen, Zellen je Zeile und ihren Platz
    for (const p of [step.from, step.to]) {
      const $p = vor.resolve(p);
      const d = zellTiefe($p);
      if (d < 0) continue;
      const tabPos = $p.before(d - 2), tab = $p.node(d - 2);
      const p2 = step.getMap().map(tabPos, -1);
      const neu = p2 <= nach.content.size ? nach.nodeAt(p2) : null;
      if (!neu || neu.type !== N.table || neu.childCount !== tab.childCount) return true;
      let gleich = true;
      neu.forEach((r, _o, k) => { if (r.childCount !== tab.child(k).childCount) gleich = false; });
      if (!gleich || nach.resolve(p2).parent.childCount !== vor.resolve(tabPos).parent.childCount) return true;
    }
  }
  return false;
}

/** Eingefügtes in eine Zelle: alles als Inline-Inhalt eines Absatzes (Blöcke und Zeilen durch <br>, Zellen durch Leerzeichen),
 *  Blockformeln als Inline-`$$`. Eine GFM-Zelle kann nur eine Zeile Inline-Text halten. */
export function flachFuerZelle(slice: Slice): Slice {
  const out: PMNode[] = [];
  let trenner: '' | ' ' | 'br' = '';
  const trenne = (t: ' ' | 'br') => { if (out.length && trenner !== 'br') trenner = t; };
  const dazu = (n: PMNode) => {
    if (trenner === 'br') out.push(N.hard_break.create({ style: 'br' }));
    else if (trenner === ' ') out.push(schema.text(' '));
    trenner = '';
    out.push(n);
  };
  const text = (n: PMNode) => {
    // Zeilen in Code-Blöcken und weiche Umbrüche: <br>
    n.text!.split('\n').forEach((z, i) => { if (i) trenne('br'); if (z) dazu(n.type.schema.text(z, n.marks)); });
  };
  const lauf = (f: Fragment) => f.forEach(n => {
    if (n.isText) return text(n);
    if (n.type === N.hard_break) { trenne('br'); return; }
    if (n.isInline) return dazu(n);
    if (n.type === N.math_block) { trenne('br'); dazu(N.math_inline.create({ tex: String(n.attrs.tex), delim: '$$' })); trenne('br'); return; }
    if (n.type === N.table_cell || n.type === N.table_header) { trenne(' '); lauf(n.content); trenne(' '); return; }
    trenne('br');
    if (n.isTextblock || !n.isAtom) lauf(n.content);
    else if (n.textContent) dazu(schema.text(n.textContent));
    trenne('br');
  });
  lauf(slice.content);
  return new Slice(Fragment.fromArray(out), 0, 0);
}

export const gfmSchluessel = new PluginKey('gfmTabellen');
/** Meta einer ausdrücklichen Ausrichtung (ausrichten): Kopfzeile gilt, auch „keine“. */
const AUSRICHTEN = 'tabAusrichten';

/** Hält jede Tabelle GFM-darstellbar (Vertrag B: colspan/rowspan 1, colwidth null, Zellinhalt genau ein Absatz). */
export function gfmSchutz(): Plugin {
  return new Plugin({
    key: gfmSchluessel,
    filterTransaction(tr) {
      if (!tr.docChanged) return true;
      if (zerbrichtTabelle(tr)) return false;
      for (const p of beruehrteTabellen([tr], tr.doc)) { const t = tr.doc.nodeAt(p); if (t && hatSpannen(t)) return false; }
      return true;
    },
    appendTransaction(trs, alt, neu) {
      if (!trs.some(t => t.docChanged)) return null;
      const tr = neu.tr;
      const ausdruecklich = trs.some(t => t.getMeta(AUSRICHTEN) || isHistoryTransaction(t));
      let altEnden: Map<number, PMNode> | null = null;
      // Alte Tabelle zur neuen: über ihr Ende (der Anfang kann in einer gelöschten Auswahl liegen)
      const alteTabelle = (p: number, t: PMNode): PMNode | null => {
        if (!altEnden) {
          const m = new Mapping();
          trs.forEach(x => m.appendMapping(x.mapping));
          const ae = new Map<number, PMNode>();
          alt.doc.descendants((n, q) => {
            if (n.type !== N.table) return !n.isTextblock;
            const r = m.mapResult(q + n.nodeSize, -1);
            if (!r.deleted) ae.set(r.pos, n);
            return false;
          });
          altEnden = ae;
        }
        return altEnden.get(p + t.nodeSize) ?? null;
      };
      for (const p of beruehrteTabellen(trs, neu.doc)) {
        const t = neu.doc.nodeAt(p);
        if (!t || t.type !== N.table) continue;
        const kopfOhne = !ausdruecklich && !!t.firstChild && Array.from({ length: t.firstChild.childCount }, (_x, i) => t.firstChild!.child(i)).some(c => (c.attrs.align ?? null) === null);
        normalisieren(tr, p, t, spaltenAusrichtung(t, ausdruecklich, kopfOhne ? alteTabelle(p, t) : null));
      }
      return tr.docChanged ? tr.setMeta('addToHistory', true) : null;
    },
    props: {
      // Tippen, Einfügen und Ausschneiden über eine Auswahl aus einer Zelle hinter die Tabelle (sonst verworfen)
      handleTextInput(view, _from, _to, text) {
        const tr = auswahlAusZelle(view.state);
        if (!tr) return false;
        view.dispatch(tr.insertText(text).scrollIntoView());
        return true;
      },
      handlePaste(view, _e, slice) {
        const tr = auswahlAusZelle(view.state);
        if (!tr) return false;
        view.dispatch(tr.replaceSelection(flachFuerZelle(slice)).scrollIntoView());
        return true;
      },
      handleDOMEvents: {
        cut(view) {
          // Kopieren übernimmt ProseMirror; sein Löschen wird verworfen, danach löschen wir geteilt
          const vorher = view.state;
          if (!auswahlAusZelle(vorher)) return false;
          setTimeout(() => {
            if (view.state.doc !== vorher.doc || !view.state.selection.eq(vorher.selection)) return;
            const tr = auswahlAusZelle(view.state);
            if (tr) view.dispatch(tr.scrollIntoView().setMeta('uiEvent', 'cut'));
          }, 0);
          return false;
        },
      },
      transformPasted: (slice: Slice, view?: EditorView) => {
        if (view && zellTiefe(view.state.selection.$from) >= 0 && zellTiefe(view.state.selection.$to) >= 0 &&
          !(view.state.selection instanceof CellSelection)) return flachFuerZelle(slice);
        return new Slice(ohneSpannen(slice.content), slice.openStart, slice.openEnd);
      },
    },
  });
}

// ---------------------------------------------------------------- Befehle

const leereZelle = (typ: typeof N.table_cell, align: CellAlign = null) => typ.create({ align }, N.paragraph.create());

/** Neue Tabelle (Kopfzeile + zeilen, spalten breit) hinter dem Absatz bzw. statt eines leeren Absatzes; Cursor in die erste Kopfzelle. */
export function tabelleEinfuegen(spalten = 3, zeilen = 2): Command {
  return (state, dispatch) => {
    if (isInTable(state)) return false;
    const { $from } = state.selection;
    const reihe = (typ: typeof N.table_cell) => N.table_row.create(null, Array.from({ length: spalten }, () => leereZelle(typ)));
    const tab = N.table.create(null, [reihe(N.table_header), ...Array.from({ length: zeilen }, () => reihe(N.table_cell))]);
    let von: number, bis: number;
    if ($from.parent.isTextblock) {
      const leer = $from.parent.type === N.paragraph && $from.parent.content.size === 0;
      von = leer ? $from.before() : $from.after();
      bis = leer ? $from.after() : von;
    } else {
      von = bis = state.selection.to;
    }
    const $v = state.doc.resolve(von), $b = state.doc.resolve(bis);
    if (!$v.parent.canReplaceWith($v.index(), $b.index(), N.table)) return false;
    if (!dispatch) return true;
    const tr = state.tr;
    // Folgt kein Textblock, einen leeren Absatz dahinter, damit man weiterschreiben kann (wird nicht gespeichert)
    const inhalt: PMNode[] = [tab];
    if (!$b.nodeAfter || !$b.nodeAfter.isTextblock) inhalt.push(N.paragraph.create());
    tr.replaceWith(von, bis, inhalt);
    tr.setSelection(TextSelection.create(tr.doc, von + 4));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Zur Nachbarzelle, Cursor ans Ende ihres Texts (nicht alles auswählen: Tippen ersetzte sonst den Inhalt, etwa eine Formel). */
function zelleWechseln(dir: 1 | -1): Command {
  return (state, dispatch) => goToNextCell(dir)(state, dispatch && (tr => {
    dispatch(tr.setSelection(TextSelection.create(tr.doc, tr.selection.to)).scrollIntoView());
  }));
}

/** Tab: nächste Zelle; in der letzten Zelle neue Zeile darunter (Neon-Plan 5, Szene 9). */
export const naechsteZelle: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  if (zelleWechseln(1)(state, dispatch)) return true;
  if (!dispatch) return true;
  const rect = selectedRect(state);
  const tr = state.tr;
  addRow(tr, rect, rect.map.height);
  const table = tr.doc.nodeAt(rect.tableStart - 1)!;
  const map = TableMap.get(table);
  const zelle = rect.tableStart + map.positionAt(map.height - 1, 0, table);
  tr.setSelection(TextSelection.create(tr.doc, zelle + 2));
  dispatch(tr.scrollIntoView());
  return true;
};

/** ⇧Tab: vorige Zelle; in der ersten Zelle nichts (WebKit soll den Fokus nicht wegnehmen). */
export const vorigeZelle: Command = (state, dispatch) => {
  if (!isInTable(state)) return false;
  zelleWechseln(-1)(state, dispatch);
  return true;
};

/** Enter in einer Zelle: Umbruch `<br>` (eine Zelle hat genau einen Absatz). */
export const zellUmbruch: Command = (state, dispatch) => {
  const geteilt = auswahlAusZelle(state);
  if (geteilt) {
    dispatch?.(geteilt.replaceSelectionWith(N.hard_break.create({ style: 'br' }), false).scrollIntoView());
    return true;
  }
  if (!isInTable(state)) return false;
  if (state.selection instanceof CellSelection) return true;
  const { $from } = state.selection;
  if (!$from.parent.inlineContent) return false;
  dispatch?.(state.tr.replaceSelectionWith(N.hard_break.create({ style: 'br' }), false).scrollIntoView());
  return true;
};

/** Auswahl, deren Enden nicht in derselben Zelle liegen und die mindestens ein Ende in einer Zelle hat (Ziehen, ⇧-Klick):
 *  aus einer Zelle hinter die Tabelle, von vor der Tabelle in eine Zelle, über mehrere Zellen derselben Tabelle oder von
 *  einer Tabelle in eine andere. Ein normales Löschen zerteilt die Tabelle (vom GFM-Schutz verworfen, die Taste bliebe
 *  stumm) oder lässt ProseMirror angeschnittene Zellen neu bauen bzw. ganze Spalten streichen. Stattdessen: der Teil
 *  außerhalb der Tabellen wird normal gelöscht, in jeder Tabelle werden die ausgewählten Zellen (zeilenweise bis zum Rand
 *  der Auswahl) geleert. Cursor am Anfang der Auswahl. null = kein solcher Fall. */
export function auswahlAusZelle(state: EditorState): Transaction | null {
  const sel = state.selection;
  if (!(sel instanceof TextSelection) || sel.empty) return null;
  const { $from, $to } = sel;
  const dv = zellTiefe($from), db = zellTiefe($to);
  if (dv < 0 && db < 0) return null;
  const tabelle = ($z: ResolvedPos, d: number) => {
    const pos = $z.before(d - 2), node = $z.node(d - 2);
    return { pos, node, ende: pos + node.nodeSize, zelle: $z.before(d) };
  };
  const tv = dv >= 0 ? tabelle($from, dv) : null, tb = db >= 0 ? tabelle($to, db) : null;
  if (tv && tb && tv.zelle === tb.zelle) return null;      // eine Zelle: normales Löschen
  if (tv && !tb && $to.pos <= tv.ende) return null;
  if (tb && !tv && $from.pos >= tb.pos) return null;
  // Zellen-Bereiche (Absatzinhalt) einer Tabelle zwischen den Zellen von/bis (null = Tabellenrand)
  const bereiche = (t: { pos: number; node: PMNode }, von: number | null, bis: number | null): [number, number][] => {
    const out: [number, number][] = [];
    let rp = t.pos + 1;
    t.node.forEach(row => {
      let cp = rp + 1;
      row.forEach(cell => {
        const a = cp + 2, b = cp + cell.nodeSize - 2;
        if ((von === null || cp >= von) && (bis === null || cp <= bis)) out.push([cp === von ? $from.pos : a, cp === bis ? $to.pos : b]);
        cp += cell.nodeSize;
      });
      rp += row.nodeSize;
    });
    return out;
  };
  // Löschen von hinten nach vorn: Positionen davor bleiben gültig
  const schritte: [number, number][] = [];
  if (tv && tb && tv.pos === tb.pos) schritte.push(...bereiche(tv, tv.zelle, tb.zelle));
  else {
    if (tv) schritte.push(...bereiche(tv, tv.zelle, null));
    schritte.push([tv ? tv.ende : $from.pos, tb ? tb.pos : $to.pos]);
    if (tb) schritte.push(...bereiche(tb, null, tb.zelle));
  }
  const tr = state.tr;
  for (const [a, b] of schritte.reverse()) if (b > a) tr.delete(a, b);
  tr.setSelection(TextSelection.create(tr.doc, $from.pos));
  return tr;
}

/** Löschen (Backspace, Entf …) einer Auswahl aus einer Zelle hinter die Tabelle. */
export const auswahlLoeschen: Command = (state, dispatch) => {
  const tr = auswahlAusZelle(state);
  if (!tr) return false;
  dispatch?.(tr.scrollIntoView());
  return true;
};

/** Tiefe der Tabelle um die Auswahl oder -1. */
function tabTiefe(state: EditorState): number {
  const $p = state.selection.$head;
  for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === N.table) return d;
  return -1;
}

/** Tabelle nach unten (bzw. oben) verlassen: steht dort kein Textblock, kommt ein leerer Absatz hin. */
export function tabelleVerlassen(dir: 1 | -1): Command {
  return (state, dispatch) => {
    const d = tabTiefe(state);
    if (d < 0) return false;
    const $p = state.selection.$head;
    const pos = dir > 0 ? $p.after(d) : $p.before(d);
    const $x = state.doc.resolve(pos);
    const nb = dir > 0 ? $x.nodeAfter : $x.nodeBefore;
    if (!dispatch) return true;
    const tr = state.tr;
    if (nb && nb.isTextblock) {
      tr.setSelection(TextSelection.create(tr.doc, dir > 0 ? pos + 1 : pos - 1));
    } else {
      if (!$x.parent.canReplaceWith($x.index(), $x.index(), N.paragraph)) return false;
      tr.insert(pos, N.paragraph.create());
      tr.setSelection(TextSelection.create(tr.doc, pos + 1));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** ↓ in der letzten Zeile am unteren Rand (bzw. ↑ in der ersten am oberen): Tabelle verlassen. Sonst übernimmt prosemirror-tables. */
function pfeilRaus(dir: 1 | -1): Command {
  return (state, dispatch, view) => {
    if (!view || !(state.selection instanceof TextSelection) || !state.selection.empty) return false;
    const d = tabTiefe(state);
    if (d < 0) return false;
    const $p = state.selection.$head;
    const zeile = $p.index(d);
    const table = $p.node(d);
    if (dir > 0 ? zeile !== table.childCount - 1 : zeile !== 0) return false;
    if (!view.endOfTextblock(dir > 0 ? 'down' : 'up')) return false;
    // Steht hinter (vor) der Tabelle ein Textblock, reicht der Standard
    const $x = state.doc.resolve(dir > 0 ? $p.after(d) : $p.before(d));
    const nb = dir > 0 ? $x.nodeAfter : $x.nodeBefore;
    if (nb) return false;
    return tabelleVerlassen(dir)(state, dispatch);
  };
}

/** Ganze Spalte(n) der Auswahl ausrichten; erneut dieselbe Ausrichtung = keine. */
export function ausrichten(al: CellAlign): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false;
    if (!dispatch) return true;
    const rect = selectedRect(state);
    const kopf = rect.table.firstChild!;
    const alle = Array.from({ length: rect.right - rect.left }, (_x, i) => kopf.maybeChild(rect.left + i)?.attrs.align ?? null);
    const ziel: CellAlign = alle.every(a => a === al) ? null : al;
    const tr = state.tr;
    for (let r = 0; r < rect.map.height; r++) {
      for (let c = rect.left; c < rect.right; c++) {
        const p = rect.tableStart + rect.map.map[r * rect.map.width + c];
        const cell = tr.doc.nodeAt(p)!;
        if ((cell.attrs.align ?? null) !== ziel) tr.setNodeMarkup(p, undefined, { ...cell.attrs, align: ziel });
      }
    }
    dispatch(tr.setMeta(AUSRICHTEN, true));
    return true;
  };
}

/** Ausrichtung der Spalte mit dem Cursor (aus der Kopfzeile). */
export function aktuelleAusrichtung(state: EditorState): CellAlign | undefined {
  if (!isInTable(state)) return undefined;
  const rect = selectedRect(state);
  const kopf = rect.table.firstChild!;
  const a = kopf.maybeChild(rect.left)?.attrs.align ?? null;
  for (let c = rect.left + 1; c < rect.right; c++) if ((kopf.maybeChild(c)?.attrs.align ?? null) !== a) return undefined;
  return a as CellAlign;
}

/** Befehle der Leiste (auch für Tests). */
export const TABELLEN_BEFEHLE = {
  zeileDarueber: addRowBefore,
  zeileDarunter: addRowAfter,
  spalteLinks: addColumnBefore,
  spalteRechts: addColumnAfter,
  zeileLoeschen: deleteRow,
  spalteLoeschen: deleteColumn,
  tabelleLoeschen: deleteTable,
} satisfies Record<string, Command>;

// ---------------------------------------------------------------- Tasten

export function tabellenTasten(): Record<string, Command> {
  return {
    'Tab': naechsteZelle,
    'Shift-Tab': vorigeZelle,
    'Enter': zellUmbruch,
    'Shift-Enter': zellUmbruch,
    'Mod-Enter': tabelleVerlassen(1),
    'Escape': tabelleVerlassen(1),   // Esc: Tabelle verlassen, Cursor dahinter (erste Probe)
    'Backspace': auswahlLoeschen,
    'Delete': auswahlLoeschen,
    'Mod-Backspace': auswahlLoeschen,
    'Mod-Delete': auswahlLoeschen,
    'Alt-Backspace': auswahlLoeschen,
    'Alt-Delete': auswahlLoeschen,
    'ArrowDown': pfeilRaus(1),
    'ArrowUp': pfeilRaus(-1),
  };
}

// ---------------------------------------------------------------- Ansicht

/** Tabelle als echte, bearbeitbare Tabelle (ersetzt die atomare Kern-Ansicht aus Etappe 2). */
export function tabellenAnsichten(): Record<string, NodeViewConstructor> {
  return {
    table(node) {
      const dom = document.createElement('table');
      dom.className = 'mk-tabelle';
      const body = document.createElement('tbody');
      dom.append(body);
      return {
        dom, contentDOM: body,
        update: n => n.type === node.type,
        ignoreMutation: m => m.type === 'attributes' && m.target === dom,
      };
    },
  };
}

const STIL = `
.mk.ProseMirror table.mk-tabelle th, .mk.ProseMirror table.mk-tabelle td { position: relative; min-width: 2.2em; white-space: pre-wrap; }
.mk.ProseMirror table.mk-tabelle th > p, .mk.ProseMirror table.mk-tabelle td > p { margin: 0; }
/* Platz für die Leiste über der Tabelle, sonst verdeckte sie die Zeile davor. Nur an der Tabelle mit dem Cursor; platzFuer
   gleicht die Verschiebung beim Scrollen aus, damit die angeklickte Zelle stehen bleibt. */
.mk.ProseMirror table.mk-tabelle.mit-leiste { margin-top: 38px; }
.mk.ProseMirror table.mk-tabelle .selectedCell::after { content: ""; position: absolute; inset: 0; pointer-events: none;
  background: color-mix(in srgb, var(--mk-accent) 16%, transparent); }
.mk.ProseMirror table.mk-tabelle.ProseMirror-selectednode { outline: 2px solid var(--mk-accent); outline-offset: 2px; }
.pm-tab-leiste { position: absolute; z-index: 20; display: flex; align-items: center; gap: 1px; padding: 3px;
  border-radius: 8px; font: 12px/1.3 -apple-system, system-ui, sans-serif; color: var(--mk-dim); background: var(--mk-bg);
  border: .5px solid var(--mk-faint); box-shadow: 0 4px 16px rgba(0,0,0,.12); user-select: none; -webkit-user-select: none; }
.pm-tab-leiste[hidden] { display: none; }
.pm-tab-knopf { all: unset; display: inline-flex; align-items: center; gap: 3px; padding: 3px 7px; border-radius: 5px; color: var(--mk-fg); cursor: pointer; white-space: nowrap; }
.pm-tab-knopf:hover { background: var(--mk-ground); }
.pm-tab-knopf.an { background: color-mix(in srgb, var(--mk-accent) 18%, transparent); color: var(--mk-accent); }
.pm-tab-knopf svg { width: 14px; height: 14px; stroke: currentColor; stroke-width: 1.6; fill: none; stroke-linecap: round; }
.pm-tab-trenn { width: .5px; align-self: stretch; margin: 2px 3px; background: var(--mk-faint); }
`;

function stilEinmal() {
  if (document.getElementById('mk-tabelle-stil')) return;
  const s = document.createElement('style');
  s.id = 'mk-tabelle-stil';
  s.textContent = STIL;
  document.head.append(s);
}

const SVG = (pfad: string) => '<svg viewBox="0 0 16 16" aria-hidden="true">' + pfad + '</svg>';
const ICON = {
  left: SVG('<path d="M2 3.5h12M2 6.5h8M2 9.5h12M2 12.5h8"/>'),
  center: SVG('<path d="M2 3.5h12M4 6.5h8M2 9.5h12M4 12.5h8"/>'),
  right: SVG('<path d="M2 3.5h12M6 6.5h8M2 9.5h12M6 12.5h8"/>'),
};

/** Schwebende Leiste über der Tabelle mit dem Cursor: Zeilen, Spalten, Ausrichtung, Löschen. */
export function tabellenLeiste(): Plugin {
  return new Plugin({
    key: new PluginKey('tabellenLeiste'),
    view(view) {
      stilEinmal();
      const leiste = document.createElement('div');
      leiste.className = 'pm-tab-leiste';
      leiste.hidden = true;
      leiste.setAttribute('role', 'toolbar');
      leiste.setAttribute('aria-label', 'Tabelle');
      document.body.append(leiste);
      // Klicks nehmen dem Editor den Fokus nicht
      leiste.addEventListener('mousedown', e => e.preventDefault());
      const ausrichtKnoepfe: [CellAlign, HTMLElement][] = [];
      const knopf = (inhalt: string, titel: string, c: Command, html = false) => {
        const b = document.createElement('button');
        b.type = 'button'; b.tabIndex = -1; b.className = 'pm-tab-knopf'; b.title = titel;
        b.setAttribute('aria-label', titel);
        if (html) b.innerHTML = inhalt; else b.textContent = inhalt;
        b.addEventListener('mousedown', e => {
          if (e.button !== 0) return;
          e.preventDefault(); e.stopPropagation();
          c(view.state, view.dispatch, view);
          view.focus();
        });
        leiste.append(b);
        return b;
      };
      const trenn = () => { const t = document.createElement('span'); t.className = 'pm-tab-trenn'; leiste.append(t); };
      knopf('+ Zeile', 'Zeile darunter einfügen (Tab in der letzten Zelle)', TABELLEN_BEFEHLE.zeileDarunter);
      knopf('+ Spalte', 'Spalte rechts einfügen', TABELLEN_BEFEHLE.spalteRechts);
      knopf('− Zeile', 'Zeile löschen', TABELLEN_BEFEHLE.zeileLoeschen);
      knopf('− Spalte', 'Spalte löschen', TABELLEN_BEFEHLE.spalteLoeschen);
      trenn();
      for (const [al, titel] of [['left', 'Links ausrichten'], ['center', 'Zentrieren'], ['right', 'Rechts ausrichten']] as const) {
        ausrichtKnoepfe.push([al, knopf(ICON[al], titel, ausrichten(al), true)]);
      }
      trenn();
      knopf('Löschen', 'Tabelle löschen', TABELLEN_BEFEHLE.tabelleLoeschen);

      // Tabelle, die gerade den Platz für die Leiste hat
      let platz: HTMLElement | null = null;
      const cursorLage = (v: EditorView) => { try { return v.coordsAtPos(v.state.selection.head).top; } catch { return null; } };
      /** Platz über `dom` schaffen (null: nirgends) und so scrollen, dass der Cursor auf dem Bildschirm stehen bleibt. */
      const platzFuer = (v: EditorView, dom: HTMLElement | null) => {
        if (dom === platz) return;
        const wurzel = document.documentElement;
        wurzel.style.overflowAnchor = 'none';   // sonst gleicht WebKit dieselbe Verschiebung ein zweites Mal aus
        const vor = cursorLage(v);
        platz?.classList.remove('mit-leiste');
        dom?.classList.add('mit-leiste');
        platz = dom;
        const nach = cursorLage(v);
        const d = vor === null || nach === null ? 0 : nach - vor;
        // Kurzes Dokument ohne Scrollweg: so viel Höhe dazugeben, wie der Ausgleich braucht
        wurzel.style.minHeight = dom && d > 0 ? Math.ceil(innerHeight + scrollY + d) + 'px' : '';
        if (Math.abs(d) >= 0.5) scrollBy(0, d);
        setTimeout(() => { wurzel.style.overflowAnchor = ''; }, 100);
      };

      let tabPos = -1;
      const setzen = (v: EditorView) => {
        const s = v.state;
        const d = tabTiefe(s);
        // Ohne Fokus (andere App, Suche) bleibt der Platz stehen, nur die Leiste geht – sonst ruckte der Text bei jedem Wechsel
        if (d < 0) platzFuer(v, null);
        if (d < 0 || !v.editable || !v.hasFocus()) { leiste.hidden = true; tabPos = -1; return; }
        tabPos = s.selection.$head.before(d);
        const dom = v.nodeDOM(tabPos) as HTMLElement | null;
        if (!dom || !dom.getBoundingClientRect) { leiste.hidden = true; return; }
        platzFuer(v, dom);
        const al = aktuelleAusrichtung(s);
        for (const [a, b] of ausrichtKnoepfe) b.classList.toggle('an', al === a);
        const r = dom.getBoundingClientRect();
        leiste.hidden = false;
        const h = leiste.offsetHeight, w = leiste.offsetWidth;
        // über der Tabelle im freigehaltenen Rand (.mit-leiste); scrollt sie oben hinaus, bleibt die Leiste am oberen
        // Rand, solange die Tabelle sichtbar ist
        let top = r.top - h - 4;
        if (top < 6) top = Math.min(6, r.bottom - h - 6);
        leiste.style.top = (top + scrollY) + 'px';
        leiste.style.left = (Math.max(8, Math.min(r.left, innerWidth - w - 8)) + scrollX) + 'px';
      };
      const beiScroll = () => { if (tabPos >= 0) setzen(view); };
      addEventListener('scroll', beiScroll, { passive: true });
      addEventListener('resize', beiScroll);
      setzen(view);
      return {
        update: v => setzen(v),
        destroy() { leiste.remove(); removeEventListener('scroll', beiScroll); removeEventListener('resize', beiScroll); },
      };
    },
    props: {
      handleDOMEvents: {
        // Leiste mit dem Fokus ein- und ausblenden
        blur: v => { setTimeout(() => v.dispatch(v.state.tr.setMeta('fokus', false)), 0); return false; },
        focus: v => { setTimeout(() => v.dispatch(v.state.tr.setMeta('fokus', true)), 0); return false; },
      },
    },
  });
}

/** Alle Tabellen-Plugins in der richtigen Reihenfolge: Tasten vor der allgemeinen Keymap, dann prosemirror-tables. */
export function tabellenPlugins(): Plugin[] {
  return [keymap(tabellenTasten()), tableEditing({ allowTableNodeSelection: true }), gfmSchutz(), tabellenLeiste()];
}

/** Ohne DOM (Tests, Korpus): Tasten, prosemirror-tables, GFM-Schutz. */
export function tabellenPluginsOhneDOM(): Plugin[] {
  return [keymap(tabellenTasten()), tableEditing({ allowTableNodeSelection: true }), gfmSchutz()];
}

