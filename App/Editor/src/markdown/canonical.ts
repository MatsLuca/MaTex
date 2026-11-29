// Vergleichsmaßstab canonicalEqual (Neon-Plan 2): gleiche Struktur, gleicher normalisierter Text, gleiche Marks,
// gleiche semantische Attribute, harte Mathe-Prüfung. Ignoriert nur Syntax (ATX/Setext, Marker, Padding, weiche Umbrüche).
import type { Fragment, Node as PMNode } from 'prosemirror-model';
import { parseBlocks } from './parse';

type K = unknown;

function markKey(m: { type: { name: string }; attrs: Record<string, any> }): string {
  if (m.type.name === 'link') return 'link:' + m.attrs.href + '|' + (m.attrs.title ?? '');
  return m.type.name;
}

/** Kanonische Form eines Inline-Inhalts: Segmente [text, marks] bzw. [atom, marks]. */
/** Code-Text in Listenpunkten: marked macht dort aus jedem Tab vier Leerzeichen (Fortsetzungszeilen), der Editor behält
 *  den Tab aus der Datei bzw. den getippten. Beide Lesarten gelten als gleich. */
const codeTabs = (s: string, imPunkt: boolean) => (imPunkt ? s.replace(/\t/g, '    ') : s);

export function canonInline(frag: Fragment, imPunkt = false): K[] {
  type Z = { c: string | null; a: string | null; m: string[] };
  let z: Z[] = [];
  frag.forEach(n => {
    const m = n.marks.map(markKey);
    if (n.isText) for (const ch of n.text!) z.push({ c: ch, a: null, m: m.slice() });
    else z.push({ c: null, a: atomKey(n), m });
  });
  // Code-Spannen: Zeilenumbruch = Leerzeichen; im Listenpunkt Tab = vier Leerzeichen
  for (const x of z) if (x.m.includes('code')) { if (x.c === '\n') x.c = ' '; else if (imPunkt && x.c === '\t') x.c = '    '; }
  // Leerraum an Rändern von strong/em/strike gehört nicht zur Markierung
  for (const name of ['strong', 'em', 'strike']) {
    let i = 0;
    while (i < z.length) {
      if (!z[i].m.includes(name)) { i++; continue; }
      let j = i;
      while (j < z.length && z[j].m.includes(name)) j++;
      let a = i, b = j - 1;
      while (a <= b && z[a].c !== null && /\s/.test(z[a].c!)) { z[a].m = z[a].m.filter(x => x !== name); a++; }
      while (b >= a && z[b].c !== null && /\s/.test(z[b].c!)) { z[b].m = z[b].m.filter(x => x !== name); b--; }
      i = j;
    }
  }
  // weiche Umbrüche und Leerraum um harte Umbrüche
  const raus = new Set<number>();
  for (let i = 0; i < z.length; i++) {
    const istNl = z[i].c === '\n', istBr = z[i].a === 'br';
    if (!istNl && !istBr) continue;
    for (let k = i - 1; k >= 0 && (z[k].c === ' ' || z[k].c === '\t') && !z[k].m.includes('code'); k--) raus.add(k);
    for (let k = i + 1; k < z.length && (z[k].c === ' ' || z[k].c === '\t') && !z[k].m.includes('code'); k++) raus.add(k);
    if (istNl) z[i].c = ' ';
  }
  z = z.filter((_, i) => !raus.has(i));
  // Ränder: Leerraum und harte Umbrüche am Anfang/Ende tragen keine Bedeutung
  const leer = (x: Z) => (x.c !== null && /^[ \t\n]$/.test(x.c) && !x.m.includes('code')) || x.a === 'br';
  while (z.length && leer(z[0])) z.shift();
  while (z.length && leer(z[z.length - 1])) z.pop();
  const out: [string, string, string][] = [];
  for (const x of z) {
    const mk = x.m.slice().sort().join(',');
    const last = out[out.length - 1];
    if (x.c !== null && last && last[0] === 't' && last[2] === mk) last[1] += x.c;
    else out.push(x.c !== null ? ['t', x.c, mk] : ['a', x.a!, mk]);
  }
  return out;
}

function atomKey(n: PMNode): string {
  const a = n.attrs;
  switch (n.type.name) {
    case 'hard_break': return 'br';
    case 'math_inline': return 'm' + a.delim + ':' + String(a.tex).trim();
    case 'image': return 'img:' + JSON.stringify([a.src, a.alt, a.title ?? null, a.width ?? null, a.height ?? null]);
    case 'raw_html_inline': return 'h:' + a.raw;
    default: return n.type.name;
  }
}

const leererAbsatz = (n: PMNode) => n.type.name === 'paragraph' && canonInline(n.content).length === 0;

/** Kanonische Blockfolge (leere Absätze fallen weg). */
export function canonBlocks(nodes: readonly PMNode[], imPunkt = false): K[] {
  const out: K[] = [];
  for (const n of nodes) {
    if (leererAbsatz(n)) continue;
    if (n.type.name === 'raw_markdown_fallback') { out.push(...fallbackKanon(String(n.attrs.raw))); continue; }
    out.push(canonBlock(n, imPunkt));
  }
  return out;
}

// Ein Fallback bedeutet, was sein raw ergibt: dessen Blöcke kanonisch an seiner Stelle (gleiche Lücke = roh vergleichen).
const fbCache = new Map<string, K[]>();
function fallbackKanon(raw: string): K[] {
  let k = fbCache.get(raw);
  if (k) return k;
  fbCache.set(raw, [['fb', raw.replace(/\s+$/, '')]]);
  const bl = parseBlocks(raw);
  k = bl.some(b => b.type.name === 'raw_markdown_fallback' && b.attrs.raw === raw) ? [['fb', raw.replace(/\s+$/, '')]] : canonBlocks(bl);
  if (fbCache.size > 2000) fbCache.clear();
  fbCache.set(raw, k);
  return k;
}

/** Zwei Blöcke, die ohne Leerzeile verschmelzen würden: Absatz/Zitat/Liste + Absatz (faule Fortsetzung), Absatz +
 *  Tabelle/Referenz/Fallback/Trennlinie (Setext)/eingerückter Code. In engen Listen macht die nötige Leerzeile die Liste locker. */
export function brauchtLeerzeile(a: PMNode, b: PMNode): boolean {
  const x = a.type.name, n = b.type.name;
  if (n === 'paragraph' && (x === 'paragraph' || x === 'blockquote')) return true;
  // Zitat + Zitat verschmilzt; nach einer Liste ordnet marked Folgeblöcke ohne Leerzeile dem innersten Punkt zu
  // nach einem Zitat hängt marked Folgezeilen ohne Leerzeile faul ins Zitat, nach einer Liste in den innersten Punkt
  // (Absatz, Zitat, Tabelle, Formel, HTML, eingerückter Code)
  const faul = n === 'paragraph' || n === 'blockquote' || n === 'table' || n === 'math_block' || n === 'raw_html_block' || (n === 'code_block' && b.attrs.fence === 'indented');
  if ((x === 'blockquote' || x === 'bullet_list' || x === 'ordered_list') && faul) return true;
  // zwei eingerückte Code-Blöcke verschmelzen auch über Leerzeilen (siehe Naht-Reparatur im Serializer)
  // HTML-Block (Typ 6/7) und Tabelle enden erst an einer Leerzeile (Folgezeilen würden HTML bzw. Tabellenzeilen)
  if (x === 'raw_html_block' || x === 'table') return true;
  if (x !== 'paragraph') return false;
  // Liste, die keinen Absatz unterbrechen darf: leerer erster Punkt oder Nummer ≠ 1 (sonst Setext oder Fortsetzung)
  if (n === 'bullet_list' || n === 'ordered_list') {
    const li = b.firstChild;
    let leer = true;
    li?.forEach(c => { if (!(c.type.name === 'paragraph' && !c.textContent.trim() && c.childCount <= 1 && (!c.firstChild || c.firstChild.isText))) leer = false; });
    if (leer) return true;
    if (n === 'ordered_list' && Number(b.attrs.start) !== 1) return true;
  }
  // Blockformel direkt nach Absatz: erste Zeile nur aus = oder - wäre eine Setext-Unterstreichung
  const setextFormel = n === 'math_block' && /^[ \t]*[=-]+[ \t]*$/.test(String(b.attrs.tex).split('\n')[0]);
  // (Tabelle darf in marked einen Absatz unterbrechen – ob es passt, entscheidet der Prüfer)
  return n === 'link_def' || n === 'raw_markdown_fallback' || n === 'horizontal_rule' || setextFormel || (n === 'code_block' && b.attrs.fence === 'indented');
}

/** Eng/locker zählt nur, wo Markdown es ausdrücken kann: ein Punkt mit einem Block ist immer eng. */
function eng(n: PMNode): boolean {
  // eng ist nur darstellbar, wenn kein Punkt zwei Blöcke hat, die eine Leerzeile brauchen (die macht die Liste locker)
  if (n.attrs.tight) {
    let ok = true;
    n.forEach(li => { const k = kinder(li).filter(x => !leererAbsatz(x)); for (let i = 1; i < k.length; i++) if (brauchtLeerzeile(k[i - 1], k[i])) ok = false; });
    if (ok) return true;
  }
  // ein einzelner Punkt: marked erkennt locker/eng dort nicht verlässlich (z. B. Tabelle + Absatz) – gilt als eng
  return n.childCount <= 1;
}

function kinder(n: PMNode): PMNode[] { const c: PMNode[] = []; n.forEach(x => c.push(x)); return c; }

export function canonBlock(n: PMNode, imPunkt = false): K {
  const a = n.attrs;
  switch (n.type.name) {
    case 'doc': return ['doc', canonBlocks(kinder(n))];
    case 'frontmatter': return ['fm', a.raw];
    case 'paragraph': return ['p', canonInline(n.content, imPunkt)];
    case 'heading': return ['h', a.level, canonInline(n.content, imPunkt)];
    case 'blockquote': return ['bq', canonBlocks(kinder(n), imPunkt)];
    case 'bullet_list': return ['ul', eng(n), kinder(n).map(c => canonBlock(c, imPunkt))];
    case 'ordered_list': return ['ol', Number(a.start), eng(n), kinder(n).map(c => canonBlock(c, imPunkt))];
    case 'list_item': return ['li', a.checked ?? null, canonBlocks(kinder(n), true)];
    case 'code_block': return ['code', String(a.info || a.lang || '').trim(), codeTabs(n.textContent.replace(/\n+$/, ''), imPunkt)];
    case 'math_block': return ['mb', a.delim, codeTabs(String(a.tex), imPunkt).trim(), a.delim === 'fence' ? String(a.fenceLang || '').toLowerCase() : ''];
    case 'mermaid_block': return ['mm', codeTabs(String(a.code).replace(/\n+$/, ''), imPunkt)];
    case 'horizontal_rule': return ['hr'];
    case 'raw_html_block': return ['html', String(a.raw).replace(/\s+$/, '')];
    case 'link_def': return ['def', String(a.id).replace(/\s+/g, ' ').trim().toLowerCase(), a.href, a.title ?? null];
    case 'raw_markdown_fallback': return ['fb', String(a.raw).replace(/\s+$/, '')];
    case 'table': return ['table', kinder(n).map(r => kinder(r).map(c => [c.type.name === 'table_header', c.attrs.align ?? null, canonInline(c.firstChild ? c.firstChild.content : c.content, imPunkt)]))];
    default: return [n.type.name, n.attrs, n.content.size ? canonBlocks(kinder(n), imPunkt) : null];
  }
}

/** true, wenn beide Blockfolgen (oder Knoten) kanonisch gleich sind. */
export function canonicalEqual(a: PMNode | readonly PMNode[], b: PMNode | readonly PMNode[]): boolean {
  return erstUnterschied(a, b) === null;
}

/** Erste abweichende Stelle (für Diagnose), sonst null. */
export function erstUnterschied(a: PMNode | readonly PMNode[], b: PMNode | readonly PMNode[], nurAnfang = false): { expected: string; actual: string; index: number } | null {
  const ca = Array.isArray(a) ? canonBlocks(a) : [canonBlock(a as PMNode)];
  let cb = Array.isArray(b) ? canonBlocks(b) : [canonBlock(b as PMNode)];
  // mit Nachlauf: nur die ersten Blöcke zählen (der Rest ist Umfeld)
  if (nurAnfang) cb = cb.slice(0, ca.length);
  const n = Math.max(ca.length, cb.length);
  for (let i = 0; i < n; i++) {
    const x = JSON.stringify(ca[i] ?? null), y = JSON.stringify(cb[i] ?? null);
    if (x !== y) {
      let d = 0;
      while (d < x.length && x[d] === y[d]) d++;
      const von = Math.max(0, d - 120);
      return { expected: (von ? '…' : '') + x.slice(von, d + 280), actual: (von ? '…' : '') + y.slice(von, d + 280), index: i };
    }
  }
  return null;
}
