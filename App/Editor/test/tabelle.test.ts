// Etappe 3B: Tabellen-Befehle, GFM-Schutz und Pipe-Escaping – ohne DOM (EditorState mit den Tabellen-Plugins).
import { describe, it, expect, beforeAll } from 'vitest';
import fc from 'fast-check';
import { EditorState, TextSelection, type Command, type Transaction } from 'prosemirror-state';
import { history, undo, undoDepth } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { ladeKern } from '../scripts/kern-laden.mjs';
import { loadMarkdown, saveMarkdown, isClean, pruefeGanz, serializeFresh, canonicalEqual } from '../src/markdown';
import { schema } from '../src/schema';
import {
  tabellenPluginsOhneDOM, naechsteZelle, vorigeZelle, zellUmbruch, tabelleEinfuegen, tabelleVerlassen, ausrichten,
  TABELLEN_BEFEHLE, zellTex, flachFuerZelle, auswahlLoeschen, auswahlAusZelle,
} from '../src/nodes/table';
import { Slice, Fragment } from 'prosemirror-model';

const N = schema.nodes;
beforeAll(() => { ladeKern(); });

const zustand = (doc: PMNode, sel?: number) =>
  EditorState.create({ doc, plugins: [history(), ...tabellenPluginsOhneDOM()], selection: sel === undefined ? undefined : TextSelection.create(doc, sel) });

/** Position im Text der Zelle, die wo enthält (+off). */
function bei(doc: PMNode, wo: string, off = 0): number {
  let pos = -1;
  doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + off; });
  expect(pos, wo).toBeGreaterThan(-1);
  return pos;
}
function lauf(st: EditorState, c: Command): EditorState {
  let out = st;
  expect(c(st, tr => { out = st.apply(tr); })).toBe(true);
  out.doc.check();
  return out;
}
const tipp = (st: EditorState, text: string) => st.apply(st.tr.insertText(text));
const kinder = (d: PMNode) => { const c: PMNode[] = []; d.forEach(x => c.push(x)); return c; };
function alleZurueck(st: EditorState) {
  let s = st;
  for (let n = 0; n < 100 && undoDepth(s) > 0; n++) undo(s, tr => { s = s.apply(tr); });
  return s;
}

const MD = 'Vorher *x*\n\n| A | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | $\\|x\\|$ |\n\nNachher\n';
const VOR = 'Vorher *x*\n\n', NACH = '\n\nNachher\n';

/** Speichern: Prüfer ok, Dokument ganz bestätigt, Text außerhalb der Tabelle unverändert. */
function speichern(L: ReturnType<typeof loadMarkdown>, st: EditorState) {
  const r = saveMarkdown(st.doc, L.baseline);
  expect(r.ok, JSON.stringify(r.problems[0])).toBe(true);
  expect(pruefeGanz(st.doc, r.md).ok).toBe(true);
  expect(r.text.startsWith(VOR) && r.text.endsWith(NACH)).toBe(true);
  return r.text;
}

describe('Tabellen: Zell-Navigation', () => {
  it('Tab geht zur nächsten Zelle, in der letzten Zelle kommt eine Zeile dazu', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'a2', 1));
    st = lauf(st, naechsteZelle);           // → $|x|$-Zelle (Formel ausgewählt)
    expect(st.selection.$from.node(st.selection.$from.depth - 1).type).toBe(N.table_cell);
    st = lauf(st, naechsteZelle);           // letzte Zelle → neue Zeile
    const tab = st.doc.child(1);
    expect(tab.childCount).toBe(4);
    expect(st.selection.$from.parent.type).toBe(N.paragraph);
    expect(st.selection.$from.index(st.selection.$from.depth - 3)).toBe(3);
    st = tipp(st, 'neu');
    const text = speichern(L, st);
    expect(text).toBe(VOR + '| A | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | $\\|x\\|$ |\n| neu |  |' + NACH);
    // Undo bis zum Original
    const u = alleZurueck(st);
    expect(saveMarkdown(u.doc, L.baseline).text).toBe(MD);
    expect(isClean(u.doc, L.baseline)).toBe(true);
  });

  it('⇧Tab geht zurück, in der ersten Zelle bleibt alles', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, vorigeZelle);
    // Cursor am Ende der Zelle, nichts ausgewählt (Tippen ersetzt den Inhalt nicht)
    expect(st.selection.empty).toBe(true);
    expect(st.selection.$from.parent.textContent).toBe('a1');
    expect(st.selection.$from.parentOffset).toBe(2);
    const s0 = zustand(L.doc, bei(L.doc, 'A', 1));
    const s1 = lauf(s0, vorigeZelle);
    expect(s1.doc.eq(s0.doc)).toBe(true);
  });

  it('Enter in der Zelle = <br>, Pipe und Formeln werden maskiert', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, zellUmbruch);
    st = tipp(st, 'c|d');
    st = st.apply(st.tr.insert(st.selection.from, N.math_inline.create({ tex: '\\|y\\| = |y|', delim: '$' })));
    const text = speichern(L, st);
    expect(text).toBe(VOR + '| A | B |\n|:--|--:|\n| a1 | b<br>c\\|d$\\Vert y\\Vert = \\|y\\|$&#49; |\n| a2 | $\\|x\\|$ |' + NACH);
    // neu geladen: TeX genau wie im Baum (\\| ist in einer Zelle als \\Vert geschrieben)
    const L2 = loadMarkdown(text);
    let tex = '';
    L2.doc.descendants(n => { if (n.type === N.math_inline && !tex) tex = n.attrs.tex; });
    expect(tex).toBe('\\Vert y\\Vert = |y|');
  });

  it('Mod-Enter bzw. ↓ am Ende verlässt die Tabelle (leerer Absatz, wenn sie zuletzt steht)', () => {
    const L = loadMarkdown('| A |\n|---|\n| a |\n');
    let st = zustand(L.doc, bei(L.doc, 'a', 1));
    st = lauf(st, tabelleVerlassen(1));
    expect(st.doc.childCount).toBe(2);
    expect(st.selection.$from.parent.type).toBe(N.paragraph);
    expect(saveMarkdown(st.doc, L.baseline).text).toBe('| A |\n|---|\n| a |\n');
  });
});

describe('Tabellen: Zeilen, Spalten, Ausrichtung', () => {
  it('Spalte dazu (neue Spalte ohne Ausrichtung), Spalte mit dem Cursor zentriert, nur die Tabelle ändert sich', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'a1', 1));
    st = lauf(st, TABELLEN_BEFEHLE.spalteRechts);
    st = lauf(st, ausrichten('center'));
    const text = speichern(L, st);
    expect(text).toBe(VOR + '| A |  | B |\n| :---: | --- | ---: |\n| a1 |  | b1 |\n| a2 |  | $\\|x\\|$ |' + NACH);
  });

  it('Ausrichtung: zweimal dieselbe = keine', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, ausrichten('right'));
    const text = speichern(L, st);
    expect(text).toContain('| :--- | --- |');
  });

  it('Kopfzeile löschen: die nächste Zeile wird Kopfzeile', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'A', 1));
    st = lauf(st, TABELLEN_BEFEHLE.zeileLoeschen);
    const tab = st.doc.child(1);
    tab.firstChild!.forEach(c => expect(c.type).toBe(N.table_header));
    tab.child(1).forEach(c => expect(c.type).toBe(N.table_cell));
    const text = speichern(L, st);
    expect(text).toBe(VOR + '| a1 | b1 |\n|:--|--:|\n| a2 | $\\|x\\|$ |' + NACH);
  });

  it('Zeile darüber in der Kopfzeile: neue Kopfzeile, alte wird Datenzeile, Ausrichtung bleibt', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'A', 1));
    st = lauf(st, TABELLEN_BEFEHLE.zeileDarueber);
    const tab = st.doc.child(1);
    expect(tab.childCount).toBe(4);
    tab.firstChild!.forEach(c => expect(c.type).toBe(N.table_header));
    tab.child(1).forEach(c => expect(c.type).toBe(N.table_cell));
    expect(speichern(L, st)).toBe(VOR + '|  |  |\n|:--|--:|\n| A | B |\n| a1 | b1 |\n| a2 | $\\|x\\|$ |' + NACH);
  });

  it('Auswahl von vor der Tabelle in die Kopfzeile: Löschen und Tippen behalten die Ausrichtung', () => {
    // rohe Transaktionen (wie Ziehen/Ablegen); Tasten und Tippen gehen über auswahlAusZelle (eigener Test)
    for (const md of ['Vorher\n\n| A | B | C |\n|:--|:-:|--:|\n| a | b | c |\n\nNach\n']) {
      const L = loadMarkdown(md);
      for (const bis of ['A', 'B']) {
        const st = zustand(L.doc);
        const sel = st.apply(st.tr.setSelection(TextSelection.create(st.doc, bei(st.doc, 'Vorher', 1), bei(st.doc, bis, 1))));
        for (const tr of [sel.tr.deleteSelection(), sel.tr.insertText('x')]) {
          const r = sel.applyTransaction(tr);
          expect(r.state.doc.eq(sel.doc), md + bis).toBe(false);
          const out = saveMarkdown(r.state.doc, L.baseline);
          expect(out.ok).toBe(true);
          expect(out.text, md + bis).toContain('|:--|:-:|--:|');
          r.state.doc.child(1).forEach(row => expect(row.child(0).attrs.align).toBe('left'));
        }
      }
    }
  });

  it('nur Kopfzeile: Kopfzelle ohne Ausrichtung (ohne ausrichten) übernimmt sie aus der alten Tabelle', () => {
    const L = loadMarkdown('| A | B |\n|:--|--:|\n\nNach\n');
    const st = zustand(L.doc);
    const r = st.applyTransaction(st.tr.setNodeMarkup(2, undefined, { ...st.doc.nodeAt(2)!.attrs, align: null }));
    expect(r.state.doc.nodeAt(2)!.attrs.align).toBe('left');
    expect(saveMarkdown(r.state.doc, L.baseline).text).toBe('| A | B |\n|:--|--:|\n\nNach\n');
  });

  it('geschützte Leerzeichen am Zellrand bleiben (letzte Formel gelöscht)', () => {
    const L = loadMarkdown('| a | b |\n|---|---|\n| c | $y$ &nbsp;&nbsp; $z$ |\n');
    let q = -1;
    L.doc.descendants((n, p) => { if (n.type === N.math_inline && n.attrs.tex === 'z') q = p; return true; });
    const st = zustand(L.doc);
    const r = st.apply(st.tr.delete(q, q + 1));
    const out = saveMarkdown(r.doc, L.baseline);
    expect(out.ok).toBe(true);
    expect(out.text).toBe('| a | b |\n|---|---|\n| c | $y$ &nbsp;&nbsp; |\n');
  });

  it('jedes Unicode-Leerzeichen am Zellrand bleibt (als Entity)', () => {
    for (const z of ['\u{2009}', '\u{202f}', '\u{3000}', '\u{2003}', '\u{feff}', '\u{2028}', '\xa0']) {
      for (const [vorn, hinten] of [[z, ''], ['', z], [z + ' ', ' ' + z], [' ' + z, z + ' ']]) {
        const L = loadMarkdown('| a | b |\n|---|---|\n| c | x |\n');
        let q = -1;
        L.doc.descendants((n, p) => { if (n.isText && n.text === 'x') q = p; return true; });
        const st = zustand(L.doc);
        const tr = st.tr.insertText(hinten, q + 1).insertText(vorn, q);
        const out = saveMarkdown(st.apply(tr).doc, L.baseline);
        expect(out.ok, JSON.stringify([vorn, hinten]) + ' ' + JSON.stringify(out.problems)).toBe(true);
        const neu = loadMarkdown(out.text).doc;
        let zelle = '';
        neu.descendants(n => { if (n.type === N.table_cell && n.textContent.includes('x')) zelle = n.textContent; return true; });
        expect(zelle, JSON.stringify([vorn, hinten])).toBe((vorn + 'x' + hinten).replace(/^[ ]+|[ ]+$/g, ''));
      }
    }
  });

  it('Undo und erneutes Ausrichten auf „keine“ gelten weiter', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'a1', 1));
    st = lauf(st, ausrichten('left'));         // links → keine
    expect(saveMarkdown(st.doc, L.baseline).text).toContain('| --- | ---: |');
    const u = alleZurueck(st);
    expect(saveMarkdown(u.doc, L.baseline).text).toBe(MD);
  });

  it('Spalte löschen, Zeile löschen, Tabelle löschen', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, TABELLEN_BEFEHLE.spalteLoeschen);
    expect(speichern(L, st)).toBe(VOR + '| A |\n| :--- |\n| a1 |\n| a2 |' + NACH);
    st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, TABELLEN_BEFEHLE.zeileLoeschen);
    expect(speichern(L, st)).toBe(VOR + '| A | B |\n|:--|--:|\n| a2 | $\\|x\\|$ |' + NACH);
    st = zustand(L.doc, bei(L.doc, 'b1', 1));
    st = lauf(st, TABELLEN_BEFEHLE.tabelleLoeschen);
    expect(saveMarkdown(st.doc, L.baseline).text).toBe('Vorher *x*\n\nNachher\n');
  });

  it('verbundene Zellen werden abgelehnt (GFM kennt sie nicht)', () => {
    const L = loadMarkdown(MD);
    const st = zustand(L.doc, bei(L.doc, 'a1', 1));
    let cell = -1;
    st.doc.descendants((n, p) => { if (cell < 0 && n.type === N.table_cell) cell = p; });
    const tr: Transaction = st.tr.setNodeMarkup(cell, undefined, { ...st.doc.nodeAt(cell)!.attrs, colspan: 2 });
    const r = st.applyTransaction(tr);
    expect(r.state.doc.eq(st.doc)).toBe(true);
  });

  it('Schritte in einer Zelle, die die Tabelle zerteilen würden, werden abgelehnt (Blockformel, mehrere Absätze)', () => {
    const L = loadMarkdown(MD);
    const st = zustand(L.doc, bei(L.doc, 'b1', 1));
    const $p = st.selection.$from;
    // wie eine Blockformel-Tippregel: Absatz der Zelle durch math_block ersetzen
    const r1 = st.applyTransaction(st.tr.replaceWith($p.before(), $p.after(), N.math_block.create({ tex: 'x' })));
    expect(r1.state.doc.eq(st.doc)).toBe(true);
    // zwei Absätze einfügen
    const zwei = new Slice(Fragment.from([N.paragraph.create(null, schema.text('p1')), N.paragraph.create(null, schema.text('p2'))]), 1, 1);
    const r2 = st.applyTransaction(st.tr.replaceSelection(zwei));
    expect(r2.state.doc.eq(st.doc)).toBe(true);
    // flach gemacht (wie beim Einfügen in eine Zelle) geht es: eine Zeile mit <br>
    const s3 = st.apply(st.tr.replaceSelection(flachFuerZelle(zwei)));
    const out = saveMarkdown(s3.doc, L.baseline);
    expect(out.ok).toBe(true);
    expect(out.text).toContain('| a1 | bp1<br>p21 |');
    const blk = new Slice(Fragment.from([N.math_block.create({ tex: '|y|' }), N.bullet_list.create(null, N.list_item.create(null, N.paragraph.create(null, schema.text('li'))))]), 0, 0);
    const s4 = st.apply(st.tr.replaceSelection(flachFuerZelle(blk)));
    const o4 = saveMarkdown(s4.doc, L.baseline);
    expect(o4.ok).toBe(true);
    expect(o4.text).toContain('| a1 | b$$\\|y\\|$$<br>li1 |');
  });

  it('Ganze Datei ohne Bearbeitung bleibt byte-gleich, Spaltenbreiten werden entfernt', () => {
    const L = loadMarkdown(MD);
    let st = zustand(L.doc, bei(L.doc, 'a1', 1));
    let cell = -1;
    st.doc.descendants((n, p) => { if (cell < 0 && n.type === N.table_cell) cell = p; });
    st = st.apply(st.tr.setNodeMarkup(cell, undefined, { ...st.doc.nodeAt(cell)!.attrs, colwidth: [120] }));
    expect(st.doc.nodeAt(cell)!.attrs.colwidth).toBe(null);
    expect(saveMarkdown(st.doc, L.baseline).text).toBe(MD);
  });
});

describe('Tabellen: Auswahl über den Tabellenrand', () => {
  const md = 'Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | b2 |\n\nNachher\n';
  const mitAuswahl = (L: ReturnType<typeof loadMarkdown>, von: number, bis: number) => {
    const st = zustand(L.doc);
    return st.apply(st.tr.setSelection(TextSelection.create(st.doc, von, bis)));
  };
  it('aus einer Zelle hinter die Tabelle: Rest der Zelle und folgende Zellen leer, Teil dahinter gelöscht', () => {
    const L = loadMarkdown(md);
    for (const [wo, erwartet] of [
      ['A', '| A |  |\n|:--|--:|\n|  |  |\n|  |  |\n\nher\n'],
      ['b1', '| A | B |\n|:--|--:|\n| a1 | b |\n|  |  |\n\nher\n'],
      ['b2', '| A | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | b |\n\nher\n'],
    ] as const) {
      const s = mitAuswahl(L, bei(L.doc, wo, 1), bei(L.doc, 'Nachher', 4));
      const st = lauf(s, auswahlLoeschen);
      expect(st.selection.empty).toBe(true);
      expect(st.selection.from).toBe(bei(L.doc, wo, 1));
      expect(saveMarkdown(st.doc, L.baseline).text, wo).toBe('Vorher\n\n' + erwartet);
      // Tippen über dieselbe Auswahl
      const t = st.apply(st.tr.insertText('X'));
      const tw = s.apply(auswahlAusZelle(s)!.insertText('X'));
      expect(tw.doc.eq(t.doc)).toBe(true);
      // Undo bis zum Original
      expect(saveMarkdown(alleZurueck(st).doc, L.baseline).text).toBe(md);
    }
    // Enter: Löschen, dann <br>
    const s = mitAuswahl(L, bei(L.doc, 'b1', 1), bei(L.doc, 'Nachher', 4));
    const e = tipp(lauf(s, zellUmbruch), 'z');
    expect(saveMarkdown(e.doc, L.baseline).text).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b<br>z |\n|  |  |\n\nher\n');
  });
  it('von vor der Tabelle in eine Zelle: Zellen bis dahin leer, Spalten bleiben (auch ohne Datenzeilen)', () => {
    const L = loadMarkdown(md);
    for (const [wo, erwartet] of [
      ['A', 'Vor\n\n|  | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | b2 |\n\nNachher\n'],
      ['a1', 'Vor\n\n|  |  |\n|:--|--:|\n| 1 | b1 |\n| a2 | b2 |\n\nNachher\n'],
      ['b2', 'Vor\n\n|  |  |\n|:--|--:|\n|  |  |\n|  | 2 |\n\nNachher\n'],
    ] as const) {
      const s = mitAuswahl(L, bei(L.doc, 'Vorher', 3), bei(L.doc, wo, 1));
      const st = lauf(s, auswahlLoeschen);
      expect(st.selection.from).toBe(bei(L.doc, 'Vorher', 3));
      expect(saveMarkdown(st.doc, L.baseline).text, wo).toBe(erwartet);
      expect(saveMarkdown(alleZurueck(st).doc, L.baseline).text).toBe(md);
    }
    const nurKopf = loadMarkdown('Vorher\n\n| A | B | C |\n|:--|:-:|--:|\n\nNach\n');
    const k = lauf(mitAuswahl(nurKopf, bei(nurKopf.doc, 'Vorher', 1), bei(nurKopf.doc, 'B', 1)), auswahlLoeschen);
    expect(saveMarkdown(k.doc, nurKopf.baseline).text).toBe('V\n\n|  |  | C |\n|:--|:-:|--:|\n\nNach\n');
    // in einer Zelle oder ganz außerhalb: nicht zuständig; über mehrere Zellen (Runde 2): Zellen leeren
    expect(auswahlLoeschen(mitAuswahl(L, bei(L.doc, 'a1', 0), bei(L.doc, 'a1', 2)))).toBe(false);
    const m = lauf(mitAuswahl(L, bei(L.doc, 'a1', 1), bei(L.doc, 'b2', 1)), auswahlLoeschen);
    expect(saveMarkdown(m.doc, L.baseline).text).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a |  |\n|  | 2 |\n\nNachher\n');
    expect(auswahlLoeschen(mitAuswahl(L, bei(L.doc, 'Vorher', 1), bei(L.doc, 'Nachher', 1)))).toBe(false);
  });
});

describe('Tabellen: neue Tabelle (⌥⌘T)', () => {
  it('im leeren Absatz: ersetzt ihn, Cursor in der ersten Kopfzelle', () => {
    const L = loadMarkdown('Text\n');
    let st = zustand(L.doc, 5);
    st = st.apply(st.tr.split(5));
    st = lauf(st, tabelleEinfuegen());
    expect(st.selection.$from.node(st.selection.$from.depth - 1).type).toBe(N.table_header);
    st = tipp(st, 'Kopf');
    st = lauf(st, naechsteZelle);
    st = tipp(st, '$|a|$');
    const r = saveMarkdown(st.doc, L.baseline);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('Text\n\n| Kopf | \\$\\|a\\|$ |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n');
  });

  it('hinter einem Absatz mit Text; nicht in einer Tabelle', () => {
    const L = loadMarkdown('Text\n\nmehr\n');
    let st = zustand(L.doc, 3);
    st = lauf(st, tabelleEinfuegen(2, 1));
    expect(st.doc.child(1).type).toBe(N.table);
    expect(tabelleEinfuegen()(st, () => {})).toBe(false);
    const r = saveMarkdown(st.doc, L.baseline);
    expect(r.text).toBe('Text\n\n|  |  |\n| --- | --- |\n|  |  |\n\nmehr\n');
  });
});

describe('Tabelle mit verworfenen Zellen', () => {
  it('mehr Zellen als die Kopfzeile (ungeschütztes | in $…$): nur in der Quelle bearbeitbar, byte-gleich', () => {
    const md = 'a\n\n| A | B |\n|---|---|\n| x | $|y|$ |\n\nb\n';
    const L = loadMarkdown(md);
    expect(L.doc.child(1).type).toBe(N.raw_markdown_fallback);
    expect(saveMarkdown(L.doc, L.baseline).text).toBe(md);
    // weniger Zellen bleiben bearbeitbar (marked füllt auf)
    expect(loadMarkdown('| A | B |\n|---|---|\n| x |\n').doc.firstChild!.type).toBe(N.table);
    expect(loadMarkdown('| A | B |\n|---|---|\n| x | \\| |\n').doc.firstChild!.type).toBe(N.table);
  });
});

describe('zellTex', () => {
  it('nur \\| mit ungerader Backslash-Folge wird \\Vert', () => {
    expect(zellTex('|x|')).toBe('|x|');
    expect(zellTex('\\|x\\|')).toBe('\\Vert x\\Vert');
    expect(zellTex('a\\\\|b')).toBe('a\\\\|b');
    expect(zellTex('a\\\\\\|b')).toBe('a\\\\\\Vert b');
    expect(zellTex('\\left\\| v \\right\\|')).toBe('\\left\\Vert v \\right\\Vert');
  });
});

// ---------------------------------------------------------------- Fuzz: zufällige Zellinhalte und Tabellen-Operationen

const STUECKE = ['a', 'Wort', ' ', '|', '\\', '\\|', '$', '$5', '*', '_', '**', '`', '[', ']', '(', ')', '<', '>', '&', '&amp;', '~', '~~',
  '#', '- ', '1. ', '> ', '!', ':', '-', '---', '\t', 'https://b.de', 'a@b.de', '\\(', '\\)'];
const TEX = ['|x|', '\\|x\\|', 'a|b', '\\{x \\mid x>0\\}', '\\left| v \\right|', '\\\\|', 'x_1', '\\frac{|a|}{2}', '\\|A\\|_2'];

type Op = { art: 'text'; zelle: number; at: number; s: string } | { art: 'formel'; zelle: number; tex: string; delim: string }
  | { art: 'br'; zelle: number } | { art: 'leeren'; zelle: number } | { art: 'code'; zelle: number; s: string }
  | { art: 'befehl'; zelle: number; b: keyof typeof TABELLEN_BEFEHLE | 'ausrichten'; al?: 'left' | 'center' | 'right' }
  | { art: 'rand'; zelle: number; vorn: boolean; at: number; tippen: boolean };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ art: fc.constant('text' as const), zelle: fc.nat(40), at: fc.nat(40), s: fc.array(fc.constantFrom(...STUECKE), { minLength: 1, maxLength: 4 }).map(a => a.join('')) }),
  fc.record({ art: fc.constant('formel' as const), zelle: fc.nat(40), tex: fc.constantFrom(...TEX), delim: fc.constantFrom('$', '\\(') }),
  fc.record({ art: fc.constant('br' as const), zelle: fc.nat(40) }),
  fc.record({ art: fc.constant('leeren' as const), zelle: fc.nat(40) }),
  fc.record({ art: fc.constant('code' as const), zelle: fc.nat(40), s: fc.constantFrom('a|b', 'x', '|', '$|x|$') }),
  fc.record({ art: fc.constant('befehl' as const), zelle: fc.nat(40),
    b: fc.constantFrom('zeileDarueber', 'zeileDarunter', 'spalteLinks', 'spalteRechts', 'zeileLoeschen', 'spalteLoeschen', 'ausrichten') as fc.Arbitrary<keyof typeof TABELLEN_BEFEHLE | 'ausrichten'>,
    al: fc.constantFrom('left' as const, 'center' as const, 'right' as const) }),
  fc.record({ art: fc.constant('rand' as const), zelle: fc.nat(40), vorn: fc.boolean(), at: fc.nat(20), tippen: fc.boolean() }),
);

/** Liegt genau ein Ende der Auswahl in einer Zelle? */
function einEndeInZelle(s: EditorState): boolean {
  const inZelle = (p: number) => { const $p = s.doc.resolve(p); for (let d = $p.depth; d > 0; d--) if ($p.node(d).type === N.table_cell || $p.node(d).type === N.table_header) return true; return false; };
  return inZelle(s.selection.from) !== inZelle(s.selection.to);
}

/** Ausrichtung je Spalte, wenn alle Zellen der Spalte übereinstimmen; sonst 'uneinig'. */
function tabAusrichtung(doc: PMNode): (string | null)[] | 'uneinig' | null {
  let tab: PMNode | null = null;
  doc.descendants(n => { if (!tab && n.type === N.table) tab = n; return !tab; });
  if (!tab) return null;
  const t: PMNode = tab;
  const kopf: (string | null)[] = [];
  t.firstChild!.forEach(c => kopf.push(c.attrs.align ?? null));
  let ok = true;
  t.forEach(r => r.forEach((c, _o, i) => { if ((c.attrs.align ?? null) !== kopf[i]) ok = false; }));
  return ok ? kopf : 'uneinig';
}

/** Positionen der Absätze in Zellen der ersten Tabelle. */
function zellen(doc: PMNode): number[] {
  const out: number[] = [];
  doc.descendants((n, p) => { if (n.type === N.table_cell || n.type === N.table_header) { out.push(p + 1); return false; } return true; });
  return out;
}

export function wende(st: EditorState, op: Op): EditorState {
  const zs = zellen(st.doc);
  if (!zs.length) return st;
  const p = zs[op.zelle % zs.length];
  const par = st.doc.nodeAt(p)!;
  const ende = p + 1 + par.content.size;
  const sel = (s: EditorState, pos: number) => s.apply(s.tr.setSelection(TextSelection.create(s.doc, pos)));
  switch (op.art) {
    case 'text': {
      // nur an Grenzen zwischen Inline-Knoten bzw. im Text
      const at = p + 1 + (op.at % (par.content.size + 1));
      return st.apply(st.tr.insertText(op.s, at));
    }
    case 'formel': return st.apply(st.tr.insert(ende, N.math_inline.create({ tex: op.tex, delim: op.delim })));
    case 'br': { const s = sel(st, ende); let out = s; zellUmbruch(s, tr => { out = s.apply(tr); }); return out; }
    case 'leeren': return par.content.size ? st.apply(st.tr.delete(p + 1, ende)) : st;
    case 'code': return st.apply(st.tr.insert(ende, schema.text(op.s, [schema.marks.code.create()])));
    case 'rand': {
      // Auswahl über den Tabellenrand: von einem Textblock davor in die Zelle bzw. aus der Zelle in einen dahinter
      let tabPos = -1;
      st.doc.descendants((n, q) => { if (tabPos < 0 && n.type === N.table) tabPos = q; return tabPos < 0; });
      const tabEnde = tabPos + st.doc.nodeAt(tabPos)!.nodeSize;
      let tb = -1;
      st.doc.descendants((n, q) => {
        if (n.type === N.table) return false;
        if (n.isTextblock && (op.vorn ? q >= tabEnde && tb < 0 : q + n.nodeSize <= tabPos)) tb = q + 1 + (op.at % (n.content.size + 1));
        return !n.isTextblock;
      });
      if (tb < 0) return st;
      const innen = p + 1 + (op.at % (par.content.size + 1));
      const s = st.apply(st.tr.setSelection(TextSelection.create(st.doc, op.vorn ? innen : tb, op.vorn ? tb : innen)));
      // prosemirror-tables zieht manche Auswahl am Zellrand zusammen – dann ist nichts zu tun
      const tr = auswahlAusZelle(s);
      if (!tr) { expect(!s.selection.empty && einEndeInZelle(s)).toBe(false); return st; }
      return s.apply(op.tippen ? tr.insertText('x') : tr);
    }
    case 'befehl': {
      const s = sel(st, p + 1);
      const c = op.b === 'ausrichten' ? ausrichten(op.al!) : TABELLEN_BEFEHLE[op.b];
      let out = s;
      c(s, tr => { out = s.apply(tr); });
      return out;
    }
  }
}

describe('Fuzz: Tabellen-Bearbeitung → Speichern → neu laden', () => {
  const VORLAGEN = [
    // $|x|$ ungeschützt machte die Vorlage seit B-3B1 zum Fallback (keine Tabelle): Pipe maskiert
    'A\n\n| a | b |\n|---|:-:|\n| 1 | $\\|x\\|$ |\n| \\| | `c\\|d` |\n\nZ\n',
    '- Punkt\n\n  | x | y | z |\n  |--:|---|:--|\n  | 1 | 2 | 3 |\n\n> Zitat\n',
    'Kopf\n\na | b\n--|--\n1 | 2\n\nEnde\n',
    '> | q |\n> |---|\n> | $\\|v\\|$ |\n',
  ];
  it('Prüfer ok (bis auf die bekannte Grenze: Code mit \\| in einer Zelle), Rest der Datei byte-gleich, Idempotenz, Undo', () => {
    let grenze = 0, laeufe = 0;
    fc.assert(fc.property(fc.nat(VORLAGEN.length - 1), fc.array(opArb, { minLength: 1, maxLength: 6 }), (vi, ops) => {
      const md = VORLAGEN[vi];
      const L = loadMarkdown(md);
      let st = zustand(L.doc);
      // Ausrichtung je Spalte: nur ausrichten und Spaltenbefehle ändern sie
      const a0 = tabAusrichtung(L.doc);
      expect(Array.isArray(a0), md).toBe(true);
      const erw = [...(a0 as (string | null)[])];
      let amRand = false;
      for (const op of ops) {
        const vor = st;
        st = wende(st, op);
        if (op.art === 'rand' && !st.doc.eq(vor.doc)) amRand = true;
        if (op.art === 'befehl') {
          const zs = zellen(vor.doc);
          const $c = vor.doc.resolve(zs[op.zelle % zs.length]);
          const col = $c.index($c.depth - 1);
          const w0 = (tabAusrichtung(vor.doc) as (string | null)[]).length, ist = tabAusrichtung(st.doc);
          const w1 = Array.isArray(ist) ? ist.length : -1;
          if (op.b === 'spalteLinks' && w1 > w0) erw.splice(col, 0, null);
          if (op.b === 'spalteRechts' && w1 > w0) erw.splice(col + 1, 0, null);
          if (op.b === 'spalteLoeschen' && w1 < w0) erw.splice(col, 1);
          if (op.b === 'ausrichten') erw[col] = erw[col] === op.al ? null : op.al!;
        }
        expect(tabAusrichtung(st.doc), JSON.stringify({ md: VORLAGEN[vi], ops, op })).toEqual(erw);
      }
      st.doc.check();
      if (st.doc.eq(L.doc)) return;
      laeufe++;
      const r = saveMarkdown(st.doc, L.baseline);
      // Code-Spanne mit ungerader Backslash-Folge vor | ist in GFM-Zellen nicht schreibbar: muss gemeldet werden
      let codeGrenze = false;
      st.doc.descendants(n => { if (n.isText && n.marks.some(m => m.type.name === 'code') && /(^|[^\\])(\\\\)*\\\|/.test(n.text!)) codeGrenze = true; return true; });
      if (!r.ok) { expect(codeGrenze, JSON.stringify({ md, ops, p: r.problems[0] })).toBe(true); grenze++; return; }
      expect(pruefeGanz(st.doc, r.md).ok, JSON.stringify({ md, ops, out: r.md })).toBe(true);
      // Text außerhalb des Blocks mit der Tabelle unverändert
      let topTab: PMNode | null = null;
      L.doc.forEach(n => { let t = false; n.descendants(c => { if (c.type === N.table) t = true; return !t; }); if (t || n.type === N.table) topTab ??= n; });
      const e = L.baseline.map.get(topTab!)!;
      if (!amRand) expect(r.md.startsWith(md.slice(0, e.from)) && r.md.endsWith(md.slice(e.to)), JSON.stringify({ md, ops, out: r.md })).toBe(true);
      // neu geladen: kanonisch gleich, unverändert gespeichert byte-gleich
      const L2 = loadMarkdown(r.text);
      expect(canonicalEqual(kinder(st.doc), kinder(L2.doc)), JSON.stringify({ md, ops, out: r.md })).toBe(true);
      expect(saveMarkdown(L2.doc, L2.baseline).text).toBe(r.text);
      const f = serializeFresh(L2.doc);
      expect(f.ok).toBe(true);
      // Undo bis zum Original
      const u = alleZurueck(st);
      expect(saveMarkdown(u.doc, L.baseline).text).toBe(md);
    }), { numRuns: 1500, seed: 3317 });
    expect(laeufe).toBeGreaterThan(1000);
    expect(grenze).toBeLessThan(laeufe / 5);
  });
});
