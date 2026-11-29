// Etappe 5: Korpus-Lauf im echten WKWebView (Neon-Plan 6.1, Stufe B). Zwei Teile je Datei:
//  A) test/webkit/harness.ts in JavaScriptCore: Null-Diff, frisch + Prüfer, alle Edit-Arten aus Stufe A (wie markdown-treue).
//  B) echter Editor: Kopie als Dokument öffnen, in einen Absatz klicken, echte Tasten tippen, ⌘S; die Datei darf sich nur
//     im Block des Absatzes ändern (BOM und Zeilenenden bleiben), Editor danach sauber.
// Aufruf: node scripts/webkit-korpus.mjs --app <Debug-MaTex.app> [--n 50] [--nur-a] [--bericht <datei.json>]
// Braucht einen Debug-Build (Prüfhilfe pruef2) und .korpus/ (npm run korpus:kopieren). Originale werden nie geöffnet.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const APP = arg('--app');
if (!APP) { console.error('--app fehlt'); process.exit(2); }
const N = +arg('--n', '50');
const NUR_A = process.argv.includes('--nur-a');
const NUR_B = process.argv.includes('--nur-b');
const KORPUS = fileURLToPath(new URL('../../../.korpus/', import.meta.url));
// realpath: /var → /private/var, sonst findet die Prüfhilfe das Fenster nicht (Pfadvergleich)
const TMP = path.join(realpathSync(arg('--tmp', os.tmpdir())), 'matex-webkit-korpus');
rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP + '/docs', { recursive: true });
const BERICHT = arg('--bericht', TMP + '/bericht.json');

// ---------------------------------------------------------------- Auswahl: die komplexesten Dateien + Sonderfälle
const liste = readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean);
const merkmale = s => {
  const z = re => (s.match(re) || []).length;
  return {
    mathe: z(/\$[^$\n]+\$/g) + 3 * z(/^\s*(\$\$|\\\[|\\begin\{)/gm),
    tabelle: z(/^\s*\|.*\|\s*$/gm), html: z(/<\/?[a-z][^>]*>/gi), liste: z(/^\s*([-*+]|\d+[.)])\s/gm),
    aufgabe: z(/^\s*[-*+]\s\[[ xX]\]/gm), code: z(/^\s*(```|~~~)/gm), fussnote: z(/\[\^[^\]]+\]/g), bild: z(/!\[/g),
    escape: z(/\\[*_`$|#\[\]]/g), mermaid: z(/^\s*```mermaid/gm),
  };
};
const daten = liste.map(rel => {
  const buf = readFileSync(KORPUS + rel);
  const s = buf.toString('utf8');
  const m = merkmale(s);
  const arten = Object.values(m).filter(v => v > 0).length;
  const punkte = arten * 1000 + Math.min(m.mathe, 400) + 3 * Math.min(m.tabelle, 200) + 2 * Math.min(m.html, 200) + Math.min(m.liste, 200)
    + 5 * m.aufgabe + 5 * m.code + 20 * m.fussnote + 10 * m.bild + 5 * m.escape;
  return { rel, punkte, bom: s.charCodeAt(0) === 0xfeff, crlf: s.includes('\r\n'), crAllein: /\r(?!\n)/.test(s),
    lfAllein: /(^|[^\r])\n/.test(s), ohneSchluss: s.length > 0 && !s.endsWith('\n'), groesse: buf.length, m };
});
const top = [...daten].sort((a, b) => b.punkte - a.punkte).slice(0, N);
const sonder = new Map();
const nimm = (grund, f, max) => { for (const d of daten.filter(f).slice(0, max)) if (!top.includes(d) && !sonder.has(d.rel)) sonder.set(d.rel, { ...d, grund }); };
nimm('BOM', d => d.bom, 5);
nimm('CR allein', d => d.crAllein, 3);
nimm('Zeilenenden gemischt', d => d.crlf && d.lfAllein, 5);
nimm('CRLF', d => d.crlf, 4);
nimm('ohne Schlussumbruch', d => d.ohneSchluss, 3);
nimm('Fußnote', d => d.m.fussnote > 0, 3);
nimm('Mermaid', d => d.m.mermaid > 0, 3);
nimm('Bild', d => d.m.bild > 0, 3);
nimm('größte Datei', d => d.groesse === Math.max(...daten.map(x => x.groesse)), 1);
const meisteMathe = Math.max(0, ...daten.map(x => x.m.mathe));
nimm('meiste Formeln', d => d.m.mathe > 0 && d.m.mathe === meisteMathe, 1);
const lauf = [...top.map(d => ({ ...d, grund: 'komplex' })), ...sonder.values()];

// ---------------------------------------------------------------- Prüfhilfe
const POST = TMP + '/pruef-post';
execFileSync('swiftc', ['-O', fileURLToPath(new URL('pruef-post.swift', import.meta.url)), '-o', POST]);
let zaehler = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function cmd(pfad, befehl, extra = {}, warte = 60000) {
  const ziel = TMP + '/r' + (zaehler++) + '.json';
  const auftrag = TMP + '/auftrag.json';
  writeFileSync(auftrag, JSON.stringify({ pfad, befehl, ziel, ...extra }));
  execFileSync(POST, ['@' + auftrag]);
  for (const t0 = Date.now(); Date.now() - t0 < warte;) {
    if (existsSync(ziel)) { await sleep(20); try { const j = JSON.parse(readFileSync(ziel, 'utf8')); return j && 'ergebnis' in j ? j.ergebnis : j; } catch { /* noch nicht fertig geschrieben */ } }
    await sleep(25);
  }
  return { timeout: befehl };
}
const js = (pfad, code, warte) => cmd(pfad, 'js', { code }, warte);
// open -a geht an eine laufende Instanz dieses Programms: während des Laufs keine zweite Debug-Instanz starten
const oeffne = async p => {
  for (let v = 0; ; v++) { try { execFileSync('open', ['-a', APP, p]); break; } catch (e) { if (v >= 2) return null; await sleep(2000); } } for (let i = 0; i < 100; i++) { const z = await cmd(p, 'zustand', {}, 1500); if (z && z.editorBereit) return z; await sleep(100); } return null; };

// eigene Instanz, nur per eigener PID beenden
const pids = () => { try { return execFileSync('pgrep', ['-f', APP + '/Contents/MacOS/MaTex']).toString().split('\n').filter(Boolean); } catch { return []; } };
const vorher = new Set(pids());
const HAUPT = TMP + '/docs/_harness.md';
writeFileSync(HAUPT, '# Korpus-Lauf\n');
execFileSync('open', ['-n', '-a', APP, '--env', 'MATEX_SICHTBAR=1', '--env', 'MATEX_ERSTER_KLICK=1', HAUPT]);
let pid = null;
for (let i = 0; i < 100 && !pid; i++) { pid = pids().find(p => !vorher.has(p)) ?? null; if (!pid) await sleep(100); }
if (!pid) { console.error('Matex startet nicht'); process.exit(1); }
const ende = code => { try { process.kill(+pid); } catch { /* schon weg */ } process.exit(code); };
await sleep(1500);
if (!(await oeffne(HAUPT))) { console.error('Prüffenster nicht bereit'); ende(1); }

// Harness bauen und einspritzen
const harness = (await build({ entryPoints: [fileURLToPath(new URL('../test/webkit/harness.ts', import.meta.url))], bundle: true, format: 'iife',
  target: ['safari17'], minify: true, write: false })).outputFiles[0].text;
const ok = await js(HAUPT, harness + '\n;return typeof MaTexKorpus', 30000);
if (ok !== 'object') { console.error('Harness nicht geladen', ok); ende(1); }
const ua = await js(HAUPT, 'return navigator.userAgent');

const bericht = { stand: new Date().toISOString(), app: APP, ua, dateien: lauf.length, komplex: top.length, sonder: [...sonder.values()].map(d => d.grund + ': ' + d.rel),
  a: { nullDiff: 0, frisch: 0, idem: 0, edits: 0, fehlerDateien: 0, ms: 0 }, b: { versucht: 0, ok: 0, ohneAbsatz: 0 }, fehler: [] };
const ohneBom = s => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

lauf.forEach((d, i) => { d.seed = i + 1; });
// --ab n: erst ab der n-ten Datei (Wiederholung nach Abbruch); Nummern und Zufall bleiben gleich
const AB = +arg('--ab', '1');
const NUR = arg('--nur') ? new RegExp(arg('--nur')) : null;
if (NUR) for (let i = lauf.length - 1; i >= 0; i--) if (!NUR.test(lauf[i].rel)) lauf.splice(i, 1);
for (let i = lauf.length - 1; i >= 0; i--) if (lauf[i].seed < AB) lauf.splice(i, 1);
const zwischen = () => writeFileSync(BERICHT, JSON.stringify(bericht, null, 1));
if (!NUR_B) for (const d of lauf) {
  zwischen();
  const s = readFileSync(KORPUS + d.rel, 'utf8');
  // A) JavaScriptCore
  process.stderr.write('A ' + d.seed + '/' + lauf.length + ' ' + d.rel + '\n');
  const r = await js(HAUPT, 'return MaTexKorpus.pruefe(' + JSON.stringify(s) + ', ' + d.seed + ')', 300000);
  if (!r || r.timeout || typeof r === 'string') { bericht.fehler.push({ rel: d.rel, teil: 'A', was: String(r?.timeout ?? r) }); continue; }
  bericht.a.nullDiff += r.nullDiff ? 1 : 0; bericht.a.frisch += r.frisch ? 1 : 0; bericht.a.idem += r.idem ? 1 : 0;
  bericht.a.edits += r.edits; bericht.a.ms += r.ms;
  (bericht.a.jeDatei ??= []).push([d.rel, r.ms, r.edits]);
  if (r.fehler.length) { bericht.a.fehlerDateien++; for (const f of r.fehler) bericht.fehler.push({ rel: d.rel, teil: 'A', ...f }); }
}
// B2 (Durchsicht Runde 1): Klick an den Anfang der 2. Quellzeile eines hart umbrochenen Absatzes (direkt hinter .weich),
// Tippen mit Leerzeichen, ⌘S. WebKit machte dort aus dem '\n' ein U+00A0. Die Datei darf kein neues NBSP und kein '\n'
// weniger haben, der Text steht am Anfang der Quellzeile.
const NBSP_RE = /\u00a0/g;
async function zeilenanfang(d, kopie) {
  const vor = readFileSync(kopie);
  // zweimal messen: nach dem Scrollen zeichnet das faule Rendern Formeln in der Nähe, die Lage verschiebt sich noch
  const suche = scroll => `let i = 0; for (const s of document.querySelectorAll('.ProseMirror p .weich')) {
      const n = s.nextSibling; if (!n || n.nodeType !== 3 || !/^[A-Za-zÄÖÜäöüß]{2}/.test(n.data) || s.parentElement.closest('.pm-atom, a')) continue;
      ${scroll ? "s.scrollIntoView({ block: 'center' });" : ''} const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, 1);
      const k = r.getClientRects()[0], h = document.documentElement.getBoundingClientRect();
      return { x: k.left + 0.5 - h.left, y: (k.top + k.bottom) / 2 - h.top, wort: n.data.slice(0, 12) }; }
    return null`;
  await js(kopie, suche(true));
  await sleep(500);
  const ziel = await js(kopie, suche(false));
  if (!ziel || ziel.timeout) { bericht.b.zeilenanfangOhne = (bericht.b.zeilenanfangOhne || 0) + 1; return; }
  bericht.b.zeilenanfangVersucht = (bericht.b.zeilenanfangVersucht || 0) + 1;
  await cmd(kopie, 'klick', { selektor: 'html', dx: ziel.x, dy: ziel.y });
  await sleep(150);
  // Klick prüfen: der Cursor muss direkt hinter dem '\n' stehen (im Span oder am Anfang des Textknotens danach). Lag er daneben
  // (Umfluss, Überlagerung), den DOM-Cursor dorthin setzen – WebKit tippt dann genauso an dieser Stelle.
  const lage = await js(kopie, `const s = getSelection(); if (!s.rangeCount || !s.isCollapsed) return 'keine';
    const n = s.anchorNode, o = s.anchorOffset;
    const amAnfang = (n.nodeType === 3 && o === 0 && n.previousSibling?.classList?.contains('weich')) || (n.parentElement?.classList.contains('weich') && o === n.data.length);
    if (amAnfang) return 'klick';
    for (const w of document.querySelectorAll('.ProseMirror p .weich')) { const t = w.nextSibling;
      if (t && t.nodeType === 3 && t.data.startsWith(${JSON.stringify(ziel.wort)})) { s.collapse(t, 0); return 'gesetzt'; } }
    return 'daneben'`);
  bericht.b.zeilenanfangLage = bericht.b.zeilenanfangLage || {};
  bericht.b.zeilenanfangLage[lage] = (bericht.b.zeilenanfangLage[lage] || 0) + 1;
  await sleep(100);
  const getippt = 'Zw ei ';
  await cmd(kopie, 'tasten', { folge: [{ text: getippt }], pause: 30 });
  await sleep(250);
  await cmd(kopie, 'tasten', { folge: [{ taste: 's', mods: ['cmd'] }] });
  let neu = vor;
  for (let i = 0; i < 40; i++) { await sleep(100); neu = readFileSync(kopie); if (!neu.equals(vor)) break; }
  const a = vor.toString('utf8'), b = neu.toString('utf8');
  const nb = s => (s.match(NBSP_RE) || []).length, nl = s => (s.match(/\n/g) || []).length;
  const ok = nb(b) === nb(a) && nl(b) === nl(a) && new RegExp('(^|\\n)[>\\s]*' + getippt + ziel.wort.slice(0, 2)).test(b.replace(/\r/g, ''));
  if (ok) bericht.b.zeilenanfangOk = (bericht.b.zeilenanfangOk || 0) + 1;
  else bericht.fehler.push({ rel: d.rel, teil: 'B2', was: 'Zeilenanfang', wort: ziel.wort, nbspVor: nb(a), nbspNach: nb(b), nlVor: nl(a), nlNach: nl(b) });
}
if (!NUR_A) for (const d of lauf) {
  zwischen();
  // B) echter Editor: Kopie öffnen, Absatz anklicken, tippen, ⌘S
  process.stderr.write('B ' + d.seed + '/' + lauf.length + ' ' + d.rel + '\n');
  const orig = readFileSync(KORPUS + d.rel);
  const kopie = TMP + '/docs/' + String(d.seed).padStart(3, '0') + '_' + path.basename(d.rel);
  copyFileSync(KORPUS + d.rel, kopie);
  const z = await oeffne(kopie);
  if (!z) { bericht.fehler.push({ rel: d.rel, teil: 'B', was: 'öffnen' }); continue; }
  bericht.b.versucht++;
  // sauber geöffnet: Abholen liefert den Dateitext (ohne BOM, Zeilenenden wie in der Datei)
  const f0 = await js(kopie, 'const r = await EditorApp.flushMarkdown(); return { md: r.md, dirty: r.dirty }');
  const text = orig.toString('utf8');
  if (!f0 || f0.dirty || f0.md !== ohneBom(text)) bericht.fehler.push({ rel: d.rel, teil: 'B', was: 'sauber geöffnet ≠ Datei', dirty: f0?.dirty });
  // Absatz mit Text suchen (oberste Ebene, sonst Listenpunkt), Klickpunkt hinter dem 2. Zeichen
  const ziel = await js(kopie, `const kand = [...document.querySelectorAll('.ProseMirror > p, .ProseMirror li > p')];
    for (const p of kand) { const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT); let n;
      while ((n = w.nextNode())) { if (n.parentElement.closest('.pm-atom, code, a') || !/^[A-Za-zÄÖÜäöüß]{4}/.test(n.data)) continue;
        p.scrollIntoView({ block: 'center' }); const r = document.createRange(); r.setStart(n, 2); r.setEnd(n, 3);
        const k = r.getClientRects()[0], h = document.documentElement.getBoundingClientRect();
        return { x: k.left + 0.5 - h.left, y: (k.top + k.bottom) / 2 - h.top, wort: n.data.slice(0, 12) }; } }
    return null`);
  if (!ziel || ziel.timeout) { bericht.b.ohneAbsatz++; await cmd(kopie, 'tasten', { folge: [{ taste: 'w', mods: ['cmd'] }] }); continue; }
  await cmd(kopie, 'aktivieren');
  await cmd(kopie, 'klick', { selektor: 'html', dx: ziel.x, dy: ziel.y });
  await sleep(150);
  const getippt = 'Xq7';
  await cmd(kopie, 'tasten', { folge: [{ text: getippt }], pause: 30 });
  await sleep(250);
  await cmd(kopie, 'tasten', { folge: [{ taste: 's', mods: ['cmd'] }] });
  let neu = orig;
  for (let i = 0; i < 40; i++) { await sleep(100); neu = readFileSync(kopie); if (!neu.equals(orig)) break; }
  // nach dem Schreiben kommt saved(rev) aus dem Editor etwas später: bis zu 3 s auf „sauber“ warten
  let z2 = null;
  for (let i = 0; i < 30; i++) { z2 = await cmd(kopie, 'zustand'); if (z2 && !z2.bearbeitet && !z2.editorDirty) break; await sleep(100); }
  // Bereich prüfen: Änderung nur im Top-Level-Block des Klicks (Spannen aus der Baseline des Originals, im Prüffenster)
  const nt = neu.toString('utf8');
  const befund = await js(HAUPT, `const alt = ${JSON.stringify(ohneBom(text))}, neu = ${JSON.stringify(ohneBom(nt))};
    const N = s => s.replace(/\\r\\n?/g, '\\n');
    const a = N(alt), b = N(neu);
    let p = 0; while (p < a.length && a[p] === b[p]) p++;
    let q = 0; while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
    const L = MaTexEditor.markdown.loadMarkdown(alt), B = L.baseline;
    let pos = (B.frontRaw ?? '').length + B.root.lead.length, block = null;
    for (const e of B.root.entries) { pos += e.sepBefore.length; const von = pos; pos += e.raw.length; if (p >= von && a.length - q <= pos) { block = [von, pos]; break; } }
    // dasselbe auf den Rohbytes (mit \\r): auch Zeilenenden dürfen sich nur im Block ändern
    const roh = n => { let i = 0, k = 0; while (k < n && i < alt.length) { if (alt[i] === '\\r' && alt[i + 1] === '\\n') i++; i++; k++; } return i; };
    let rp = 0; while (rp < alt.length && alt[rp] === neu[rp]) rp++;
    let rq = 0; while (rq < alt.length - rp && rq < neu.length - rp && alt[alt.length - 1 - rq] === neu[neu.length - 1 - rq]) rq++;
    const rohImBlock = !!block && rp >= roh(block[0]) && alt.length - rq <= roh(block[1]);
    return { geaendertAlt: [p, a.length - q], neuStueck: b.slice(p, b.length - q).slice(0, 200), block, rohImBlock, crlfAlt: (alt.match(/\\r\\n/g) || []).length, crlfNeu: (neu.match(/\\r\\n/g) || []).length }`);
  const bomOk = (text.charCodeAt(0) === 0xfeff) === (nt.charCodeAt(0) === 0xfeff);
  const gut = befund && befund.block && befund.rohImBlock && befund.neuStueck.includes(getippt) && bomOk && z2 && !z2.bearbeitet && !z2.editorDirty;
  if (gut && befund.crlfAlt !== befund.crlfNeu) bericht.b.zeilenendeImBlock = (bericht.b.zeilenendeImBlock || 0) + 1;
  if (gut) bericht.b.ok++;
  else bericht.fehler.push({ rel: d.rel, teil: 'B', was: 'Edit', wort: ziel.wort, befund, bomOk, bearbeitet: z2?.bearbeitet, dirty: z2?.editorDirty });
  if (gut) await zeilenanfang(d, kopie);
  await cmd(kopie, 'tasten', { folge: [{ taste: 'w', mods: ['cmd'] }] });
}
writeFileSync(BERICHT, JSON.stringify(bericht, null, 1));
console.log(JSON.stringify({ ...bericht, fehler: bericht.fehler.slice(0, 30), fehlerZahl: bericht.fehler.length }, null, 1));
ende(bericht.fehler.length ? 1 : 0);
