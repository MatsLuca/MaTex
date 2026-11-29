// Scannt .korpus/ auf Sonderkonstrukte und prüft die Lade-Invariante von MaTexKern.tokenize
// (Kopf + Summe aller Top-Level-raw === Text). Schreibt .korpus/_scan.json, druckt eine Übersicht.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ladeKern } from './kern-laden.mjs';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../.korpus/', import.meta.url));
const K = ladeKern();
const liste = readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean);

const z = {}; const bsp = {};
const zuletzt = {};
// Zählt Vorkommen; jede Datei nur einmal je Schlüssel.
const zaehle = (k, datei, n = 1) => {
  if (!n) return;
  z[k] ??= { dateien: 0, vorkommen: 0 }; z[k].vorkommen += n;
  if (zuletzt[k] !== datei) { zuletzt[k] = datei; z[k].dateien++; bsp[k] ??= []; if (bsp[k].length < 5) bsp[k].push(datei); }
};
const treffer = (s, re) => (s.match(re) || []).length;
// Code (Fences, Inline-Code) grob entfernen, damit Mathe/Fußnoten-Suche nicht in Code zählt.
const ohneCode = s => s.replace(/^( {0,3})(\`{3,}|~{3,})[^\n]*\n[\s\S]*?\n\1\2[^\n]*$/gm, '').replace(/\`[^\`\n]+\`/g, '');

function lauf(tokens, f) { for (const t of tokens || []) { f(t); lauf(t.tokens, f); if (t.items) lauf(t.items, f); if (t.header) for (const c of t.header) lauf(c.tokens, f); if (t.rows) for (const r of t.rows) for (const c of r) lauf(c.tokens, f); } }

let bytes = 0, ms = 0, invariante = 0, wirft = 0, frontmatter = 0;
const invFehler = [];
for (const rel of liste) {
  const buf = readFileSync(KORPUS + rel); bytes += buf.length;
  const roh = buf.toString('utf8');
  const bom = roh.charCodeAt(0) === 0xfeff;
  if (bom) zaehle('bom', rel);
  const crlf = treffer(roh, /\r\n/g), lf = treffer(roh, /(?<!\r)\n/g), cr = treffer(roh, /\r(?!\n)/g);
  if (crlf) zaehle('crlf', rel, crlf);
  if (crlf && lf) zaehle('eol_gemischt', rel);
  if (cr) zaehle('cr_allein', rel, cr);
  if (roh.length && !roh.endsWith('\n')) zaehle('ohne_schlussumbruch', rel);
  if (/\n\n$/.test(roh.replace(/\r/g, ''))) zaehle('mehrere_schlussumbrueche', rel);
  if (!Buffer.from(roh, 'utf8').equals(buf)) zaehle('kein_utf8', rel);
  zaehle('tabs', rel, treffer(roh, /\t/g));
  zaehle('trailing_spaces', rel, treffer(roh, /[ \t]+\r?$/gm));

  const text = bom ? roh.slice(1) : roh;
  const oc = ohneCode(text.replace(/\r\n?/g, '\n'));
  zaehle('fussnote_ref', rel, treffer(oc, /\[\^[^\]\s]+\](?!:)/g));
  zaehle('fussnote_def', rel, treffer(oc, /^\[\^[^\]\s]+\]:/gm));
  zaehle('mathe_inline_paren', rel, treffer(oc, /\\\(/g));
  zaehle('html_kommentar', rel, treffer(oc, /<!--/g));
  zaehle('img_html', rel, treffer(oc, /<img\s/gi));

  let r; const t0 = performance.now();
  try { r = K.tokenize(text); } catch (e) { wirft++; zaehle('tokenize_wirft', rel); continue; }
  ms += performance.now() - t0;
  if (r.frontmatter !== null) frontmatter++;
  if ((r.frontmatter || '') + r.tokens.map(t => t.raw).join('') !== r.src) { invariante++; if (invFehler.length < 20) invFehler.push(rel); }

  for (const t of r.tokens) {
    if (t.type === 'heading' && !/^ {0,3}#/.test(t.raw)) zaehle('setext', rel);
    if (t.type === 'def') zaehle('link_def', rel);
    if (t.type === 'html') zaehle('html_block', rel);
    if (t.type === 'mathBlockBracket') zaehle('mathe_block_bracket', rel);
    if (t.type === 'mathBlockDollar') zaehle('mathe_block_dollar', rel);
    if (t.type === 'mathEnvironment') zaehle(/^\\begin\{(align|aligned|eqnarray|gather|split)\*?\}/.test(t.raw.trim()) ? 'mathe_env_align' : 'mathe_env_sonst', rel);
    if (t.type === 'code') {
      const lang = (t.lang || '').trim().split(/\s+/)[0].toLowerCase();
      if (!/^ {0,3}(\`{3,}|~{3,})/.test(t.raw)) zaehle('code_eingerueckt', rel);
      else if (/^ {0,3}~/.test(t.raw)) zaehle('code_tilde', rel);
      if (lang === 'mermaid') zaehle('mermaid', rel);
      if (['math', 'latex', 'tex', 'katex'].includes(lang)) zaehle('code_mathe_fence', rel);
    }
    if (t.type === 'table') {
      zaehle('tabelle', rel);
      const zeilen = t.raw.split('\n');
      if (zeilen.some(l => /\\\|/.test(l))) zaehle('tabelle_escaped_pipe', rel);
      if (zeilen.some(l => /\$[^$\n]*\|[^$\n]*\$/.test(l))) zaehle('tabelle_mathe_mit_pipe_grob', rel);
      if (zeilen.some(l => l.trim() && !/^\s*\|/.test(l))) zaehle('tabelle_ohne_randpipe', rel);
      if (t.align.some(a => a)) zaehle('tabelle_ausrichtung', rel);
    }
    if (t.type === 'list') {
      zaehle(t.ordered ? 'liste_nummeriert' : 'liste_punkte', rel);
      if (t.items.some(i => i.task)) zaehle('aufgabenliste', rel);
      if (t.loose) zaehle('liste_loose', rel);
      const m = /^ *([-*+]|\d+[.)])/.exec(t.raw); if (m && !t.ordered && m[1] !== '-') zaehle('liste_marker_' + m[1], rel);
      if (t.ordered && /^ *\d+\)/.test(t.raw)) zaehle('liste_klammer', rel);
      if (t.items.map(i => i.raw).join('') !== t.raw) zaehle('liste_items_luecke', rel);
      if (t.items.some(i => i.tokens.some(c => c.type === 'list'))) zaehle('liste_verschachtelt', rel);
    }
    if (t.type === 'blockquote') zaehle('zitat', rel);
    if (t.type === 'hr') zaehle('trennlinie', rel);
  }
  let inlineHtml = 0, refLink = 0, autolink = 0, escape = 0, br = 0, del = 0, imgMd = 0, dollarPair = 0, dollar = 0;
  lauf(r.tokens, t => {
    if (t.type === 'html' && t.raw.indexOf('\n') < 0 && !/^\s*<(div|details|table|!--)/i.test(t.raw)) inlineHtml++;
    if (t.type === 'link' && /\]\s*\[[^\]]*\]$|^\[[^\]]*\]$/.test(t.raw)) refLink++;
    if (t.type === 'link' && /^<|^https?:/.test(t.raw)) autolink++;
    if (t.type === 'escape') escape++;
    if (t.type === 'br') br++;
    if (t.type === 'del') del++;
    if (t.type === 'image') imgMd++;
    if (t.type === 'mathInlineDollarPair') dollarPair++;
    if (t.type === 'mathInlineDollar') dollar++;
  });
  zaehle('html_inline', rel, inlineHtml); zaehle('referenz_link', rel, refLink); zaehle('autolink', rel, autolink);
  zaehle('escape', rel, escape); zaehle('hard_break', rel, br); zaehle('durchgestrichen', rel, del);
  zaehle('bild_md', rel, imgMd); zaehle('mathe_inline_doppeldollar', rel, dollarPair); zaehle('mathe_inline_dollar', rel, dollar);
}

const ergebnis = { stand: new Date().toISOString(), dateien: liste.length, bytes, frontmatter,
  tokenize: { ms_gesamt: Math.round(ms), wirft, invariante_verletzt: invariante, invariante_beispiele: invFehler },
  zaehler: Object.fromEntries(Object.entries(z).sort()), beispiele: bsp };
writeFileSync(KORPUS + '_scan.json', JSON.stringify(ergebnis, null, 2));
console.log(JSON.stringify({ ...ergebnis, beispiele: undefined }, null, 1));
