// Parser: MaTexKern.tokenize (marked 17) → ProseMirror, mit Offset-Slicer und Baseline-Registrierung.
// Lade-Invariante: die Stücke jedes Behälters ergeben lückenlos seinen Text; Lücken werden raw_markdown_fallback.
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { schema } from '../schema';
import { kern, type KernToken, type TokenizeResult } from '../kern';
import { Baseline, type Behaelter, type Eintrag, type Gruppe, type InlineBasis } from './baseline';
import type { SourceMeta } from '../schema';

const S = schema;
type Links = Record<string, { href: string; title?: string | null }>;

// ---------------------------------------------------------------- Slicer

export interface Stueck { tok: KernToken | null; from: number; to: number }

/** Legt die Token-raws lückenlos über text. Gierig von vorn, dann von hinten; was dazwischen bleibt, ist eine Lücke. */
export function schneide(text: string, toks: KernToken[]): Stueck[] {
  const out: Stueck[] = [];
  let pos = 0, i = 0;
  while (i < toks.length && text.startsWith(toks[i].raw, pos)) { out.push({ tok: toks[i], from: pos, to: pos + toks[i].raw.length }); pos += toks[i].raw.length; i++; }
  if (i === toks.length && pos === text.length) return out;
  const hinten: Stueck[] = [];
  let end = text.length, j = toks.length;
  while (j > i && end - toks[j - 1].raw.length >= pos && text.startsWith(toks[j - 1].raw, end - toks[j - 1].raw.length)) {
    end -= toks[j - 1].raw.length; hinten.unshift({ tok: toks[j - 1], from: end, to: end + toks[j - 1].raw.length }); j--;
  }
  if (end > pos) out.push({ tok: null, from: pos, to: end });
  return out.concat(hinten);
}

/** Listenpunkte: raw-Kerne (ohne Schluss-Umbrüche) der Reihe nach finden, dazwischen nur Leerraum. */
function schneidePunkte(text: string, items: KernToken[]): { from: number; to: number }[] | null {
  const out: { from: number; to: number }[] = [];
  let pos = 0;
  for (const it of items) {
    const kern = it.raw.replace(/(?:\n[ \t]*)+$/, '').replace(/\n+$/, '');
    const idx = text.indexOf(kern, pos);
    if (idx < 0 || !/^\s*$/.test(text.slice(pos, idx))) return null;
    out.push({ from: idx, to: idx + kern.length });
    pos = idx + kern.length;
  }
  return /^\s*$/.test(text.slice(pos)) ? out : null;
}

// ---------------------------------------------------------------- Tabs in Listenpunkten

// marked macht in Fortsetzungszeilen von Listenpunkten aus jedem Tab vier Leerzeichen (im ganzen Zeilentext). Für Code
// holt der Parser die Tabs aus der echten Quellzeile zurück: orig = echte Zeilen, zeilengleich zum Behälter-Text.

/** Abgleich von hinten: o = echte Zeile, t = ihr Ende in marked-Lesart (Tab = 4 Leerzeichen). m[j] = Stelle in o zur
 *  Stelle j in t, -1 mitten in einem Tab; null, wenn t so nicht aus o entsteht. */
export function ausrichten(o: string, t: string): number[] | null {
  const m: number[] = new Array(t.length + 1).fill(-1);
  let i = o.length, j = t.length;
  m[j] = i;
  while (j > 0) {
    if (i <= 0) return null;
    const c = o[i - 1];
    if (c === t[j - 1]) { i--; j--; m[j] = i; continue; }
    if (c !== '\t' || t[j - 1] !== ' ') return null;
    let k = 0;
    while (k < 4 && j > 0 && t[j - 1] === ' ') { k++; j--; }
    if (k < 4 && j > 0) return null;
    i--;
    if (k === 4) m[j] = i; // angeschnittener Tab am Anfang (Einrückung schnitt ihn): m[0] bleibt -1
  }
  return m;
}

/** Ende der echten Zeile o, das marked als t liest (angeschnittener Tab bleibt als Rest-Leerzeichen); null = passt nicht. */
export function tabsZurueck(o: string, t: string): string | null {
  if (o.endsWith(t)) return t;
  const m = ausrichten(o, t);
  if (!m) return null;
  let j0 = 0;
  while (j0 < t.length && m[j0] < 0) j0++;
  return ' '.repeat(j0) + o.slice(m[j0]);
}

const aufweiten = (s: string) => s.replace(/\t/g, '    ');

/** Echte Fassung eines mehrzeiligen Stücks (Zeilen zeilengleich zu orig) samt Abbildung Stelle in t → Stelle in r (-1 =
 *  mitten in einem Tab). null, wenn eine Zeile nicht passt. */
function abbild(orig: string[], t: string): { r: string; map: number[] } | null {
  const tz = t.split('\n');
  if (tz.length > orig.length) return null;
  let r = '';
  const map: number[] = [];
  for (let k = 0; k < tz.length; k++) {
    const o = orig[k], z = tz[k];
    const m = o.endsWith(z) ? null : ausrichten(o, z);
    if (!o.endsWith(z) && !m) return null;
    const rz = tabsZurueck(o, z)!;
    const basis = r.length;
    if (!m) for (let j = 0; j <= z.length; j++) map.push(basis + j);
    else {
      let j0 = 0;
      while (j0 < z.length && m[j0] < 0) j0++;
      const start = m[j0] - j0; // Stelle in o, die r-Spalte 0 entspricht (Rest-Leerzeichen davor)
      for (let j = 0; j <= z.length; j++) map.push(j < j0 ? basis + j : m[j] < 0 ? -1 : basis + m[j] - start);
    }
    r += rz;
    if (k < tz.length - 1) r += '\n';
  }
  return { r, map };
}

/** Code-Text mit echten Tabs: raw-Zeilen ↔ orig, Code-Zeile j steht in raw-Zeile j + erste. null = nichts zu tun/unsicher. */
function codeZurueck(orig: string[], raw: string, text: string, erste: number): { raw: string; text: string } | null {
  const rz = raw.split('\n');
  if (rz.length > orig.length) return null;
  const rr: string[] = [];
  for (let k = 0; k < rz.length; k++) { const x = tabsZurueck(orig[k], rz[k]); if (x === null) return null; rr.push(x); }
  const tz = text.split('\n');
  if (tz.length + erste > rr.length) return null;
  const neu: string[] = [];
  for (let j = 0; j < tz.length; j++) { const x = tabsZurueck(rr[j + erste], tz[j]); if (x === null) return null; neu.push(x); }
  const t2 = neu.join('\n');
  if (t2 === text || aufweiten(t2) !== aufweiten(text)) return null;
  return { raw: rr.join('\n'), text: t2 };
}

// ---------------------------------------------------------------- Kontext

interface Ctx { reg: Baseline | null; links: Links }

function neuerBehaelter(): Behaelter { return { entries: [], lead: '', tail: '' }; }

function eintragen(ctx: Ctx, cont: Behaelter, node: PMNode, raw: string, sep: string, from: number, to: number, extra: Partial<Eintrag>): void {
  if (!ctx.reg) return;
  const e: Eintrag = { origNode: node, raw, sepBefore: sep, from, to, parent: cont, index: cont.entries.length, ...extra };
  cont.entries.push(e);
  ctx.reg.add(node, e);
}

/** Blockfolge eines Behälters. off = Lage von text im body (NaN = transformierte Koordinaten). */
function bloecke(text: string, toks: KernToken[], ctx: Ctx, cont: Behaelter, off: number, leerErlaubt = false, orig: string[] | null = null): PMNode[] {
  const nodes: PMNode[] = [];
  let last = 0;
  // Zeile im Behälter-Text, an der das Stück beginnt (für orig)
  let zp = 0, zn = 0;
  const zeileVon = (p: number) => { for (; zp < p; zp++) if (text.charCodeAt(zp) === 10) zn++; return zn; };
  for (const st0 of schneide(text, toks)) {
    if (st0.tok && st0.tok.type === 'space') continue;
    // Lücke: führende Leerzeilen gehören zur Trennung davor
    const vorn = st0.tok ? 0 : (/^(?:[ \t]*\n)*/.exec(text.slice(st0.from, st0.to))?.[0].length ?? 0);
    const st = { tok: st0.tok, from: st0.from + vorn, to: st0.to };
    const voll = text.slice(st.from, st.to);
    // Schluss-Umbrüche und Leerraum-Zeilen am Ende gehören zur Trennung, nicht zum Block
    const raw = voll.replace(/(?:\n[ \t]*)+$/, '').replace(/\n+$/, '');
    if (!raw || (!st.tok && /^\s*$/.test(raw))) continue;
    const sep = text.slice(last, st.from);
    const oz = orig ? orig.slice(zeileVon(st.from)) : null;
    const b: BlockErg = st.tok ? block(st.tok, raw, ctx, isNaN(off) ? NaN : off + st.from, oz) : { node: fallback(raw, 'luecke') };
    nodes.push(b.node);
    eintragen(ctx, cont, b.node, b.raw ?? raw, sep, isNaN(off) ? -1 : off + st.from, isNaN(off) ? -1 : off + st.from + raw.length, b.extra || {});
    last = st.from + raw.length;
  }
  if (!nodes.length && !leerErlaubt) {
    const p = S.node('paragraph');
    nodes.push(p);
    eintragen(ctx, cont, p, '', '', isNaN(off) ? -1 : off, isNaN(off) ? -1 : off, { inline: { gruppen: [], pre: '', post: '' } });
  }
  cont.lead = cont.entries.length ? cont.entries[0].sepBefore : '';
  cont.tail = text.slice(last);
  return nodes;
}

function fallback(raw: string, reason: string): PMNode { return S.node('raw_markdown_fallback', { raw, reason }); }

// ---------------------------------------------------------------- Blöcke

/** raw: echte Fassung (Tabs zurückgeholt), wenn sie vom Behälter-Text abweicht. */
interface BlockErg { node: PMNode; extra?: Partial<Eintrag>; raw?: string }

const FENCE = /^( {0,3})(`{3,}|~{3,})/;

function block(t: KernToken, raw: string, ctx: Ctx, off: number, orig: string[] | null = null): BlockErg {
  switch (t.type) {
    case 'paragraph': case 'text': {
      const { nodes, basis, raw: r2 } = inlineBlock(t, raw, ctx, 0, orig);
      return { node: S.node('paragraph', null, nodes), extra: { inline: basis }, raw: r2 };
    }
    case 'heading': {
      const setext = !/^ {0,3}#/.test(raw);
      const start = setext ? 0 : (/^ {0,3}#{1,6}[ \t]*/.exec(raw)?.[0].length ?? 0);
      const { nodes, basis, raw: r2 } = inlineBlock(t, raw, ctx, start, orig);
      return { node: S.node('heading', { level: t.depth as number, style: setext ? 'setext' : 'atx' }, nodes), extra: { inline: basis }, raw: r2 };
    }
    case 'code': {
      const m = FENCE.exec(raw);
      const info = String(t.lang ?? '').trim();
      const lang = info.split(/\s+/)[0] || '';
      let text = String(t.text ?? '');
      // im Listenpunkt: Tabs aus der echten Quelle (marked liest sie als vier Leerzeichen)
      const echt = orig && text.includes('    ') ? codeZurueck(orig, raw, text, m ? 1 : 0) : null;
      if (echt) text = echt.text;
      const fence = m ? m[2][0].repeat(3) : 'indented';
      const fenceLen = m ? m[2].length : 3;
      const ll = lang.toLowerCase();
      const r2 = echt?.raw;
      if (m && ll === 'mermaid') return { node: S.node('mermaid_block', { code: text, fence, fenceLen }), raw: r2 };
      if (m && (ll === 'math' || ll === 'latex' || ll === 'tex' || ll === 'katex'))
        return { node: S.node('math_block', { tex: text, delim: 'fence', fenceLang: lang, multiline: true }), raw: r2 };
      return { node: S.node('code_block', { lang, info, fence, fenceLen }, text ? [S.text(text)] : []), raw: r2 };
    }
    case 'mathBlockDollar': case 'mathBlockBracket': case 'mathEnvironment': {
      const delim = t.type === 'mathBlockDollar' ? '$$' : t.type === 'mathBlockBracket' ? '\\[' : 'env';
      const envName = delim === 'env' ? (/^\\begin\{([a-zA-Z*]+)\}/.exec(String(t.text))?.[1] ?? null) : null;
      return { node: S.node('math_block', { tex: String(t.text), delim, envName, multiline: raw.trim().includes('\n') }) };
    }
    case 'blockquote': {
      const kids = neuerBehaelter();
      // Zitat-Text ist zeilengleich zum raw; Tabs ändert marked im Zitat nicht, nur ein umgebender Listenpunkt
      const nodes = bloecke(String(t.text ?? ''), t.tokens || [], ctx, kids, NaN, false, orig);
      return { node: S.node('blockquote', null, nodes), extra: { kids } };
    }
    case 'list': return liste(t, raw, ctx, off, orig);
    case 'table': return tabelle(t, raw, ctx);
    case 'hr': return { node: S.node('horizontal_rule', { marker: raw.trim() }) };
    case 'html': return { node: S.node('raw_html_block', { raw }) };
    case 'def': return { node: S.node('link_def', { id: String(t.tag ?? ''), href: String(t.href ?? ''), title: (t.title as string) ?? null, raw }) };
    default: return { node: fallback(raw, 'typ:' + t.type) };
  }
}

function liste(t: KernToken, raw: string, ctx: Ctx, off: number, orig: string[] | null = null): BlockErg {
  const items = (t.items as KernToken[]) || [];
  const ordered = !!t.ordered;
  const m0 = /^[ \t]*([-*+]|(\d{1,9})([.)]))([ \t]*)/.exec(items[0]?.raw ?? '');
  const breite = m0 ? m0[0].length - (/^[ \t]*/.exec(m0[0])![0].length) : 2;
  const indent = m0 && m0[4].includes('\t') ? '\t' : ' '.repeat(Math.max(2, breite));
  const spans = schneidePunkte(raw, items);
  const kids = spans ? neuerBehaelter() : null;
  const nodes: PMNode[] = [];
  let last = 0;
  // echte Zeilen der Liste (Punkt-Text ist zeilengleich zum Punkt-raw); nur nötig, wenn Tabs darin stehen
  const echt = orig ?? raw.split('\n');
  const mitTab = spans !== null && echt.some(z => z.includes('\t'));
  items.forEach((it, i) => {
    const inhalt = (it.tokens || []).filter(x => x.type !== 'checkbox').map(ohneBox);
    const ik = neuerBehaelter();
    const oz = mitTab ? echt.slice(zeilenBis(raw, spans![i].from)) : null;
    const c = bloecke(String(it.text ?? ''), inhalt, ctx, ik, NaN, false, oz);
    const node = S.node('list_item', { checked: it.task ? !!it.checked : null }, c);
    nodes.push(node);
    if (kids && spans) {
      const sp = spans[i];
      eintragen(ctx, kids, node, raw.slice(sp.from, sp.to), raw.slice(last, sp.from), isNaN(off) ? -1 : off + sp.from, isNaN(off) ? -1 : off + sp.to, { kids: ik });
      last = sp.to;
    }
  });
  if (kids) { kids.lead = kids.entries[0]?.sepBefore ?? ''; kids.tail = raw.slice(last); }
  const tight = !t.loose;
  const node = ordered
    ? S.node('ordered_list', { start: Number(t.start === '' ? 1 : t.start) || 0, delim: m0?.[3] || '.', tight, indent }, nodes)
    : S.node('bullet_list', { marker: m0?.[1] || '-', tight, indent }, nodes);
  return { node, extra: { kids } };
}

function zeilenBis(s: string, p: number): number { let n = 0; for (let i = 0; i < p; i++) if (s.charCodeAt(i) === 10) n++; return n; }

// marked legt die Aufgaben-Box in losen Listen in den ersten Absatz (raw mit "[ ] "), item.text aber ohne sie.
function ohneBox(t: KernToken): KernToken {
  const b = t.tokens?.[0];
  if (!b || b.type !== 'checkbox' || !t.raw.startsWith(b.raw)) return t;
  const text = String(t.text ?? '');
  return { ...t, raw: t.raw.slice(b.raw.length), text: text.startsWith(b.raw) ? text.slice(b.raw.length) : text, tokens: t.tokens!.slice(1) };
}

/** Zellen einer Tabellenzeile wie marked (splitCells): `|` mit gerader Backslash-Folge davor trennt, Rand-Pipes zählen nicht. */
export function zellenZahl(zeile: string): number {
  const z = zeile.replace(/\|/g, (_m, off: number, s: string) => { let e = false, c = off; while (--c >= 0 && s[c] === '\\') e = !e; return e ? '|' : ' |'; });
  const cells = z.split(/ \|/);
  if (!cells[0].trim()) cells.shift();
  if (cells.length > 0 && !cells[cells.length - 1].trim()) cells.pop();
  return cells.length;
}

function tabelle(t: KernToken, raw: string, ctx: Ctx): BlockErg {
  const align = (t.align as (string | null)[]) || [];
  // Etappe 3B: Zeile mit mehr Zellen als die Kopfzeile (meist ungeschütztes | in $…$) – marked verwirft den Rest still.
  // Bearbeitet, ginge dieser Text verloren; daher wie bisher nur in der Quelle bearbeitbar.
  const kopfZahl = ((t.header as KernToken[]) || []).length;
  if (raw.split('\n').some((l, i) => i !== 1 && l.trim() !== '' && zellenZahl(l.trim()) > kopfZahl)) {
    return { node: fallback(raw, 'tabelle: Zeile mit mehr Zellen als die Kopfzeile') };
  }
  const zelle = (c: KernToken, typ: 'table_header' | 'table_cell', i: number) =>
    S.node(typ, { align: align[i] ?? null }, [S.node('paragraph', null, inlineNodes(c.tokens || [], ctx))]);
  const header = (t.header as KernToken[]) || [];
  const rows = (t.rows as KernToken[][]) || [];
  const zeilen = [S.node('table_row', null, header.map((c, i) => zelle(c, 'table_header', i)))]
    .concat(rows.map(r => S.node('table_row', null, r.map((c, i) => zelle(c, 'table_cell', i)))));
  const node = S.node('table', null, zeilen);
  const lines = raw.split('\n');
  let kids: Behaelter | null = null, delimLine: string | undefined;
  if (lines.length === zeilen.length + 1) {
    kids = neuerBehaelter();
    delimLine = lines[1];
    const z = [lines[0]].concat(lines.slice(2));
    zeilen.forEach((r, i) => eintragen(ctx, kids!, r, z[i], i === 0 ? '' : '\n', -1, -1, {}));
    kids.tail = '';
  }
  return { node, extra: { kids, delimLine } };
}

// ---------------------------------------------------------------- Inline

/** Inline-Inhalt eines Absatzes/einer Überschrift samt Gruppen fürs Patching; start = Suchbeginn im raw. */
function inlineBlock(t: KernToken, raw: string, ctx: Ctx, start: number, orig: string[] | null = null): { nodes: PMNode[]; basis: InlineBasis | null; raw?: string } {
  const toks = t.tokens && t.tokens.length ? t.tokens : (t.text ? [{ type: 'text', raw: String(t.text), text: String(t.text) }] : []);
  const gruppen: Gruppe[] = [];
  const nodes = inlineNodes(toks, ctx, gruppen);
  const src = gruppen.map(g => g.raw).join('');
  const groesse = nodes.reduce((a, n) => a + n.nodeSize, 0);
  const summe = gruppen.reduce((a, g) => a + g.n, 0);
  const idx = raw.indexOf(src, start);
  const basis = idx >= 0 && summe === groesse ? { gruppen, pre: raw.slice(0, idx), post: raw.slice(idx + src.length) } : null;
  if (basis && orig && src.includes('`')) { const e = codeSpannenZurueck(nodes, basis, raw, idx, orig); if (e) return e; }
  return { nodes, basis };
}

/** Im Listenpunkt: Code-Spannen (oberste Ebene) mit Tab in der echten Quelle bekommen den Tab zurück (Knoten, Gruppe, raw). */
function codeSpannenZurueck(nodes: PMNode[], basis: InlineBasis, raw: string, idx: number, orig: string[]): { nodes: PMNode[]; basis: InlineBasis; raw: string } | null {
  const ab = abbild(orig, raw);
  if (!ab || ab.r === raw) return null;
  const out = nodes.slice(), gruppen = basis.gruppen.slice();
  let geaendert = false, pos = 0, rp = idx;
  // Knoten-Index zur Inline-Position pos (Textknoten mit Code-Mark genau an dieser Stelle)
  const knotenBei = (p: number) => { let q = 0; for (let i = 0; i < out.length; i++) { if (q === p) return i; q += out[i].nodeSize; if (q > p) return -1; } return -1; };
  for (let g = 0; g < gruppen.length; g++) {
    const gr = gruppen[g];
    const ki = gr.raw.startsWith('`') && gr.n > 0 ? knotenBei(pos) : -1;
    const k = ki >= 0 ? out[ki] : null;
    if (k && k.isText && k.nodeSize === gr.n && k.marks.some(m => m.type.name === 'code') && /  /.test(k.text!)) {
      const a = ab.map[rp], b = ab.map[rp + gr.raw.length];
      const ticks = /^`+/.exec(gr.raw)![0];
      const rr = a >= 0 && b >= 0 ? ab.r.slice(a, b) : '';
      if (rr !== gr.raw && rr.startsWith(ticks) && rr.endsWith(ticks) && rr.length >= 2 * ticks.length) {
        let tx = rr.slice(ticks.length, rr.length - ticks.length).replace(/\n/g, ' ');
        if (/[^ ]/.test(tx) && tx[0] === ' ' && tx[tx.length - 1] === ' ') tx = tx.slice(1, -1);
        if (tx !== k.text && aufweiten(tx) === aufweiten(k.text!)) {
          out[ki] = S.text(tx, k.marks);
          gruppen[g] = { raw: rr, n: tx.length };
          geaendert = true;
        }
      }
    }
    pos += gr.n; rp += gr.raw.length;
  }
  if (!geaendert) return null;
  const src = gruppen.map(x => x.raw).join('');
  return { nodes: out, basis: { gruppen, pre: basis.pre, post: basis.post }, raw: basis.pre + src + basis.post };
}

// Entities: numerische und die Grundnamen werden zu Text; andere benannte bleiben rohes Inline-HTML.
const ENTITY = /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/g;
const NAMEN: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: String.fromCharCode(160) };

function entity(m: RegExpExecArray | RegExpMatchArray): string | null {
  if (m[1] || m[2]) {
    const cp = m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16);
    return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? String.fromCharCode(0xfffd) : String.fromCodePoint(cp);
  }
  return NAMEN[m[3]] ?? null;
}

const TAGMARK: Record<string, string> = { sub: 'sub', sup: 'sup', kbd: 'kbd', mark: 'mark_hl' };

export function inlineNodes(toks: KernToken[], ctx: { links: Links } | Ctx, gruppen: Gruppe[] | null = null): PMNode[] {
  const out: PMNode[] = [];
  inl(toks, [], out, gruppen);
  return out;
}

function groesse(out: PMNode[], from: number): number { let n = 0; for (let i = from; i < out.length; i++) n += out[i].nodeSize; return n; }

function text(s: string, marks: readonly Mark[], out: PMNode[], gruppen: Gruppe[] | null, rawZeichenweise: boolean): void {
  let last = 0;
  const flush = (bis: number) => {
    if (bis <= last) return;
    const teil = s.slice(last, bis);
    out.push(S.text(teil, marks));
    if (gruppen) { if (rawZeichenweise) for (const ch of teil) gruppen.push({ raw: ch, n: ch.length }); }
  };
  for (const m of s.matchAll(ENTITY)) {
    flush(m.index!);
    const ch = entity(m);
    const node = ch ? S.text(ch, marks) : S.node('raw_html_inline', { raw: m[0] }, undefined, marks);
    out.push(node);
    if (gruppen && rawZeichenweise) gruppen.push({ raw: m[0], n: node.nodeSize });
    last = m.index! + m[0].length;
  }
  flush(s.length);
}

function inl(toks: KernToken[], marks: readonly Mark[], out: PMNode[], gruppen: Gruppe[] | null): void {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    const vorher = out.length;
    let raw = t.raw;
    let zeichenweise = false;
    switch (t.type) {
      case 'text':
        if (t.tokens && t.tokens.length && !(t.tokens.length === 1 && t.tokens[0].type === 'text' && !t.tokens[0].tokens)) inl(t.tokens, marks, out, null);
        else { zeichenweise = !!gruppen && t.raw === t.text; text(String(t.text ?? ''), marks, out, zeichenweise ? gruppen : null, true); }
        break;
      case 'escape': out.push(S.text(String(t.text), marks)); break;
      case 'codespan': {
        const ticks = /^`+/.exec(t.raw)?.[0].length ?? 1;
        const s = String(t.text ?? '');
        out.push(s ? S.text(s, S.marks.code.create({ ticks }).addToSet(marks)) : S.node('raw_html_inline', { raw: t.raw }, undefined, marks));
        break;
      }
      case 'em': case 'strong': case 'del': {
        const name = t.type === 'del' ? 'strike' : t.type;
        const marker = t.type === 'strong' ? t.raw.slice(0, 2) : t.type === 'em' ? t.raw[0] : (t.raw.startsWith('~~') ? '~~' : '~');
        const vor = out.length;
        inl(t.tokens || [], S.marks[name].create({ marker }).addToSet(marks), out, null);
        if (out.length === vor) out.push(S.node('raw_html_inline', { raw: t.raw }, undefined, marks));
        break;
      }
      case 'link': {
        const r = t.raw;
        let autolink: false | 'angle' | 'bare' = false, refId: string | null = null, refStyle: string | null = null;
        if (r.startsWith('<')) autolink = 'angle';
        else if (!r.startsWith('[')) autolink = 'bare';
        else if (!r.endsWith(')')) {
          const m = /\]\[([^\]]*)\]$/.exec(r);
          if (m) { refStyle = m[1] ? 'full' : 'collapsed'; refId = m[1] || null; }
          else refStyle = 'shortcut';
          if (!refId) refId = String(t.text ?? '');
        }
        const mark = S.marks.link.create({ href: String(t.href ?? ''), title: (t.title as string) ?? null, refId, refStyle, autolink });
        const vor = out.length;
        if (autolink) out.push(S.text(String(t.text ?? t.href), mark.addToSet(marks)));
        else inl(t.tokens || [], mark.addToSet(marks), out, null);
        if (out.length === vor) out.push(S.node('raw_html_inline', { raw: t.raw }, undefined, marks));
        break;
      }
      case 'image':
        out.push(S.node('image', { src: String(t.href ?? ''), alt: String(t.text ?? ''), title: (t.title as string) ?? null, origRaw: t.raw }, undefined, marks));
        break;
      case 'br': out.push(S.node('hard_break', { style: t.raw.startsWith('\\') ? 'backslash' : 'spaces' }, undefined, marks)); break;
      case 'mathInlineDollar': case 'mathInlineParen': case 'mathInlineDollarPair':
        out.push(S.node('math_inline', { tex: String(t.text), delim: t.type === 'mathInlineDollar' ? '$' : t.type === 'mathInlineParen' ? '\\(' : '$$', origRaw: t.raw }, undefined, marks));
        break;
      case 'html': {
        const r = t.raw;
        if (/^<br\s*\/?>$/i.test(r)) { out.push(S.node('hard_break', { style: 'br' }, undefined, marks)); break; }
        const auf = /^<(sub|sup|kbd|mark)>$/i.exec(r);
        if (auf) {
          let j = i + 1;
          while (j < toks.length && toks[j].type !== 'html') j++;
          if (j < toks.length && j > i + 1 && toks[j].raw.toLowerCase() === '</' + auf[1].toLowerCase() + '>') {
            const vor = out.length;
            inl(toks.slice(i + 1, j), S.marks[TAGMARK[auf[1].toLowerCase()]].create().addToSet(marks), out, null);
            if (out.length > vor) { raw = toks.slice(i, j + 1).map(x => x.raw).join(''); i = j; break; }
            out.length = vor;
          }
        }
        if (/^<img\b/i.test(r)) { out.push(S.node('image', { ...imgAttrs(r), htmlTag: true, origRaw: r }, undefined, marks)); break; }
        out.push(S.node('raw_html_inline', { raw: r }, undefined, marks));
        break;
      }
      default:
        out.push(S.node('raw_html_inline', { raw: t.raw }, undefined, marks));
    }
    if (gruppen && !zeichenweise) gruppen.push({ raw, n: groesse(out, vorher) });
  }
}

/** Attribute eines <img>-Tags (src, alt, title, width, height). */
export function imgAttrs(tag: string): { src: string; alt: string; title: string | null; width: string | null; height: string | null } {
  const a: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g)) a[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
  return { src: a.src ?? '', alt: a.alt ?? '', title: a.title ?? null, width: a.width ?? null, height: a.height ?? null };
}

// ---------------------------------------------------------------- Einstieg

export interface Geparst { doc: PMNode; tok: TokenizeResult; baseline: Baseline | null }

/** norm = LF-Text ohne BOM. Mit meta: Baseline registrieren (Laden); ohne: nur Knoten (Schreib-Prüfer). */
export function parseNorm(norm: string, meta: SourceMeta | null, links?: Links): Geparst {
  let tok: TokenizeResult;
  try { tok = kern().tokenize(norm); }
  catch (e) {
    tok = { src: norm, frontmatter: null, body: norm, tokens: [], links: {} };
    const root: Behaelter = neuerBehaelter();
    const base = meta ? new Baseline(root, norm, meta, null, {}) : null;
    const fb = fallback(norm, 'tokenize: ' + String(e));
    if (base) { const e2: Eintrag = { origNode: fb, raw: norm, sepBefore: '', from: 0, to: norm.length, parent: root, index: 0 }; root.entries.push(e2); base.add(fb, e2); }
    return { doc: S.node('doc', null, [fb]), tok, baseline: base };
  }
  const root = neuerBehaelter();
  const alleLinks = { ...(links || {}), ...tok.links };
  const base = meta ? new Baseline(root, norm, meta, tok.frontmatter, alleLinks) : null;
  const ctx: Ctx = { reg: base, links: alleLinks };
  const off = tok.frontmatter ? tok.frontmatter.length : 0;
  const nodes = bloecke(tok.body, tok.tokens, ctx, root, off);
  if (tok.frontmatter !== null) nodes.unshift(S.node('frontmatter', { raw: tok.frontmatter }));
  return { doc: S.node('doc', null, nodes), tok, baseline: base };
}

/** Blöcke eines Markdown-Stücks (ohne Baseline), z. B. für den Schreib-Prüfer. Kopf erscheint als frontmatter-Knoten. */
export function parseBlocks(md: string, links?: Links): PMNode[] {
  const d = parseNorm(md.replace(/\r\n?/g, '\n'), null, links).doc;
  const out: PMNode[] = [];
  d.forEach(n => out.push(n));
  return out;
}
