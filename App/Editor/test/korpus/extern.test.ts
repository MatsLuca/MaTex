// Etappe 4: externe Änderungen über den Korpus (.korpus/, Kopien). Je Datei 1–3 Agenten-Edits auf Zeilenebene
// (Wort ändern, Satz anhängen, Absatz einfügen, Absatz löschen), angewandt wie applyExternal (Diff + Umhängen der Baseline).
// Misst: Baum = neu geladener Baum · sauber · Speichern byte-genau = externer Text · Ersetzungen klein (kein Ganz-Ersetzen) ·
// danach bleibt eine eigene Bearbeitung speicherbar · mit Getipptem seit dem Abholen (Abbildung) bleibt das eigene Zeichen.
// Stichprobe: EXTERN_DATEIEN (Standard 400, 0 = alle).
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EditorState } from 'prosemirror-state';
import { history } from 'prosemirror-history';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { loadMarkdown, saveMarkdown, isClean } from '../../src/markdown/index';
import { ersetzungen, anwenden, haengeUm, ueberlappt } from '../../src/editor/extern';
import { zufall } from '../markdown/edits';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../../.korpus/', import.meta.url));
const vorhanden = existsSync(KORPUS + '_liste.txt');
const GRENZE = process.env.EXTERN_DATEIEN === undefined ? 400 : Number(process.env.EXTERN_DATEIEN);

/** Agenten-Edit auf Zeilen (LF-Text). null, wenn die Datei dafür nichts hergibt. */
function agentenEdit(t: string, r: (n: number) => number, art: number): string | null {
  const z = t.split('\n');
  const text = z.map((_l, i) => i).filter(i => /[A-Za-zÄÖÜäöüß]{4,}/.test(z[i]) && !/^\s*(\||```|~~~|\$\$|<)/.test(z[i]));
  if (!text.length) return null;
  const i = text[r(text.length)];
  switch (art) {
    case 0: { // Wort ersetzen
      const w = [...z[i].matchAll(/[A-Za-zÄÖÜäöüß]{4,}/g)];
      const m = w[r(w.length)];
      z[i] = z[i].slice(0, m.index!) + 'Claude' + z[i].slice(m.index! + m[0].length);
      break;
    }
    case 1: z[i] = z[i] + ' (ergänzt)'; break;
    case 2: { // neuer Absatz hinter einer Leerzeile
      const leer = z.map((_l, k) => k).filter(k => z[k] === '' && k > 0);
      if (!leer.length) return null;
      z.splice(leer[r(leer.length)] + 1, 0, 'Neuer Absatz von Claude.', '');
      break;
    }
    case 3: if (z[i - 1] !== '' || z[i + 1] !== '') return null; z.splice(i, 1); break; // einzeiligen Absatz löschen
    default: return null;
  }
  return z.join('\n');
}

describe.skipIf(!vorhanden)('Korpus: externe Änderungen (Etappe 4)', () => {
  ladeKern();
  let liste = vorhanden ? readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean) : [];
  if (GRENZE > 0 && liste.length > GRENZE) { const r = zufall(4); const s = new Set<number>(); while (s.size < GRENZE) s.add(r(liste.length)); liste = [...s].sort((a, b) => a - b).map(i => liste[i]); }

  it('applyExternal-Kern: byte-genau, sauber, klein, danach speicherbar', () => {
    const f: Record<string, string[]> = { baum: [], sauber: [], bytes: [], gross: [], danach: [], getippt: [] };
    let edits = 0, ersetzt = 0, gesamt = 0, getippt = 0, stale = 0;
    const t0 = performance.now();
    for (const [di, rel] of liste.entries()) {
      const roh = readFileSync(KORPUS + rel, 'utf8');
      if (roh.length > 400_000) continue;
      const crlf = roh.includes('\r\n');
      const L0 = loadMarkdown(roh);
      if (L0.fallbacks && L0.doc.childCount === 1) continue;
      const r = zufall(di + 11);
      const norm = roh.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      let ext: string = norm;
      const n = 1 + r(3);
      for (let k = 0; k < n; k++) ext = agentenEdit(ext, r, r(4)) ?? ext;
      if (ext === norm) continue;
      const extern = crlf ? ext.replace(/\n/g, '\r\n') : ext;
      let L1;
      try { L1 = loadMarkdown(extern); } catch { continue; }
      edits++;
      const st = EditorState.create({ doc: L0.doc, plugins: [history()] });
      const liste1 = ersetzungen(st.doc, L1.doc);
      const tr = st.tr;
      if (!anwenden(tr, liste1)) { f.baum.push(rel); continue; }
      const st2 = st.apply(tr.setMeta('addToHistory', false));
      if (!st2.doc.eq(L1.doc)) { f.baum.push(rel); continue; }
      haengeUm(L1.baseline, L1.doc, st2.doc);
      if (!isClean(st2.doc, L1.baseline)) f.sauber.push(rel);
      if (saveMarkdown(st2.doc, L1.baseline).text !== extern) f.bytes.push(rel);
      const groesse = tr.steps.reduce((a, s) => a + (((s as unknown as { to?: number; from?: number }).to ?? 0) - ((s as unknown as { from?: number }).from ?? 0)), 0);
      ersetzt += groesse; gesamt += st.doc.content.size;
      if (st.doc.content.size > 2000 && groesse > st.doc.content.size / 2) f.gross.push(rel);
      // Danach wird ein Zeichen getippt in den ersten Absatz: gleiche Bytes wie im frisch geladenen externen Stand
      let p = -1;
      st2.doc.descendants((nd, at) => { if (p < 0 && nd.type.name === 'paragraph' && nd.content.size > 3) p = at + 1; return p < 0; });
      if (p > 0) {
        const s3 = saveMarkdown(st2.apply(st2.tr.insertText('Q', p)).doc, L1.baseline);
        const L2 = loadMarkdown(extern);
        const st5 = EditorState.create({ doc: L2.doc });
        const s5 = saveMarkdown(st5.apply(st5.tr.insertText('Q', p)).doc, L2.baseline);
        if (s3.ok !== s5.ok || s3.text !== s5.text) f.danach.push(rel);
      }
      // Getipptes seit dem Abholen: Q im alten Stand, externer Diff gegen den abgeholten Stand über die Abbildung
      let q = -1;
      st.doc.descendants((nd, at) => { if (q < 0 && nd.type.name === 'paragraph' && nd.content.size > 3) q = at + 1; return q < 0; });
      if (q > 0) {
        getippt++;
        const trL = st.tr.insertText('Q', q);
        const tr4 = st.apply(trL).tr;
        const e4 = ersetzungen(st.doc, L1.doc);
        if (ueberlappt(st.doc, tr4.doc, e4, trL.mapping)) stale++;   // Swift mergt neu, nichts geht verloren
        else {
          const ok = anwenden(tr4, e4, trL.mapping);
          if (!ok || tr4.doc.textContent.length !== L1.doc.textContent.length + 1) f.getippt.push(rel);
        }
      }
    }
    const bericht = { dateien: liste.length, edits, getippt, stale, ms: Math.round(performance.now() - t0), anteilErsetzt: gesamt ? ersetzt / gesamt : 0,
      fehler: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.length])), beispiele: Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.slice(0, 5)])) };
    writeFileSync(KORPUS + '_bericht_4.json', JSON.stringify(bericht, null, 1));
    console.log(JSON.stringify(bericht));
    expect(edits).toBeGreaterThan(Math.min(100, liste.length / 3));
    // gross: nur, wo sich die Verschachtelung ab der Stelle wirklich ändert (Absatz teilt eine verschachtelte Liste); höchstens 1 %
    expect(f.gross.length).toBeLessThanOrEqual(Math.ceil(edits / 100));
    for (const k of Object.keys(f)) if (k !== 'gross') expect(f[k], k).toEqual([]);
  });
});
