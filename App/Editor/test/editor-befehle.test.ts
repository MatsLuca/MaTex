// Etappe 2: Befehle des Format-Menüs, Suche, Zeilenkarte und Link-Bereich – ohne DOM (EditorState).
import { describe, it, expect, beforeAll } from 'vitest';
import { EditorState, TextSelection, NodeSelection, type Command } from 'prosemirror-state';
import { ladeKern } from '../scripts/kern-laden.mjs';
import { loadMarkdown, saveMarkdown, isClean } from '../src/markdown';
import { befehl, STANDARD, atomErstWaehlen } from '../src/editor/befehle';
import { findeAlle } from '../src/editor/suche';
import { karteAusBaseline } from '../src/editor/zeilen';
import { linkBereich } from '../src/editor/oberflaeche';
import { schema } from '../src/schema';
const schemaCode = schema.marks.code;

beforeAll(() => { ladeKern(); });

function zustand(md: string, wo: string, off = 0) {
  const L = loadMarkdown(md);
  let pos = -1;
  L.doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + off; });
  expect(pos, wo).toBeGreaterThan(-1);
  return { L, st: EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, pos) }) };
}
function lauf(st: EditorState, c: Command): EditorState {
  let out = st;
  expect(c(st, tr => { out = st.apply(tr); })).toBe(true);
  out.doc.check();
  return out;
}
const cmd = (n: string, arg?: unknown) => befehl(n, arg, STANDARD)!;

describe('Format-Befehle', () => {
  it('Überschrift 2 → nur dieser Block ändert sich', () => {
    const md = '# A\n\nerster Absatz\n\n- x\n- y\n';
    const { L, st } = zustand(md, 'erster');
    const s2 = lauf(st, cmd('heading', 2));
    const r = saveMarkdown(s2.doc, L.baseline);
    expect(r.ok).toBe(true);
    expect(r.text).toBe('# A\n\n## erster Absatz\n\n- x\n- y\n');
    const s3 = lauf(s2, cmd('heading', 0));
    expect(saveMarkdown(s3.doc, L.baseline).text).toBe(md);
    expect(isClean(s3.doc, L.baseline)).toBe(true);
  });

  it('Fett über Auswahl', () => {
    const md = 'ein Wort hier\n';
    const L = loadMarkdown(md);
    const st = EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, 5, 9) });
    const s2 = lauf(st, cmd('bold'));
    expect(saveMarkdown(s2.doc, L.baseline).text).toBe('ein **Wort** hier\n');
  });

  it('Aufzählung, nummeriert, Aufgabe umschalten', () => {
    const md = 'Absatz\n';
    const { L, st } = zustand(md, 'Absatz');
    const a = lauf(st, cmd('bulletList'));
    expect(saveMarkdown(a.doc, L.baseline).text).toBe('- Absatz\n');
    const b = lauf(a, cmd('orderedList'));
    expect(saveMarkdown(b.doc, L.baseline).text).toBe('1. Absatz\n');
    const c = lauf(b, cmd('taskList'));
    expect(saveMarkdown(c.doc, L.baseline).text).toBe('- [ ] Absatz\n');
    const d = lauf(c, cmd('taskList'));
    expect(saveMarkdown(d.doc, L.baseline).text).toBe('- Absatz\n');
    const e = lauf(d, cmd('bulletList'));
    expect(saveMarkdown(e.doc, L.baseline).text).toBe(md);
  });

  it('Aufgabe aus normalem Absatz, Zitat, Code-Block, Trennlinie', () => {
    const md = 'a\n\nb\n';
    const { L, st } = zustand(md, 'b');
    expect(saveMarkdown(lauf(st, cmd('taskList')).doc, L.baseline).text).toBe('a\n\n- [ ] b\n');
    expect(saveMarkdown(lauf(st, cmd('blockquote')).doc, L.baseline).text).toBe('a\n\n> b\n');
    expect(saveMarkdown(lauf(st, cmd('codeBlock')).doc, L.baseline).text).toBe('a\n\n```\nb\n```\n');
    const hr = saveMarkdown(lauf(st, cmd('horizontalRule')).doc, L.baseline);
    expect(hr.ok).toBe(true);
    expect(loadMarkdown(hr.text).doc.child(2).type.name).toBe('horizontal_rule');
  });

  it('Einsetzen ohne Format: Zeilen werden Absätze, kein Markdown', () => {
    const md = 'x\n';
    const { L, st } = zustand(md, 'x', 1);
    const s = lauf(st, cmd('pastePlain', '**a**\nb'));
    const r = saveMarkdown(s.doc, L.baseline);
    expect(r.ok).toBe(true);
    const neu = loadMarkdown(r.text).doc;
    expect(neu.textContent).toBe('x**a**b');
  });

  it('Formel aus Auswahl, ohne Auswahl false', () => {
    const md = 'a x^2 b\n';
    const L = loadMarkdown(md);
    const st = EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, 3, 6) });
    expect(saveMarkdown(lauf(st, cmd('mathInline')).doc, L.baseline).text).toBe('a $x^2$ b\n');
    const leer = EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, 3) });
    expect(cmd('mathInline')(leer)).toBe(false);
    expect(befehl('table', null, STANDARD)).toBe(null);
  });
});

describe('Suche, Zeilen, Links', () => {
  it('findet ohne Groß/Klein, auch in Tabellen (atomar)', () => {
    const L = loadMarkdown('Hallo hallo\n\n| HALLO | b |\n|---|---|\n| 1 | 2 |\n');
    const t = findeAlle(L.doc, 'hallo', new Set(['table']));
    expect(t.length).toBe(3);
    expect(t[0].atom).toBe(-1);
    expect(t[2].atom).toBeGreaterThan(0);
    expect(L.doc.textBetween(t[1].from, t[1].to)).toBe('hallo');
  });

  it('Zeilenkarte nach dem Laden', () => {
    const md = '---\na: 1\n---\n# T\n\nx\ny\n\n- a\n- b\n';
    const L = loadMarkdown(md);
    expect(karteAusBaseline(L.doc, L.baseline)).toEqual([{ l: 1, e: 3 }, { l: 4, e: 4 }, { l: 6, e: 7 }, { l: 9, e: 10 }]);
  });

  it('Link-Bereich um den Cursor', () => {
    const { st } = zustand('vor [Linktext](a.md) nach\n', 'Link', 2);
    const b = linkBereich(st)!;
    expect(b.mark.attrs.href).toBe('a.md');
    expect(st.doc.textBetween(b.from, b.to)).toBe('Linktext');
  });
});

describe('Rückschritt/Entf neben atomaren Knoten (erst wählen, dann löschen)', () => {
  const rueck = atomErstWaehlen(-1), entf = atomErstWaehlen(1);
  it('Rückschritt hinter Inline-Formel wählt sie, löscht nichts', () => {
    const md = 'Effizienz $= \\dfrac{a}{b}$. Rest\n';
    const L = loadMarkdown(md);
    let pos = -1;
    L.doc.descendants((n, at) => { if (n.type.name === 'math_inline') pos = at + n.nodeSize; });
    const st = EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, pos) });
    const s2 = lauf(st, rueck);
    expect(s2.selection).toBeInstanceOf(NodeSelection);
    expect((s2.selection as NodeSelection).node.type.name).toBe('math_inline');
    expect(saveMarkdown(s2.doc, L.baseline).text).toBe(md);
    // zweiter Druck: die Auswahl wird gelöscht (deleteSelection greift, unser Befehl nicht)
    expect(rueck(s2, undefined)).toBe(false);
  });
  it('Entf vor Inline-Formel wählt sie', () => {
    const md = 'a $x$ b\n';
    const L = loadMarkdown(md);
    let pos = -1;
    L.doc.descendants((n, at) => { if (n.type.name === 'math_inline') pos = at; });
    const s2 = lauf(EditorState.create({ doc: L.doc, selection: TextSelection.create(L.doc, pos) }), entf);
    expect((s2.selection as NodeSelection).node.type.name).toBe('math_inline');
  });
  it('Rückschritt am Absatzanfang nach Formelblock wählt den Block', () => {
    const md = '$$\nx^2\n$$\n\nText danach\n';
    const { L, st } = zustand(md, 'Text danach');
    const s2 = lauf(st, rueck);
    expect((s2.selection as NodeSelection).node.type.name).toBe('math_block');
    expect(saveMarkdown(s2.doc, L.baseline).text).toBe(md);
  });
  it('Entf am Absatzende vor Tabelle wählt die Tabelle', () => {
    const md = 'Vorher\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    const { L, st } = zustand(md, 'Vorher', 6);
    const s2 = lauf(st, entf);
    expect((s2.selection as NodeSelection).node.type.name).toBe('table');
    expect(saveMarkdown(s2.doc, L.baseline).text).toBe(md);
  });
  it('mitten im Text und neben normalem Text greift der Befehl nicht', () => {
    const { st } = zustand('ab cd\n', 'cd', 1);
    expect(rueck(st, undefined)).toBe(false);
    expect(entf(st, undefined)).toBe(false);
    const { st: s2 } = zustand('# A\n\nB\n', 'B');
    expect(rueck(s2, undefined)).toBe(false);
  });
});

describe('Inline-Code ohne Tipphilfen', () => {
  it('code-Mark rendert spellcheck/autocorrect aus', () => {
    const spec = (schemaCode as any).spec.toDOM(null, true);
    expect(spec[1]).toMatchObject({ spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' });
  });
});
