// @vitest-environment jsdom
// Eingabe über das DOM (wie WebKit sie liefert): DOM-Text ändern, ProseMirrors DOMObserver liest zurück.
// Deckt, was reine EditorState-Tests nicht sehen: weiche Umbrüche beim Rücklesen, letzter Anschlag vor ⌘S, Formelschutz.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { erzeugeEditor } from '../src/editor';
import { typoAscii } from '../src/editor/befehle';

type App = ReturnType<typeof erzeugeEditor>;
let app: App;

beforeAll(() => {
  // kern.js wie in scripts/kern-laden.mjs (dessen new URL scheitert unter jsdom)
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});

/** Text-Knoten im Editor-DOM, der wo enthält. */
function textKnoten(wo: string): Text {
  const it = document.createTreeWalker(app.view.dom, NodeFilter.SHOW_TEXT);
  for (let n = it.nextNode(); n; n = it.nextNode()) if ((n as Text).data.includes(wo)) return n as Text;
  throw new Error('kein Text ' + JSON.stringify(wo));
}

/** Wie ein Anschlag in WebKit: Zeichen in den DOM-Text, Cursor dahinter – ProseMirror hat es noch nicht gelesen. */
function tippeImDOM(wo: string, nach: string, ein: string) {
  const t = textKnoten(wo);
  const i = t.data.indexOf(wo) + nach.length;
  t.insertData(i, ein);
  const s = document.getSelection()!;
  s.collapse(t, i + ein.length);
}

/** Wie die Systemersetzung: Bereich im DOM-Text durch anderen Text ersetzen. */
function ersetzeImDOM(wo: string, alt: string, neu: string) {
  const t = textKnoten(wo);
  const i = t.data.indexOf(alt, t.data.indexOf(wo));
  t.replaceData(i, alt.length, neu);
  document.getSelection()!.collapse(t, i + neu.length);
}

async function laden(md: string) { app.load(md, { base: '', reset: true }); }

describe('Tippen im DOM, weiche Umbrüche', () => {
  it('Absatz mit drei Zeilen: nur die getippte Zeile ändert sich', async () => {
    await laden('Zeile eins\nZeile zwei\nZeile drei\n');
    tippeImDOM('Zeile eins', 'Zeile', 'X');
    // flushMarkdown ohne vorheriges Lesen: der letzte Anschlag muss trotzdem drin sein (⌘S direkt danach)
    const r = await app.flushMarkdown();
    expect(r.ok).toBe(true);
    expect(r.md).toBe('ZeileX eins\nZeile zwei\nZeile drei\n');
  });

  it('Block wie „Bearbeiter:“ der Formelsammlung: Zeilen bleiben getrennt', async () => {
    const md = '# Titel\n\nBearbeiter: A\nStand: 2025\nQuelle: Skript\nHinweis: alles\nEnde: ja\n\nNächster Absatz\n';
    await laden(md);
    tippeImDOM('Bearbeiter', '', 'EDIT ');
    const r = await app.flushMarkdown();
    expect(r.md).toBe(md.replace('Bearbeiter', 'EDIT Bearbeiter'));
  });

  it('weicher Umbruch im Listenpunkt und im Zitat', async () => {
    const md = '- erster Punkt\n  geht weiter\n- zweiter\n\n> Zitat eins\n> Zitat zwei\n';
    await laden(md);
    tippeImDOM('geht weiter', 'geht', '!');
    tippeImDOM('Zitat zwei', 'Zitat', '?');
    const r = await app.flushMarkdown();
    expect(r.md).toBe('- erster Punkt\n  geht! weiter\n- zweiter\n\n> Zitat eins\n> Zitat? zwei\n');
  });

  it('einzeiliger Absatz: letzter Anschlag ist beim Abholen drin', async () => {
    await laden('ab\n\nweiter\n');
    tippeImDOM('ab', 'ab', 'c');
    const r = await app.flushMarkdown();
    expect(r.md).toBe('abc\n\nweiter\n');
  });
});

describe('Systemersetzung in Code (Neon-Risiko 5)', () => {
  it('typoAscii', () => {
    expect(typoAscii("f’(x) „q“ ‚y‘ a—b c–d")).toBe(`f'(x) "q" 'y' a--b c-d`);
  });

  it('`a„b“—c` wird beim Schluss-Backtick Inline-Code mit ASCII', async () => {
    await laden('Code `a„b“—c\n');
    tippeImDOM('Code `a', 'Code `a„b“—c', '`');
    const r = await app.flushMarkdown();
    expect(r.md).toBe('Code `a"b"--c`\n');
  });

  it('Ersetzung zugleich mit dem Schluss-Marker (--` → —`): Regel greift nicht, kein Zeichen fällt weg', async () => {
    await laden('Code `a--\n');
    ersetzeImDOM('Code `a--', '--', '—`');
    const r = await app.flushMarkdown();
    expect(r.md).toBe('Code \\`a—\\`\n');
  });

  it('Fließtext: Systemersetzung bleibt', async () => {
    await laden('Er sagte \n');
    tippeImDOM('Er sagte ', 'Er sagte ', '„');
    const r = await app.flushMarkdown();
    expect(r.md).toBe('Er sagte „\n');
  });
});
