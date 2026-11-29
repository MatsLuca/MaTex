// @vitest-environment jsdom
// Etappe 3A: Formeln und Mermaid im Editor – Tippregeln (alle Begrenzer, Systemersetzung), Formelfeld (live, ⌘Z, leer entfällt),
// Befehle Formel/Formelblock, Datei-Treue (\[…\] und align byte-genau, Begrenzer bleiben beim Bearbeiten).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { undo } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { erzeugeEditor } from '../src/editor';
import { autoNummern, formelWahl } from '../src/nodes/math';
import fc from 'fast-check';
import { loadMarkdown, saveMarkdown } from '../src/markdown';

type App = ReturnType<typeof erzeugeEditor>;
let app: App;
const Z = '\x60\x60\x60';

beforeAll(() => {
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  // jsdom kennt keine Lage von Text: scrollIntoView braucht sie
  const leer = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 });
  const p = Text.prototype as unknown as Record<string, unknown>;
  p.getClientRects = () => [leer()]; p.getBoundingClientRect = leer;
  const r = Range.prototype as unknown as Record<string, unknown>;
  if (!r.getClientRects) { r.getClientRects = () => [leer()]; r.getBoundingClientRect = leer; }
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});

const v = () => app.view;
function laden(md: string) { app.load(md, { base: '', reset: true }); }
async function md() { const r = await app.flushMarkdown(); expect(r.ok, r.problem).toBe(true); return r.md; }

/** Cursor hinter wo (im ersten Textknoten, der es enthält). */
function cursorNach(wo: string) {
  let pos = -1;
  v().state.doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + wo.length; });
  expect(pos, wo).toBeGreaterThan(-1);
  v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, pos)));
}

/** Tippen wie ProseMirror: erst die Tippregeln (handleTextInput), sonst Text einfügen. */
function tippe(text: string) {
  for (const ch of text) {
    const { from, to } = v().state.selection;
    const genommen = v().someProp('handleTextInput', f => f(v(), from, to, ch, () => v().state.tr.insertText(ch, from, to)));
    if (!genommen) v().dispatch(v().state.tr.insertText(ch, from, to));
  }
}
function taste(key: string, mods: Partial<KeyboardEventInit> = {}) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods });
  return !!v().someProp('handleKeyDown', f => f(v(), e));
}
const formeln = () => { const a: PMNode[] = []; v().state.doc.descendants(n => { if (n.type.name.startsWith('math')) a.push(n); }); return a; };
const feld = () => document.querySelector('.pm-formel textarea') as HTMLTextAreaElement;
function feldTippen(wert: string) { const t = feld(); t.value = wert; t.dispatchEvent(new Event('input')); }
function feldTaste(key: string, mods: Partial<KeyboardEventInit> = {}) { feld().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods })); }
function neuerAbsatzNach(wo: string) { cursorNach(wo); v().dispatch(v().state.tr.split(v().state.selection.from)); }

describe('Tippregeln', () => {
  it('$…$ wird Formel, Systemersetzungen im TeX zurückgenommen', async () => {
    laden('Text\n');
    cursorNach('Text');
    tippe(' $f’(x) + a—b „q“$ weiter');
    const f = formeln();
    expect(f.length).toBe(1);
    expect(f[0].attrs.tex).toBe("f'(x) + a--b \"q\"");
    expect(await md()).toBe("Text $f'(x) + a--b \"q\"$ weiter\n");
  });

  it('$a—b$ → a--b', () => {
    laden('x\n'); cursorNach('x'); tippe(' $a—b$');
    expect(formeln()[0].attrs.tex).toBe('a--b');
  });

  it('Pandoc-Regel: „$5 und $6“ bleibt Text, „$ x$“ auch', () => {
    laden('Preis\n'); cursorNach('Preis'); tippe(' $5 und $6 oder $ x$');
    expect(formeln().length).toBe(0);
  });

  it('\\(…\\) und Inline-$$…$$', async () => {
    laden('a\n'); cursorNach('a'); tippe(' \\(x^2\\) und $$y$$ ok');
    const f = formeln();
    expect(f.map(n => [n.attrs.delim, n.attrs.tex])).toEqual([['\\(', 'x^2'], ['$$', 'y']]);
    expect(await md()).toBe('a \\(x^2\\) und $$y$$ ok\n');
  });

  it('$$…$$ allein im Absatz → Blockformel; \\[…\\] einzeilig → Block mit \\[', async () => {
    laden('a\n'); neuerAbsatzNach('a');
    tippe('$$E=mc^2$$');
    expect(formeln()[0].type.name).toBe('math_block');
    expect(await md()).toBe('a\n\n$$E=mc^2$$\n');
    laden('b\n'); neuerAbsatzNach('b');
    tippe('\\[x\\]');
    expect(formeln()[0].attrs.delim).toBe('\\[');
    expect(await md()).toBe('b\n\n\\[x\\]\n');
  });

  it('in einer leeren Tabellenzelle: $$…$$ und \\[…\\] werden Inline-$$, kein Block, nichts geht verloren (Durchsicht 3A, Runde 2)', async () => {
    for (const [ein, aus] of [['$$z$$', '$$z$$'], ['\\[z\\]', '$$z$$']]) {
      laden('| x | y |\n|---|---|\n| a | b |\n');
      cursorNach('b');
      v().dispatch(v().state.tr.delete(v().state.selection.from - 1, v().state.selection.from));
      tippe(ein);
      const f = formeln();
      expect(f.map(n => [n.type.name, n.attrs.delim, n.attrs.tex]), ein).toEqual([['math_inline', '$$', 'z']]);
      expect(await md()).toBe('| x | y |\n|---|---|\n| a | ' + aus + ' |\n');
    }
    // mit Text davor wie bisher
    laden('| x | y |\n|---|---|\n| a | b |\n');
    cursorNach('b'); tippe(' $$z$$ ok');
    expect(await md()).toBe('| x | y |\n|---|---|\n| a | b $$z$$ ok |\n');
  });

  it('nicht im Inline-Code', () => {
    laden('\x60code $x\x60 danach\n'); cursorNach('code $x');
    tippe('$');
    expect(formeln().length).toBe(0);
  });

  it('Rückschritt direkt danach nimmt die Regel zurück', () => {
    laden('x\n'); cursorNach('x'); tippe(' $a$');
    expect(formeln().length).toBe(1);
    expect(taste('Backspace')).toBe(true);
    expect(formeln().length).toBe(0);
    expect(v().state.doc.textContent).toBe('x $a$');
  });
});

describe('Enter nach Begrenzer: leerer Block, Feld hat die Tastatur', () => {
  const faelle: [string, string, string][] = [['$$', '$$', '$$\nx\n$$'], ['\\[', '\\[', '\\[\nx\n\\]'], ['\\begin{align}', 'env', '\\begin{align}\nx\n\\end{align}']];
  for (const [kopf, delim, roh] of faelle) {
    it(kopf, async () => {
      laden('Davor\n'); neuerAbsatzNach('Davor');
      tippe(kopf);
      expect(taste('Enter')).toBe(true);
      const f = formeln();
      expect(f.length).toBe(1);
      expect(f[0].attrs.delim).toBe(delim);
      expect(document.activeElement).toBe(feld());
      if (delim === 'env') {
        expect(feld().selectionStart).toBe('\\begin{align}\n'.length);
        feldTippen('\\begin{align}\nx\n\\end{align}');
      } else feldTippen('x');
      feldTaste('Enter', { metaKey: true });
      expect(document.activeElement).not.toBe(feld());
      expect(await md()).toBe('Davor\n\n' + roh + '\n');
    });
  }

  it('Mermaid-Zaun + Enter → Diagramm', async () => {
    laden('A\n'); neuerAbsatzNach('A');
    tippe(Z + 'mermaid');
    expect(taste('Enter')).toBe(true);
    expect(v().state.doc.child(1).type.name).toBe('mermaid_block');
    feldTippen('graph TD; A-->B');
    feldTaste('Escape');
    expect(await md()).toBe('A\n\n' + Z + 'mermaid\ngraph TD; A-->B\n' + Z + '\n');
  });
});

describe('Formelfeld', () => {
  it('Klick wählt und öffnet; Tippen schreibt live; ⌘Z nimmt zurück und das Feld folgt', async () => {
    laden('Es gilt $a+b$ hier.\n');
    let pos = -1; v().state.doc.descendants((n, at) => { if (n.type.name === 'math_inline') pos = at; });
    v().someProp('handleClickOn', f => f(v(), pos, v().state.doc.nodeAt(pos)!, pos, new MouseEvent('click'), true));
    expect(v().state.selection instanceof NodeSelection).toBe(true);
    expect(feld().value).toBe('a+b');
    expect(document.activeElement).toBe(feld());
    feldTippen('a+b+c');
    expect(formeln()[0].attrs.tex).toBe('a+b+c');
    expect(document.querySelector('.pm-formel-vorschau .katex')).not.toBeNull();
    expect(await md()).toBe('Es gilt $a+b+c$ hier.\n');
    undo(v().state, v().dispatch);
    expect(formeln()[0].attrs.tex).toBe('a+b');
    expect(feld().value).toBe('a+b');
    expect(app.exec('redo')).toBe(true);
    expect(document.activeElement).toBe(feld());   // exec zieht die Tastatur nicht aus dem Feld
    expect(feld().value).toBe('a+b+c');
    feldTaste('Enter');
    expect(v().state.selection instanceof TextSelection).toBe(true);
    expect((await app.flushMarkdown()).dirty).toBe(true);
  });

  it('Esc zwischen zwei Blockformeln: Lückencursor, nicht die nächste Formel', () => {
    laden('$$\na\n$$\n\n$$\nb\n$$\n');
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, 0)));
    feldTaste('Escape');
    expect(v().state.selection.constructor.name).toBe('GapCursor');
    expect((document.querySelector('.pm-formel') as HTMLElement).style.display).toBe('none');
  });

  it('Fehler wird angezeigt', () => {
    laden('$x$\n');
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, 1)));
    feldTippen('\\frac{');
    expect((document.querySelector('.pm-formel-fehler') as HTMLElement).textContent!.length).toBeGreaterThan(0);
  });

  it('⌘L ohne Auswahl: leere Formel, leer verlassen → entfällt', async () => {
    laden('Satz\n'); cursorNach('Satz');
    expect(app.exec('mathInline')).toBe(true);
    expect(formeln().length).toBe(1);
    expect(document.activeElement).toBe(feld());
    feldTaste('Escape');
    expect(formeln().length).toBe(0);
    expect(await md()).toBe('Satz\n');
  });

  it('⌘L mit Auswahl, ⇧⌘L mit Auswahl', async () => {
    laden('Es sei x^2 klein\n');
    let s = -1; v().state.doc.descendants((n, at) => { if (n.isText && n.text!.includes('x^2')) s = at + n.text!.indexOf('x^2'); });
    v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, s, s + 3)));
    expect(app.exec('mathInline')).toBe(true);
    feldTaste('Enter');
    expect(await md()).toBe('Es sei $x^2$ klein\n');
    laden('a\n\nE=mc^2\n');
    let p = -1; v().state.doc.descendants((n, at) => { if (n.isText && n.text === 'E=mc^2') p = at; });
    v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, p, p + 6)));
    expect(app.exec('mathBlock')).toBe(true);
    feldTaste('Escape');
    expect(await md()).toBe('a\n\n$$\nE=mc^2\n$$\n');
  });

  it('Zeichen bei gewählter Formel ersetzt sie nicht, sondern geht ins Feld', () => {
    laden('$x$\n');
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, 1)));
    expect(taste('y')).toBe(true);
    expect(formeln()[0].attrs.tex).toBe('xy');
  });
});

describe('Gleichungsnummern bei faul gezeichneten Formeln', () => {
  it('autoNummern zählt wie KaTeX', () => {
    expect(autoNummern('\\begin{align}a&=b\\\\c&=d\\end{align}')).toBe(2);
    expect(autoNummern('\\begin{align}a&=b\\\\c&=d\\nonumber\\\\\\end{align}')).toBe(1);
    expect(autoNummern('\\begin{align*}a\\\\b\\end{align*}')).toBe(0);
    expect(autoNummern('\\begin{equation}x\\tag{3}\\end{equation}')).toBe(0);
    expect(autoNummern('\\begin{equation}x\\end{equation} \\begin{gather}a\\\\b\\\\c\\end{gather}')).toBe(4);
    expect(autoNummern('x^2')).toBe(0);
  });
});

describe('Datei-Treue: \\[…\\] und align bleiben byte-genau', () => {
  const datei = [
    '# Formeln', '',
    'Text mit $a$ und \\(b\\).', '',
    '\\[', '  \\int_0^1 f(x)\\,dx  ', '\\]', '',
    '\\begin{align}', '  a &= b \\\\', '  c &= d', '\\end{align}', '',
    '$$ x = 1 $$', '',
    'Ende.', '',
  ].join('\n');

  it('Bearbeitung woanders: alle Formeln byte-gleich', async () => {
    laden(datei);
    cursorNach('Ende');
    tippe('!');
    expect(await md()).toBe(datei.replace('Ende.', 'Ende!.'));
  });

  it('\\[…\\] im Feld bearbeitet: Begrenzer und Einrückung bleiben, nur das TeX ändert sich', async () => {
    laden(datei);
    let p = -1; v().state.doc.forEach((n, at) => { if (n.type.name === 'math_block' && n.attrs.delim === '\\[') p = at; });
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, p)));
    expect(feld().value).toBe('\\int_0^1 f(x)\\,dx');
    feldTippen('\\int_0^2 f(x)\\,dx');
    expect(await md()).toBe(datei.replace('\\int_0^1', '\\int_0^2'));
  });

  it('align im Feld bearbeitet: \\begin/\\end und übrige Zeilen bleiben; ⌘Z → Originalbytes, sauber', async () => {
    laden(datei);
    let p = -1; v().state.doc.forEach((n, at) => { if (n.type.name === 'math_block' && n.attrs.delim === 'env') p = at; });
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, p)));
    const t = feld().value;
    expect(t.startsWith('\\begin{align}')).toBe(true);
    feldTippen(t.replace('c &= d', 'c &= e'));
    feldTaste('Escape');
    expect(await md()).toBe(datei.replace('c &= d', 'c &= e'));
    undo(v().state, v().dispatch);
    const r = await app.flushMarkdown();
    expect(r.md).toBe(datei);
    expect(r.dirty).toBe(false);
  });
});

// ---------------------------------------------------------------- Durchsicht 3A, Runde 1

/** Formel an Stelle i (Dokument-Reihenfolge) wählen; das Feld öffnet sich. */
function waehleFormel(i = 0) {
  const p: number[] = [];
  v().state.doc.descendants((n, at) => { if (n.type.name.startsWith('math')) p.push(at); });
  v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, p[i])));
}
const fehlerText = () => (document.querySelector('.pm-formel-fehler') as HTMLElement).textContent || '';
const tippText = () => (document.querySelector('.pm-formel-tipp') as HTMLElement).textContent || '';

describe('Formelfeld: Begrenzer trägt den Text (Durchsicht 3A)', () => {
  it('$ im TeX: $…$ wechselt auf \\(…\\), zurück, sobald $ wieder trägt', async () => {
    laden('Es gilt $x$ hier.\n');
    waehleFormel();
    feldTippen('\\text{in $}');
    expect(formeln()[0].attrs.delim).toBe('\\(');
    expect(tippText()).toContain('\\(…\\)');
    expect(await md()).toBe('Es gilt \\(\\text{in $}\\) hier.\n');
    feldTippen('y');
    expect(formeln()[0].attrs.delim).toBe('$');
    expect(await md()).toBe('Es gilt $y$ hier.\n');
  });

  it('eingefügter Zeilenumbruch wird Leerzeichen', async () => {
    laden('Es gilt $x$ hier.\n');
    waehleFormel();
    feldTippen('a +\nb');
    expect(feld().value).toBe('a + b');
    expect(formeln()[0].attrs.tex).toBe('a + b');
    expect(await md()).toBe('Es gilt $a + b$ hier.\n');
  });

  it('\\ am Ende (mitten beim Tippen von \\\\): speicherbar', async () => {
    laden('Es gilt $x$ hier.\n');
    waehleFormel();
    feldTippen('a \\');
    expect(fehlerText()).not.toContain('nicht speicherbar');
    const r = await app.flushMarkdown();
    expect(r.ok, r.problem).toBe(true);
    expect(loadMarkdown(r.md).doc.firstChild!.child(1).attrs.tex.trim()).toBe('a \\');
    // \\ am Ende trägt auch $…$ nicht (Pandoc-Regel: kein \ vor dem Schluss-$), also bleibt \(…\)
    feldTippen('a \\\\');
    expect(formeln()[0].attrs.delim).toBe('\\(');
    expect((await app.flushMarkdown()).ok).toBe(true);
    feldTippen('a \\\\ b');
    expect(formeln()[0].attrs.delim).toBe('$');
  });

  it('\\) in \\(…\\): wechselt auf $…$', async () => {
    laden('Es gilt \\(x\\) hier.\n');
    waehleFormel();
    feldTippen('f\\)g');
    expect(formeln()[0].attrs.delim).toBe('$');
    expect(await md()).toBe('Es gilt $f\\)g$ hier.\n');
  });

  it('trägt kein Begrenzer: Feld zeigt den Fehler', () => {
    laden('Es gilt $x$ hier.\n');
    waehleFormel();
    feldTippen('a$b\\)c');
    expect(fehlerText()).toContain('nicht speicherbar');
  });

  it('Taste bei gewählter Formel ($ angehängt) wählt den Begrenzer auch', async () => {
    laden('$x$\n');
    waehleFormel();
    expect(taste('$')).toBe(true);
    expect(formeln()[0].attrs.tex).toBe('x$');
    expect((await app.flushMarkdown()).ok).toBe(true);
  });

  it('Umgebung: \\begin/\\end passen nicht → $$…$$, Hinweis im Feld; passen wieder → Umgebung', async () => {
    const datei = 'A\n\n\\begin{align}\na &= b\n\\end{align}\n\nB\n';
    laden(datei);
    waehleFormel();
    feldTippen('\\begin{gather}\na = b\n\\end{align}');
    expect(formeln()[0].attrs.delim).toBe('$$');
    expect(tippText()).toContain('$$…$$');
    expect(await md()).toBe('A\n\n$$\n\\begin{gather}\na = b\n\\end{align}\n$$\n\nB\n');
    feldTippen('\\begin{gather}\na = b\n\\end{gather}');
    expect(formeln()[0].attrs.delim).toBe('env');
    expect(formeln()[0].attrs.envName).toBe('gather');
    expect(await md()).toBe('A\n\n\\begin{gather}\na = b\n\\end{gather}\n\nB\n');
  });

  it('Umgebung: \\begin gelöscht → $$…$$', async () => {
    laden('\\begin{align}\na &= b\n\\end{align}\n');
    waehleFormel();
    feldTippen('a &= b\n\\end{align}');
    expect(formeln()[0].attrs.delim).toBe('$$');
    const r = await app.flushMarkdown();
    expect(r.ok, r.problem).toBe(true);
  });
});

describe('Eigenschaft: neues TeX ist speicherbar oder das Feld meldet es (fast-check)', () => {
  const stuecke = ['a', 'x^2', ' ', '\n', '$', '$$', '\\', '\\)', '\\(', '\\]', '\\[', '\\end{align}', '\\begin{align}', '\\end{gather}',
    '{', '}', '&', '|', '\x60', '\x60\x60\x60', '#', '-', '*', '_', '>', '1', '\t', '\\text{ }', '<b>', '%'];
  const tex = fc.array(fc.constantFrom(...stuecke), { minLength: 1, maxLength: 12 }).map(a => a.join(''));
  const vorlagen = [
    'Text $x$ und 5.\n', 'Text \\(x\\) da\n', 'Inline $$x$$ da\n', '# Kopf $x$\n', '| a | b |\n|---|---|\n| $x$ | c |\n',
    '- Punkt $x$\n', '> Zitat $x$\n', '$$\nx\n$$\n', '\\[\nx\n\\]\n', '$$x$$\n', '\\begin{align}\nx\n\\end{align}\n',
    '- Liste\n\n  $$\n  x\n  $$\n', '> \\[\n> x\n> \\]\n', '\x60\x60\x60math\nx\n\x60\x60\x60\n',
  ];
  for (const vorlage of vorlagen) {
    it(JSON.stringify(vorlage), () => {
      const L = loadMarkdown(vorlage);
      let pos = -1;
      L.doc.descendants((n, at) => { if (pos < 0 && n.type.name.startsWith('math')) pos = at; });
      expect(pos).toBeGreaterThan(-1);
      const n = L.doc.nodeAt(pos)!;
      fc.assert(fc.property(tex, t => {
        const w = formelWahl(L.doc, pos, n, t, String(n.attrs.delim));
        const tr = EditorState.create({ doc: L.doc }).tr;
        for (const [k, x] of Object.entries(w.attrs)) tr.setNodeAttribute(pos, k, x);
        const r = saveMarkdown(tr.doc, L.baseline);
        // Leere Formel (nur Leerraum) entfällt beim Verlassen des Feldes (Test oben), sonst: speicherbar oder gemeldet
        return r.ok || w.fehler !== '' || !w.attrs.tex || !String(w.attrs.tex).trim();
      }), { numRuns: 250, seed: 3 });
    });
  }
});

describe('Großes Dokument: erst der Anfang, der Rest nach dem ersten Bild (Durchsicht 3A)', () => {
  const absaetze = Array.from({ length: 700 }, (_, i) => 'Absatz ' + i + ' mit $x_{' + i + '}$.');
  // ungleich lange Tabellenzeilen im Rest: dürfen beim Nachladen nicht „repariert“ werden
  const datei = absaetze.slice(0, 600).join('\n\n') + '\n\n| a | b |\n|---|---|\n| 1 |\n\n' + absaetze.slice(600).join('\n\n') + '\n';

  it('zeigt zuerst nur den Anfang; Sichern holt den Rest, Datei byte-gleich und sauber', async () => {
    laden(datei);
    const n = v().state.doc.childCount;
    expect(n).toBeGreaterThanOrEqual(40);
    expect(n).toBeLessThan(200);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(false);
    expect(r.md).toBe(datei);
    expect(v().state.doc.childCount).toBe(loadMarkdown(datei).doc.childCount);
  });

  it('Rest kommt von selbst (Rückfall-Uhr), Knoten wie geladen, nichts im Verlauf', async () => {
    laden(datei);
    await new Promise(r => setTimeout(r, 250));
    expect(v().state.doc.childCount).toBe(loadMarkdown(datei).doc.childCount);
    expect(app.exec('undo')).toBe(false);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(false);
    expect(r.md).toBe(datei);
  });

  it('Tippen vor dem Nachladen: Änderung und Rest landen in der Datei', async () => {
    laden(datei);
    cursorNach('Absatz 3 ');
    tippe('neu ');
    const r = await app.flushMarkdown();
    expect(r.ok, r.problem).toBe(true);
    expect(r.md).toBe(datei.replace('Absatz 3 mit', 'Absatz 3 neu mit'));
  });

  it('erster Schritt zerlegt nur den Anfang des Textes', () => {
    laden(datei);
    const L = (globalThis as Record<string, unknown>).MaTexLaden as { bloecke: number; gesamt: number; ganz: number };
    expect(L.ganz).toBe(0);
    expect(L.gesamt).toBe(0);
    expect(v().state.doc.childCount).toBe(L.bloecke);
    app.topPos();
    expect(L.gesamt).toBe(loadMarkdown(datei).doc.childCount);
  });

  it('Schnitt passt nicht (Link-Definition am Ende, Liste über den Schnitt): danach wie ganz geladen, sauber', async () => {
    const liste = Array.from({ length: 300 }, (_, i) => '- Punkt ' + i).join('\n');
    const d2 = absaetze.slice(0, 100).map(s => s + ' [Ref][r]').join('\n\n') + '\n\n' + liste + '\n\n' + absaetze.slice(100).join('\n\n') + '\n\n[r]: https://example.org\n';
    laden(d2);
    expect(v().state.doc.childCount).toBeLessThan(200);
    expect(v().state.doc.child(0).textContent).toContain('[Ref]');   // im Anfang noch ohne Definition
    app.topPos();
    expect(v().state.doc.eq(loadMarkdown(d2).doc)).toBe(true);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(false);
    expect(r.md).toBe(d2);
  });

  it('Tippen im Anfang, danach Rest und Bearbeitung beim Sichern', async () => {
    laden(datei);
    cursorNach('Absatz 0 ');
    tippe('x');
    await new Promise(r => setTimeout(r, 250));
    expect(v().state.doc.childCount).toBe(loadMarkdown(datei).doc.childCount);
    const r = await app.flushMarkdown();
    expect(r.dirty).toBe(true);
    expect(r.md).toBe(datei.replace('Absatz 0 mit', 'Absatz 0 xmit'));
  });

  it('Suche und Lesestelle sehen das ganze Dokument', () => {
    laden(datei);
    expect(app.find('Absatz 699')).toBe(1);
    app.findClear();
  });
});
