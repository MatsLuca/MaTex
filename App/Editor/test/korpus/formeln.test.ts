// Etappe 3A: Formeln im ganzen Korpus. Jede Blockformel (\[…\], $$…$$, \begin{…}, math-Zaun) und jede Inline-Formel wird
// so geändert, wie es das Formelfeld tut (formelWahl: tex und ggf. Begrenzer). Erwartet: Schreib-Prüfer ok, Begrenzer und Umgebung
// bleiben, die Änderung liegt nur im Rohtext des eigenen Blocks. Dazu zufälliges TeX ($, \], \end, Zeilen, Leerraum am Rand):
// speicherbar oder vom Feld gemeldet, nie stilles ok=false. Bericht außerhalb von .korpus (gemeinsamer Ordner bleibt unberührt).
import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import type { Node as PMNode } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { loadMarkdown, saveMarkdown, type Geladen } from '../../src/markdown/index';
import { formelWahl } from '../../src/nodes/math';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../../.korpus/', import.meta.url));
const BERICHTE = process.env.BERICHTE || fileURLToPath(new URL('../../../../.build-berichte/', import.meta.url));
const vorhanden = existsSync(KORPUS + '_liste.txt');

/** Neues TeX wie aus dem Formelfeld: am Ende „ + 1“ (bei Umgebungen vor \end{…}). */
function neuesTex(n: PMNode): string {
  const t = String(n.attrs.tex);
  if (n.attrs.delim === 'env') { const i = t.lastIndexOf('\\end{'); return t.slice(0, i).replace(/\s*$/, '') + ' + 1\n' + t.slice(i); }
  return t + ' + 1';
}

/** Dauer je Begrenzer-Wahl (ms): läuft im Feld bei jedem Anschlag. */
const dauer: number[] = [];

/** Feld-Änderung anwenden (wie Feld.eingabe) und schreiben. */
function aendern(L: Geladen, pos: number, text: string) {
  const n = L.doc.nodeAt(pos)!;
  const t0 = performance.now();
  const w = formelWahl(L.doc, pos, n, text, String(n.attrs.delim));
  dauer.push(performance.now() - t0);
  const tr = EditorState.create({ doc: L.doc }).tr;
  for (const [k, x] of Object.entries(w.attrs)) if (n.attrs[k] !== x) tr.setNodeAttribute(pos, k, x);
  return { w, r: saveMarkdown(tr.doc, L.baseline) };
}

/** Lage des Top-Level-Blocks um pos in der Datei: [von, bis). */
function blockSpanne(s: string, L: Geladen, pos: number): [number, number] | null {
  const top = L.doc.child(L.doc.resolve(pos).index(0));
  const e = L.baseline.map.get(top);
  if (!e) return null;
  const von = s.startsWith(e.raw, e.from) ? e.from : s.indexOf(e.raw);
  return von < 0 ? null : [von, von + e.raw.length];
}

/** Unterschied alt → neu: [Anfang, Ende im alten Text, Ende im neuen Text]. */
function unterschied(s: string, t: string): [number, number, number] {
  let a = 0; while (a < s.length && s[a] === t[a]) a++;
  let e = 0; while (e < s.length - a && e < t.length - a && s[s.length - 1 - e] === t[t.length - 1 - e]) e++;
  return [a, s.length - e, t.length - e];
}

/** Zufälliges TeX aus Stücken, die Begrenzer und Markdown stören können. */
const stuecke = ['a', 'x^2', ' ', '\n', '$', '$$', '\\', '\\)', '\\(', '\\]', '\\[', '\\end{align}', '\\begin{align}', '{', '}', '&', '|',
  '\x60', '#', '-', '*', '_', '>', '1', '\t', '%', '<b>'];
const zufallsTex = fc.array(fc.constantFrom(...stuecke), { minLength: 1, maxLength: 10 }).map(a => a.join(''));

describe.skipIf(!vorhanden)('Korpus: Formeln bearbeiten (Etappe 3A)', () => {
  ladeKern();
  const liste = vorhanden ? readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean) : [];
  const bericht: Record<string, unknown> = {};
  const mitFormeln = liste.filter(rel => /\$|\\\[|\\\(|\\begin\{/.test(readFileSync(KORPUS + rel, 'utf8')));

  it('jede Blockformel einzeln geändert: nur ihr TeX im eigenen Block ändert sich, Begrenzer bleiben', () => {
    let bloecke = 0, dateien = 0;
    const fehler: string[] = [];
    const nachArt: Record<string, number> = {};
    for (const rel of mitFormeln) {
      const s = readFileSync(KORPUS + rel, 'utf8');
      const L = loadMarkdown(s);
      const ziele: number[] = [];
      L.doc.descendants((n, pos) => { if (n.type.name === 'math_block') ziele.push(pos); return n.type.name !== 'table'; });
      if (!ziele.length) continue;
      dateien++;
      // höchstens 40 je Datei (gleichmäßig verteilt), damit der Lauf kurz bleibt
      const auswahl = ziele.length > 40 ? ziele.filter((_, i) => i % Math.ceil(ziele.length / 40) === 0) : ziele;
      for (const pos of auswahl) {
        const n = L.doc.nodeAt(pos)!;
        const neu = neuesTex(n);
        const { w, r } = aendern(L, pos, neu);
        bloecke++;
        nachArt[String(n.attrs.delim)] = (nachArt[String(n.attrs.delim)] || 0) + 1;
        let ok = r.ok && !w.fehler && w.attrs.delim === n.attrs.delim;
        if (ok) {
          const sp = blockSpanne(s, L, pos);
          const [a, eAlt, eNeu] = unterschied(s, r.text);
          const altStueck = s.slice(a, eAlt), neuStueck = r.text.slice(a, eNeu);
          // Änderung im Rohtext des eigenen Blocks, ohne Begrenzer, und sie enthält das Neue
          ok = !!sp && a >= sp[0] && eAlt <= sp[1] && !/\\\]|\$\$|\\begin|\\end|\x60\x60\x60/.test(altStueck + neuStueck) && neuStueck.includes('+ 1');
        }
        if (!ok && fehler.length < 30) fehler.push(rel + ' @' + pos + ' ' + n.attrs.delim + (r.ok ? '' : ' Prüfer: ' + JSON.stringify(r.problems?.find((p: { ok: boolean }) => !p.ok)).slice(0, 160)));
      }
    }
    bericht.block = { bloecke, dateien, nachArt, fehler: fehler.length };
    expect(bloecke).toBeGreaterThan(500);
    expect(fehler).toEqual([]);
  });

  it('jede Inline-Formel (Stichprobe) geändert: Prüfer ok, Begrenzer bleiben, Änderung im eigenen Block', () => {
    let formeln = 0;
    const fehler: string[] = [];
    for (const rel of mitFormeln) {
      const s = readFileSync(KORPUS + rel, 'utf8');
      const L = loadMarkdown(s);
      const ziele: number[] = [];
      L.doc.descendants((n, pos) => { if (n.type.name === 'math_inline') ziele.push(pos); return true; });
      const auswahl = ziele.filter((_, i) => i % Math.max(1, Math.ceil(ziele.length / 10)) === 0);
      for (const pos of auswahl) {
        const n = L.doc.nodeAt(pos)!;
        const { w, r } = aendern(L, pos, String(n.attrs.tex).trim() + '+1');
        formeln++;
        const d = String(n.attrs.delim);
        let ok = r.ok && !w.fehler && w.attrs.delim === d;
        if (ok) {
          const sp = blockSpanne(s, L, pos);
          const [a, eAlt, eNeu] = unterschied(s, r.text);
          const neuStueck = r.text.slice(Math.max(0, a - 2), eNeu + 3);
          ok = !!sp && a >= sp[0] && eAlt <= sp[1] && neuStueck.includes(d === '$' ? '+1$' : d === '$$' ? '+1$$' : '+1\\)');
        }
        if (!ok && fehler.length < 30) fehler.push(rel + ' @' + pos + ' ' + d + ' ' + String(n.attrs.tex).slice(0, 40) + (r.ok ? '' : ' Prüfer: ' + JSON.stringify(r.problems?.find((p: { ok: boolean }) => !p.ok)).slice(0, 200)));
      }
    }
    bericht.inline = { formeln, fehler: fehler.length };
    expect(formeln).toBeGreaterThan(1000);
    expect(fehler).toEqual([]);
  });

  it('zufälliges TeX in echten Formeln: speicherbar oder vom Feld gemeldet, nie stilles ok=false', () => {
    let proben = 0, gemeldet = 0, gewechselt = 0, unnoetig = 0;
    const fehler: string[] = [];
    mitFormeln.forEach((rel, fi) => {
      const s = readFileSync(KORPUS + rel, 'utf8');
      const L = loadMarkdown(s);
      const ziele: number[] = [];
      L.doc.descendants((n, pos) => { if (n.type.name === 'math_inline' || n.type.name === 'math_block') ziele.push(pos); return true; });
      // je Datei bis zu 4 Formeln, je 3 zufällige Texte (fester Startwert: wiederholbar)
      const auswahl = ziele.filter((_, i) => i % Math.max(1, Math.ceil(ziele.length / 4)) === 0);
      const texte = fc.sample(zufallsTex, { numRuns: auswahl.length * 3, seed: fi + 1 });
      auswahl.forEach((pos, k) => {
        for (const t of texte.slice(k * 3, k * 3 + 3)) {
          const n = L.doc.nodeAt(pos)!;
          const { w, r } = aendern(L, pos, t);
          proben++;
          if (w.fehler) gemeldet++;
          if (w.fehler && r.ok) unnoetig++;   // gemeldet, obwohl das Sichern ginge (Prüfung im kleinen Umfeld)
          if (w.attrs.delim !== n.attrs.delim) gewechselt++;
          const leer = !String(w.attrs.tex).trim();   // leere Formel entfällt beim Verlassen des Feldes
          if (!r.ok && !w.fehler && !leer && fehler.length < 30) fehler.push(rel + ' @' + pos + ' ' + n.attrs.delim + ' ' + JSON.stringify(t) + ' Prüfer: ' + JSON.stringify(r.problems?.find((p: { ok: boolean }) => !p.ok)).slice(0, 160));
        }
      });
    });
    bericht.zufall = { proben, gemeldet, unnoetig, gewechselt, still: fehler.length };
    const d = [...dauer].sort((a, b) => a - b), q = (p: number) => Math.round(d[Math.min(d.length - 1, Math.floor(d.length * p))] * 100) / 100;
    bericht.wahlMs = { n: d.length, median: q(0.5), p99: q(0.99), max: q(1) };
    mkdirSync(BERICHTE, { recursive: true });
    writeFileSync(BERICHTE + '_bericht_3a.json', JSON.stringify(bericht, null, 1));
    expect(proben).toBeGreaterThan(1000);
    expect(fehler).toEqual([]);
  });
});
