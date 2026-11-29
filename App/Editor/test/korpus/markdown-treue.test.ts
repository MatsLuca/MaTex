// Etappe 1A, harte Schranke: Korpus-Suite über alle Dateien in .korpus/ (Kopien; Originale werden nie geöffnet).
// Misst: Laden+Speichern byte-gleich · frische Serialisierung besteht den Schreib-Prüfer · automatisierte Edits
// ändern kein Byte außerhalb des bearbeiteten Blocks/Listenpunkts · Idempotenz · Undo-Identität.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import type { Node as PMNode } from 'prosemirror-model';
import { loadMarkdown, saveMarkdown, serializeFresh, isClean, pruefeGanz, canonicalEqual } from '../../src/markdown/index';
import { ARTEN, baueFolge, bereichsBefund, nurInGebieten, allesRueckgaengig, zufall, zustand, type EditArt } from '../markdown/edits';
import { STUFEN, ENTITY_STUFE } from '../../src/markdown/serialize';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../../.korpus/', import.meta.url));
const vorhanden = existsSync(KORPUS + '_liste.txt');

describe.skipIf(!vorhanden)('Korpus: Markdown-Treue (Etappe 1A)', () => {
  ladeKern();
  const liste = vorhanden ? readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean) : [];
  const lesen = (rel: string) => readFileSync(KORPUS + rel, 'utf8');
  const bericht: Record<string, unknown> = { dateien: liste.length };

  it('laden + speichern = byte-gleich (alle Dateien)', () => {
    const fehler: string[] = [];
    let fallbacks = 0, mitFallback = 0;
    const t = performance.now();
    for (const rel of liste) {
      const s = lesen(rel);
      const L = loadMarkdown(s);
      if (L.fallbacks) { fallbacks += L.fallbacks; mitFallback++; }
      const out = saveMarkdown(L.doc, L.baseline);
      if (out.text !== s || !out.ok || out.fresh !== 0 || !isClean(L.doc, L.baseline)) fehler.push(rel);
    }
    bericht.nullDiff = { gleich: liste.length - fehler.length, von: liste.length, ms: Math.round(performance.now() - t), fallbackBloecke: fallbacks, dateienMitFallback: mitFallback };
    expect(liste.length).toBeGreaterThan(3000);
    expect(fehler).toEqual([]);
  });

  it('frisch serialisiert (ohne Baseline) besteht den Schreib-Prüfer und ist idempotent (alle Dateien)', () => {
    const fehler: string[] = [], nichtIdem: string[] = [];
    const stufen = STUFEN.map(() => 0);
    for (const rel of liste) {
      const L = loadMarkdown(lesen(rel));
      const f1 = serializeFresh(L.doc, { verify: 'full' });
      if (!f1.ok) { fehler.push(rel); continue; }
      for (const l of f1.levels) stufen[l]++;
      const f2 = serializeFresh(loadMarkdown(f1.md).doc);
      if (f2.md !== f1.md) nichtIdem.push(rel);
    }
    bericht.frisch = { ok: liste.length - fehler.length, von: liste.length, idempotent: liste.length - fehler.length - nichtIdem.length, stufen, fehler: fehler.slice(0, 20), nichtIdem: nichtIdem.slice(0, 20) };
    expect(fehler).toEqual([]);
    expect(nichtIdem).toEqual([]);
  });

  it('automatisierte Edits: Prüfer ok, 0 Byte außerhalb, Idempotenz, Undo-Identität', () => {
    // ausserhalb = 0 Byte außerhalb des innersten Eintrags (Listenpunkt, Absatz im Zitat …; beim Löschen/Verschieben samt
    // Trennzeichen); nachbarWechsel = nur Löschen/Verschieben: zusätzlich wechselt der folgende Block nur den Listen-Marker
    // oder wird eingezäunt (sonst verschmölzen die Nachbarn; unvermeidlich, siehe VERTRAEGE.md); defAufgeloest = gelöschte
    // Referenz-Definition, die Nutzer schreiben ihren Link aus; ohneBereich = Ort lässt sich nicht ins Original
    // zurückrechnen (zählt als Fehler). Folgen: jeder Schritt einzeln auf dem gespeicherten Stand davor geprüft
    // (schritte, Zähler oben je Schritt); einmalGleich = Speichern der ganzen Folge auf einmal ergibt dieselben Bytes wie
    // Speichern nach jedem Schritt; einmalImGebiet = sonst weicht es nur in den Gebieten der Schritte ab (ins Original
    // zurückgerechnete Bereiche), also kein Byte außerhalb dessen, was die Schritte anfassen durften.
    // idem = gespeicherter Text neu geladen und unverändert gespeichert ist byte-gleich; frischFix = derselbe Baum frisch
    // (ohne Baseline) serialisiert, neu geladen, wieder frisch serialisiert: gleiche Bytes und kanonisch gleicher Baum
    type Zahl = { versucht: number; pruefer: number; abgelehnt: number; ausserhalb: number; nachbarWechsel: number; defAufgeloest: number; ohneBereich: number; schritte: number; einmalGleich: number; einmalImGebiet: number; idem: number; frischFix: number; undo: number; stufen: number[] };
    const z = Object.fromEntries(ARTEN.map(a => [a, { versucht: 0, pruefer: 0, abgelehnt: 0, ausserhalb: 0, nachbarWechsel: 0, defAufgeloest: 0, ohneBereich: 0, schritte: 0, einmalGleich: 0, einmalImGebiet: 0, idem: 0, frischFix: 0, undo: 0, stufen: STUFEN.map(() => 0) }])) as Record<EditArt, Zahl>;
    const kinder = (d: PMNode) => { const c: PMNode[] = []; d.forEach(x => c.push(x)); return c; };
    const fehler: { rel: string; art: EditArt; was: string; info?: string }[] = [];
    // Entity-Stufe bei reinem Buchstaben-Tippen wäre unnötig hässlich: gezählt und verboten
    const entityBeiBuchstaben: string[] = [];
    const dateienMitEdit = new Set<string>();
    liste.forEach((rel, fi) => {
      const s = lesen(rel);
      const L = loadMarkdown(s);
      const st0 = zustand(L.doc);
      ARTEN.forEach((art, ai) => {
        const r = zufall((fi + 1) * 31 + ai);
        const f = baueFolge(st0, L.baseline, art, r);
        if (!f) return;
        const st1 = f.st1;
        if (st1.doc.eq(st0.doc)) return;
        const zz = z[art];
        zz.versucht++;
        dateienMitEdit.add(rel);
        const out = saveMarkdown(st1.doc, L.baseline);
        for (const l of out.levels) if (l >= 0) zz.stufen[l]++;
        if (art === 'folge_tippen' && out.levels.some(l => l >= ENTITY_STUFE)) entityBeiBuchstaben.push(rel);
        const ganz = pruefeGanz(st1.doc, out.md);
        if (out.ok && ganz.ok) zz.pruefer++;
        else { zz.abgelehnt++; fehler.push({ rel, art, was: out.ok ? 'pruefeGanz' : 'abgelehnt', info: JSON.stringify(out.ok ? ganz : out.problems[0]).slice(0, 900) }); return; }
        // Bereich: Einzel-Edit gegen das Original, Folge je Schritt gegen den gespeicherten Stand davor
        const befunde = f.pruefung ?? [{ art, ok: true, bereich: bereichsBefund(L.baseline.src, out.md, f), info: JSON.stringify({ bereich: f.bereich }) }];
        for (const b of befunde) {
          if (f.pruefung) zz.schritte++;
          if (!b.ok) { fehler.push({ rel, art, was: 'schritt abgelehnt', info: b.art + ' ' + (b.info ?? '') }); continue; }
          if (b.bereich === 'verletzt') { fehler.push({ rel, art, was: 'ausserhalb', info: b.art + ' ' + (b.info ?? '') }); continue; }
          // defAufgeloest: gelöschte Referenz-Definition, Blöcke, die sie nutzten, schreiben den Link aus (Prüfer bestätigt es)
          zz[b.bereich]++;
          if (b.bereich === 'ohneBereich') fehler.push({ rel, art, was: 'ohneBereich', info: b.art + ' ' + (b.info ?? '') });
        }
        // ganze Folge auf einmal gespeichert: gleiche Bytes wie Schritt für Schritt, sonst nur in den Gebieten der Schritte anders
        if (f.kette !== undefined) {
          if (f.kette === out.md) zz.einmalGleich++;
          else if (nurInGebieten(L.baseline.src, out.md, f.gebiete!)) zz.einmalImGebiet++;
          else fehler.push({ rel, art, was: 'einmal außerhalb', info: JSON.stringify({ schritte: f.schritte, gebiete: f.gebiete }) });
        }
        // Idempotenz: gespeicherten Text neu laden → unverändert speichern = byte-gleich
        const L2 = loadMarkdown(out.text);
        const s2 = saveMarkdown(L2.doc, L2.baseline);
        if (s2.text === out.text) zz.idem++;
        else fehler.push({ rel, art, was: 'idem' });
        // frischer Fixpunkt: ohne Baseline schreibbar, neu geladen derselbe Baum, zweite Runde byte-gleich
        const f1 = serializeFresh(L2.doc);
        const L3 = f1.ok ? loadMarkdown(f1.md) : null;
        const f2 = L3 ? serializeFresh(L3.doc) : null;
        if (L3 && f2 && f2.md === f1.md && canonicalEqual(kinder(L2.doc), kinder(L3.doc))) zz.frischFix++;
        else fehler.push({ rel, art, was: 'frischFix', info: f1.ok ? (f2?.md ?? '').slice(0, 200) : JSON.stringify(f1.problems[0]).slice(0, 600) });
        // Undo (alle Schritte): zurück zu den Original-Bytes, dirty = false
        const st2 = allesRueckgaengig(st1);
        const u = saveMarkdown(st2.doc, L.baseline);
        if (u.text === s && isClean(st2.doc, L.baseline) && u.fresh === 0) zz.undo++;
        else fehler.push({ rel, art, was: 'undo' });
      });
    });
    const summe = Object.values(z).reduce((a, x) => a + x.versucht, 0);
    const quoten = Object.fromEntries(ARTEN.map(a => [a, z[a].versucht ? +(100 * z[a].abgelehnt / z[a].versucht).toFixed(2) : 0]));
    bericht.edits = { dateienMitEdit: dateienMitEdit.size, edits: summe, abgelehntProzent: quoten, entityBeiBuchstaben: entityBeiBuchstaben.length, jeArt: z, fehler: fehler.slice(0, 300), fehlerZahl: fehler.length };
    writeFileSync(KORPUS + '_bericht_1a.json', JSON.stringify(bericht, null, 1));
    console.log('Etappe 1A Korpus:', JSON.stringify({ ...bericht, edits: { ...(bericht.edits as object), fehler: undefined } }));
    console.log('Fehler (Auszug):', JSON.stringify(fehler.slice(0, 15)));
    expect(dateienMitEdit.size).toBeGreaterThanOrEqual(300);
    // Schranke: keine Art lehnt ab (0 % ok=false), nichts außerhalb, Idempotenz und Undo vollständig
    for (const a of ARTEN) expect(z[a].abgelehnt, a).toBe(0);
    expect(entityBeiBuchstaben).toEqual([]);
    expect(fehler).toEqual([]);
    // 19 Arten, Folgen Schritt für Schritt mit rebaseline, frischer Fixpunkt je Edit: rund 30 min über den ganzen Korpus
  }, 7_200_000);
});
