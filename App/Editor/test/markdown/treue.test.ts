// Etappe 1A: Parser, Baseline-Patching, Serializer, SourceMeta – gezielte Fälle.
import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { schema } from '../../src/schema';
import { loadMarkdown, saveMarkdown, serializeFresh, isClean, canonicalEqual, parseBlocks, pruefeGanz, rebaseline } from '../../src/markdown/index';
import { schneide } from '../../src/markdown/parse';
import { readSource } from '../../src/markdown/source';
import { zustand, rueckgaengig, nurImBereich } from './edits';

ladeKern();
const S = schema;
const BOM = String.fromCharCode(0xfeff);

/** Laden, mit f den Zustand ändern, speichern. */
function aendern(md: string, f: (doc: PMNode, st: ReturnType<typeof zustand>) => ReturnType<typeof zustand>['tr']) {
  const L = loadMarkdown(md);
  const st = zustand(L.doc);
  const st1 = st.apply(f(L.doc, st));
  const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
  return { L, st1, out };
}
/** Position des n-ten Vorkommens von text (Dokument-Position). */
function posVon(doc: PMNode, text: string, nach = 0): number {
  let pos = -1;
  doc.descendants((n, p) => { if (pos < 0 && n.isText && n.text!.includes(text)) pos = p + n.text!.indexOf(text) + nach; return pos < 0; });
  if (pos < 0) throw new Error('nicht gefunden: ' + text);
  return pos;
}
function blockPos(doc: PMNode, typ: string, nr = 0): { pos: number; node: PMNode } {
  let hit: { pos: number; node: PMNode } | null = null, k = 0;
  doc.descendants((n, p) => { if (!hit && n.type.name === typ) { if (k++ === nr) hit = { pos: p, node: n }; } return !hit; });
  if (!hit) throw new Error('kein ' + typ);
  return hit;
}

describe('SourceMeta und Zeilenenden', () => {
  it('erkennt BOM, CRLF, gemischte Enden, Schlussumbruch', () => {
    expect(readSource(BOM + 'a\r\nb\r\n').meta).toMatchObject({ bom: true, eol: '\r\n', lineEndings: null, trailingNewline: true });
    expect(readSource('a\nb\r\nc').meta).toMatchObject({ bom: false, lineEndings: ['\n', '\r\n'], trailingNewline: false });
    expect(readSource('a\rb\n').meta.lineEndings).toEqual(['\r', '\n']);
    expect(readSource('- x\n- y\n\n  * z\n').meta.bulletMarker).toBe('-');
  });

  it('laden + speichern ist byte-gleich für BOM, CRLF, gemischte Enden, fehlenden Schlussumbruch, Tabs, Leerraum am Zeilenende', () => {
    for (const md of [BOM + '# T\r\n\r\nText\r\n', 'a\nb\r\nc\rd', 'ohne Umbruch', '\tTab\n\n- x  \n- y\t\n', '\n\n\n', '', '   ', BOM, '---\na: 1\n---\n', 'x\n\n\n\n']) {
      const L = loadMarkdown(md);
      const out = saveMarkdown(L.doc, L.baseline);
      expect(out.text, JSON.stringify(md)).toBe(md);
      expect(out.fresh).toBe(0);
      expect(isClean(L.doc, L.baseline)).toBe(true);
    }
  });

  it('CRLF bleibt beim Bearbeiten erhalten, auch in neuen Zeilen', () => {
    const md = '# T\r\n\r\nalpha beta\r\n\r\nletzter\r\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText(' NEU', posVon(d, 'alpha', 5)));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('# T\r\n\r\nalpha NEU beta\r\n\r\nletzter\r\n');
  });

  it('gemischte Enden: unveränderte Zeilen behalten ihr Ende, neue bekommen das überwiegende', () => {
    const md = 'a\r\n\r\nb\n\nc\r\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const p = blockPos(L.doc, 'paragraph', 1);
    const st1 = st.apply(st.tr.insert(p.pos + p.node.nodeSize, S.node('paragraph', null, [S.text('neu')])));
    const out = saveMarkdown(st1.doc, L.baseline);
    expect(out.text).toBe('a\r\n\r\nb\n\nneu\r\n\r\nc\r\n');
  });

  it('BOM wird gemerkt und vorangestellt', () => {
    const { out } = aendern(BOM + 'x y\n', (d, st) => st.tr.insertText('!', posVon(d, 'x', 1)));
    expect(out.text).toBe(BOM + 'x! y\n');
  });
});

describe('Slicer', () => {
  it('Stücke ergeben lückenlos den Text, auch bei bekannten marked-Lücken (A1.1–A1.3)', () => {
    const K = (globalThis as any).MaTexKern;
    for (const md of ['>-\na', '- a\t', '#\n ', '> > b\n> c\nlazy\n', 'a\n\n- b\n\n\n']) {
      const t = K.tokenize(md);
      const st = schneide(t.body, t.tokens);
      expect(st.map(s => t.body.slice(s.from, s.to)).join(''), JSON.stringify(md)).toBe(t.body);
      const L = loadMarkdown(md);
      expect(saveMarkdown(L.doc, L.baseline).text).toBe(md);
    }
  });

  it('Lücke wird raw_markdown_fallback und bleibt beim Speichern 1:1', () => {
    const L = loadMarkdown('Text\n\n>-\na\n\nEnde');
    expect(L.fallbacks).toBe(1);
    const st = zustand(L.doc);
    const st1 = st.apply(st.tr.insertText('!', posVon(L.doc, 'Ende', 4)));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Text\n\n>-\na\n\nEnde!');
  });
});

describe('Baseline-Patching', () => {
  const doc3 = '# Kopf\n\nErster Absatz mit __fett__ und \\* Stern.\n\n\n\nZweiter  Absatz &amp; &rarr; Pfeil.\n\n* * *\n\n- [ ] eins\n-   [x] zwei\n- [ ] drei\n';

  it('neuer Absatz oben verschiebt nichts (keine Index-Zuordnung)', () => {
    const L = loadMarkdown(doc3);
    const st = zustand(L.doc);
    const st1 = st.apply(st.tr.insert(0, S.node('paragraph', null, [S.text('Ganz neu.')])));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Ganz neu.\n\n' + doc3);
    expect(out.fresh).toBe(1);
  });

  it('Blöcke vertauschen: nur deren Bytes ändern sich, raw bleibt (WeakMap)', () => {
    const L = loadMarkdown('A\n\nB *b*\n\nC\n');
    const st = zustand(L.doc);
    const b = L.doc.child(1), c = L.doc.child(2);
    const p1 = L.doc.child(0).nodeSize;
    const st1 = st.apply(st.tr.replaceWith(p1, p1 + b.nodeSize + c.nodeSize, [c, b]));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('A\n\nC\n\nB *b*\n');
    expect(out.fresh).toBe(0);
  });

  it('Wort tippen: Rest des Absatzes byte-gleich (__, \\*, Entities, doppelte Leerzeichen)', () => {
    const { out, L } = aendern(doc3, (d, st) => st.tr.insertText('X', posVon(d, 'Zweiter', 7)));
    expect(out.ok).toBe(true);
    expect(out.text).toBe(doc3.replace('Zweiter', 'ZweiterX'));
    expect(nurImBereich(L.baseline.src, out.md, [L.baseline.root.entries[2].from, L.baseline.root.entries[2].to])).toBe(true);
  });

  it('Fett setzen und Inline-Formel einfügen: nur der Absatz ändert sich', () => {
    const r1 = aendern(doc3, (d, st) => st.tr.addMark(posVon(d, 'Stern'), posVon(d, 'Stern', 5), S.marks.strong.create()));
    expect(r1.out.text).toBe(doc3.replace('Stern.', '**Stern**.'));
    const r2 = aendern(doc3, (d, st) => st.tr.insert(posVon(d, 'Pfeil'), [S.node('math_inline', { tex: 'x^2', delim: '$' }), S.text(' ')]));
    expect(r2.out.text).toBe(doc3.replace('Pfeil', '$x^2$ Pfeil'));
  });

  it('Häkchen in einer Liste: nur die Box des einen Punkts ändert sich', () => {
    const items = Array.from({ length: 40 }, (_, i) => (i % 3 ? '- [ ] Punkt ' + i : '*   [X] Punkt ' + i)).join('\n');
    const md = 'Liste:\n\n' + items + '\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const li = blockPos(L.doc, 'list_item', 7);
    const st1 = st.apply(st.tr.setNodeMarkup(li.pos, undefined, { checked: true }));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe(md.replace('- [ ] Punkt 7', '- [x] Punkt 7'));
    // Box im zweiten Stil bleibt in diesem Stil
    const li2 = blockPos(L.doc, 'list_item', 9);
    const out2 = saveMarkdown(st.apply(st.tr.setNodeMarkup(li2.pos, undefined, { checked: false })).doc, L.baseline);
    expect(out2.text).toBe(md.replace('*   [X] Punkt 9', '*   [ ] Punkt 9'));
  });

  it('Verschachtelter Listenpunkt: übrige Punkte und Einrückung bleiben', () => {
    const md = '1. eins\n   - a\n   - b mit $x$\n2. zwei\n\n    Absatz im Punkt\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText('!', posVon(d, 'a', 1)));
    expect(out.ok).toBe(true);
    expect(out.text).toBe(md.replace('- a\n', '- a!\n'));
  });

  it('Tabellenzelle: nur die Zeile ändert sich, Pipe in Formel wird maskiert', () => {
    const md = '| A  |  B |\n|:---|---:|\n| $\\|x\\|$ | `p\\|q` |\n| zwei | drei |\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const end = posVon(L.doc, 'drei', 4);
    const st1 = st.apply(st.tr.insert(end, [S.text(' '), S.node('math_inline', { tex: '|y|', delim: '$' })]));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('| A  |  B |\n|:---|---:|\n| $\\|x\\|$ | `p\\|q` |\n| zwei | drei $\\|y\\|$ |\n');
  });

  it('Blockformeln: \\[…\\], align und $$ einzeilig behalten ihre Form', () => {
    const md = 'Text\n\n\\[\n  a = b\n\\]\n\n\\begin{align}\nx &= 1 \\\\\ny &= 2\n\\end{align}\n\n$$ c^2 $$\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    let tr = st.tr;
    const neu: Record<string, [string, string]> = { '\\[': ['a = b', "a = b'"], env: ['y &= 2', "y &= 2'"], '$$': ['c^2', "c^2'"] };
    L.doc.descendants((n, p) => { if (n.type.name === 'math_block') { const [a, b] = neu[n.attrs.delim]; tr = tr.setNodeMarkup(p, undefined, { ...n.attrs, tex: String(n.attrs.tex).replace(a, b) }); } });
    const out = saveMarkdown(st.apply(tr).doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe("Text\n\n\\[\n  a = b'\n\\]\n\n\\begin{align}\nx &= 1 \\\\\ny &= 2'\n\\end{align}\n\n$$ c^2' $$\n");
  });

  it('Undo: Original-Bytes und sauber (dirty = false)', () => {
    const { L, st1, out } = aendern(doc3, (d, st) => st.tr.insertText('Q', posVon(d, 'Kopf', 2)));
    expect(out.text).not.toBe(doc3);
    expect(isClean(st1.doc, L.baseline)).toBe(false);
    const st2 = rueckgaengig(st1);
    const u = saveMarkdown(st2.doc, L.baseline);
    expect(u.text).toBe(doc3);
    expect(isClean(st2.doc, L.baseline)).toBe(true);
  });

  it('Block löschen zwischen zwei Listen: Listen bleiben getrennt (Marker-Wechsel), Prüfer ok', () => {
    const md = '- a\n- b\n\nTrenner\n\n- c\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const p = L.doc.child(0).nodeSize;
    const st1 = st.apply(st.tr.delete(p, p + L.doc.child(1).nodeSize));
    const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('- a\n- b\n\n* c\n');
  });

  it('opake Blöcke bleiben unverändert: <details>, Kommentare, <img width>, Front Matter, link_def', () => {
    const md = '---\ntitel: x\n---\n<details>\n<summary>S</summary>\n\nInhalt\n</details>\n\n<!-- Notiz -->\n\nBild <img src="a.png" width="50%"> und [r][id].\n\n[id]: http://x.de "T"\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText('!', posVon(d, 'Inhalt', 6)));
    expect(out.ok).toBe(true);
    expect(out.text).toBe(md.replace('Inhalt', 'Inhalt!'));
    const r2 = aendern(md, (d, st) => st.tr.insertText('!', posVon(d, 'und', 3)));
    expect(r2.out.text).toBe(md.replace('und [r]', 'und! [r]'));
  });

  it('rebaseline nach dem Sichern: Editor-Baum ist sauber, nächste Änderung wieder minimal', () => {
    const md = '# T\n\nAlpha beta.\n\n- [ ] a\n- [ ] b\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const st1 = st.apply(st.tr.insertText('X', posVon(L.doc, 'Alpha', 5)));
    const out = saveMarkdown(st1.doc, L.baseline);
    const B = rebaseline(st1.doc, out.text)!;
    expect(B).not.toBeNull();
    expect(isClean(st1.doc, B)).toBe(true);
    const li = blockPos(st1.doc, 'list_item', 1);
    const st2 = st1.apply(st1.tr.setNodeMarkup(li.pos, undefined, { checked: true }));
    expect(saveMarkdown(st2.doc, B).text).toBe('# T\n\nAlphaX beta.\n\n- [ ] a\n- [x] b\n');
  });

  it('leere Datei = ein leerer Absatz; Tippen erzeugt Text mit Schlussumbruch-Konvention', () => {
    const L = loadMarkdown('');
    expect(L.doc.childCount).toBe(1);
    expect(L.doc.firstChild!.type.name).toBe('paragraph');
    const st = zustand(L.doc);
    const out = saveMarkdown(st.apply(st.tr.insertText('Hallo', 1)).doc, L.baseline);
    expect(out.text).toBe('Hallo');
  });
});

describe('Serializer: minimales, kontextabhängiges Escaping', () => {
  const absatz = (...c: PMNode[]) => S.node('doc', null, [S.node('paragraph', null, c)]);
  const t = (s: string, ...marks: string[]) => S.text(s, marks.map(m => S.marks[m].create()));
  const fall = (d: PMNode) => { const r = serializeFresh(d, { verify: 'full' }); expect(r.ok, r.md + ' ' + JSON.stringify(r.problems)).toBe(true); return r.md.replace(/\n$/, ''); };

  it('lässt harmlose Zeichen in Ruhe ($5, snake_case, a * b, Klammern)', () => {
    expect(fall(absatz(t('Kostet $5 und $10, snake_case_name, a * b, (x) [y'))))
      .toBe('Kostet $5 und $10, snake_case_name, a * b, (x) [y');
  });
  it('maskiert, was sonst Markdown/Mathe wäre', () => {
    expect(fall(absatz(t('Preis $x$ und *stern* und `code` und <b> und &amp;')))).toBe('Preis \\$x$ und \\*stern\\* und \\`code\\` und \\<b> und \\&amp;');
    expect(fall(absatz(t('# keine Überschrift')))).toBe('\\# keine Überschrift');
    expect(fall(absatz(t('1. keine Liste')))).toBe('1\\. keine Liste');
    expect(fall(absatz(t('- auch nicht')))).toBe('\\- auch nicht');
    expect(fall(absatz(t('> kein Zitat')))).toBe('\\> kein Zitat');
    expect(fall(absatz(t('\\(kein\\) \\[x\\]')))).toBe('\\\\(kein\\\\) \\\\\\[x\\\\]');
  });
  it('Zeilenanfang nach weichem Umbruch', () => {
    expect(fall(absatz(t('a\n# b\n- c\n---')))).toBe('a\n\\# b\n\\- c\n\\---');
  });
  it('Marks über Grenzen: Link in Kursiv, Fett in Durchgestrichen', () => {
    const link = S.marks.link.create({ href: 'http://x.de' });
    const d = absatz(S.text('Quelle: ', [S.marks.em.create()]), S.text('hier', [link, S.marks.em.create()]));
    expect(fall(d)).toBe('*Quelle: [hier](http://x.de)*');
    const d2 = absatz(S.text('Frage:', [S.marks.em.create(), S.marks.strike.create()]), S.text(' Rest', [S.marks.strike.create()]));
    expect(fall(d2)).toBe('~~*Frage:* Rest~~');
  });
  it('Ziffer direkt nach $-Formel wird Entity (sonst wäre es keine Formel)', () => {
    const d = absatz(S.node('math_inline', { tex: 'x', delim: '$' }), t('5 Stück'));
    expect(fall(d)).toBe('$x$&#53; Stück');
  });
  it('Code mit Backticks, harte Umbrüche, Unter-/Hochstellung', () => {
    const d = absatz(t('a `b` c', 'code'), S.node('hard_break'), t('H'), t('2', 'sub'), t('O'));
    expect(fall(d)).toBe('``a `b` c``  \nH<sub>2</sub>O');
  });
  it('Tabellenzelle: | im Text und in Formeln wird \\|', () => {
    const zelle = (typ: string, ...c: PMNode[]) => S.node(typ, null, [S.node('paragraph', null, c)]);
    const d = S.node('doc', null, [S.node('table', null, [
      S.node('table_row', null, [zelle('table_header', t('a|b')), zelle('table_header', t('c'))]),
      S.node('table_row', null, [zelle('table_cell', S.node('math_inline', { tex: '|x|', delim: '$' })), zelle('table_cell', t('x', 'code'), t(' | '))]),
    ])]);
    expect(fall(d)).toBe('| a\\|b | c |\n| --- | --- |\n| $\\|x\\|$ | `x` \\| |');
  });
});

describe('canonicalEqual', () => {
  it('ignoriert Syntax (ATX/Setext, Marker, weiche Umbrüche), nicht Inhalt', () => {
    expect(canonicalEqual(parseBlocks('Titel\n===\n\n* a\n* b'), parseBlocks('# Titel\n\n- a\n- b'))).toBe(true);
    expect(canonicalEqual(parseBlocks('a\nb __c__'), parseBlocks('a b **c**'))).toBe(true);
    expect(canonicalEqual(parseBlocks('a $x$'), parseBlocks('a \\(x\\)'))).toBe(false);
    expect(canonicalEqual(parseBlocks('- [ ] a'), parseBlocks('- [x] a'))).toBe(false);
    expect(canonicalEqual(parseBlocks('1. a'), parseBlocks('2. a'))).toBe(false);
  });
  it('pruefeGanz bestätigt geladene Dokumente', () => {
    const md = '# T\n\n- a\n  - b\n\n> z\n\n| x |\n|---|\n| y |\n';
    expect(pruefeGanz(loadMarkdown(md).doc, md).ok).toBe(true);
  });
});

describe('Durchsicht Runde 1: mehrere Edits, Teilen/Verbinden, Adressen, verschachtelte Punkte', () => {
  const posNach = (doc: PMNode, t: string) => posVon(doc, t, t.length);
  it('zwei bearbeitete Absätze nah beieinander: ok, ohne Entities (Prüffenster sieht echte Nachbarn)', () => {
    const md = ['Eins a.', 'Zwei b.', 'Drei c.', 'Vier d.', 'Fuenf e.', 'Sechs f.', 'Sieben g.'].join('\n\n') + '\n';
    const L = loadMarkdown(md);
    let st = zustand(L.doc);
    st = st.apply(st.tr.insertText('X', posNach(st.doc, 'Eins')));
    st = st.apply(st.tr.insertText('X', posNach(st.doc, 'Drei')));
    const out = saveMarkdown(st.doc, L.baseline);
    expect(out.ok).toBe(true);
    expect(out.text).toBe(md.replace('Eins', 'EinsX').replace('Drei', 'DreiX'));
  });
  it('getippte Adressen bleiben Text, minimal maskiert; unberührter Autolink bleibt roh', () => {
    const md = 'Text a.\n\nNoch <https://a.de> hier.\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText(' https://b.de www.beispiel.de a@b.de', posNach(d, 'hier')));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Text a.\n\nNoch <https://a.de> hier https\\://b.de www\\.beispiel.de a\\@b.de.\n');
  });
  it('Verbinden "**a:**" + "Wort": schließender Marker bleibt gültig (Buchstabe danach als Entity)', () => {
    const md = '**Closing Assessment:**\n\nOverall good.\n';
    const { out } = aendern(md, (d, st) => st.tr.join(d.child(0).nodeSize));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('**Closing Assessment:**&#79;verall good.\n');
  });
  it('Verbinden zweier Spannen mit gleichem Marker-Zeichen: ohne Entities schreibbar', () => {
    for (const md of ['### Kapitel *RMS*\n\n**Beispiel:**\n', '**liefern.**\n\n*Merkhilfe: x*\n']) {
      const { out, st1 } = aendern(md, (d, st) => st.tr.join(d.child(0).nodeSize));
      expect(out.ok, md).toBe(true);
      expect(pruefeGanz(st1.doc, out.md).ok).toBe(true);
      expect(out.text).not.toMatch(/&#/);
    }
  });
  it('Edit im verschachtelten Punkt mit Tabs: nur die geänderte Zeile ändert sich', () => {
    const md = '-\ta\n\t-\ttab eins\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText(' neu', posNach(d, 'tab eins')));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('-\ta\n\t-\ttab eins neu\n');
  });
  it('Zitat: Edit lässt "> "-Leerzeilen und die leere Schlusszeile stehen', () => {
    const md = '> eins\n> \n> zwei drei\n>\n';
    const { out } = aendern(md, (d, st) => st.tr.insertText('X', posNach(d, 'zwei')));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('> eins\n> \n> zweiX drei\n>\n');
  });
  it('Enter teilt einen Absatz: Trennzeichen danach bleibt (zwei Leerzeilen)', () => {
    const md = 'erster Absatz hier\n\n\nzweiter\n';
    const { out } = aendern(md, (d, st) => st.tr.split(posNach(d, 'erster')));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('erster\n\n Absatz hier\n\n\nzweiter\n'.replace('\n\n Absatz', '\n\nAbsatz'));
  });
  it('Block zwischen zwei Listen verschoben: zweite Liste wechselt nur den Marker', () => {
    const md = '**A**\n\n- a1\n- a2\n\n**B**\n\n- b1\n- b2\n';
    const { out } = aendern(md, (d, st) => { const n = d.child(1), m = d.child(2); const p = d.child(0).nodeSize; const tr = st.tr.delete(p, p + n.nodeSize); tr.insert(p + m.nodeSize, n); return tr; });
    expect(out.ok).toBe(true);
    expect(out.text).toBe('**A**\n\n**B**\n\n- a1\n- a2\n\n* b1\n* b2\n');
  });
  it('Neuer Block nach offenem Code-Fence am Dateiende: Fence wird geschlossen', () => {
    const md = 'Text\n\n```\ncode';
    const { out } = aendern(md, (d, st) => st.tr.insert(d.content.size, S.node('paragraph', null, [S.text('Neu')])));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Text\n\n```\ncode\n```\n\nNeu');
  });
  it('gelöschte Referenz-Definition: Nutzer schreiben den Link aus, nichts zeigt ins Leere', () => {
    const md = 'Siehe [Doku][d] hier.\n\n[d]: https://d.de\n\nEnde\n';
    const { out, st1 } = aendern(md, (d, st) => { let p = 0; for (let k = 0; k < 1; k++) p += d.child(k).nodeSize; return st.tr.delete(p, p + d.child(1).nodeSize); });
    expect(out.ok).toBe(true);
    expect(pruefeGanz(st1.doc, out.md).ok).toBe(true);
    expect(out.text).toBe('Siehe [Doku](https://d.de) hier.\n\nEnde\n');
  });
  it('eingerückte Liste: neu erzeugter Punkt behält die Einrückung der Liste', () => {
    const md = 'Absatz:\n\n   - eins\n   - zwei drei\n   - vier\n';
    const { out } = aendern(md, (d, st) => st.tr.insert(posNach(d, 'zwei'), [S.node('math_inline', { tex: 'x', delim: '$' })]));
    expect(out.ok).toBe(true);
    expect(out.text).toBe('Absatz:\n\n   - eins\n   - zwei$x$ drei\n   - vier\n');
  });
});

describe('Durchsicht Runde 2: Tabs in Code im Listenpunkt, Folgen nach dem Sichern', () => {
  const tippen = (md: string, text: string, nach: number, was: string) => aendern(md, (d, st) => st.tr.insertText(was, posVon(d, text, nach)));

  it('getippter Tab in Code-Spanne und Code-Block im Listenpunkt: schreibbar, Tab steht in der Datei', () => {
    const a = tippen('1. x\n   `b c`', 'b c', 1, '\t');
    expect(a.out.ok).toBe(true);
    expect(a.out.md).toBe('1. x\n   `b\t c`');
    const b = tippen('- a\n\n  ```\n  code\n  ```', 'code', 2, '\t');
    expect(b.out.ok).toBe(true);
    expect(b.out.md).toBe('- a\n\n  ```\n  co\tde\n  ```');
  });

  it('Code mit Tab im Listenpunkt: Tab im Baum, Edit in der Zeile lässt ihn stehen (auch mit neuer Zeile)', () => {
    const md = '- a\n\n  ```go\n  func f() {\n  \treturn 1\n  ```';
    const L = loadMarkdown(md);
    expect(blockPos(L.doc, 'code_block').node.textContent).toBe('func f() {\n\treturn 1');
    expect(tippen(md, 'return', 0, 'X').out.md).toBe('- a\n\n  ```go\n  func f() {\n  \tXreturn 1\n  ```');
    const z = tippen(md, 'return', 0, 'x := 2\n\t');
    expect(z.out.ok).toBe(true);
    expect(z.out.md).toBe('- a\n\n  ```go\n  func f() {\n  \tx := 2\n  \treturn 1\n  ```');
    // verschachtelt, Tab-Einrückung des Punkts, eingerückter Code
    const v = '- a\n  - b\n\n        \tcode\n    \t`x\ty`\n';
    expect(tippen(v, 'code', 0, 'W').out.md).toBe('- a\n  - b\n\n        \tWcode\n    \t`x\ty`\n');
  });

  it('Tab im Absatz bzw. in einer Code-Spanne des Punkts: Edit davor in derselben Zeile lässt ihn stehen', () => {
    expect(tippen('1. x\n   y\tz w', 'y', 0, 'W').out.md).toBe('1. x\n   Wy\tz w');
    const c = tippen('1. x\n   y\tz `a\tb` w', 'y', 0, 'W');
    expect(c.out.md).toBe('1. x\n   Wy\tz `a\tb` w');
    expect(c.out.ok).toBe(true);
  });

  it('nach dem Sichern (rebaseline): auch nur kanonisch gleiche Blöcke bleiben zugeordnet, leere Absätze stören nicht', () => {
    const md = '# T\n\nerster  \nzweiter\n\n- a\n- b\n\nletzter\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    // leerer Absatz nach der Überschrift (wird nicht geschrieben) + Edit im letzten Absatz
    const st1 = st.apply(st.tr.insert(blockPos(L.doc, 'heading').node.nodeSize, S.node('paragraph')));
    const o1 = saveMarkdown(st1.doc, L.baseline);
    expect(o1.text).toBe(md);
    const b = rebaseline(st1.doc, o1.text)!;
    expect(b).not.toBeNull();
    const st2 = st1.apply(st1.tr.insertText('X', posVon(st1.doc, 'letzter')));
    const o2 = saveMarkdown(st2.doc, b);
    expect(o2.ok).toBe(true);
    expect(o2.text).toBe('# T\n\nerster  \nzweiter\n\n- a\n- b\n\nXletzter\n');
  });

  it('geteilte Überschrift vor einer bearbeiteten Liste: Liste behält Trennzeichen und Form (Hinweis aus ihrer Lücke)', () => {
    const md = '## Ablauf\n\n1. **A:**\n   - x\n   - y\n\n2. **B:**\n   - z\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const tr = st.tr.split(posVon(L.doc, 'Ablauf', 2));
    tr.insertText('W', tr.mapping.map(posVon(L.doc, 'z')));
    const out = saveMarkdown(st.apply(tr).doc, L.baseline);
    expect(out.ok).toBe(true);
    expect(out.md).toBe('## Ab\n\n## lauf\n\n1. **A:**\n   - x\n   - y\n\n2. **B:**\n   - Wz\n');
  });

  it('Zitat mit Liste: Punkt teilen lässt "> " der folgenden Zeilen stehen', () => {
    const md = '> **Bild:**\n> - eins zwei\n>\n> - drei\n';
    const { out } = aendern(md, (d, st) => st.tr.split(posVon(d, 'zwei'), 2));
    expect(out.ok).toBe(true);
    expect(out.md.split('\n').filter(l => l.startsWith('>-'))).toEqual([]);
  });
it('gleicher Absatz zweimal (nach dem Sichern): der neue nimmt dem alten weder Eintrag noch Trennzeichen', () => {
    const md = '# H\n\nKonvertiert x.\n\n## Ablauf\n\nEnde.\n';
    const L = loadMarkdown(md);
    let st = zustand(L.doc);
    const absatz = () => S.node('paragraph', null, [S.text('Neuer Absatz von Hand.')]);
    const nach = (d: PMNode, i: number) => { let p = 0; for (let k = 0; k <= i; k++) p += d.child(k).nodeSize; return p; };
    st = st.apply(st.tr.insert(nach(st.doc, 2), absatz()));
    const o1 = saveMarkdown(st.doc, L.baseline);
    expect(o1.md).toBe('# H\n\nKonvertiert x.\n\n## Ablauf\n\nNeuer Absatz von Hand.\n\nEnde.\n');
    const b = rebaseline(st.doc, o1.text)!;
    st = st.apply(st.tr.insert(nach(st.doc, 0), absatz()));
    const o2 = saveMarkdown(st.doc, b);
    expect(o2.ok).toBe(true);
    expect(o2.md).toBe('# H\n\nNeuer Absatz von Hand.\n\nKonvertiert x.\n\n## Ablauf\n\nNeuer Absatz von Hand.\n\nEnde.\n');
    expect(nurImBereich(b.src, o2.md, [3, 5])).toBe(true);
  });

  it('neuer Absatz vor einem Absatz mit fauler Liste + Einfügen mehrerer Blöcke im Punkt: schreibbar, faule Zeilen eingerückt', () => {
    const md = '## K\n\nAllgemeines\nForum\n1. A\nV1\n2. Biegelinie des Balkens\nV4\nV5\n3. C\n';
    const L = loadMarkdown(md);
    const st = zustand(L.doc);
    const snip = loadMarkdown('Kopf\n\n## Ü\n\n1. eins\n2. zwei\n\n$\nE = mc^2\n$\n\nEnde').doc;
    const tr = st.tr.insert(L.doc.child(0).nodeSize, S.node('paragraph', null, [S.text('Neuer Absatz.')]));
    const at = tr.mapping.map(posVon(L.doc, 'Balkens', 3));
    tr.replace(at, at, snip.slice(1, snip.content.size - 1));
    const out = saveMarkdown(st.apply(tr).doc, L.baseline);
    expect(out.ok).toBe(true);
    expect(out.md.startsWith('## K\n\nNeuer Absatz.\n\nAllgemeines\nForum\n1. A\nV1\n2. Biegelinie des BalKopf\n')).toBe(true);
    expect(out.md).toContain('   Endekens\n   V4\n   V5\n3. C\n');
  });
});
