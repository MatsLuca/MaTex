// @vitest-environment jsdom
// Etappe 5: weiche Umbrüche fließen (Dekoration .weich), externe Änderungen wortweise markiert.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { EditorState, TextSelection } from 'prosemirror-state';
import { erzeugeEditor } from '../src/editor';
import { schema } from '../src/schema';
import { weicheDekorationen, weicheUmbrueche, weichSchluessel, amWeichen } from '../src/editor/weich';
import { wortweise } from '../src/editor/review';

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
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});

const p = (t: string) => schema.node('paragraph', null, t ? [schema.text(t)] : []);

describe('weiche Umbrüche', () => {
  it('jedes \\n im Absatz bekommt eine .weich-Dekoration, Überschriften und Code nicht', () => {
    const doc = schema.node('doc', null, [p('eins\nzwei\ndrei'), schema.node('code_block', { lang: '', info: '', fence: '```', fenceLen: 3 }, [schema.text('a\nb')])]);
    const d = weicheDekorationen(doc).find();
    expect(d.map(x => [x.from, x.to])).toEqual([[5, 6], [10, 11]]);
  });

  it('nach Tippen nur im berührten Absatz neu bestimmt, Stellen stimmen', () => {
    const doc = schema.node('doc', null, [p('a\nb'), p('c\nd')]);
    let st = EditorState.create({ doc, plugins: weicheUmbrueche() });
    st = st.apply(st.tr.insertText('XY', 1));               // vor dem ersten \n
    st = st.apply(st.tr.insertText('\n', st.doc.child(0).nodeSize + 2)); // zweiter Absatz: neuer weicher Umbruch
    const ist = weichSchluessel.getState(st)!.find().map(x => st.doc.textBetween(x.from, x.to));
    expect(ist).toEqual(['\n', '\n', '\n']);
    expect(weichSchluessel.getState(st)!.find().map(x => [x.from, x.to])).toEqual(weicheDekorationen(st.doc).find().map(x => [x.from, x.to]));
  });

  it('im Editor: Umbruch als Span .weich, Tippen behält die Zeilen der Datei', async () => {
    app.load('Zeile eins\nZeile zwei\nZeile drei\n', { base: '', reset: true });
    const spans = [...app.view.dom.querySelectorAll('.weich')];
    expect(spans.length).toBe(2);
    expect(spans.every(s => s.textContent === '\n')).toBe(true);
    const v = app.view;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 6)).insertText('X'));
    const r = await app.flushMarkdown();
    expect(r.md).toBe('ZeileX eins\nZeile zwei\nZeile drei\n');
  });
});

describe('weiche Umbrüche: Schutz vor WebKits NBSP-Ausgleich (Durchsicht Runde 1)', () => {
  const NBSP = '\u00a0';
  const st0 = (t: string) => EditorState.create({ doc: schema.node('doc', null, [p(t)]), plugins: weicheUmbrueche() });
  it('amWeichen: Auswahl am oder über einem \\n im Absatz', () => {
    const d = st0('foo\nbar baz').doc;
    expect([amWeichen(d, 5, 5), amWeichen(d, 4, 4), amWeichen(d, 2, 2), amWeichen(d, 9, 9), amWeichen(d, 3, 6)]).toEqual([true, true, false, false, true]);
  });
  it('WebKit ersetzt \\n durch NBSP (Tippen am Zeilenanfang) → wird zurückgeführt, getipptes Leerzeichen bleibt', () => {
    let s = st0('foo\nbar baz');
    // wie readDOMChange nach 'a ' am Anfang der 2. Zeile: '\n' → NBSP a NBSP
    s = s.applyTransaction(s.tr.replaceWith(4, 5, schema.text(NBSP + 'a' + NBSP))).state;
    expect(s.doc.textContent).toBe('foo\na bar baz');
    s = st0('foo x\nbar');
    s = s.applyTransaction(s.tr.replaceWith(5, 7, schema.text(NBSP))).state;   // x gelöscht: 'x\n' → NBSP
    expect(s.doc.textContent).toBe('foo \nbar');
  });
  it('gewolltes NBSP (ohne verlorenes \\n) bleibt', () => {
    let s = st0('foo\nbar');
    s = s.applyTransaction(s.tr.insertText(NBSP, 5)).state;
    expect(s.doc.textContent).toBe('foo\n' + NBSP + 'bar');
    s = s.applyTransaction(s.tr.delete(4, 5)).state;   // \n gelöscht, kein neues NBSP
    expect(s.doc.textContent).toBe('foo' + NBSP + 'bar');
  });
  it('eingefügter oder abgelegter Text mit NBSP über einem \\n bleibt (Durchsicht Runde 2)', () => {
    for (const ui of ['paste', 'drop']) {
      let s = st0('aaa bbb\nccc ddd');
      s = s.applyTransaction(s.tr.replaceWith(5, 12, schema.text('S.' + NBSP + '160')).setMeta('uiEvent', ui)).state;
      expect(s.doc.textContent).toBe('aaa S.' + NBSP + '160 ddd');
    }
  });
  it('im Editor: Einfügen über pasteText ersetzt Auswahl mit \\n, NBSP bleibt', async () => {
    app.load('aaa bbb\nccc ddd\n', { base: '', reset: true });
    const v = app.view;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 5, 12)));
    expect(v.state.doc.textBetween(5, 12)).toBe('bbb\nccc');
    v.pasteText('S.' + NBSP + '160', new Event('paste') as ClipboardEvent);   // jsdom kennt kein ClipboardEvent
    v.dispatch(v.state.tr.insertText('X', 2));   // weitere Transaktion: darf nichts „reparieren“
    expect((await app.flushMarkdown()).md).toBe('aXaa S.' + NBSP + '160 ddd\n');
  });
  it('im Editor: WebKits NBSP aus dem DOM-Lesen wird weiter repariert', async () => {
    app.load('foo\nbar baz\n', { base: '', reset: true });
    const v = app.view;
    const span = v.dom.querySelector('.weich')!;
    span.firstChild!.nodeValue = NBSP + 'a' + NBSP;   // wie WebKit nach 'a ' am Anfang der 2. Zeile
    await new Promise(r => setTimeout(r, 20));        // MutationObserver → readDOMChange
    expect((await app.flushMarkdown()).md).toBe('foo\na bar baz\n');
  });
  it('im Editor: Tippen am Anfang der 2. Quellzeile über beforeinput, Datei ohne NBSP', async () => {
    app.load('Zeile eins\nZeile zwei\n', { base: '', reset: true });
    const v = app.view;
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 12)));
    const e = new Event('beforeinput', { bubbles: true, cancelable: true }) as InputEvent;
    Object.assign(e, { inputType: 'insertText', data: 'a b ' });
    v.dom.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    const r = await app.flushMarkdown();
    expect(r.md).toBe('Zeile eins\na b Zeile zwei\n');
  });
});

describe('externe Änderung wortweise markiert', () => {
  it('Zeichen-Stücke werden zu ganzen Wörtern und verbinden sich über Leer- und Satzzeichen', () => {
    const doc = schema.node('doc', null, [p('kostet (reiner Overhead, keine Nutzzeit). Ende')]);
    const t = doc.child(0).textContent;
    const at = (s: string, k = 0) => 1 + t.indexOf(s) + k;
    // Zeichen-Diff von „verschwendet“ → „reiner Overhead, keine Nutzzeit“ liefert Flicken wie diese
    const stellen = [{ von: at('reiner'), bis: at('reiner O', 8) }, { von: at('Overhead', 5), bis: at('Overhead', 7) }, { von: at('keine', 1), bis: at('Nutzzeit', 7) }];
    const w = wortweise(doc, stellen);
    expect(w.length).toBe(1);
    expect(doc.textBetween(w[0].von, w[0].bis)).toBe('reiner Overhead, keine Nutzzeit');
  });

  it('weit auseinander bleiben getrennt', () => {
    const doc = schema.node('doc', null, [p('alpha beta gamma delta')]);
    const w = wortweise(doc, [{ von: 2, bis: 3 }, { von: 19, bis: 20 }]);
    expect(w.map(x => doc.textBetween(x.von, x.bis))).toEqual(['alpha', 'delta']);
  });
});

describe('neues leeres Dokument (setBase, focus, .leer)', () => {
  it('leeres Dokument trägt .leer, nach Tippen nicht mehr; setBase zieht Bild-Basis nach', async () => {
    app.load('', { base: '', reset: true });
    expect(app.view.dom.classList.contains('leer')).toBe(true);
    app.focus();
    expect(document.activeElement).toBe(app.view.dom);
    app.view.dispatch(app.view.state.tr.insertText('Hallo', 1));
    expect(app.view.dom.classList.contains('leer')).toBe(false);
    const f = await app.flushMarkdown();
    expect(f.md).toBe('Hallo');
    expect(app.saved(f.rev)).toBe(true);
    app.setBase('matex-doc:///tmp/notizen/');
    app.view.dispatch(app.view.state.tr.insert(app.view.state.doc.content.size - 1, schema.nodes.image.create({ src: 'images/skizze.png', alt: 'Skizze' })));
    const img = app.view.dom.querySelector('img') as HTMLImageElement | null;
    expect(img?.src).toBe('matex-doc:///tmp/notizen/images/skizze.png');
  });
});
