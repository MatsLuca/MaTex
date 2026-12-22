// @vitest-environment jsdom
// Lese-Paket: HTML-Links im Absatz als Link gezeigt (ohne die Datei zu ändern), Platz für die Tabellenleiste nur beim Bearbeiten.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { TextSelection } from 'prosemirror-state';
import { erzeugeEditor } from '../src/editor';

let app: ReturnType<typeof erzeugeEditor>;
const post: { t: string; href?: string }[] = [];

beforeAll(() => {
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  const leer = { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };
  (Element.prototype as any).getClientRects = () => [];
  (Element.prototype as any).getBoundingClientRect = () => leer;
  (Range.prototype as any).getClientRects = () => [];
  (Range.prototype as any).getBoundingClientRect = () => leer;
  (document as any).elementFromPoint = () => null;
  (globalThis as any).webkit = { messageHandlers: { matex: { postMessage: (m: any) => post.push(m) } } };
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});

const laden = (md: string) => app.load(md, { base: 'matex-doc:///tmp/x/', reset: true });
const links = () => [...app.view.dom.querySelectorAll<HTMLElement>('.html-link')].map(e => [e.textContent, e.dataset.href]);
function cursor(wo: string, off = 0) {
  let pos = -1;
  app.view.state.doc.descendants((n, p) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = p + n.text!.indexOf(wo) + off; });
  app.view.dispatch(app.view.state.tr.setSelection(TextSelection.create(app.view.state.doc, pos)));
}

describe('HTML-Links im Absatz', () => {
  const MD = 'Siehe <a href="kap.md">das Kapitel</a> und <a href="javascript:x">nichts</a>.\n';

  it('zeigt den Text als Link, verbotene Ziele nicht', () => {
    laden(MD);
    expect(links()).toEqual([['das Kapitel', 'kap.md']]);
    expect(app.view.dom.querySelector('a[href]')?.textContent || '').toBe('');
  });

  it('Tippen im Link ändert nur diese Zeichen, die Markierung wächst mit', async () => {
    laden(MD);
    cursor('Kapitel');
    app.view.dispatch(app.view.state.tr.insertText('neue '));
    expect(links()).toEqual([['das neue Kapitel', 'kap.md']]);
    const r = await app.flushMarkdown();
    expect(r.ok).toBe(true);
    expect(r.md).toBe(MD.replace('Kapitel', 'neue Kapitel'));
  });

  it('⌘-Klick öffnet das Ziel', () => {
    laden(MD);
    post.length = 0;
    app.view.dom.querySelector('.html-link')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, metaKey: true }));
    expect(post.filter(p => p.t === 'link').map(p => p.href)).toEqual(['kap.md']);
  });
});

describe('Platz für die Tabellenleiste', () => {
  it('nur an der Tabelle mit dem Cursor', () => {
    laden('Vorher\n\n| A |\n|---|\n| eins |\n\nMitte\n\n| B |\n|---|\n| zwei |\n');
    app.view.hasFocus = () => true;
    const mit = () => [...app.view.dom.querySelectorAll('table')].map(t => t.classList.contains('mit-leiste'));
    cursor('Vorher'); expect(mit()).toEqual([false, false]);
    cursor('eins'); expect(mit()).toEqual([true, false]);
    cursor('zwei'); expect(mit()).toEqual([false, true]);
    cursor('Mitte'); expect(mit()).toEqual([false, false]);
  });
});
