// Schreib-Prüfer: künstlich kaputte Serialisierungen müssen zu 100 % geblockt werden; die Notbremse greift beim Speichern.
import { describe, it, expect } from 'vitest';
import type { Node as PMNode } from 'prosemirror-model';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { schema } from '../../src/schema';
import { loadMarkdown, saveMarkdown, serializeFresh, verifyBlock, parseBlocks } from '../../src/markdown/index';
import { zustand } from './edits';

ladeKern();
const S = schema;

// [richtiges Markdown, kaputte Serialisierung, was kaputt ist]
const FAELLE: [string, string, string][] = [
  ['| a | b |\n|---|---|\n| x \\| y | z |', '| a | b |\n|---|---|\n| x | y | z |', 'vergessenes \\| in Tabellenzelle'],
  ['| a | b |\n|---|---|\n| $\\|x\\|$ | z |', '| a | b |\n|---|---|\n| $|x|$ | z |', 'vergessenes \\| in Formel in Zelle'],
  ['\\begin{align}\nx &= 1\n\\end{align}', '\\begin{align}\nx &= 1\n\\end{alig}', 'gebrochenes align'],
  ['\\begin{align}\nx &= 1\n\\end{align}', '\\begin{align}\nx &= 1', 'align ohne Ende'],
  ['Drücke <kbd>Cmd</kbd>', 'Drücke Cmd', 'verschlucktes <kbd>'],
  ['H<sub>2</sub>O', 'H2O', 'verschlucktes <sub>'],
  ['a $x^2$ b', 'a x^2 b', 'verlorene Inline-Formel'],
  ['a $x^2$ b', 'a \\(x^2\\) b', 'geänderter Formel-Begrenzer'],
  ['a $x^2$ b', 'a $x^3$ b', 'geänderter Formel-Inhalt'],
  ['a $x$ und $y$', 'a $x$ und y', 'zweite Formel verloren'],
  ['$$\na=b\n$$', '\\[\na=b\n\\]', 'Blockformel-Begrenzer'],
  ['$$\na=b\n$$', 'a=b', 'Blockformel wird Text'],
  ['- [x] erledigt', '- erledigt', 'verlorenes Häkchen'],
  ['- [x] erledigt', '- [ ] erledigt', 'Häkchen-Zustand'],
  ['## Titel', '### Titel', 'Überschrift-Ebene'],
  ['## Titel', 'Titel', 'Überschrift wird Text'],
  ['[t](http://a.de)', '[t](http://b.de)', 'Link-Ziel'],
  ['[t](http://a.de "x")', '[t](http://a.de)', 'Link-Titel'],
  ['**fett**', 'fett', 'verlorenes Fett'],
  ['*kursiv*', '**kursiv**', 'falsche Hervorhebung'],
  ['~~weg~~', 'weg', 'verlorenes Durchgestrichen'],
  ['`code`', 'code', 'verlorener Code'],
  ['a \\*nicht kursiv\\* b', 'a *nicht kursiv* b', 'vergessenes Escaping *'],
  ['Preis \\$x$ und $y', 'Preis $x$ und $y', 'vergessenes Escaping $'],
  ['1\\. kein Punkt', '1. kein Punkt', 'vergessenes Escaping Liste'],
  ['\\# kein Titel', '# kein Titel', 'vergessenes Escaping #'],
  ['- a\n- b\n- c', '- a\n- c', 'verlorener Listenpunkt'],
  ['3. a\n4. b', '1. a\n2. b', 'Startnummer'],
  ['- a\n- b', '- a\n\n- b', 'eng → locker'],
  ['> zitiert', 'zitiert', 'verlorenes Zitat'],
  ['```py\nx\n```', '```js\nx\n```', 'Code-Sprache'],
  ['```py\nx\n```\n\nDanach', '```py\nx\n\nDanach', 'Fence nicht geschlossen (verschluckt den Rest)'],
  ['![alt](a.png)', '![alt](b.png)', 'Bildquelle'],
  ['<img src="a.png" width="50%">', '<img src="a.png">', 'Bildbreite'],
  ['a  \nb', 'a\nb', 'harter Umbruch verloren'],
  ['Erster\n\nZweiter', 'Erster\nZweiter', 'zwei Absätze verschmolzen'],
  ['Text mit Wort', 'Text mit Wurt', 'Tippfehler im Text'],
  ['<details>\n<summary>S</summary>\n</details>', '<details>\n<summary>S</summary>', 'HTML-Block gekürzt'],
  ['[id]: http://x.de', '[id]: http://y.de', 'Referenz-Ziel'],
  ['| a | b |\n|:--|--:|\n| x | y |', '| a | b |\n|---|---|\n| x | y |', 'Spaltenausrichtung'],
  ['```mermaid\ngraph TD\n```', '```\ngraph TD\n```', 'Mermaid wird Code'],
];

describe('Schreib-Prüfer: Negativtests', () => {
  it('blockt jede kaputte Serialisierung (' + FAELLE.length + ' Fälle)', () => {
    const durch: string[] = [];
    for (const [gut, kaputt, was] of FAELLE) {
      const nodes = parseBlocks(gut);
      expect(verifyBlock(nodes, gut).ok, 'richtig muss durchgehen: ' + was).toBe(true);
      if (verifyBlock(nodes, kaputt).ok) durch.push(was);
    }
    expect(durch).toEqual([]);
  });

  it('Notbremse: unschreibbare Zustände liefern ok=false statt still zu schreiben', () => {
    // eine Zeile $$ im Inhalt einer $$-Blockformel kann nicht als $$-Block geschrieben werden
    const L = loadMarkdown('Text\n\n$$\na\n$$\n');
    const st = zustand(L.doc);
    let pos = -1; L.doc.forEach((n, o) => { if (n.type.name === 'math_block') pos = o; });
    const st1 = st.apply(st.tr.setNodeMarkup(pos, undefined, { ...L.doc.child(1).attrs, tex: 'a\n$$\nb' }));
    const out = saveMarkdown(st1.doc, L.baseline);
    expect(out.ok).toBe(false);
    expect(out.problems[0].ok).toBe(false);
    // Norm \| in einer Tabellenzelle ist in GFM nicht darstellbar
    const zelle = (typ: string, ...c: PMNode[]) => S.node(typ, null, [S.node('paragraph', null, c)]);
    const d = S.node('doc', null, [S.node('table', null, [
      S.node('table_row', null, [zelle('table_header', S.text('a'))]),
      S.node('table_row', null, [zelle('table_cell', S.node('math_inline', { tex: '\\|x\\|', delim: '$' }))]),
    ])]);
    expect(serializeFresh(d).ok).toBe(false);
  });
});
