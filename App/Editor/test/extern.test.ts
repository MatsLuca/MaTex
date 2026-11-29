// @vitest-environment jsdom
// Etappe 4: externe Änderungen im Editor (applyExternal, Rückgängig über externe Schritte, Behalten/Zurücknehmen).
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { TextSelection } from 'prosemirror-state';
import { erzeugeEditor } from '../src/editor';
import { loadMarkdown } from '../src/markdown';
import { reviewSchluessel } from '../src/editor/review';
import { ersetzungen, folgenDiff } from '../src/editor/extern';

type App = ReturnType<typeof erzeugeEditor>;
let app: App;
const nachrichten: Record<string, unknown>[] = [];

beforeAll(() => {
  const dir = path.resolve(import.meta.dirname, '../../../Kern/Sources/MaTexKern/Resources');
  if (!(globalThis as Record<string, unknown>).MaTexKern) {
    for (const f of ['marked.min.js', 'katex.min.js', 'kern.js']) vm.runInThisContext(readFileSync(path.join(dir, f), 'utf8'), { filename: f });
  }
  const w = window as unknown as Record<string, unknown>;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  w.scrollTo = () => {}; w.scrollBy = () => {};
  // jsdom kennt kein Layout: ProseMirror fragt beim Scrollen zur Auswahl nach Rechtecken
  const leer = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  (Element.prototype as unknown as Record<string, unknown>).getClientRects = leer;
  (Range.prototype as unknown as Record<string, unknown>).getClientRects = leer;
  (Range.prototype as unknown as Record<string, unknown>).getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 });
  (globalThis as Record<string, unknown>).webkit = { messageHandlers: { matex: { postMessage: (m: Record<string, unknown>) => nachrichten.push(m) } } };
  const mount = document.createElement('div');
  document.body.appendChild(mount);
  app = erzeugeEditor(mount);
});
beforeEach(() => { nachrichten.length = 0; delete (app.view as unknown as Record<string, unknown>).composing; });

const v = () => app.view;
function laden(md: string) { app.load(md, { base: '', reset: true }); }
/** Cursor hinter wo (+off) setzen. */
function cursor(wo: string, off = 0) {
  let pos = -1;
  v().state.doc.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(wo)) pos = at + n.text!.indexOf(wo) + off; });
  expect(pos, wo).toBeGreaterThan(-1);
  v().dispatch(v().state.tr.setSelection(TextSelection.create(v().state.doc, pos)));
  return pos;
}
/** Wie der Nutzer tippt: eigene Transaktion mit Verlauf (Gruppen getrennt durch die Zeit wie bei echten Pausen). */
function tippe(t: string) { v().dispatch(v().state.tr.insertText(t).setMeta('addToHistory', true)); }
/** Text um den Cursor (je n Zeichen davor und danach). */
function umCursor(n = 6) {
  const s = v().state.selection.$head;
  const p = s.parent, o = s.parentOffset;
  return p.textBetween(Math.max(0, o - n), o) + '|' + p.textBetween(o, Math.min(p.content.size, o + n));
}
const md = async () => (await app.flushMarkdown()).md;

describe('Diff', () => {
  it('folgenDiff findet mehrere Stellen', () => {
    const a = [...'Der Hund bellt laut.'], b = [...'Der Hase bellt leise.'];
    const h = folgenDiff(a, b, (x, y) => x === y);
    expect(h.length).toBeGreaterThan(1);
    let out = '', p = 0;
    for (const s of h) { out += a.slice(p, s.aVon).join('') + b.slice(s.bVon, s.bBis).join(''); p = s.aBis; }
    expect(out + a.slice(p).join('')).toBe(b.join(''));
  });
  it('ersetzungen: zwei Absätze geändert, dazwischen nichts angefasst', () => {
    const A = loadMarkdown('Eins a.\n\nZwei b.\n\nDrei c.\n').doc, B = loadMarkdown('Eins A.\n\nZwei b.\n\nDrei C.\n').doc;
    const e = ersetzungen(A, B);
    expect(e.length).toBe(2);
    expect(e.every(x => x.bis - x.von === 1)).toBe(true);
  });
});

describe('applyExternal', () => {
  const basis = '# Titel\n\nErster Absatz bleibt.\n\nZweiter Absatz: Der Hund bellt. Die Katze schläft ruhig.\n\nDritter Absatz mit $x^2$ Formel.\n';

  it('Szene 11: gleicher und anderer Absatz, Cursor bleibt, Undo nimmt nur Getipptes zurück', async () => {
    laden(basis);
    cursor('Die Katze', 4);            // „Die |Katze“
    tippe('graue ');
    expect(umCursor(5)).toBe('raue |Katze');
    const lokal = await md();
    expect(lokal).toContain('Die graue Katze');
    const r = (await app.flushMarkdown()).rev;
    // Claude: im selben Absatz vor dem Cursor (Hund → Dackel) und im dritten Absatz
    const extern = lokal.replace('Der Hund bellt.', 'Der Dackel bellt laut.').replace('Dritter Absatz', 'Dritter, geänderter Absatz');
    const e = app.applyExternal(extern, { localDirty: true, basisRev: r });
    expect(e.status).toBe('applied');
    expect(umCursor(5)).toBe('raue |Katze');
    expect(await md()).toBe(extern);
    // ⌘Z: nur „graue “ weg, Claudes Änderungen bleiben
    expect(app.exec('undo')).toBe(true);
    const nachUndo = await md();
    expect(nachUndo).toBe(extern.replace('graue ', ''));
    expect(app.exec('undo')).toBe(false);   // kein weiterer Schritt: Claudes Änderung ist nicht im Verlauf
    expect(app.exec('redo')).toBe(true);
    expect(await md()).toBe(extern);
  });

  it('nach dem Abholen Getipptes bleibt (basisRev)', async () => {
    laden(basis);
    cursor('bleibt', 6);
    const f = await app.flushMarkdown();
    tippe(' Neu');                      // nach dem Abholen, bevor Swift antwortet
    const extern = f.md.replace('Katze schläft', 'Katze döst');
    app.applyExternal(extern, { localDirty: true, basisRev: f.rev });
    const jetzt = await md();
    expect(jetzt).toBe(extern.replace('bleibt.', 'bleibt Neu.'));
    expect(umCursor(4)).toBe(' Neu|.');
  });

  it('externe Änderung \\n → NBSP bleibt, auch nach Tippen anderswo (Durchsicht Etappe 5, Runde 2)', async () => {
    laden('Siehe Kap.\n2.4 hier.\n\nAnderer Absatz.\n');
    const f = await app.flushMarkdown();
    const extern = 'Siehe Kap.\u00a02.4 hier.\n\nAnderer Absatz.\n';
    app.applyExternal(extern, { localDirty: false, basisRev: f.rev });
    expect(await md()).toBe(extern);
    cursor('Anderer', 7);
    tippe('X');
    expect(await md()).toBe('Siehe Kap.\u00a02.4 hier.\n\nAndererX Absatz.\n');
  });

  it('sauberes Dokument: byte-genau, sauber, Verlauf bleibt', async () => {
    const crlf = basis.replace(/\n/g, '\r\n');
    laden(crlf);
    cursor('Erster', 3);
    tippe('X');
    const gesichert = await app.flushMarkdown();
    expect(app.saved(gesichert.rev)).toBe(true);
    const extern = gesichert.md.replace('Die Katze', 'Eine Katze');
    app.applyExternal(extern, { localDirty: false, basisRev: gesichert.rev });
    const f = await app.flushMarkdown();
    expect(f.md).toBe(extern);
    expect(f.dirty).toBe(false);
    expect(app.exec('undo')).toBe(true);   // eigenes X von vor dem Sichern
    expect(await md()).toBe(extern.replace('ErsXter', 'Erster'));
  });

  it('Blöcke einfügen und löschen, Tabelle und Liste ändern', async () => {
    const t = '- a\n- b\n- c\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\nEnde.\n';
    laden(t);
    cursor('Ende', 2);
    const f = await app.flushMarkdown();
    const extern = '# Neu oben\n\n- a\n- B geändert\n- c\n- d\n\n| x | y |\n|---|---|\n| 1 | 20 |\n| 3 | 4 |\n\nEnde.\n';
    app.applyExternal(extern, { localDirty: false, basisRev: f.rev });
    expect(await md()).toBe(extern);
    expect(umCursor(2)).toBe('En|de');
    v().state.doc.check();
  });

  it('Cursor bleibt im Text, auch wenn sein Block als Ganzes ersetzt wird (Liste geteilt)', async () => {
    const t = '- a\n  - Punkt eins\n\n  - Punkt zwei mit Cursor\n\n- b\n  - Punkt drei\n';
    laden(t);
    cursor('zwei mit', 5);
    const extern = '- a\n  - Punkt eins\n\nEin Absatz dazwischen.\n\n  - Punkt zwei mit Cursor\n\n- b\n  - Punkt drei\n';
    app.applyExternal(extern, { localDirty: false });
    expect(await md()).toBe(extern);
    expect(umCursor(5)).toBe('zwei |mit C');
  });

  it('Getipptes in einer ersetzten Stelle: stale statt überschreiben', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    tippe('X');
    // „Zwei.“ → „Drei!“: der Punkt hinter dem eigenen X wird ersetzt
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('stale');
    expect(await md()).toBe('Eins.\n\nZweiX.\n');
  });

  it('während IME zurückgestellt, beim Abholen nachgeholt', async () => {
    laden('Hallo Welt.\n');
    const f = await app.flushMarkdown();
    Object.defineProperty(v(), 'composing', { configurable: true, get: () => true });
    expect(app.applyExternal('Hallo schöne Welt.\n', { localDirty: false, basisRev: f.rev }).status).toBe('deferred');
    expect(v().state.doc.textContent).toBe('Hallo Welt.');
    delete (v() as unknown as Record<string, unknown>).composing;
    expect(await md()).toBe('Hallo schöne Welt.\n');
    expect(nachrichten).toContainEqual(expect.objectContaining({ t: 'externNachgeholt', status: 'applied' }));
  });

  // Durchsicht R1
  const komposition = (an: boolean) => {
    if (an) Object.defineProperty(v(), 'composing', { configurable: true, get: () => true });
    else delete (v() as unknown as Record<string, unknown>).composing;
  };
  const kompositionEnde = async () => {
    komposition(false);
    v().dom.dispatchEvent(new Event('compositionend'));
    await new Promise(r => setTimeout(r, 5));
  };

  it('Abholen während der Komposition wendet nicht an und meldet externOffen', async () => {
    laden('Hallo Welt.\n');
    const f = await app.flushMarkdown();
    komposition(true);
    expect(app.applyExternal('Hallo schöne Welt.\n', { localDirty: false, basisRev: f.rev }).status).toBe('deferred');
    const vorher = v().state.doc;
    const r = await app.flushMarkdown();        // z. B. zweiter Plattenabgleich (hol) mitten im Diktat
    expect(v().state.doc).toBe(vorher);         // Dokument unter der Komposition unverändert
    expect(r.md).toBe('Hallo Welt.\n');
    expect(r.externOffen).toBe(true);
    await kompositionEnde();
    expect(nachrichten).toContainEqual(expect.objectContaining({ t: 'externNachgeholt', status: 'applied' }));
    expect(nachrichten).toContainEqual({ t: 'eingabe', laeuft: false });
    const s = await app.flushMarkdown();
    expect(s.md).toBe('Hallo schöne Welt.\n');
    expect(s.externOffen).toBeUndefined();
  });

  it('deferred, Komposition an der Ersetzungsgrenze, compositionend: stale wird an Swift gemeldet', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    komposition(true);
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('deferred');
    tippe('X');                                  // Text der Komposition direkt an der ersetzten Stelle
    await kompositionEnde();
    expect(nachrichten).toContainEqual(expect.objectContaining({ t: 'externNachgeholt', status: 'stale' }));
    // Nichts still verworfen: Swift mergt neu (Editor behält das eigene X, die externe Änderung kommt per neuem applyExternal)
    expect((await app.flushMarkdown()).externOffen).toBe(true);   // ⌘S/Plattenabgleich dazwischen: nicht als Stand
    const s = await app.flushMarkdown({ fuerMerge: true });
    expect(s.md).toBe('Eins.\n\nZweiX.\n');
    expect(s.externOffen).toBeUndefined();
    expect(app.applyExternal('Eins.\n\nDreiX!\n', { localDirty: true, basisRev: s.rev }).status).toBe('applied');
    expect(await md()).toBe('Eins.\n\nDreiX!\n');
  });

  it('deferred und dann stale im Abholen: externOffen statt Stand ohne die Änderung', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    komposition(true);
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('deferred');
    tippe('X');
    komposition(false);
    const r = await app.flushMarkdown();
    expect(r.externOffen).toBe(true);
    expect(nachrichten).toContainEqual(expect.objectContaining({ t: 'externNachgeholt', status: 'stale' }));
  });

  it('zweites Abholen zwischen Merge und applyExternal: Bezug bleibt das erste', async () => {
    laden('Eins.\n\nZwei.\n\nDrei.\n');
    cursor('Zwei', 4);
    const f1 = await app.flushMarkdown();
    tippe('X');
    await app.flushMarkdown();                   // ⌘S, Review oder paralleler Abgleich
    expect(app.applyExternal('Eins!\n\nZwei.\n\nDrei.\n', { localDirty: true, basisRev: f1.rev }).status).toBe('applied');
    expect(await md()).toBe('Eins!\n\nZweiX.\n\nDrei.\n');
    // Überschneidung mit dem seit f1 Getippten: stale statt überschreiben
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const g1 = await app.flushMarkdown();
    tippe('X');
    await app.flushMarkdown();
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: g1.rev }).status).toBe('stale');
    expect(await md()).toBe('Eins.\n\nZweiX.\n');
  });

  it('nach direktem stale: jedes weitere Abholen externOffen, bis der Neu-Merge angewandt ist', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    tippe('X');
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('stale');
    // zweites Abholen im selben Zeitfenster (⌘S, ⌘W, plattePruefen): Stand ohne die Agenten-Änderung nie als Dokument
    const a = await app.flushMarkdown();
    expect(a.externOffen).toBe(true);
    expect((await app.flushMarkdown()).externOffen).toBe(true);
    // Swifts eigenes Abholen für den Merge bekommt md als Merge-Seite
    const m = await app.flushMarkdown({ fuerMerge: true });
    expect(m.externOffen).toBeUndefined();
    expect(m.md).toBe('Eins.\n\nZweiX.\n');
    expect(app.applyExternal('Eins.\n\nDreiX!\n', { localDirty: true, basisRev: m.rev }).status).toBe('applied');
    const z = await app.flushMarkdown();
    expect(z.externOffen).toBeUndefined();
    expect(z.md).toBe('Eins.\n\nDreiX!\n');
  });

  it('nach stale: kein Spiegel ohne die Änderung, nach dem Anwenden wieder', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    tippe('X');
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('stale');
    nachrichten.length = 0;
    tippe('Y');
    await new Promise(r => setTimeout(r, 600));
    expect(nachrichten.some(m => m.t === 'mirror')).toBe(false);
    const m = await app.flushMarkdown({ fuerMerge: true });
    expect(app.applyExternal('Eins.\n\nDreiXY!\n', { localDirty: true, basisRev: m.rev }).status).toBe('applied');
    tippe('Z');
    await new Promise(r => setTimeout(r, 600));
    expect(nachrichten.some(m => m.t === 'mirror')).toBe(true);
  });

  it('nach stale: load hebt den Merker auf', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    tippe('X');
    expect(app.applyExternal('Eins.\n\nDrei!\n', { localDirty: true, basisRev: f.rev }).status).toBe('stale');
    laden('Neu.\n');
    const r = await app.flushMarkdown();
    expect(r.externOffen).toBeUndefined();
    expect(r.md).toBe('Neu.\n');
  });

  it('unbekannter basisRev nach Änderungen: stale statt still gegen den aktuellen Stand', async () => {
    laden('Eins.\n\nZwei.\n');
    cursor('Zwei', 4);
    const f = await app.flushMarkdown();
    tippe('X');
    expect(app.applyExternal('Eins!\n\nZwei.\n', { localDirty: true, basisRev: f.rev - 1000 }).status).toBe('stale');
    expect(await md()).toBe('Eins.\n\nZweiX.\n');
  });

  it('historie: eigener Rückgängig-Schritt', async () => {
    laden('Alt.\n');
    app.applyExternal('Neu.\n', { localDirty: false, historie: true });
    expect(await md()).toBe('Neu.\n');
    expect(app.exec('undo')).toBe(true);
    expect(await md()).toBe('Alt.\n');
  });
});

describe('Behalten / Zurücknehmen', () => {
  const alt = 'Absatz eins.\n\nAbsatz zwei.\n\nAbsatz drei.\n';
  const neu = 'Absatz eins, von Claude ergänzt.\n\nAbsatz zwei.\n\nAbsatz drei.\n\nNeuer Absatz.\n';
  // Hunks wie Swift sie bildet: ganze Zeilen, Offsets im neuen Text
  const hunks = [
    { id: 'h1', from: 0, to: neu.indexOf('\n') + 1, oldRaw: 'Absatz eins.\n' },
    { id: 'h2', from: neu.indexOf('\nNeuer') , to: neu.length, oldRaw: '' },
  ];
  const tick = () => new Promise(r => setTimeout(r, 20));

  it('Markierung, Zurücknehmen per Knopf, ⌘Z holt die externe Fassung', async () => {
    laden(alt);
    cursor('drei', 2);
    app.applyExternal(neu, { localDirty: false, hunks });
    const z = reviewSchluessel.getState(v().state)!;
    expect(z.marken.length).toBe(2);
    expect(v().dom.querySelectorAll('.review-blk').length).toBe(2);
    expect(v().dom.querySelectorAll('.review-text').length).toBeGreaterThan(0);
    await tick();
    const knoepfe = document.querySelectorAll('.review-knopf');
    expect(knoepfe.length).toBe(2);
    (document.querySelector('.review-knopf[data-hunk="h1"] button[data-a="zuruecknehmen"]') as HTMLElement).click();
    expect(nachrichten).toContainEqual({ t: 'reviewAction', hunk: 'h1', action: 'zuruecknehmen' });
    expect(await md()).toBe(neu.replace('Absatz eins, von Claude ergänzt.', 'Absatz eins.'));
    expect(umCursor(2)).toBe('dr|ei');
    expect(reviewSchluessel.getState(v().state)!.marken.length).toBe(1);
    expect(app.exec('undo')).toBe(true);
    expect(await md()).toBe(neu);
    // Behalten: Markierung weg, Text bleibt
    (document.querySelector('.review-knopf[data-hunk="h2"] button[data-a="behalten"]') as HTMLElement).click();
    expect(nachrichten).toContainEqual({ t: 'reviewAction', hunk: 'h2', action: 'behalten' });
    expect(reviewSchluessel.getState(v().state)!.marken.length).toBe(0);
    expect(await md()).toBe(neu);
  });

  it('Liste: nur der geänderte Punkt wird markiert und zurückgenommen', async () => {
    const a = 'Vorher.\n\n- eins\n- zwei\n- drei\n';
    const n = 'Vorher.\n\n- eins\n- zwei, ergänzt\n- drei\n- vier\n';
    laden(a);
    const z1 = n.indexOf('- zwei'), z2 = n.indexOf('- drei'), z3 = n.indexOf('- vier');
    app.applyExternal(n, { localDirty: false, hunks: [
      { id: 'p2', from: z1, to: z2, oldRaw: '- zwei\n' }, { id: 'p4', from: z3, to: n.length, oldRaw: '' }] });
    expect(v().dom.querySelectorAll('li.review-blk').length).toBe(2);
    expect(v().dom.querySelectorAll('ul.review-blk').length).toBe(0);
    await tick();
    (document.querySelector('.review-knopf[data-hunk="p2"] button[data-a="zuruecknehmen"]') as HTMLElement).click();
    expect(await md()).toBe('Vorher.\n\n- eins\n- zwei\n- drei\n- vier\n');
    (document.querySelector('.review-knopf[data-hunk="p4"] button[data-a="zuruecknehmen"]') as HTMLElement).click();
    expect(await md()).toBe(a);
  });

  it('Zurücknehmen eines eingefügten Absatzes löscht ihn; setReview([]) räumt auf', async () => {
    laden(alt);
    app.applyExternal(neu, { localDirty: false, hunks });
    await tick();
    (document.querySelector('.review-knopf[data-hunk="h2"] button[data-a="zuruecknehmen"]') as HTMLElement).click();
    expect(await md()).toBe('Absatz eins, von Claude ergänzt.\n\nAbsatz zwei.\n\nAbsatz drei.\n');
    app.setReview([]);
    expect(reviewSchluessel.getState(v().state)!.marken.length).toBe(0);
    await tick();
    expect(document.querySelectorAll('.review-knopf').length).toBe(0);
  });
});

describe('Abschluss-Durchsicht: Attributänderung von außen trifft lokal geänderten Knoten', () => {
  const t = '# Titel\n\nErster Absatz.\n\nZweiter Absatz.\n';
  /** Ergebnis: entweder bleibt das Getippte, oder Swift muss neu mergen (stale). */
  async function pruefe(status: string) {
    expect(['applied', 'stale']).toContain(status);
    expect(await md()).toContain(' HAND');   // bei stale bleibt der Editor unverändert, also auch der eigene Stand
  }
  const ueberschriftWeg = () => { const h = v().state.doc.child(0); v().dispatch(v().state.tr.delete(0, h.nodeSize).setMeta('addToHistory', true)); };

  it('A: Überschrift gelöscht, extern # -> ##', async () => {
    laden(t);
    const f = await app.flushMarkdown();
    cursor('Zweiter Absatz', 14); tippe(' HAND');
    ueberschriftWeg();
    const r = app.applyExternal(f.md.replace('# Titel', '## Titel'), { localDirty: true, basisRev: f.rev });
    await pruefe(r.status);
  });

  it('C: Liste gelöscht, extern eng -> locker', async () => {
    laden('Vorher.\n\n- a\n- b\n\nZweiter Absatz.\n');
    const f = await app.flushMarkdown();
    cursor('Zweiter Absatz', 14); tippe(' HAND');
    const l = v().state.doc.child(1);
    const p = v().state.doc.child(0).nodeSize;
    v().dispatch(v().state.tr.delete(p, p + l.nodeSize).setMeta('addToHistory', true));
    const r = app.applyExternal(f.md.replace('- a\n- b\n', '- a\n\n- b\n'), { localDirty: true, basisRev: f.rev });
    await pruefe(r.status);
  });

  it('D: Überschrift per setBlockType zu Absatz', async () => {
    laden(t);
    const f = await app.flushMarkdown();
    cursor('Zweiter Absatz', 14); tippe(' HAND');
    v().dispatch(v().state.tr.setBlockType(1, 2, v().state.schema.nodes.paragraph).setMeta('addToHistory', true));
    const r = app.applyExternal(f.md.replace('# Titel', '## Titel'), { localDirty: true, basisRev: f.rev });
    await pruefe(r.status);
  });

  it('F: Ebene lokal auf 3, extern auf 2', async () => {
    laden(t);
    const f = await app.flushMarkdown();
    cursor('Zweiter Absatz', 14); tippe(' HAND');
    const h = v().state.doc.child(0);
    v().dispatch(v().state.tr.setNodeMarkup(0, undefined, { ...h.attrs, level: 3 }).setMeta('addToHistory', true));
    const r = app.applyExternal(f.md.replace('# Titel', '## Titel'), { localDirty: true, basisRev: f.rev });
    expect(r.status).toBe('stale');
    await pruefe(r.status);
  });

  it('E: zurückgestellt während Komposition, danach getippt und gelöscht', async () => {
    laden(t);
    const f = await app.flushMarkdown();
    Object.defineProperty(v(), 'composing', { configurable: true, get: () => true });
    expect(app.applyExternal(f.md.replace('# Titel', '## Titel'), { localDirty: true, basisRev: f.rev }).status).toBe('deferred');
    cursor('Zweiter Absatz', 14); tippe(' HAND');
    ueberschriftWeg();
    delete (v() as unknown as Record<string, unknown>).composing;
    v().dom.dispatchEvent(new Event('compositionend'));
    await new Promise(r => setTimeout(r, 5));
    const n = nachrichten.find(m => m.t === 'externNachgeholt');
    expect(n).toBeDefined();
    expect(n!.status).toBe('stale');
    expect(await md()).toContain(' HAND');
  });
});
