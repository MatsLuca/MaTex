// Etappe 3B, Abnahme: Fuzz über alle Tabellen im Korpus (.korpus/, Kopien). Je Tabelle jede Bearbeitungsart mit eigenem
// Zufall – echte Transaktionen mit den Tabellen-Plugins (GFM-Schutz, zellTex), wie im Editor.
// Misst: Prüfer ok · ganzes Dokument bestätigt · 0 Byte außerhalb der Tabelle · Idempotenz · Undo bis zum Original.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import { history, undo, undoDepth } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { loadMarkdown, saveMarkdown, pruefeGanz, isClean, type Baseline } from '../../src/markdown/index';
import { schema } from '../../src/schema';
import { tabellenPluginsOhneDOM, naechsteZelle, zellUmbruch, ausrichten, TABELLEN_BEFEHLE, auswahlAusZelle } from '../../src/nodes/table';
import { zufall, nurImBereich } from '../markdown/edits';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../../.korpus/', import.meta.url));
const vorhanden = existsSync(KORPUS + '_liste.txt');
const N = schema.nodes;
const GRENZE = Number(process.env.TABELLEN_DATEIEN || 0);

export const TAB_ARTEN = ['tippen', 'pipe', 'formel_betrag', 'formel_norm', 'formel_tex', 'umbruch', 'leeren', 'tab_neue_zeile',
  'zeile_dazu', 'zeile_weg', 'kopf_weg', 'spalte_dazu', 'spalte_weg', 'ausrichten', 'rand_rein', 'rand_raus', 'zellen_quer', 'zwei_tabellen', 'folge'] as const;
type Art = typeof TAB_ARTEN[number];
const EINZEL: Art[] = TAB_ARTEN.filter(a => a !== 'folge');
const TIPPEN = ['X', ' Wort', '*', '_', '`', '$', '$5', '\\', '[x]', '<b>', '&', '~', '#', '!', '**', 'a\\b', ' - ', ':', '\\$', 'https://b.de'];
const PIPE = ['|', ' | ', '\\|', 'a|b', '||', '\\\\|'];

function zustand(doc: PMNode) { return EditorState.create({ doc, plugins: [history(), ...tabellenPluginsOhneDOM()] }); }
function alleZurueck(st: EditorState) {
  let s = st;
  for (let n = 0; n < 200 && undoDepth(s) > 0; n++) undo(s, tr => { s = s.apply(tr); });
  return s;
}

/** Absatz-Positionen der Zellen (Zeile für Zeile) der Tabelle an pos. */
function zellen(doc: PMNode, pos: number): { p: number; r: number; c: number }[] {
  const t = doc.nodeAt(pos)!;
  const out: { p: number; r: number; c: number }[] = [];
  let rp = pos + 1;
  t.forEach((row, _o, r) => { let cp = rp + 1; row.forEach((cell, _o2, c) => { out.push({ p: cp + 1, r, c }); cp += cell.nodeSize; }); rp += row.nodeSize; });
  return out;
}

function mitCursor(st: EditorState, pos: number) { return st.apply(st.tr.setSelection(TextSelection.create(st.doc, pos))); }
function befehl(st: EditorState, c: Command): EditorState { let out = st; c(st, tr => { out = st.apply(tr); }); return out; }

/** Hat ein Schritt (auch in einer Folge) gewollt den Textblock neben der Tabelle geändert? */
let amRandBenutzt = false;

/** Ein Schritt der Art an der Tabelle tabPos; null, wenn die Tabelle ihn nicht hergibt. */
function schritt(st: EditorState, tabPos: number, art: Art, r: (n: number) => number): EditorState | null {
  const zs = zellen(st.doc, tabPos);
  const z = zs[r(zs.length)];
  const par = st.doc.nodeAt(z.p)!;
  const innen = z.p + 1, ende = z.p + 1 + par.content.size;
  const irgendwo = () => innen + r(par.content.size + 1);
  const t = st.doc.nodeAt(tabPos)!;
  const zeilen = t.childCount, spalten = t.firstChild!.childCount;
  switch (art) {
    case 'tippen': return st.apply(st.tr.insertText(TIPPEN[r(TIPPEN.length)], irgendwo()));
    case 'pipe': return st.apply(st.tr.insertText(PIPE[r(PIPE.length)], irgendwo()));
    case 'formel_betrag': return st.apply(st.tr.insert(ende, [schema.text(' '), N.math_inline.create({ tex: '|x|', delim: '$' })]));
    case 'formel_norm': return st.apply(st.tr.insert(ende, [schema.text(' '), N.math_inline.create({ tex: '\\|x\\|_2 + \\left| y \\right|', delim: r(2) ? '$' : '\\(' })]));
    case 'formel_tex': {
      const f: number[] = [];
      st.doc.nodeAt(tabPos)!.descendants((n, p) => { if (n.type === N.math_inline) f.push(tabPos + 1 + p); return true; });
      if (!f.length) return null;
      const p = f[r(f.length)], n = st.doc.nodeAt(p)!;
      return st.apply(st.tr.setNodeMarkup(p, undefined, { ...n.attrs, tex: String(n.attrs.tex) + (r(2) ? ' + |a|' : ' + \\|a\\|') }));
    }
    case 'umbruch': return befehl(mitCursor(st, irgendwo()), zellUmbruch);
    case 'leeren': return par.content.size ? st.apply(st.tr.delete(innen, ende)) : null;
    case 'tab_neue_zeile': {
      const letzte = zs[zs.length - 1];
      const s1 = befehl(mitCursor(st, st.doc.resolve(letzte.p + 1).end()), naechsteZelle);
      return s1.apply(s1.tr.insertText('neu'));
    }
    case 'zeile_dazu': return befehl(mitCursor(st, innen), r(2) ? TABELLEN_BEFEHLE.zeileDarunter : TABELLEN_BEFEHLE.zeileDarueber);
    case 'zeile_weg': {
      if (zeilen < 2) return null;
      const k = zs.filter(x => x.r > 0);
      return befehl(mitCursor(st, k[r(k.length)].p + 1), TABELLEN_BEFEHLE.zeileLoeschen);
    }
    case 'kopf_weg': return zeilen < 2 ? null : befehl(mitCursor(st, zs[0].p + 1), TABELLEN_BEFEHLE.zeileLoeschen);
    case 'spalte_dazu': return befehl(mitCursor(st, innen), r(2) ? TABELLEN_BEFEHLE.spalteRechts : TABELLEN_BEFEHLE.spalteLinks);
    case 'spalte_weg': return spalten < 2 ? null : befehl(mitCursor(st, innen), TABELLEN_BEFEHLE.spalteLoeschen);
    case 'ausrichten': return befehl(mitCursor(st, innen), ausrichten((['left', 'center', 'right'] as const)[r(3)]));
    case 'rand_rein': case 'rand_raus': {
      // Auswahl über den Tabellenrand (Ziehen, ⇧-Klick): aus dem Textblock davor in die Zelle bzw. aus der Zelle dahinter; löschen oder tippen
      const raus = art === 'rand_raus', tabEnde = tabPos + t.nodeSize;
      let tb: PMNode | null = null, tq = -1;
      st.doc.descendants((n, q) => {
        // davor: nur ein Textblock ohne andere Tabelle dazwischen (sonst verschöbe sich die Nummer der Tabelle in der Folge)
        if (n.type === N.table) { if (!raus && q < tabPos) { tb = null; tq = -1; } return false; }
        if (n.isTextblock && (raus ? q >= tabEnde && tq < 0 : q + n.nodeSize <= tabPos)) { tb = n; tq = q; }
        return !n.isTextblock;
      });
      if (!tb) return null;
      const aussen = tq + 1 + r((tb as PMNode).content.size + 1);
      const s = st.apply(st.tr.setSelection(TextSelection.create(st.doc, raus ? irgendwo() : aussen, raus ? aussen : irgendwo())));
      const tr = auswahlAusZelle(s);
      if (!tr) return null;
      amRandBenutzt = true;
      return s.apply(r(2) ? tr.insertText('x') : tr);
    }
    case 'zellen_quer': case 'zwei_tabellen': {
      // Textauswahl über mehrere Zellen derselben Tabelle bzw. bis in eine Zelle der nächsten Tabelle (Durchsicht Runde 2)
      let von: number, bis: number;
      if (art === 'zellen_quer') {
        if (zs.length < 2) return null;
        const i = r(zs.length - 1), j = i + 1 + r(zs.length - 1 - i);
        const zp = (k: number) => { const q = zs[k].p, n = st.doc.nodeAt(q)!; return q + 1 + r(n.content.size + 1); };
        von = zp(i); bis = zp(j);
      } else {
        let t2 = -1;
        st.doc.descendants((n, q) => { if (n.type === N.table) { if (q > tabPos && t2 < 0) t2 = q; return false; } return !n.isTextblock; });
        if (t2 < 0) return null;
        const zs2 = zellen(st.doc, t2), z2 = zs2[r(zs2.length)], n2 = st.doc.nodeAt(z2.p)!;
        von = irgendwo(); bis = z2.p + 1 + r(n2.content.size + 1);
      }
      const s = st.apply(st.tr.setSelection(TextSelection.create(st.doc, von, bis)));
      const tr = auswahlAusZelle(s);
      if (!tr || !tr.docChanged) return null;
      if (art === 'zwei_tabellen') amRandBenutzt = true;
      return s.apply(r(2) ? tr.insertText('x') : tr);
    }
    case 'folge': {
      let s = st, n = 0, tp = tabPos;
      const k = 3 + r(3);
      // Nummer der Tabelle im Dokument (rand_rein verschiebt ihre Position)
      const tabellen = (d: PMNode) => { const o: number[] = []; d.descendants((x, q) => { if (x.type === N.table) { o.push(q); return false; } return !x.isTextblock; }); return o; };
      const nr = tabellen(st.doc).indexOf(tabPos);
      for (let i = 0; i < k; i++) {
        const s2 = schritt(s, tp, EINZEL[r(EINZEL.length)], r);
        if (!s2) continue;
        tp = tabellen(s2.doc)[nr];
        s = s2.apply(s2.tr.setTime(s2.tr.time + (i + 1) * 10000));
        n++;
      }
      return n ? s : null;
    }
  }
}

/** Lage des raw (Zeilen-Enden aufeinanderfolgender Zeilen in [from, to)) – wie edits.ts für verschachtelte Einträge. */
function verfeinere(src: string, [from, to]: [number, number], raw: string): [number, number] | null {
  const R = raw.split('\n');
  const zeilen: { s: number; t: string }[] = [];
  let p = from;
  for (const t of src.slice(from, to).split('\n')) { zeilen.push({ s: p, t }); p += t.length + 1; }
  let treffer: [number, number] | null = null, n = 0;
  for (let s = 0; s + R.length <= zeilen.length; s++) {
    let ok = true;
    for (let k = 0; k < R.length && ok; k++) ok = zeilen[s + k].t.endsWith(R[k]) && (R[k] !== '' || /^[ \t>]*$/.test(zeilen[s + k].t));
    if (!ok) continue;
    n++;
    const a = zeilen[s], b = zeilen[s + R.length - 1];
    treffer = [a.s + a.t.length - R[0].length, b.s + b.t.length];
  }
  return n === 1 ? treffer : null;
}

/** Bereich der Tabelle im Original (Top-Level direkt, verschachtelt über die Einträge der Vorfahren). */
function bereich(base: Baseline, doc: PMNode, tabPos: number): [number, number] | null {
  const $p = doc.resolve(tabPos);
  const kette: PMNode[] = [];
  for (let d = 1; d <= $p.depth; d++) kette.push($p.node(d));
  kette.push(doc.nodeAt(tabPos)!);
  const topE = base.map.get(kette[0]);
  if (!topE || topE.from < 0) return null;
  let fein: [number, number] = [topE.from, topE.to];
  for (const n of kette.slice(1)) {
    const e = base.map.get(n);
    if (!e) return null;
    const v: [number, number] | null = e.from >= 0 ? [e.from, e.to] : verfeinere(base.src, fein, e.raw);
    if (!v) return null;
    fein = v;
  }
  return fein;
}

/** Ausrichtung je Spalte der ti-ten Tabelle; 'uneinig', wenn eine Zelle von ihrer Kopfzelle abweicht. */
function ausrichtung(doc: PMNode, ti: number): (string | null)[] | 'uneinig' | 'weg' {
  const tabs: PMNode[] = [];
  doc.descendants(n => { if (n.type === N.table) { tabs.push(n); return false; } return !n.isTextblock; });
  const t = tabs[ti];
  if (!t) return 'weg';
  const kopf: (string | null)[] = [];
  t.firstChild!.forEach(c => kopf.push(c.attrs.align ?? null));
  let ok = true;
  t.forEach(row => row.forEach((c, _o, i) => { if ((c.attrs.align ?? null) !== kopf[i]) ok = false; }));
  return ok ? kopf : 'uneinig';
}

/** Absatz, der nach dem Löschen mit Inline-HTML beginnt (`<!-- … -->`), würde als HTML-Block gelesen: Grenze des Writers aus
 *  Etappe 2, nicht der Tabelle (der Prüfer lehnt ab, nichts wird still geschrieben). Erreichbar hier nur über rand_raus. */
function htmlAnfang(p: unknown): boolean {
  const q = p as { expected?: string; actual?: string } | undefined;
  return !!q && String(q.expected).startsWith('["p",[["a","h:') && String(q.actual).startsWith('["html"');
}

/** Aufgabenpunkt (`- [x]`), dessen erstes Kind kein Absatz ist (z. B. Unterliste mit Tabelle, nachdem ein Löschen über zwei
 *  Tabellen den Text davor entfernt hat): kann der Writer nicht schreiben (`- [x] - …`), gilt auch ohne Tabellen (Grenze aus
 *  Etappe 2, der Prüfer lehnt ab, nichts wird still geschrieben). */
function aufgabeOhneAbsatz(doc: PMNode): boolean {
  let ja = false;
  doc.descendants(n => { if (n.type === N.list_item && n.attrs.checked != null && n.firstChild?.type !== N.paragraph) ja = true; return !ja && !n.isTextblock; });
  return ja;
}

/** Code-Spanne mit ungerader Backslash-Folge vor | in einer Zelle: in GFM nicht schreibbar (bekannte Grenze). */
function codeGrenze(doc: PMNode, tabPos: number): boolean {
  let ja = false;
  doc.nodeAt(tabPos)!.descendants(n => { if (n.isText && n.marks.some(m => m.type.name === 'code') && /(^|[^\\])(\\\\)*\\\|/.test(n.text!)) ja = true; return !ja; });
  return ja;
}

describe.skipIf(!vorhanden)('Korpus: Tabellen (Etappe 3B)', () => {
  ladeKern();
  let liste = vorhanden ? readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean) : [];
  if (GRENZE) liste = liste.slice(0, GRENZE);
  // Teillauf ab Eintrag n (Fehlersuche); Dateinummern bleiben wie im ganzen Lauf
  const AB = Number(process.env.TABELLEN_AB || 0);

  it('jede Tabelle, jede Art: Prüfer ok, 0 Byte außerhalb der Tabelle, Idempotenz, Undo', () => {
    // Arten, die immer etwas ändern müssen (sonst hätte der GFM-Schutz einen erlaubten Schritt abgelehnt)
    const MUSS: Art[] = ['tippen', 'pipe', 'formel_betrag', 'formel_norm', 'umbruch', 'tab_neue_zeile', 'zeile_dazu', 'spalte_dazu', 'zellen_quer', 'zwei_tabellen'];
    let ohneWirkung = 0;
    type Z = { versucht: number; ok: number; abgelehnt: number; grenze: number; ausserhalb: number; verletzt: number; ohneBereich: number; idem: number; undo: number; nurZeile: number; ausrichtung: number; amRand: number };
    const z = Object.fromEntries(TAB_ARTEN.map(a => [a, { versucht: 0, ok: 0, abgelehnt: 0, grenze: 0, ausserhalb: 0, verletzt: 0, ohneBereich: 0, idem: 0, undo: 0, nurZeile: 0, ausrichtung: 0, amRand: 0 }])) as Record<Art, Z>;
    // Arten, die die Ausrichtung nicht ändern dürfen (die übrigen: nur jede Spalte einheitlich)
    const AUSRICHTUNG_FEST: Art[] = EINZEL.filter(a => !['ausrichten', 'spalte_dazu', 'spalte_weg'].includes(a));
    const fehler: { rel: string; art: Art; was: string; info?: string }[] = [];
    let tabellen = 0, dateien = 0, mitBetrag = 0, mitNorm = 0;
    const t0 = performance.now();
    liste.forEach((rel, fi) => {
      if (fi < AB) return;
      const s = readFileSync(KORPUS + rel, 'utf8');
      if (!s.includes('|')) return;
      const L = loadMarkdown(s);
      const tabs: number[] = [];
      L.doc.descendants((n, p) => { if (n.type === N.table) { tabs.push(p); return false; } return !n.isTextblock; });
      if (!tabs.length) return;
      dateien++;
      tabellen += tabs.length;
      const st0 = zustand(L.doc);
      tabs.forEach((tabPos, ti) => {
        const tabRaw = L.baseline.map.get(L.doc.nodeAt(tabPos)!)?.raw ?? '';
        if (/\$[^$\n]*\\\|[^$\n]*\$/.test(tabRaw)) mitBetrag++;
        if (/\$[^$\n]*\\\\\|/.test(tabRaw)) mitNorm++;
        const b = bereich(L.baseline, L.doc, tabPos);
        TAB_ARTEN.forEach((art, ai) => {
          const r = zufall((fi + 1) * 7919 + ti * 131 + ai);
          amRandBenutzt = false;
          const st1 = schritt(st0, tabPos, art, r);
          if (st1 && st1.doc.eq(st0.doc) && MUSS.includes(art)) { ohneWirkung++; fehler.push({ rel, art, was: 'ohne Wirkung (abgelehnt?)' }); }
          if (!st1 || st1.doc.eq(st0.doc)) return;
          const zz = z[art];
          zz.versucht++;
          // Ausrichtung: bleibt (bzw. je Spalte einheitlich)
          const a0 = ausrichtung(st0.doc, ti), a1 = ausrichtung(st1.doc, ti);
          if (a1 === 'uneinig' || (AUSRICHTUNG_FEST.includes(art) && JSON.stringify(a0) !== JSON.stringify(a1))) {
            fehler.push({ rel, art, was: 'ausrichtung', info: JSON.stringify({ a0, a1 }) });
          } else zz.ausrichtung++;
          const out = saveMarkdown(st1.doc, L.baseline);
          if (!out.ok) {
            if (codeGrenze(st1.doc, tabPos) || htmlAnfang(out.problems[0]) || aufgabeOhneAbsatz(st1.doc)) { zz.grenze++; return; }
            zz.abgelehnt++;
            fehler.push({ rel, art, was: 'abgelehnt', info: JSON.stringify(out.problems[0]).slice(0, 700) });
            return;
          }
          const ganz = pruefeGanz(st1.doc, out.md);
          if (!ganz.ok) { zz.abgelehnt++; fehler.push({ rel, art, was: 'pruefeGanz', info: JSON.stringify(ganz).slice(0, 700) }); return; }
          zz.ok++;
          if (amRandBenutzt) zz.amRand++;   // ändert gewollt auch den Textblock daneben
          else if (!b) { zz.ohneBereich++; fehler.push({ rel, art, was: 'ohneBereich' }); }
          else if (nurImBereich(L.baseline.src, out.md, b)) {
            zz.ausserhalb++;
            // Zellen-Edits: nur die Zeile der Zelle neu (Statistik)
            const alt = L.baseline.src.split('\n'), neu = out.md.split('\n');
            if (alt.length === neu.length && alt.filter((x, i) => x !== neu[i]).length <= 1) zz.nurZeile++;
          } else { zz.verletzt++; fehler.push({ rel, art, was: 'ausserhalb', info: JSON.stringify({ b, raw: tabRaw.slice(0, 200) }) }); }
          const L2 = loadMarkdown(out.text);
          if (saveMarkdown(L2.doc, L2.baseline).text === out.text) zz.idem++;
          else fehler.push({ rel, art, was: 'idem' });
          const u = alleZurueck(st1);
          if (saveMarkdown(u.doc, L.baseline).text === s && isClean(u.doc, L.baseline)) zz.undo++;
          else fehler.push({ rel, art, was: 'undo' });
        });
      });
    });
    const summe = Object.values(z).reduce((a, x) => a + x.versucht, 0);
    const bericht = { dateien, tabellen, ohneWirkung, mitBetrag, mitNorm, edits: summe, ms: Math.round(performance.now() - t0), jeArt: z, fehlerZahl: fehler.length, fehler: fehler.slice(0, 200) };
    // Teilläufe (TABELLEN_AB/TABELLEN_DATEIEN parallel): eigener Bericht je Teil
    writeFileSync(KORPUS + '_bericht_3b' + (process.env.TABELLEN_TEIL ? '_' + process.env.TABELLEN_TEIL : '') + '.json', JSON.stringify(bericht, null, 1));
    console.log('Etappe 3B Korpus:', JSON.stringify({ ...bericht, fehler: undefined }));
    console.log('Fehler (Auszug):', JSON.stringify(fehler.slice(0, 12)));
    if (!GRENZE && !AB) expect(tabellen).toBeGreaterThan(3000);
    for (const a of TAB_ARTEN) expect(z[a].abgelehnt, a).toBe(0);
    expect(fehler).toEqual([]);
  }, 7_200_000);
});
