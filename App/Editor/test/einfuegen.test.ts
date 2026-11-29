// @vitest-environment jsdom
// Etappe 3C: Einfügen (Web, Word, Google Docs, Markdown, Rohtext), Bild-Ablage, Quellfelder, Treue von <details>, Kommentaren, <img width>.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { NodeSelection, TextSelection } from 'prosemirror-state';
import { erzeugeEditor, ATOMAR } from '../src/editor';
import { schema } from '../src/schema';
import { istMarkdown, saeubereHTML, alsMarkdown } from '../src/nodes/paste';
import { frontTeile, frontAusFeld } from '../src/nodes/opaque';
import { letzterHinweis } from '../src/nodes/image';

type App = ReturnType<typeof erzeugeEditor>;
let app: App;
const nachrichten: any[] = [];

beforeAll(() => {
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  // jsdom hat kein Layout: Rechtecke leer
  const leer = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  (Element.prototype as any).getClientRects = () => [];
  (Element.prototype as any).getBoundingClientRect = () => leer;
  (Range.prototype as any).getClientRects = () => [];
  (Range.prototype as any).getBoundingClientRect = () => leer;
  (document as any).elementFromPoint = () => null;
  (globalThis as any).webkit = { messageHandlers: { matex: { postMessage: (m: any) => nachrichten.push(m) } } };
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});
beforeEach(() => { nachrichten.length = 0; });

const laden = (md: string) => app.load(md, { base: 'matex-doc:///tmp/x/', reset: true });
const md = async () => { const r = await app.flushMarkdown(); expect(r.ok, r.problem).toBe(true); return r.md; };
const typen = () => { const t: string[] = []; app.view.state.doc.forEach(n => t.push(n.type.name)); return t; };

/** Cursor ans Ende des Textes wo (oder an den Anfang des Dokuments). */
function cursorNach(wo: string) {
  let ziel = -1;
  app.view.state.doc.descendants((n, pos) => { if (ziel < 0 && n.isText && n.text!.includes(wo)) ziel = pos + n.text!.indexOf(wo) + wo.length; });
  if (ziel < 0) throw new Error('nicht gefunden: ' + wo);
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, ziel)));
}

/** Einfügen wie WebKit: paste-Ereignis mit clipboardData am Editor. */
function einfuegen(daten: { html?: string; text?: string; files?: File[] }) {
  const e = new Event('paste', { bubbles: true, cancelable: true });
  const cd = {
    getData: (t: string) => (t === 'text/html' ? daten.html || '' : t === 'text/plain' || t === 'Text' ? daten.text || '' : ''),
    files: daten.files || [],
    types: [...(daten.html ? ['text/html'] : []), ...(daten.text ? ['text/plain'] : []), ...(daten.files?.length ? ['Files'] : [])],
  };
  Object.defineProperty(e, 'clipboardData', { value: cd });
  app.view.dom.dispatchEvent(e);
  return e.defaultPrevented;
}

const warte = (ms = 30) => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------- HTML aus Web, Word, Google Docs

describe('Einfügen: fremdes HTML', () => {
  it('Google Docs: kein Fett um alles, Stil-Spans werden Auszeichnung', async () => {
    laden('Anfang\n');
    cursorNach('Anfang');
    const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1234"><p dir="ltr" style="line-height:1.38"><span style="font-size:11pt;font-family:Arial;font-weight:400">Normal </span><span style="font-weight:700">fett</span><span style="font-style:italic"> kursiv</span></p><h2 dir="ltr"><span style="font-size:16pt">Kapitel</span></h2></b>';
    expect(einfuegen({ html, text: 'Normal fett kursiv\nKapitel' })).toBe(true);
    expect(await md()).toBe('AnfangNormal **fett** *kursiv*\n\n## Kapitel\n');
  });

  it('Word: Listen aus MsoListParagraph, <o:p>, geschützte Leerzeichen, bedingte Kommentare', async () => {
    laden('Text\n');
    cursorNach('Text');
    const html = '<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><style>p.MsoNormal{margin:0}</style></head><body>'
      + '<!--StartFragment--><p class=MsoNormal>Einleitung&nbsp;mit <b>Fett</b><o:p></o:p></p>'
      + '<p class=MsoListParagraphCxSpFirst style="text-indent:-18pt;mso-list:l0 level1 lfo1"><![if !supportLists]><span style="font-family:Symbol;mso-list:Ignore">·<span style="font:7.0pt">&nbsp;&nbsp;</span></span><![endif]>Erster<o:p></o:p></p>'
      + '<p class=MsoListParagraphCxSpMiddle style="mso-list:l0 level2 lfo1"><span style="mso-list:Ignore">o<span>&nbsp;</span></span>Unterpunkt<o:p></o:p></p>'
      + '<p class=MsoListParagraphCxSpLast style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span>&nbsp;</span></span>Zweiter<o:p></o:p></p>'
      + '<p class=MsoListParagraph style="mso-list:l1 level1 lfo2"><span style="mso-list:Ignore">1.<span>&nbsp;</span></span>Nummer eins</p>'
      + '<p class=MsoNormal>Schluss</p><!--EndFragment--></body></html>';
    einfuegen({ html, text: 'x' });
    const out = await md();
    expect(out).toBe('TextEinleitung mit **Fett**\n\n- Erster\n  - Unterpunkt\n- Zweiter\n\n1. Nummer eins\n\nSchluss\n');
    expect(out).not.toMatch(/\xa0|·|o:p|Mso/);
  });

  it('Web: Skripte, Klassen, javascript:-Links und data:-Bilder fallen weg, echte Links bleiben', async () => {
    laden('Start\n');
    cursorNach('Start');
    const html = '<div class="post"><script>alert(1)</script><p style="color:red" class="x">Siehe <a href="javascript:alert(1)" class="btn">böse</a> und <a href="https://example.org/a" target="_blank">gut</a>.</p>'
      + '<p><img src="data:image/png;base64,AAAA" alt="eingebettet"><span style="text-decoration: line-through">alt</span> <sup>2</sup></p></div>';
    einfuegen({ html, text: 'Siehe böse und gut.' });
    const out = await md();
    expect(out).toBe('StartSiehe böse und [gut](https://example.org/a).\n\n~~alt~~ <sup>2</sup>\n');
    expect(out).not.toMatch(/javascript|data:|alert/);
  });

  it('fremdes HTML mit data-mk-node schleust keine opaken Knoten ein (auch mit gefälschtem data-pm-slice)', async () => {
    const boese = '<div data-mk-node="raw_html_block" data-mk-attrs=\'{"raw":"<script>alert(1)</script>"}\'>x</div>';
    for (const html of ['<p>Hallo</p>' + boese, '<p data-pm-slice="1 1 []">Hallo</p>' + boese,
      '<p>Hallo <span data-mk-node="math_inline" data-mk-attrs=\'{"tex":"\\\\evil"}\'>y</span></p>',
      '<p>Hallo</p><div data-mk-node="link_def" data-mk-attrs=\'{"label":"a","href":"x","raw":"[a]: x"}\'>z</div>',
      '<p>Hallo</p><div data-mk-node="raw_markdown_fallback" data-mk-attrs=\'{"raw":"<script>1</script>","reason":"x"}\'>z</div>']) {
      laden('Anfang\n');
      cursorNach('Anfang');
      einfuegen({ html, text: 'Hallo' });
      const out = await md();
      expect(out).not.toMatch(/script|evil|\[a\]/);
      expect(out).toMatch(/^AnfangHallo/);
      const t = typen();
      expect(t.filter(x => x !== 'paragraph')).toEqual([]);
    }
    expect(saeubereHTML(boese)).toBe('<div>x</div>');
  });

  it('Bild-Attribute aus fremdem HTML: Anführungszeichen erzeugen keine Attribute, ungültige Maße fallen weg', async () => {
    const faelle: [string, string][] = [
      ['<img src="images/a.png" width="5&quot;\' onerror=alert(1) x=\'">', 'Starta![](images/a.png)b\n'],
      ['<img src="images/a.png" width="5&quot; onerror=&quot;alert(1)">', 'Starta![](images/a.png)b\n'],
      ['<img src="images/a.png" width="40%" height="20px" title="a&quot;b\' onerror=alert(1) x=\'">', 'Starta<img src="images/a.png" title="ab\' onerror=alert(1) x=\'" width="40%" height="20px">b\n'],
      ['<img src="images/a.png" width="30" alt="x&quot;y\'z">', 'Starta<img src="images/a.png" alt="xy\'z" width="30">b\n'],
    ];
    for (const [img, soll] of faelle) {
      for (const slice of ['', ' data-pm-slice="1 1 []"']) {
        laden('Start\n');
        cursorNach('Start');
        einfuegen({ html: '<p' + slice + '>a' + img + 'b</p>', text: 'ab' });
        const out = await md();
        expect(out).toBe(soll);
        expect(out).not.toMatch(/onerror=alert\(1\) x=''|onerror="alert/);
      }
    }
  });

  it('saeubereHTML lässt HTML aus dem eigenen Editor unverändert', () => {
    const h = '<p data-pm-slice="1 1 []">x <span style="font-weight:700">y</span></p>';
    expect(saeubereHTML(h)).toBe(h);
  });
});

// ---------------------------------------------------------------- Markdown- und Rohtext

describe('Einfügen: Text', () => {
  it('Markdown aus dem Claude-Chat wird Struktur', async () => {
    laden('Vorher\n');
    cursorNach('Vorher');
    app.view.dispatch(app.view.state.tr.split(app.view.state.selection.from));
    const text = '## Ergebnis\n\n- erster Punkt\n- **zweiter** mit $x^2$\n\n```python\nprint(1)\n```\n\n$$\na+b\n$$\n\n| a | b |\n|---|---|\n| 1 | 2 |\n';
    einfuegen({ text });
    const t = typen();
    expect(t).toEqual(['paragraph', 'heading', 'bullet_list', 'code_block', 'math_block', 'table']);
    // neue Tabelle frisch geschrieben (Trennzeile mit Leerzeichen), alles andere wörtlich
    expect(await md()).toBe('Vorher\n\n' + text.replace('|---|---|', '| --- | --- |'));
  });

  for (const [name, md0, nach, erwartet] of [
    ['am Absatzende', 'Ende.\n', 'Ende.', 'Ende.\n\n## Kopf\n\n- a\n- b\n'],
    ['mitten im Absatz', 'vorne hinten\n', 'vorne', 'vorne\n\n## Kopf\n\n- a\n- b\n\nhinten\n'],
    ['am Absatzanfang', 'Text\n', '', '## Kopf\n\n- a\n- b\n\nText\n'],
    ['am Anfang einer Überschrift', '# Titel\n', '', '## Kopf\n\n- a\n- b\n\n# Titel\n'],
    ['mitten in einer Überschrift', '# Titel Rest\n', 'Titel ', '# Titel \n\n## Kopf\n\n- a\n- b\n\n# Rest\n'],
  ] as const) {
    it('Überschrift + Liste ' + name + ': eigene Blöcke, nicht in den Absatz gezogen', async () => {
      laden(md0);
      if (nach) cursorNach(nach); else app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, 1)));
      einfuegen({ text: '\n## Kopf\n\n- a\n- b\n' });
      expect(await md()).toBe(erwartet);
    });
  }

  it('einzeiliges Markdown fließt in den Absatz (kein neuer Absatz)', async () => {
    laden('Hier: Ende\n');
    cursorNach('Hier: ');
    einfuegen({ text: '**fett** und `code` ' });
    expect(typen()).toEqual(['paragraph']);
    expect(await md()).toBe('Hier: **fett** und `code` Ende\n');
  });

  it('Markdown mit Kopf --- … --- am Anfang: Kopf bleibt erhalten (Trennlinie + Text)', async () => {
    laden('Ende\n');
    cursorNach('Ende');
    expect(einfuegen({ text: '---\nfoo: bar\n---\n\n**fett**' })).toBe(true);
    const out = await md();
    expect(out).toContain('foo: bar');
    expect(out).toContain('**fett**');
    expect(typen()).not.toContain('frontmatter');
  });

  it('gewöhnlicher Text bleibt Text (Preise, Sternchen)', async () => {
    laden('A\n');
    cursorNach('A');
    expect(istMarkdown('Kostet 5$ bis 6$, 2*3*4')).toBe(false);
    einfuegen({ text: ' kostet 5$ bis 6$, 2*3*4' });
    const n = app.view.state.doc.firstChild!;
    expect(n.textContent).toBe('A kostet 5$ bis 6$, 2*3*4');
    expect(n.childCount).toBe(1);
  });

  it('in Code-Blöcken wird nichts gelesen', async () => {
    laden('```\nalt\n```\n');
    let p = -1; app.view.state.doc.descendants((n, pos) => { if (n.isText && p < 0) p = pos + n.text!.length; });
    app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, p)));
    einfuegen({ text: '\n# kein Kopf\n- keine Liste' });
    expect(typen()).toEqual(['code_block']);
    expect(await md()).toBe('```\nalt\n# kein Kopf\n- keine Liste\n```\n');
  });

  it('Code-Editor-HTML (nur gefärbte Zeilen) + Markdown-Text: Markdown gewinnt', async () => {
    laden('X\n');
    cursorNach('X');
    app.view.dispatch(app.view.state.tr.split(app.view.state.selection.from));
    const html = '<div style="color:#d4d4d4"><div><span style="color:#569cd6"># Titel</span></div><div><span>- punkt</span></div></div>';
    einfuegen({ html, text: '# Titel\n- punkt' });
    expect(typen()).toEqual(['paragraph', 'heading', 'bullet_list']);
  });

  it('⇧⌘V setzt Rohtext ein: Markdown-Zeichen bleiben Zeichen', async () => {
    laden('Anfang\n');
    cursorNach('Anfang');
    expect(app.exec('pastePlain', ' **nicht fett**\n# kein Kopf')).toBe(true);
    expect(typen()).toEqual(['paragraph', 'paragraph']);
    expect(app.view.state.doc.child(1).textContent).toBe('# kein Kopf');
    expect(app.view.state.doc.child(0).firstChild!.marks.length).toBe(0);
    const out = await md();
    expect(out).toBe('Anfang \\*\\*nicht fett\\*\\*\n\n\\# kein Kopf\n');
  });

  // Zellen sind erst mit Etappe 3B editierbar (vorher ist die Tabelle atomar)
  it.skipIf(ATOMAR.has('table'))('⇧⌘V in einer Tabellenzelle: Zeilen werden Leerzeichen', async () => {
    laden('| a | b |\n|---|---|\n| 1 | 2 |\n');
    cursorNach('1');
    expect(app.exec('pastePlain', 'x\ny')).toBe(true);
    expect(await md()).toBe('| a | b |\n|---|---|\n| 1x y | 2 |\n');
  });
});

// ---------------------------------------------------------------- Kopieren und Einfügen im Editor

describe('Zwischenablage im Editor', () => {
  it('Formel, Bild mit Breite und HTML überleben Kopieren + Einfügen', async () => {
    laden('Formel $a|b$ und <img src="images/k.png" width="50%"> da <kbd>x</kbd>\n\nZiel\n');
    const p = app.view.state.doc.firstChild!;
    const slice = app.view.state.doc.slice(1, 1 + p.content.size);
    const { dom, text } = app.view.serializeForClipboard(slice);
    expect(text).toBe('Formel $a|b$ und <img src="images/k.png" width="50%"> da <kbd>x</kbd>');
    cursorNach('Ziel');
    einfuegen({ html: dom.innerHTML, text });
    const out = await md();
    expect(out).toBe('Formel $a|b$ und <img src="images/k.png" width="50%"> da <kbd>x</kbd>\n\nZielFormel $a|b$ und <img src="images/k.png" width="50%"> da <kbd>x</kbd>\n');
  });

  it('eigene Atome ohne data-pm-slice (Auswahl beginnt mit Text) behalten ihre Attribute', async () => {
    laden('Formel $a|b$ da\n\nZiel\n');
    const p = app.view.state.doc.firstChild!;
    const { dom, text } = app.view.serializeForClipboard(app.view.state.doc.slice(1, 1 + p.content.size));
    dom.querySelectorAll('[data-pm-slice]').forEach(e => e.removeAttribute('data-pm-slice'));
    cursorNach('Ziel');
    einfuegen({ html: dom.innerHTML, text });
    expect(await md()).toBe('Formel $a|b$ da\n\nZielFormel $a|b$ da\n');
  });

  it('Kopieren liefert Markdown als Text', () => {
    laden('# Kopf\n\n- **a**\n- b\n');
    const d = app.view.state.doc;
    expect(alsMarkdown(d.slice(0, d.content.size))).toBe('# Kopf\n\n- **a**\n- b');
  });
});

// ---------------------------------------------------------------- Bilder

describe('Bild-Ablage (Vertrag C saveImage → imageSaved)', () => {
  const png = () => new File([new Uint8Array([137, 80, 78, 71, 1, 2, 3])], 'image.png', { type: 'image/png' });

  it('Bildschirmfoto einfügen: saveImage, Platzhalter, nach Antwort Bild im Text', async () => {
    laden('Vor nach\n');
    cursorNach('Vor ');
    expect(einfuegen({ files: [png()] })).toBe(true);
    expect(app.view.dom.querySelector('.bild-laedt')).not.toBeNull();
    await warte();
    const m = nachrichten.find(x => x.t === 'saveImage');
    expect(m).toMatchObject({ t: 'saveImage', name: 'image.png', mime: 'image/png' });
    expect(atob(m.data).length).toBe(7);
    app.imageSaved(m.reqId, { path: 'images/Bild_2026-11-29_101500.png' });
    expect(app.view.dom.querySelector('.bild-laedt')).toBeNull();
    expect(await md()).toBe('Vor ![Bild_2026-11-29_101500](images/Bild_2026-11-29_101500.png)nach\n');
    const img = app.view.dom.querySelector('.pm-bild img') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('matex-doc:///tmp/x/images/Bild_2026-11-29_101500.png');
  });

  it('Fehler (ungesichertes Dokument): kein Bild, Hinweis', async () => {
    laden('Text\n');
    cursorNach('Text');
    einfuegen({ files: [png()] });
    await warte();
    const m = nachrichten.find(x => x.t === 'saveImage');
    app.imageSaved(m.reqId, { error: 'Erst sichern: Das Dokument hat noch keinen Ort für Bilder.' });
    expect(app.view.dom.querySelector('.bild-laedt')).toBeNull();
    expect(letzterHinweis()).toMatch(/Erst sichern/);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(false);
    expect(r.md).toBe('Text\n');
  });

  it('Drag & Drop einer Bilddatei zwischen Blöcke: eigener Absatz', async () => {
    laden('# Kopf\n\nAbsatz\n');
    const e = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { files: [new File([new Uint8Array([1])], 'Skizze.jpg', { type: 'image/jpeg' })], types: ['Files'], getData: () => '' } });
    Object.defineProperty(e, 'clientX', { value: 0 }); Object.defineProperty(e, 'clientY', { value: 0 });
    // Ohne Layout (jsdom): Abwurfstelle vor dem Kopf vorgeben
    const alt = app.view.posAtCoords;
    (app.view as any).posAtCoords = () => ({ pos: 0, inside: -1 });
    try { app.view.dom.dispatchEvent(e); } finally { (app.view as any).posAtCoords = alt; }
    expect(e.defaultPrevented).toBe(true);
    await warte();
    const m = nachrichten.find(x => x.t === 'saveImage');
    expect(m.name).toBe('Skizze.jpg');
    app.imageSaved(m.reqId, { path: 'images/Skizze.jpg' });
    expect(await md()).toBe('![Skizze](images/Skizze.jpg)\n\n# Kopf\n\nAbsatz\n');
  });

  it('fehlende Bilddatei zeigt den Pfad', () => {
    laden('![x](images/fehlt.png)\n');
    const img = app.view.dom.querySelector('.pm-bild img') as HTMLImageElement;
    img.dispatchEvent(new Event('error'));
    expect(app.view.dom.querySelector('.pm-bild .bild-fehlt')!.textContent).toBe('Bild fehlt: images/fehlt.png');
  });
});

// ---------------------------------------------------------------- Treue und Quellfelder

const TREU = [
  '---',
  'title: Test',
  'tags: [a, b]',
  '---',
  '',
  '# Kopf',
  '',
  '<!-- Kommentar: bleibt -->',
  '',
  '<details>',
  '<summary>Mehr</summary>',
  '',
  'Innen **fett**.',
  '',
  '</details>',
  '',
  'Bild: <img src="images/a.png" width="50%" alt="A">',
  '',
  '<div align="center">',
  '  <img src="images/b.png" width="300">',
  '</div>',
  '',
  'Ende',
  '',
].join('\n');

describe('Treue: <details>, Kommentare, <img width>, Front Matter', () => {
  it('Laden + Speichern ohne Änderung: byte-gleich', async () => {
    laden(TREU);
    expect(typen()).toEqual(['frontmatter', 'heading', 'raw_html_block', 'raw_html_block', 'paragraph', 'raw_html_block', 'paragraph', 'raw_html_block', 'paragraph']);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(false);
    expect(r.md).toBe(TREU);
  });

  it('Edit in einem anderen Absatz: nur diese Zeile ändert sich', async () => {
    laden(TREU);
    cursorNach('Ende');
    app.view.dispatch(app.view.state.tr.insertText('!'));
    expect(await md()).toBe(TREU.replace('Ende\n', 'Ende!\n'));
  });

  it('Edit neben dem Bild mit Breite: <img width="50%"> bleibt wörtlich', async () => {
    laden(TREU);
    cursorNach('Bild:');
    app.view.dispatch(app.view.state.tr.insertText(' hier'));
    expect(await md()).toBe(TREU.replace('Bild: <img', 'Bild: hier <img'));
  });

  it('Kommentar über das Quellfeld bearbeiten, Rückgängig stellt das Original her', async () => {
    laden(TREU);
    let pos = -1;
    app.view.state.doc.forEach((n, p) => { if (pos < 0 && n.type.name === 'raw_html_block') pos = p; });
    app.view.dispatch(app.view.state.tr.setSelection(NodeSelection.create(app.view.state.doc, pos)));
    const dom = app.view.nodeDOM(pos) as HTMLElement;
    expect(dom.dataset.art).toBe('Kommentar');
    // Enter auf dem gewählten Block öffnet das Feld
    app.view.someProp('handleKeyDown', f => f(app.view, new KeyboardEvent('keydown', { key: 'Enter' })));
    const feld = dom.querySelector('textarea') as HTMLTextAreaElement;
    expect(feld.hidden).toBe(false);
    expect(feld.value).toBe('<!-- Kommentar: bleibt -->');
    feld.value = '<!-- Kommentar: geändert -->';
    feld.dispatchEvent(new Event('input'));
    // live im Dokument, Datei ändert nur diese Zeile
    expect(await md()).toBe(TREU.replace('Kommentar: bleibt', 'Kommentar: geändert'));
    app.exec('undo');
    const r = await app.flushMarkdown();
    expect(r.md).toBe(TREU);
    expect(r.dirty).toBe(false);
  });

  it('HTML-Block zu Markdown umgeschrieben: wird beim Schließen zum Absatz', async () => {
    laden('A\n\n<div>x</div>\n\nB\n');
    let pos = -1;
    app.view.state.doc.forEach((n, p) => { if (n.type.name === 'raw_html_block') pos = p; });
    const dom = app.view.nodeDOM(pos) as HTMLElement;
    dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const feld = dom.querySelector('textarea') as HTMLTextAreaElement;
    feld.value = 'Jetzt **Markdown**';
    feld.dispatchEvent(new Event('input'));
    feld.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(typen()).toEqual(['paragraph', 'paragraph', 'paragraph']);
    expect(await md()).toBe('A\n\nJetzt **Markdown**\n\nB\n');
  });

  it('offenes Feld wird vor dem Speichern übernommen', async () => {
    laden('A\n\n<div>x</div>\n');
    let pos = -1;
    app.view.state.doc.forEach((n, p) => { if (n.type.name === 'raw_html_block') pos = p; });
    const dom = app.view.nodeDOM(pos) as HTMLElement;
    dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const feld = dom.querySelector('textarea') as HTMLTextAreaElement;
    feld.value = '<div>y</div>\n\n';
    feld.dispatchEvent(new Event('input'));
    expect(await md()).toBe('A\n\n<div>y</div>\n');
    expect(feld.hidden).toBe(true);
  });

  it('Front Matter eingeklappt, Feld schreibt live, --- wird abgelehnt', async () => {
    laden(TREU);
    const front = app.view.dom.querySelector('.front') as HTMLElement;
    const det = front.querySelector('details') as HTMLDetailsElement;
    expect(det.open).toBe(false);
    expect(front.querySelector('summary')!.textContent).toBe('Eigenschaften');
    const feld = front.querySelector('textarea') as HTMLTextAreaElement;
    expect(feld.value).toBe('title: Test\ntags: [a, b]');
    feld.value = 'title: Neu\ntags: [a, b]';
    feld.dispatchEvent(new Event('input'));
    expect(await md()).toBe(TREU.replace('title: Test', 'title: Neu'));
    feld.value = 'title: Neu\n---\nx';
    feld.dispatchEvent(new Event('input'));
    expect(front.classList.contains('pm-ungueltig')).toBe(true);
    expect(await md()).toBe(TREU.replace('title: Test', 'title: Neu'));
  });

  for (const [art, roh] of [['HTML', '<!-- Notiz -->'], ['Fallback', 'roh *x*']] as const) {
    it('Quellfeld (' + art + ') mit --- … --- am Anfang: kein Textverlust, Trennlinie + Text', async () => {
      laden('Absatz eins\n\nText\n');
      const N = schema.nodes;
      const knoten = art === 'HTML' ? N.raw_html_block.create({ raw: roh }) : N.raw_markdown_fallback.create({ raw: roh, reason: 'test' });
      app.view.dispatch(app.view.state.tr.insert(app.view.state.doc.firstChild!.nodeSize, knoten));
      let pos = -1;
      app.view.state.doc.forEach((n, p) => { if (n.type === knoten.type) pos = p; });
      const dom = app.view.nodeDOM(pos) as HTMLElement;
      dom.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const feld = dom.querySelector('textarea') as HTMLTextAreaElement;
      feld.value = '---\nNotiz\n---\n\nmehr';
      feld.dispatchEvent(new Event('input'));
      feld.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      expect(typen()).not.toContain('frontmatter');
      const out = await md();
      expect(out).toContain('Notiz');
      expect(out).toContain('mehr');
      // neu gelesen ergibt die Datei dieselben Blöcke
      const vorher = typen();
      laden(out);
      expect(typen()).toEqual(vorher);
    });
  }

  it('frontTeile/frontAusFeld', () => {
    expect(frontTeile('---\na: 1\n---\n')).toEqual({ kopf: '---\n', inhalt: 'a: 1', fuss: '---\n' });
    expect(frontTeile('---\n---\n').inhalt).toBe('');
    expect(frontAusFeld('---\na: 1\n---\n', 'a: 2\nb: 3')).toBe('---\na: 2\nb: 3\n---\n');
    expect(frontAusFeld('---\na: 1\n---\n', '')).toBe('---\n---\n');
    expect(frontAusFeld('---\na: 1\n---\n', 'a\n---')).toBeNull();
  });

  it('Fallback-Block: Quelle bearbeiten liest neu', async () => {
    laden('A\n');
    const N = schema.nodes;
    app.view.dispatch(app.view.state.tr.insert(app.view.state.doc.content.size, N.raw_markdown_fallback.create({ raw: 'roh *x*', reason: 'test' })));
    let pos = -1;
    app.view.state.doc.forEach((n, p) => { if (n.type.name === 'raw_markdown_fallback') pos = p; });
    const dom = app.view.nodeDOM(pos) as HTMLElement;
    (dom.querySelector('.pm-quelle-knopf') as HTMLElement).dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    const feld = dom.querySelector('textarea') as HTMLTextAreaElement;
    expect(feld.value).toBe('roh *x*');
    feld.value = '- eins\n- zwei';
    feld.dispatchEvent(new Event('input'));
    feld.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true }));
    expect(typen()).toEqual(['paragraph', 'bullet_list']);
    expect(await md()).toBe('A\n\n- eins\n- zwei\n');
  });
});
