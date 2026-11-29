// @vitest-environment jsdom
// Befunde aus der ersten Probe (29.11.2026): Format-Kürzel im Editor, Rückschritt in Listen,
// Esc aus Feldern und Tabelle, Enter im Mermaid-Feld. Tasten kommen als echte keydown-Ereignisse (wie WebKit sie liefert).
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { TextSelection, NodeSelection } from 'prosemirror-state';

type Editor = { view: import('prosemirror-view').EditorView; load(md: string, o: object): void; flushMarkdown(): Promise<{ md: string }> };
let app: Editor;
let inBeschriftung: (t: string, c: number) => boolean;

beforeAll(async () => {
  // Wie WKWebView auf dem Mac: „Mod“ ist ⌘ (prosemirror-keymap liest navigator.platform beim Laden)
  Object.defineProperty(window.navigator, 'platform', { get: () => 'MacIntel', configurable: true });
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  const leer = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 });
  for (const p of [Element.prototype, Range.prototype] as unknown as Record<string, unknown>[]) { p.getClientRects = () => [leer()]; p.getBoundingClientRect = leer; }
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  const { erzeugeEditor } = await import('../src/editor');
  ({ inBeschriftung } = await import('../src/nodes/mermaid'));
  app = erzeugeEditor(mount) as unknown as Editor;
});

const CODES: Record<string, number> = { Backspace: 8, Enter: 13, Escape: 27, Tab: 9 };
function taste(ziel: EventTarget, key: string, mods: { meta?: boolean; shift?: boolean; alt?: boolean } = {}, keyCode?: number) {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, metaKey: !!mods.meta, shiftKey: !!mods.shift, altKey: !!mods.alt });
  const kc = keyCode ?? CODES[key] ?? key.toUpperCase().charCodeAt(0);
  Object.defineProperty(e, 'keyCode', { get: () => kc });
  ziel.dispatchEvent(e);
  return e;
}
const v = () => app.view;
const md = async () => (await app.flushMarkdown()).md;
function laden(text: string) { app.load(text, { base: '', reset: true }); }
/** Cursor (oder Auswahl der Länge len) vor das erste Vorkommen von wo. */
function setze(wo: string, len = 0, nach = 0) {
  let pos = -1;
  v().state.doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + nach; });
  expect(pos, wo).toBeGreaterThan(-1);
  v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, pos, pos + len)));
}

describe('Befund 1: Format-Kürzel wirken im Editor selbst (genau einmal)', () => {
  it('⌘B macht das markierte Wort fett, ⌘Z nimmt es zurück', async () => {
    laden('ein Wort hier\n');
    setze('Wort', 4);
    const e = taste(v().dom, 'b', { meta: true });
    expect(e.defaultPrevented).toBe(true);   // behandelt: WebKit gibt die Taste nicht zusätzlich ans Menü
    expect(await md()).toBe('ein **Wort** hier\n');
    taste(v().dom, 'z', { meta: true });
    expect(await md()).toBe('ein Wort hier\n');
    taste(v().dom, 'z', { meta: true, shift: true }, 90);
    expect(await md()).toBe('ein **Wort** hier\n');
  });

  it.each([
    ['⌘I', 'i', {}, 73, 'ein *Wort* hier\n'],
    ['⇧⌘X', 'X', { shift: true }, 88, 'ein ~~Wort~~ hier\n'],
    ['⇧⌘C', 'C', { shift: true }, 67, 'ein `Wort` hier\n'],
    ['⌘L', 'l', {}, 76, 'ein $Wort$ hier\n'],
  ])('%s auf die Auswahl', async (_n, key, mods, kc, soll) => {
    laden('ein Wort hier\n');
    setze('Wort', 4);
    expect(taste(v().dom, key as string, { meta: true, ...(mods as object) }, kc as number).defaultPrevented).toBe(true);
    expect(await md()).toBe(soll);
  });

  it.each([
    ['⌥⌘2 Überschrift', '™', 50, '## Absatz\n'],
    ['⌥⌘U Aufzählung', '¨', 85, '- Absatz\n'],
    ['⌥⌘O Nummern', 'ø', 79, '1. Absatz\n'],
    ['⌥⌘X Aufgabe', '≈', 88, '- [ ] Absatz\n'],
    ['⌥⌘B Zitat', '∫', 66, '> Absatz\n'],
    ['⌥⌘C Code-Block', 'ç', 67, '```\nAbsatz\n```\n'],
  ])('%s (Taste mit ⌥ liefert ein Sonderzeichen, zählt wird die Taste)', async (_n, key, kc, soll) => {
    laden('Absatz\n');
    setze('Absatz');
    expect(taste(v().dom, key, { meta: true, alt: true }, kc).defaultPrevented).toBe(true);
    expect(await md()).toBe(soll);
  });

  it('⌥⌘T legt eine Tabelle an', async () => {
    laden('Absatz\n');
    setze('Absatz', 0, 6);
    expect(taste(v().dom, '†', { meta: true, alt: true }, 84).defaultPrevented).toBe(true);
    expect(await md()).toMatch(/\|[ -]*\|/);
  });

  it('⌥⌘0 macht die Überschrift wieder zum Absatz', async () => {
    laden('## Absatz\\n');
    setze('Absatz');
    expect(taste(v().dom, 'º', { meta: true, alt: true }, 48).defaultPrevented).toBe(true);
    expect(await md()).toBe('Absatz\\n');
  });
});

describe('Befund 2: Rückschritt am Anfang eines Listenabsatzes', () => {
  it('leerer neuer Punkt nach „- 1“ + Enter: Rückschritt hebt ihn aus der Liste, zweiter verbindet', async () => {
    laden('- 1\n- x\n');
    setze('x');
    taste(v().dom, 'Backspace');
    expect(await md()).toBe('- 1\n\nx\n');
    taste(v().dom, 'Backspace');
    expect(await md()).toBe('- 1x\n');
  });

  it('eingerückter zweiter Absatz im Punkt (wie in der Probe): Rückschritt bringt ihn an den linken Rand', async () => {
    laden('- 1\n\n  aha hier\n');
    setze('aha');
    taste(v().dom, 'Backspace');
    expect(await md()).toBe('- 1\n\naha hier\n');
    taste(v().dom, 'Backspace');
    expect(await md()).toBe('- 1aha hier\n');
  });

  it('verschachtelter Punkt: eine Ebene hoch', async () => {
    laden('- a\n  - b\n');
    setze('b');
    taste(v().dom, 'Backspace');
    expect(await md()).toBe('- a\n- b\n');
  });

  it('Rückschritt mitten im Text bleibt normal', async () => {
    laden('- ab\n');
    setze('ab', 0, 1);
    taste(v().dom, 'Backspace');
    // prosemirror-view überlässt das Zeichenlöschen dem Browser: nichts abgefangen
    expect(await md()).toBe('- ab\n');
  });
});

describe('Befund 3: Esc führt heraus', () => {
  it('Tabelle: Cursor hinter die Tabelle', async () => {
    laden('| a | b |\n| --- | --- |\n| 1 | 2 |\n\nnach\n');
    setze('1');
    expect(taste(v().dom, 'Escape').defaultPrevented).toBe(true);
    const s = v().state.selection;
    expect(s.$from.parent.textContent).toBe('nach');
    expect(s.$from.parentOffset).toBe(0);
  });

  it('Tabelle am Dokumentende: neuer Absatz dahinter', async () => {
    laden('| a | b |\n| --- | --- |\n| 1 | 2 |\n');
    setze('2');
    taste(v().dom, 'Escape');
    expect(v().state.selection.$from.parent.type.name).toBe('paragraph');
  });

  it('gewählter Block (HTML): Cursor dahinter', async () => {
    laden('<div>x</div>\n\nnach\n');
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, 0)));
    taste(v().dom, 'Escape');
    expect(v().state.selection instanceof TextSelection).toBe(true);
    expect(v().state.selection.$from.parent.textContent).toBe('nach');
  });

  it('HTML-Feld: Esc schließt und setzt den Cursor hinter den Block', async () => {
    laden('<div>x</div>\n\nnach\n');
    const block = v().dom.querySelector('.pm-atom')!;
    block.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }));
    const feld = block.querySelector('textarea')!;
    expect(feld.hidden).toBe(false);
    taste(feld, 'Escape');
    expect(feld.hidden).toBe(true);
    expect(v().state.selection instanceof TextSelection).toBe(true);   // vorher: Block gewählt (NodeSelection)
    expect(v().state.selection.$from.parent.textContent).toBe('nach');
  });

  it('Front Matter: Esc klappt zu, Cursor hinter den Kopf', async () => {
    laden('---\na: 1\n---\n\nText\n');
    const det = v().dom.querySelector('.front details') as HTMLDetailsElement;
    det.open = true;
    const feld = det.querySelector('textarea')!;
    feld.focus();
    taste(feld, 'Escape');
    expect(det.open).toBe(false);
    expect(v().state.selection.$from.parent.textContent).toBe('Text');
  });

  it('Text ohne Feld: Esc blendet den Schreibcursor aus, Tippen setzt ihn an dieselbe Stelle zurück', async () => {
    laden('eins zwei\n');
    setze('zwei');
    v().focus();
    const vorher = v().state.selection.from;
    expect(taste(v().dom, 'Escape').defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(v().dom);
    expect(v().state.selection.from).toBe(vorher);   // Auswahl im Zustand bleibt
    taste(document.body, 'x', {}, 88);
    expect(document.activeElement).toBe(v().dom);
    expect(v().state.selection.from).toBe(vorher);
  });

  it('Esc ohne Fokus: ⌘-Kürzel (Suche) holen den Cursor nicht zurück', async () => {
    laden('eins\n');
    v().focus();
    taste(v().dom, 'Escape');
    taste(document.body, 'f', { meta: true }, 70);
    expect(document.activeElement).not.toBe(v().dom);
  });
});

describe('Befund 4: Enter im Mermaid-Feld', () => {
  it('inBeschriftung erkennt offene Klammern, Anführungszeichen und Kantenbeschriftung', () => {
    const z = '  A[Ich tippe] --> B{Schreib-Prüfer}';
    expect(inBeschriftung(z, z.indexOf(' tippe'))).toBe(true);
    expect(inBeschriftung(z, z.length)).toBe(false);
    expect(inBeschriftung('  B -->|pas', 11)).toBe(true);
    expect(inBeschriftung('  C("a b', 8)).toBe(true);
    expect(inBeschriftung('flowchart LR', 12)).toBe(false);
    expect(inBeschriftung('x]\n  A[', 7)).toBe(true);
  });

  it('Enter nach „Ich“ in A[Du tippst]: Feld fertig, kein Umbruch in der Datei', async () => {
    const quelle = '```mermaid\nflowchart LR\n  A[Du tippst] --> B\n```\n';
    laden(quelle);
    let pos = -1;
    v().state.doc.descendants((n, p) => { if (n.type.name === 'mermaid_block') pos = p; });
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, pos)));
    const ta = document.querySelector('.pm-formel textarea') as HTMLTextAreaElement;
    expect(ta).toBeTruthy();
    const i = ta.value.indexOf('Du');
    ta.setRangeText('Ich', i, i + 2, 'end');
    ta.dispatchEvent(new Event('input'));
    const e = taste(ta, 'Enter');
    expect(e.defaultPrevented).toBe(true);
    expect(await md()).toBe('```mermaid\nflowchart LR\n  A[Ich tippst] --> B\n```\n');
    expect(v().state.selection instanceof NodeSelection).toBe(false);
  });

  it('Enter am Zeilenende im Mermaid-Feld bleibt eine neue Zeile', async () => {
    laden('```mermaid\nflowchart LR\n  A --> B\n```\n');
    let pos = -1;
    v().state.doc.descendants((n, p) => { if (n.type.name === 'mermaid_block') pos = p; });
    v().dispatch(v().state.tr.setSelection(NodeSelection.create(v().state.doc, pos)));
    const ta = document.querySelector('.pm-formel textarea') as HTMLTextAreaElement;
    ta.setSelectionRange(ta.value.length, ta.value.length);
    expect(taste(ta, 'Enter').defaultPrevented).toBe(false);
  });
});
