// @vitest-environment jsdom
// Etappe 3B, Durchsicht Runde 1: Auswahl über den Tabellenrand im echten Editor (Tasten, Tippen, Einfügen, Ausschneiden).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { TextSelection } from 'prosemirror-state';
import { erzeugeEditor } from '../src/editor';

type App = ReturnType<typeof erzeugeEditor>;
let app: App;

beforeAll(() => {
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  const leer = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  (Element.prototype as any).getClientRects = () => [];
  (Element.prototype as any).getBoundingClientRect = () => leer;
  (Range.prototype as any).getClientRects = () => [];
  (Range.prototype as any).getBoundingClientRect = () => leer;
  (document as any).elementFromPoint = () => null;
  (globalThis as any).webkit = { messageHandlers: { matex: { postMessage: () => {} } } };
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});

const MD = 'Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b1 |\n| a2 | b2 |\n\nNachher\n';
const laden = () => app.load(MD, { base: 'matex-doc:///tmp/x/', reset: true });
const md = async () => { const r = await app.flushMarkdown(); expect(r.ok, r.problem).toBe(true); return r.md; };
function bei(wo: string, off: number) {
  let pos = -1;
  app.view.state.doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + off; });
  if (pos < 0) throw new Error(wo);
  return pos;
}
function auswahl(von: number, bis: number) {
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, von, bis)));
}
const taste = (key: string, extra: KeyboardEventInit = {}) =>
  app.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
function zwischenablage(typ: 'paste' | 'cut', text = '') {
  const daten: Record<string, string> = {};
  const e = new Event(typ, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'clipboardData', { value: {
    getData: (t: string) => (t === 'text/plain' || t === 'Text' ? text : daten[t] || ''),
    setData: (t: string, v: string) => { daten[t] = v; }, clearData: () => {}, files: [], types: text ? ['text/plain'] : [],
  } });
  app.view.dom.dispatchEvent(e);
  return daten;
}

describe('Auswahl aus einer Zelle hinter die Tabelle (Ziehen, ⇧-Klick)', () => {
  it('Backspace und Entf leeren die Zellen ab dem Anfang und löschen den Teil dahinter', async () => {
    for (const k of ['Backspace', 'Delete']) {
      laden();
      auswahl(bei('b1', 1), bei('Nachher', 4));
      taste(k);
      expect(await md(), k).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b |\n|  |  |\n\nher\n');
    }
  });
  it('Tippen ersetzt die Auswahl', async () => {
    laden();
    auswahl(bei('b1', 1), bei('Nachher', 4));
    const r = app.view.someProp('handleTextInput', f => f(app.view, app.view.state.selection.from, app.view.state.selection.to, 'Z', () => app.view.state.tr));
    expect(r).toBe(true);
    expect(await md()).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | bZ |\n|  |  |\n\nher\n');
  });
  it('Einfügen kommt flach in die Zelle', async () => {
    laden();
    auswahl(bei('b1', 1), bei('Nachher', 4));
    zwischenablage('paste', 'Z');
    expect(await md()).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | bZ |\n|  |  |\n\nher\n');
  });
  it('Ausschneiden kopiert und löscht', async () => {
    laden();
    auswahl(bei('b1', 1), bei('Nachher', 4));
    const daten = zwischenablage('cut');
    expect(daten['text/plain'] ?? daten['text/html']).toBeTruthy();
    await new Promise(r => setTimeout(r, 10));
    expect(await md()).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b |\n|  |  |\n\nher\n');
  });
});

describe('Auswahl von vor der Tabelle in eine Zelle', () => {
  it('Backspace: Zellen bis dahin leer, Ausrichtung bleibt', async () => {
    laden();
    auswahl(bei('Vorher', 3), bei('a1', 1));
    taste('Backspace');
    expect(await md()).toBe('Vor\n\n|  |  |\n|:--|--:|\n| 1 | b1 |\n| a2 | b2 |\n\nNachher\n');
  });
});

describe('Durchsicht Runde 2: Markdown-Text über den Tabellenrand einfügen', () => {
  // Eingefügtes wird wie in einer Zelle gelesen (ein Absatz Inline-Markdown, sonst Text in einer Zeile); Tabelle bleibt ganz
  const faelle: [string, string, string][] = [
    ['**fett** und _k_', '**fett** und _k_', '**fett** und _k_'],
    ['$|x|$ text', '$\\|x\\|$ text', '$|x|$ text'],
    ['# Titel', '# Titel', '# Titel'],
    ['- a\n- b', '- a - b', '- a - b'],
  ];
  for (const [text, inZelle, davor] of faelle) {
    it('aus der Zelle hinaus: ' + JSON.stringify(text), async () => {
      laden();
      auswahl(bei('b1', 1), bei('Nachher', 4));
      zwischenablage('paste', text);
      expect(await md()).toBe('Vorher\n\n| A | B |\n|:--|--:|\n| a1 | b' + inZelle + ' |\n|  |  |\n\nher\n');
    });
    it('in die Zelle hinein: ' + JSON.stringify(text), async () => {
      laden();
      auswahl(bei('Vorher', 2), bei('a1', 1));
      zwischenablage('paste', text);
      expect(await md()).toBe('Vo' + davor + '\n\n|  |  |\n|:--|--:|\n| 1 | b1 |\n| a2 | b2 |\n\nNachher\n');
    });
  }
  it('Fett bleibt Auszeichnung', () => {
    laden();
    auswahl(bei('b1', 1), bei('Nachher', 4));
    zwischenablage('paste', '**fett**');
    let fett = false;
    app.view.state.doc.descendants(n => { if (n.isText && n.text === 'fett' && n.marks.some(m => m.type.name === 'strong')) fett = true; });
    expect(fett).toBe(true);
  });
});

describe('Durchsicht Runde 2: Auswahl über zwei Tabellen und über mehrere Zellen', () => {
  const MD2 = '| A | B |\n|:--|--:|\n| a1 | b1 |\n\nMitte\n\n| C | D |\n|:-:|---|\n| c1 | d1 |\n| c2 | d2 |\n';
  const laden2 = () => app.load(MD2, { base: 'matex-doc:///tmp/x/', reset: true });
  it('Backspace und Entf leeren beide Tabellen bis zum Rand und löschen dazwischen', async () => {
    for (const k of ['Backspace', 'Delete']) {
      laden2();
      auswahl(bei('b1', 1), bei('c1', 1));
      taste(k);
      expect(await md(), k).toBe('| A | B |\n|:--|--:|\n| a1 | b |\n\n|  |  |\n|:-:|---|\n| 1 | d1 |\n| c2 | d2 |\n');
    }
  });
  it('Tippen ersetzt die Auswahl', async () => {
    laden2();
    auswahl(bei('b1', 1), bei('c1', 1));
    const r = app.view.someProp('handleTextInput', f => f(app.view, app.view.state.selection.from, app.view.state.selection.to, 'Z', () => app.view.state.tr));
    expect(r).toBe(true);
    expect(await md()).toBe('| A | B |\n|:--|--:|\n| a1 | bZ |\n\n|  |  |\n|:-:|---|\n| 1 | d1 |\n| c2 | d2 |\n');
  });
  it('Textauswahl über mehrere Zellen derselben Tabelle: Backspace leert sie', async () => {
    laden2();
    auswahl(bei('c1', 1), bei('d2', 1));
    taste('Backspace');
    expect(await md()).toBe('| A | B |\n|:--|--:|\n| a1 | b1 |\n\nMitte\n\n| C | D |\n|:-:|---|\n| c |  |\n|  | 2 |\n');
  });
});
