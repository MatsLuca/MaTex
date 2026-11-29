// Serializer mit dreistufigem Baseline-Patching (Blöcke, Listenpunkte/Tabellenzeilen, Inline-Atome/-Gruppen) und
// Schreib-Prüfer. Unveränderte Knoten geben ihr Original-raw aus; nur Neues wird erzeugt und sofort gegengeprüft.
import type { Fragment, Mark, Node as PMNode } from 'prosemirror-model';
import type { VerifyResult } from '../schema';
import type { Baseline, Behaelter, Eintrag } from './baseline';
import { serInline, labelNorm, type InCtx, type Links } from './inline-out';
import { parseBlocks, ausrichten } from './parse';
import { erstUnterschied, brauchtLeerzeile } from './canonical';

export interface SerOptionen {
  /** 'window' (Standard): jeder neu erzeugte Abschnitt samt Nachbarn; 'full': zusätzlich ganzes Dokument; 'none'. */
  verify?: 'window' | 'full' | 'none';
  /** Start-Stufe 0–3 (Tests). */
  level?: number;
}

export interface SerErgebnis {
  /** LF-normalisiert, ohne BOM. */
  md: string;
  ok: boolean;
  problems: VerifyResult[];
  /** Anzahl neu erzeugter Top-Level-Blöcke. */
  fresh: number;
  /** Stufe je neu erzeugtem Abschnitt. */
  levels: number[];
}

interface Ctx { base: Baseline | null; level: number; used: Set<Eintrag>; links: Links; liste?: boolean; esc?: InCtx['esc']; inl?: number }

/** Versuchsstufen des Schreib-Prüfers, von knapp (Patch, wenig Escaping) bis Notfall (Entities). inl = Inline-Stufe beim
 *  Patchen (unveränderte Inline-Gruppen bleiben raw, nur die Mitte wird vorsichtig bzw. mit Entities geschrieben). */
export const STUFEN: { level: number; esc: InCtx['esc']; inl?: number }[] = [
  { level: 0, esc: 'knapp' }, { level: 0, esc: 'ohneTilde' }, { level: 0, esc: 'roh' }, { level: 0, esc: 'knapp', inl: 3 },
  { level: 1, esc: 'knapp' }, { level: 1, esc: 'ohneTilde' }, { level: 1, esc: 'roh' },
  { level: 2, esc: 'knapp' }, { level: 3, esc: 'knapp' }, { level: 0, esc: 'knapp', inl: 4 }, { level: 4, esc: 'knapp' },
];
/** Index der ersten Stufe, die numerische Entities schreibt (für Statistik/Tests). */
export const ENTITY_STUFE = 9;
const stufe = (ctx: Ctx, s: number): Ctx => ({ ...ctx, level: STUFEN[s].level, esc: STUFEN[s].esc, inl: STUFEN[s].inl });

const typGleich = (h: Eintrag | null, n: PMNode) => (h && h.origNode.type === n.type ? h : null);

// ---------------------------------------------------------------- Folgen und Trennzeichen

interface Plan { node: PMNode; entry: Eintrag | null; local: boolean; sep: string; hint: Eintrag | null; sepGeerbt: boolean }


function leerAbsatz(n: PMNode) { return n.type.name === 'paragraph' && n.content.size === 0; }

/** Ordnet Knoten ihren Einträgen zu und wählt die Trennzeichen (Original, wo Nachbarschaft erhalten ist). */
function plane(nodes: PMNode[], cont: Behaelter | null, ctx: Ctx, defSep: string, leerBehalten: boolean): { plan: Plan[]; lead: string; tail: string } {
  const entries = cont ? cont.entries : [];
  const items: Plan[] = [];
  let erwartet = 0;
  const ident = new Set<Eintrag>();
  if (ctx.base) for (const node of nodes) { const e = ctx.base.map.get(node); if (e) ident.add(e); }
  for (const node of nodes) {
    const e = ctx.base ? ctx.base.lookup(node, cont, erwartet, ctx.used, ident) : null;
    if (!e && leerAbsatz(node) && !(leerBehalten && nodes.length === 1)) continue;
    const local = !!e && e.parent === cont && !ctx.used.has(e);
    if (e) ctx.used.add(e);
    items.push({ node, entry: e, local, sep: defSep, hint: null, sepGeerbt: false });
    if (local) erwartet = e!.index + 1;
  }
  const da = new Set<Eintrag>(items.filter(x => x.local).map(x => x.entry!));
  // neue Knoten nach i bis zum nächsten alten (dieselbe Lücke)
  const danach = (i: number) => { const r: PMNode[] = []; for (let j = i + 1; j < items.length && !items[j].local; j++) r.push(items[j].node); return r; };
  let slot = -1; // Original-Index der vorigen Ausgabe (-1 = Anfang)
  let slotBekannt = true;
  let letzterLokal = -1;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.local) {
      const idx = it.entry!.index;
      let erben = false;
      if (slotBekannt && idx > slot) { erben = true; for (let k = slot + 1; k < idx; k++) if (da.has(entries[k])) { erben = false; break; } }
      // eingefügte neue Blöcke zwischen zwei alten Nachbarn (auch an Stelle ersetzter alter Blöcke, z. B. geteilter Absatz):
      // der hintere behält sein Trennzeichen
      else if (!slotBekannt && letzterLokal < idx) { erben = true; for (let k = letzterLokal + 1; k < idx; k++) if (da.has(entries[k])) { erben = false; break; } }
      if (i === 0) { it.sep = cont ? cont.lead : ''; it.sepGeerbt = true; }
      else if (erben) { it.sep = it.entry!.sepBefore; it.sepGeerbt = true; }
      slot = idx; slotBekannt = true; letzterLokal = idx;
    } else {
      let k = slotBekannt ? slot + 1 : -2;
      let frei = k >= 0 && k < entries.length && !da.has(entries[k]);
      const spaeter = frei ? danach(i) : [];
      // gelöschte Blöcke davor überspringen: der nächste freie Eintrag gleichen Typs ist die alte Fassung dieses Knotens
      // (sonst verlöre z. B. eine bearbeitete Liste nach einem gelöschten Absatz Marker, Einrückung und Trennzeichen) –
      // aber nur über Einträge, die kein späterer neuer Knoten der Lücke beanspruchen kann
      if (frei && !typGleich(entries[k], it.node)) {
        for (let k2 = k + 1; k2 < entries.length && !da.has(entries[k2]); k2++) {
          if (spaeter.some(n => typGleich(entries[k2 - 1], n))) break;
          if (typGleich(entries[k2], it.node)) { k = k2; break; }
        }
      }
      // eingefügter Block vor der bearbeiteten Fassung des alten: der alte Platz gehört dem ähnlicheren späteren Knoten
      if (frei && typGleich(entries[k], it.node) && fremd(it.node, entries[k]) && spaeter.some(n => typGleich(entries[k], n) && aehnlich(n, entries[k]) >= 0.5)) frei = false;
      if (frei) { it.hint = typGleich(entries[k], it.node); }
      if (i === 0) { it.sep = cont ? cont.lead : ''; it.sepGeerbt = true; }
      else if (frei) { it.sep = entries[k].sepBefore; it.sepGeerbt = true; }
      if (frei) { slot = k; slotBekannt = true; } else slotBekannt = false;
      if (it.entry) { /* Duplikat oder fremder Behälter: raw, aber keine Nachbarschaft */ }
    }
  }
  // Zweiter Durchgang: neue Knoten ohne Hinweis bekommen einen freien Eintrag gleichen Typs aus ihrer Lücke (zwischen den
  // alten Nachbarn) – erst der ähnlichste (bearbeitete Fassung), dann der Reihe nach –, auch wenn davor eingefügte Blöcke die
  // Plätze belegt haben (z. B. geteilte Überschrift vor einer bearbeiteten Liste)
  const vergeben = new Set<Eintrag>(items.filter(x => !x.local && x.hint).map(x => x.hint!));
  const indexVon = (x: Plan | undefined) => (x ? (x.local ? x.entry!.index : x.hint ? x.hint.index : -2) : -1);
  for (let i = 0; i < items.length; i++) {
    if (items[i].local) continue;
    let j = i;
    while (j + 1 < items.length && !items[j + 1].local) j++;
    const von = i > 0 ? items[i - 1].entry!.index : -1, bis = j + 1 < items.length ? items[j + 1].entry!.index : entries.length;
    const frei: Eintrag[] = [];
    for (let k = von + 1; k < bis; k++) if (k >= 0 && !da.has(entries[k]) && !vergeben.has(entries[k])) frei.push(entries[k]);
    const nimm = (it: Plan, e: Eintrag, n: number) => {
      it.hint = e; vergeben.add(e); frei.splice(frei.indexOf(e), 1);
      // direkt hinter dem vorigen Block: dessen Naht (Trennzeichen) gehört weiter zu diesem Block
      if (n > 0 && !it.sepGeerbt && indexVon(items[n - 1]) === e.index - 1) { it.sep = e.sepBefore; it.sepGeerbt = true; }
    };
    for (let n = i; n <= j; n++) {
      const it = items[n];
      if (it.hint) continue;
      let best: Eintrag | null = null, wert = 0.5;
      for (const e of frei) { if (!typGleich(e, it.node)) continue; const w = aehnlich(it.node, e); if (w >= wert) { best = e; wert = w; } }
      if (best) nimm(it, best, n);
    }
    for (let n = i; n <= j; n++) {
      const it = items[n];
      if (it.hint) continue;
      const e = frei.find(x => typGleich(x, it.node) && x.index > Math.max(-1, ...items.slice(i, n).map(indexVon)));
      if (e) nimm(it, e, n);
    }
    i = j;
  }
  // Nachbarschaft erhalten: steht vor einem Block (alt oder mit Hinweis) sein Original-Vorgänger, behält er sein Trennzeichen
  for (let i = 1; i < items.length; i++) {
    const it = items[i], e = it.local ? it.entry : it.hint;
    if (!it.sepGeerbt && e && indexVon(items[i - 1]) === e.index - 1) { it.sep = e.sepBefore; it.sepGeerbt = true; }
  }
  return { plan: items, lead: cont ? cont.lead : '', tail: cont ? cont.tail : '' };
}

/** Wie ähnlich ist ein neuer Knoten der alten Fassung (gemeinsamer Anfang + Schluss des Texts, 0–1)? */
function aehnlich(n: PMNode, e: Eintrag): number {
  const a = n.textContent, b = e.origNode.textContent;
  if (!a.length && !b.length) return 1;
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return (p + s) / Math.max(a.length, b.length);
}

/** Neuer Knoten ohne Bezug zur alten Fassung (kein Teil von ihr, < 10 % gemeinsam) – z. B. davor eingefügt. */
function fremd(n: PMNode, e: Eintrag): boolean {
  const a = n.textContent, b = e.origNode.textContent;
  return aehnlich(n, e) < 0.1 && !(a.length && (b.startsWith(a) || b.endsWith(a)));
}

function blockText(p: Plan, ctx: Ctx): string {
  return p.entry ? p.entry.raw : serBlock(p.node, p.hint, ctx);
}

/** Inhalt eines Behälters (Zitat, Listenpunkt) neu zusammensetzen; Kinder mit Eintrag behalten ihr raw. */
function serInnen(n: PMNode, cont: Behaelter | null, ctx: Ctx, defSep: string, leerBehalten = false): string {
  const nodes: PMNode[] = [];
  n.forEach(c => nodes.push(c));
  const { plan, lead } = plane(nodes, cont, ctx, defSep, leerBehalten);
  let s = '';
  let erst = true;
  let vorher: PMNode | null = null, vorherText = '';
  plan.forEach(p => {
    // in Listenpunkten macht marked aus Tabs Leerzeichen: erst wenn Patch und Neu-Erzeugen gescheitert sind (ab Level 2)
    // Blöcke mit Tab neu erzeugen (Tab als Entity)
    const t = p.entry && ctx.liste && ctx.level >= 2 && p.entry.raw.includes('\t') ? serBlock(p.node, p.entry, ctx) : blockText(p, ctx);
    if (!t && !p.entry && p.node.type.name === 'paragraph' && !(leerBehalten && plan.length === 1)) return;
    let sep = erst ? lead : ctx.level >= 3 && !p.local ? defSep : p.sep;
    if (!erst && vorher && !p.sepGeerbt && brauchtLeerzeile(vorher, p.node)) sep = '\n\n';
    const t2 = vorher && !p.entry ? listenTrennung(vorher, p.node, vorherText, t) : t;
    if (!t2 && !p.entry && p.node.type.name === 'paragraph') return;
    s += sep + t2;
    erst = false;
    vorher = p.node; vorherText = t2;
  });
  return s.replace(/\n+$/, '');
}

// ---------------------------------------------------------------- Blöcke

function inCtx(ctx: Ctx, extra: Partial<InCtx> = {}): InCtx {
  return { level: ctx.inl ?? ctx.level, esc: ctx.esc ?? 'knapp', table: false, heading: false, links: ctx.links, liste: !!ctx.liste, ...extra };
}

function marksAt(frag: Fragment, pos: number): readonly Mark[] {
  let p = 0, res: readonly Mark[] = [];
  frag.forEach(n => { if (pos >= p && pos < p + n.nodeSize && res.length === 0) res = n.marks; p += n.nodeSize; });
  return res;
}
function grenzeOk(frag: Fragment, pos: number): boolean {
  if (pos <= 0 || pos >= frag.size) return true;
  const a = marksAt(frag, pos - 1), b = marksAt(frag, pos);
  return !a.some(m => b.some(x => x.eq(m)));
}

/** Inline-Patching: gemeinsamer Anfang/Schluss behält die Original-Gruppen (raw), nur die Mitte wird neu erzeugt. */
function inlinePatch(orig: PMNode, neu: PMNode, hint: Eintrag, ic: InCtx): string | null {
  const basis = hint.inline;
  if (!basis) return null;
  const a = orig.content, b = neu.content;
  const raws = basis.gruppen.map(g => g.raw);
  const start = a.findDiffStart(b);
  if (start == null) return raws.join('');
  const ende = a.findDiffEnd(b);
  let ea = ende ? ende.a : a.size, eb = ende ? ende.b : b.size;
  if (ea < start) { eb += start - ea; ea = start; }
  if (eb < start) { ea += start - eb; eb = start; }
  const cum = [0];
  for (const g of basis.gruppen) cum.push(cum[cum.length - 1] + g.n);
  const delta = b.size - a.size;
  let gp = 0;
  for (let g = 0; g < cum.length; g++) if (cum[g] <= start && grenzeOk(b, cum[g])) gp = g;
  let gq = cum.length - 1;
  for (let g = cum.length - 1; g >= 0; g--) if (cum[g] >= ea && cum[g] + delta >= cum[gp] && grenzeOk(b, cum[g] + delta)) gq = g;
  if (cum[gq] < cum[gp] || cum[gq] + delta < cum[gp]) return null;
  const pre = raws.slice(0, gp).join(''), post = raws.slice(gq).join('');
  const mitte = b.cut(cum[gp], cum[gq] + delta);
  const mid = serInline(mitte, ic, { zeilenAnfang: gp === 0 || pre.endsWith('\n'), davor: pre, danach: post });
  return pre + mid + post;
}

function serAbsatzInhalt(node: PMNode, hint: Eintrag | null, ctx: Ctx, ic: InCtx): { text: string; gepatcht: boolean } {
  if (ctx.level === 0 && hint && hint.inline) {
    const p = inlinePatch(hint.origNode, node, hint, ic);
    if (p !== null) return { text: p, gepatcht: true };
  }
  return { text: serInline(node.content, ic, { zeilenAnfang: true, davor: '', danach: '' }), gepatcht: false };
}

export function serBlock(node: PMNode, hintIn: Eintrag | null, ctx: Ctx): string {
  const hint = ctx.level >= 4 ? null : typGleich(hintIn, node);
  const a = node.attrs;
  switch (node.type.name) {
    case 'paragraph': {
      const r = serAbsatzInhalt(node, hint, ctx, inCtx(ctx));
      const t = r.gepatcht ? hint!.inline!.pre + r.text + hint!.inline!.post : r.text;
      return r.gepatcht ? t : t.replace(/(?:[ \t\n]|&#32;)+$/, '');
    }
    case 'heading': return serHeading(node, hint, ctx);
    case 'blockquote': {
      const innen = serInnen(node, hint?.kids ?? null, ctx, '\n\n');
      // Zeilen-Patch: unveränderte Zeilen behalten ihr Präfix ("> ", ">", verschachtelt, faul)
      if (hint && hint.kids && ctx.level <= 1 && innen) { const z = zeilenPatch(hint, innen, 0, true); if (z !== null) return z; }
      const pfx = hint && /^ {0,3}>(?! )/.test(hint.raw) ? '>' : '> ';
      return innen.split('\n').map(l => (l === '' ? '>' : pfx + l)).join('\n') || '>';
    }
    case 'bullet_list': case 'ordered_list': return serListe(node, hint, ctx);
    case 'code_block': return serCode(node, hint, ctx);
    case 'mermaid_block': return serFence(String(a.code), 'mermaid', String(a.fence), Number(a.fenceLen), hint, 'mermaid_block');
    case 'math_block': return serMathe(node, hint);
    case 'table': return serTabelle(node, hint, ctx);
    case 'horizontal_rule': return String(a.marker || '---');
    case 'raw_html_block': return String(a.raw);
    case 'raw_markdown_fallback': return String(a.raw);
    case 'link_def': {
      const raw = String(a.raw || '');
      if (raw && hint && hint.origNode.attrs.id === a.id && hint.origNode.attrs.href === a.href && hint.origNode.attrs.title === a.title) return raw;
      return '[' + a.id + ']: ' + (/[\s<>]/.test(a.href) || !a.href ? '<' + a.href + '>' : a.href) + (a.title != null ? ' "' + String(a.title).replace(/"/g, '\\"') + '"' : '');
    }
    case 'frontmatter': return String(a.raw);
    default: return '';
  }
}

function serHeading(node: PMNode, hint: Eintrag | null, ctx: Ctx): string {
  const lvl = Number(node.attrs.level) || 1;
  const setext = node.attrs.style === 'setext' && lvl <= 2 && ctx.level < 2;
  const gleicheForm = hint && hint.origNode.attrs.level === lvl && hint.origNode.attrs.style === node.attrs.style;
  const ic = inCtx(ctx, { heading: !setext });
  const r = serAbsatzInhalt(node, gleicheForm ? hint : null, ctx, ic);
  let t = r.text;
  if (r.gepatcht) return hint!.inline!.pre + t + hint!.inline!.post;
  t = t.replace(/[ \t]+$/, '');
  if (setext && t) {
    const unter = hint && gleicheForm ? (/\n([ \t]*[=-]+[ \t]*)$/.exec(hint.raw)?.[1] ?? '') : '';
    return t + '\n' + (unter || (lvl === 1 ? '=' : '-').repeat(Math.max(3, Math.min(t.length, 80))));
  }
  // schließende #-Folge am Ende wäre Syntax
  t = t.replace(/(^|[ \t])(#+)$/, (_, v, h) => v + '\\' + h);
  return '#'.repeat(lvl) + (t ? ' ' + t : '');
}

function zeilenEinruecken(s: string, w: string): string {
  return s.split('\n').map((l, i) => (i === 0 || l === '' ? l : w + l)).join('\n');
}

function visuelleBreite(s: string): number { let w = 0; for (const c of s) w = c === '\t' ? w + 4 - (w % 4) : w + 1; return w; }

function serListe(node: PMNode, hint: Eintrag | null, ctx: Ctx): string {
  const tight = !!node.attrs.tight;
  const ordered = node.type.name === 'ordered_list';
  const defSep = tight ? '\n' : '\n\n';
  const nodes: PMNode[] = [];
  node.forEach(c => nodes.push(c));
  const { plan, lead } = plane(nodes, hint?.kids ?? null, ctx, defSep, false);
  // Einrückung der Liste (verschachtelt in Behältern steht sie meist bei 0)
  const ersteRaw = hint?.kids?.entries[0]?.raw ?? '';
  // (marked legt die Einrückung des ersten Punkts oft ins Trennzeichen davor statt ins raw)
  let einzug = (/^[ \t]*/.exec(ersteRaw)?.[0] || /(?:^|\n)([ \t]*)$/.exec(hint?.kids?.lead ?? '')?.[1]) ?? '';
  // ohne Hinweis (Liste verschoben o. ä.): Einrückung eines unveränderten Punkts übernehmen
  if (!hint) for (const p of plan) if (p.entry) { einzug = /^[ \t]*/.exec(p.entry.raw)![0] || /(?:^|\n)([ \t]*)$/.exec(p.entry.sepBefore)![1]; break; }
  const nums = hint?.kids?.entries.map(e => Number(/^[ \t]*(\d{1,9})/.exec(e.raw)?.[1] ?? NaN)) ?? [];
  const alleGleich = nums.length > 1 && nums.every(n => n === nums[0]);
  let nr: number | null = null;
  let s = '';
  plan.forEach((p, i) => {
    const sep = i === 0 ? lead : ctx.level >= 3 && !p.local ? defSep : p.sep;
    let t: string;
    if (p.entry) t = p.entry.raw;
    else {
      const h = typGleich(p.hint, p.node);
      let marker: string;
      if (ordered) {
        const hn = h ? Number(/^[ \t]*(\d{1,9})/.exec(h.raw)?.[1] ?? NaN) : NaN;
        const n = !isNaN(hn) && ctx.level < 3 ? hn : nr === null ? Number(node.attrs.start) : alleGleich ? nr : nr + 1;
        marker = n + String(node.attrs.delim || '.');
      } else marker = String(node.attrs.marker || '-');
      // Einrückung, die im Trennzeichen davor steht (marked legt sie nicht ins raw des Punkts): zählt für die Inhaltsspalte
      const vorweg = /[ \t]*$/.exec(sep)![0];
      t = serPunkt(p.node, h, ctx, einzug, marker, tight, vorweg);
    }
    const mm = /^[ \t]*(\d{1,9})/.exec(t);
    nr = mm ? Number(mm[1]) : nr === null ? Number(node.attrs.start) : nr + 1;
    s += sep + t;
  });
  return s;
}

function serPunkt(item: PMNode, hint: Eintrag | null, ctx: Ctx, einzug: string, marker: string, tight: boolean, vorweg = ''): string {
  const checked = item.attrs.checked as boolean | null;
  const box = (c: boolean, alt?: string) => (c ? (alt && /\[[xX]\]/.test(alt) ? alt.trim().slice(0, 3) : '[x]') : '[ ]');
  // Schnellweg: nur das Häkchen geändert → nur die Box im Original-raw tauschen
  if (hint && ctx.level <= 1 && item.content.eq(hint.origNode.content)) {
    const m = /^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+)(\[[ xX]\][ \t]*)?/.exec(hint.raw);
    if (m) {
      const kopf = m[1], alt = m[2];
      if (alt && checked !== null) return kopf + box(checked, alt) + alt.slice(3) + hint.raw.slice(m[0].length);
      if (!alt && checked !== null && hint.raw.length > m[0].length) return kopf + box(checked) + ' ' + hint.raw.slice(m[0].length);
      if (alt && checked === null) return kopf + hint.raw.slice(m[0].length);
    }
  }
  let kopf: string;
  const hm = hint && ctx.level < 3 ? /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]*)/.exec(hint.raw) : null;
  if (hm) {
    const abstand = hm[3] && visuelleBreite(hm[3]) <= 4 ? hm[3] : ' ';
    kopf = (hm[1] || (vorweg ? '' : einzug)) + (/\d/.test(hm[2]) === /\d/.test(marker) ? (/\d/.test(marker) ? marker : hm[2]) : marker) + abstand;
  } else kopf = (vorweg ? '' : einzug) + marker + ' ';
  const breite = ' '.repeat(visuelleBreite(vorweg + kopf) - visuelleBreite(vorweg) + vorweg.length);
  let innen = serInnen(item, hint?.kids ?? null, { ...ctx, liste: true }, tight ? '\n' : '\n\n', true);
  // Zeilen-Patch: unveränderte Zeilen des Punkts behalten ihr Original (Einrückung mit Tab, faule Zeilen, Marker)
  if (hint && hint.kids && ctx.level <= 1 && innen && checked === hint.origNode.attrs.checked) {
    const z = zeilenPatch(hint, innen, breite.length);
    if (z !== null) return z;
  }
  // neu geschrieben: Leerraum vor dem ersten Absatz trägt keine Bedeutung, verschöbe aber die Inhaltsspalte des Punkts
  // (marked liest "-\t" als Spalte 1 und legt die Tab-Leerzeichen in den Text)
  if (item.firstChild?.type.name === 'paragraph') innen = innen.replace(/^[ \t]+/, '');
  const boxText = checked === null ? '' : box(checked) + ' ';
  // leerer Aufgabenpunkt: "- [ ]" allein ist für marked keine Aufgabe, ein Entity-Leerzeichen hält die Box
  if (!innen) return checked === null ? kopf.replace(/[ \t]+$/, '') : kopf + boxText + '&#32;';
  // Trennlinie als erster Block: "- ---" wäre selbst eine Trennlinie, also anderes Zeichen als der Marker
  const hr = /^([-*_])[ \t]*(?:\1[ \t]*){2,}(?=\n|$)/.exec(innen);
  // (___ kollidiert mit keinem Marker, auch nicht nach einem späteren Marker-Wechsel - ↔ *)
  let erstes: PMNode | null = null;
  item.forEach(c => { if (!erstes && !(c.type.name === 'paragraph' && !c.textContent.trim() && c.childCount <= 1 && (!c.firstChild || c.firstChild.isText))) erstes = c; });
  if (hr && (erstes as PMNode | null)?.type.name === 'horizontal_rule' && hr[1] !== '_') return kopf + boxText + zeilenEinruecken('___' + innen.slice(hr[0].length), breite);
  return kopf + boxText + zeilenEinruecken(innen, breite);
}

/** Ersetzt im Original-raw eines Listenpunkts bzw. Zitats nur die geänderten Inhaltszeilen. null, wenn sich raw und Inhalt
 *  nicht zeilenweise zuordnen lassen. zitat: Zeilen-Präfixe sind '>' (auch verschachtelt, faule Zeilen ohne). */
function zeilenPatch(hint: Eintrag, innen: string, kopfBreite: number, zitat = false): string | null {
  const kids = hint.kids!;
  // Schluss-Trivia des Behälters (z. B. leere "> "-Zeile am Zitat-Ende) gehört zu beiden Seiten
  const voll = kids.entries.map(e => e.sepBefore + e.raw).join('') + kids.tail;
  const kern = voll.replace(/\n+$/, '');
  if (kern === innen) return hint.raw;
  const rz = hint.raw.split('\n');
  // Schluss so lang, dass die Zeilenzahl zum raw passt (marked zählt den letzten Umbruch mal mit, mal nicht)
  let schluss = voll.slice(kern.length);
  while (schluss && (kern + schluss).split('\n').length > rz.length) schluss = schluss.slice(0, -1);
  const alt = kern + schluss;
  const az = alt.split('\n'), nz = (innen + schluss).split('\n');
  if (rz.length !== az.length) return null;
  // Zuordnung Original-Zeile ↔ Inhaltszeile (marked rechnet Tabs in Leerzeichen um: Vergleich ohne Leerraum-Form)
  const norm = (s: string) => s.replace(/[ \t]+/g, ' ').trim();
  const restOk = (k: number, rest: string) => (zitat ? /^[ >]*$/.test(rest) : k === 0 || /^ *$/.test(rest));
  const passt = (k: number, r: string, a: string) => { const nr = norm(r), na = norm(a); return nr.endsWith(na) && restOk(k, nr.slice(0, nr.length - na.length).trim() ? nr.slice(0, nr.length - na.length) : ''); };
  for (let k = 0; k < rz.length; k++) if (!passt(k, rz[k], az[k])) return null;
  let p = 0;
  while (p < az.length && p < nz.length && az[p] === nz[p]) p++;
  let q = 0;
  while (q < az.length - p && q < nz.length - p && az[az.length - 1 - q] === nz[nz.length - 1 - q]) q++;
  const out = rz.slice(0, p);
  if (nz.length === az.length) {
    // gleiche Zeilenzahl: in jeder geänderten Zeile nur das geänderte Stück ersetzen
    for (let k = p; k < az.length - q; k++) {
      const a = az[k], n = nz[k];
      let s = 0;
      while (s < a.length && s < n.length && a[s] === n[s]) s++;
      // Original-Zeile und Inhaltszeile abgleichen (marked las Tabs als vier Leerzeichen): gemeinsamer Anfang und Schluss
      // bleiben Original-Bytes, nur die Mitte wird ersetzt
      const m = rz[k].endsWith(a) ? null : ausrichten(rz[k], a);
      if (m) {
        let e = 0;
        while (e < a.length - s && e < n.length - s && a[a.length - 1 - e] === n[n.length - 1 - e]) e++;
        let s1 = s, e1 = e;
        while (s1 > 0 && m[s1] < 0) s1--;
        while (e1 > 0 && m[a.length - e1] < 0) e1--;
        if (m[s1] >= 0 && m[a.length - e1] >= 0 && passt(k, rz[k].slice(0, m[s1]), a.slice(0, s1))) {
          out.push(rz[k].slice(0, m[s1]) + n.slice(s1, n.length - e1) + rz[k].slice(m[a.length - e1]));
          continue;
        }
      }
      while (s > 0 && /[ \t]/.test(a[s - 1])) s--;
      const xb = a.slice(s);
      if (!rz[k].endsWith(xb)) return null;
      const rA = rz[k].slice(0, rz[k].length - xb.length);
      if (!passt(k, rA, a.slice(0, s))) return null;
      if (s > 0 && rA.length && /[ \t]/.test(rA[rA.length - 1]) !== /[ \t]/.test(a[s - 1])) return null;
      out.push(rA + n.slice(s));
    }
  } else {
    // Zeilen eingefügt/entfernt: geänderte Original-Zeilen müssen auf ihren Inhalt enden (Tabs als vier Leerzeichen gelesen)
    const pfxLen: number[] = [];
    for (let k = p; k < az.length - q; k++) {
      let l = rz[k].length - az[k].length;
      if (!rz[k].endsWith(az[k])) { const m = ausrichten(rz[k], az[k]); if (!m || m[0] < 0) return null; l = m[0]; }
      if (!restOk(k, rz[k].slice(0, l).replace(/\t/g, ' '))) return null;
      pfxLen[k] = l;
    }
    const pfx = (k: number) => rz[k].slice(0, pfxLen[k]);
    let ein: string, leer: string;
    if (zitat) {
      const ref = p < az.length - q ? pfx(p) : p > 0 ? rz[p - 1].slice(0, rz[p - 1].length - az[p - 1].length) : '';
      ein = ref.includes('>') ? ref : '> ';
      leer = ein.replace(/[ \t]+$/, '') || '>';
    } else {
      // neue Zeilen: Einrückung der ersten geänderten Original-Zeile, wenn sie bis zur Inhaltsspalte reicht
      const ref = p > 0 && p < az.length - q ? pfx(p) : '';
      ein = ref && visuelleBreite(ref) >= kopfBreite ? ref : ' '.repeat(kopfBreite);
      leer = '';
    }
    const eigen = (k: number) => (zitat ? pfx(k).includes('>') : visuelleBreite(pfx(k)) >= kopfBreite);
    // Zuordnung neue ↔ alte Zeilen im geänderten Stück: gleiche Zeilen (längste gemeinsame Folge), dazwischen der Reihe
    // nach; nur zugeordnete Zeilen behalten ihr Präfix, eingefügte bekommen das der Umgebung
    const A = az.slice(p, az.length - q), N = nz.slice(p, nz.length - q);
    const quelle = zuordnen(A, N).map(x => (x < 0 ? -1 : x + p));
    if (p === 0 && N.length) { if (!A.length) return null; quelle[0] = 0; }
    for (let k = p; k < nz.length - q; k++) {
      const src = quelle[k - p];
      if (k === 0) { out.push(pfx(0) + nz[0]); continue; }
      out.push(nz[k] === '' ? leer : (src >= 0 && eigen(src) ? pfx(src) : ein) + nz[k]);
    }
  }
  return out.concat(rz.slice(rz.length - q)).join('\n');
}

/** Zeilen-Zuordnung N → A (Index in A oder -1): längste gemeinsame Folge gleicher Zeilen, die Lücken dazwischen der Reihe
 *  nach gepaart (geänderte Zeilen). */
function zuordnen(A: string[], N: string[]): number[] {
  const out = new Array<number>(N.length).fill(-1);
  if (A.length * N.length > 40000) { for (let k = 0; k < Math.min(A.length, N.length); k++) out[k] = k; return out; }
  const L: number[][] = Array.from({ length: A.length + 1 }, () => new Array<number>(N.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--) for (let j = N.length - 1; j >= 0; j--) L[i][j] = A[i] === N[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const paare: [number, number][] = [];
  let i = 0, j = 0;
  while (i < A.length && j < N.length) {
    if (A[i] === N[j]) { paare.push([i, j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++;
  }
  let ai = 0, nj = 0;
  for (const [a, n] of paare.concat([[A.length, N.length]])) {
    for (let t = 0; ai + t < a && nj + t < n; t++) out[nj + t] = ai + t;
    if (a < A.length) out[n] = a;
    ai = a + 1; nj = n + 1;
  }
  return out;
}

function serCode(node: PMNode, hint: Eintrag | null, ctx: Ctx): string {
  const a = node.attrs;
  const text = node.textContent;
  if (a.fence === 'indented' && text && ctx.level < 4 && !/^\s*$/.test(text.split('\n')[0])) {
    return text.split('\n').map(l => (l === '' ? '' : '    ' + l)).join('\n');
  }
  return serFence(text, String(a.info || a.lang || ''), a.fence === 'indented' ? '```' : String(a.fence), Number(a.fenceLen) || 3, hint, 'code_block');
}

function serFence(text: string, info: string, fence: string, len: number, hint: Eintrag | null, typ: string): string {
  let ch = fence[0] === '~' ? '~' : '`';
  if (ch === '`' && info.includes('`')) ch = '~';
  const laengste = Math.max(0, ...(text.match(new RegExp('^[ \\t]*' + (ch === '`' ? '`' : '~') + '+', 'gm')) || []).map(x => x.trim().length));
  const n = Math.max(3, len, laengste + 1);
  if (hint && hint.origNode.type.name === typ) {
    const zeilen = hint.raw.split('\n');
    const auf = zeilen[0], zu = zeilen[zeilen.length - 1];
    const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(auf), z = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(zu);
    const altInfo = typ === 'mermaid_block' ? 'mermaid' : String(hint.origNode.attrs.info || hint.origNode.attrs.lang || '');
    if (m && z && zeilen.length >= 2 && m[2][0] === z[2][0] && m[2].length > laengste && m[3].trim().split(/\s+/)[0].toLowerCase() === (altInfo.trim().split(/\s+/)[0] || '').toLowerCase() && m[3].trim() === altInfo.trim()) {
      const w = m[1];
      return auf + '\n' + (text ? text.split('\n').map(l => (l === '' ? l : w + l)).join('\n') + '\n' : '') + zu;
    }
  }
  const f = ch.repeat(n);
  return f + info + '\n' + (text ? text + '\n' : '') + f;
}

function serMathe(node: PMNode, hint: Eintrag | null): string {
  const { tex, delim, multiline, fenceLang } = node.attrs as { tex: string; delim: string; multiline: boolean; fenceLang: string | null };
  if (hint && hint.origNode.attrs.delim === delim) {
    const alt = String(hint.origNode.attrs.tex);
    const i = alt ? hint.raw.indexOf(alt) : -1;
    if (i >= 0 && hint.raw.indexOf(alt, i + 1) < 0 && (delim !== 'fence' || hint.origNode.attrs.fenceLang === fenceLang)) {
      return hint.raw.slice(0, i) + tex + hint.raw.slice(i + alt.length);
    }
  }
  switch (delim) {
    case '$$': return multiline ? '$$\n' + tex + '\n$$' : '$$' + tex + '$$';
    case '\\[': return multiline ? '\\[\n' + tex + '\n\\]' : '\\[' + tex + '\\]';
    case 'env': return tex;
    default: return '```' + (fenceLang || 'math') + '\n' + tex + '\n```';
  }
}

function serTabelle(node: PMNode, hint: Eintrag | null, ctx: Ctx): string {
  const rows: PMNode[] = [];
  node.forEach(r => rows.push(r));
  const aligns: (string | null)[] = [];
  rows[0]?.forEach(c => aligns.push(c.attrs.align ?? null));
  const cols = aligns.length;
  const kids = hint?.kids ?? null;
  const origAligns: (string | null)[] = [];
  hint?.origNode.firstChild?.forEach(c => origAligns.push(c.attrs.align ?? null));
  const gleicheSpalten = !!hint && ctx.level < 3 && origAligns.length === cols && origAligns.every((x, i) => x === aligns[i]) && hint.delimLine !== undefined;
  const kopfZeile = hint && kids ? kids.entries[0]?.raw ?? '' : '';
  const rand = !kopfZeile || /^\s*\|/.test(kopfZeile);
  const zelle = (c: PMNode) => {
    const p = c.firstChild;
    // GFM trimmt Zellen mit String.trim, also jedes Unicode-Leerzeichen am Rand (U+00A0, U+2009, U+3000, U+FEFF …):
    // diese als Entity (z. B. nach Löschen der letzten Formel), gewöhnliche Leerzeichen dürfen weg
    const md = p ? serInline(p.content, inCtx(ctx, { table: true }), { zeilenAnfang: true, davor: '', danach: '' })
      .replace(/^[ \t\n]+|[ \t\n]+$/g, '')
      .replace(/^\s+|\s+$/g, m => m.replace(/[^ \t\n]/g, z => z === '\xa0' ? '&nbsp;' : '&#x' + z.charCodeAt(0).toString(16).toUpperCase() + ';')).trim() : '';
    return md.replace(/\|/g, '\\|');
  };
  const zeile = (r: PMNode) => {
    const cs: string[] = [];
    r.forEach(c => cs.push(zelle(c)));
    while (cs.length < cols) cs.push('');
    const innen = cs.map(x => ' ' + x + ' ').join('|');
    return rand ? '|' + innen + '|' : innen.trim() === '' ? '|' + innen + '|' : cs.join(' | ');
  };
  const trenn = gleicheSpalten ? hint!.delimLine! : (rand ? '|' : '') + aligns.map(al => (al === 'left' ? ' :--- ' : al === 'right' ? ' ---: ' : al === 'center' ? ' :---: ' : ' --- ')).join('|') + (rand ? '|' : '');
  const out: string[] = [];
  rows.forEach((r, i) => {
    let t: string | null = null;
    if (gleicheSpalten && kids && ctx.base) {
      const e = ctx.base.lookup(r, kids, i, ctx.used);
      if (e && e.parent === kids && (i === 0) === (e.index === 0)) t = e.raw;
    }
    out.push(t ?? zeile(r));
    if (i === 0) out.push(trenn);
  });
  return out.join('\n');
}

// ---------------------------------------------------------------- Dokument

interface Def { key: string; md: string }

/** Schlüssel von Referenz-Definitionen, die beim Laden als link_def-Block dastanden und jetzt im Dokument fehlen. */
function entfernteDefs(doc: PMNode, base: Baseline | null): Set<string> {
  const weg = new Set<string>();
  if (!base) return weg;
  const lauf = (c: Behaelter | null | undefined) => { if (c) for (const e of c.entries) { if (e.origNode.type.name === 'link_def') weg.add(labelNorm(String(e.origNode.attrs.id))); lauf(e.kids); } };
  lauf(base.root);
  if (!weg.size) return weg;
  doc.descendants(n => { if (n.type.name === 'link_def') weg.delete(labelNorm(String(n.attrs.id))); return !n.isTextblock; });
  return weg;
}

/** Nutzt der Block eine Referenz auf eine dieser Definitionen ([x][id], [id], ![b][id])? */
function nutztRef(n: PMNode, keys: Set<string>): boolean {
  let ja = false;
  n.descendants(c => {
    for (const m of c.marks) if (m.type.name === 'link' && m.attrs.refId && keys.has(labelNorm(String(m.attrs.refId)))) ja = true;
    if (c.type.name === 'image' && c.attrs.origRaw) {
      const r = /\]\s*\[([^\]]*)\]$/.exec(String(c.attrs.origRaw));
      if (r && keys.has(labelNorm(r[1] || String(c.attrs.alt)))) ja = true;
    }
    return !ja;
  });
  return ja;
}

function linksAus(doc: PMNode, base: Baseline | null, weg: Set<string> = new Set()): { links: Links; defs: Def[] } {
  const links: Links = { ...(base?.links || {}) };
  for (const k of weg) delete links[k];
  const defs: Def[] = [];
  const gesehen = new Set<string>();
  doc.descendants(n => {
    if (n.type.name === 'link_def') {
      const key = labelNorm(String(n.attrs.id));
      if (!(key in links)) links[key] = { href: n.attrs.href, title: n.attrs.title };
      if (!gesehen.has(key)) { gesehen.add(key); defs.push({ key, md: serBlock(n, null, { base: null, level: 3, used: new Set(), links: {} }) }); }
    }
    return !n.isTextblock;
  });
  return { links, defs };
}

/** Referenz-Definitionen, die das Fenster nicht selbst enthält (doppelte Definitionen verschluckt marked). Nur nötig, wenn
 *  das Fenster Referenz-Links oder Text mit [ ] enthält – sonst könnte ein offener Block am Ende sie grundlos verschlucken. */
function defsFuer(knoten: PMNode[], defs: Def[]): { text: string; count: number } {
  if (!defs.length) return { text: '', count: 0 };
  let braucht = false;
  for (const k of knoten) k.descendants(n => { if ((n.isText && /[[\]]/.test(n.text!)) || n.marks.some(m => m.type.name === 'link' && m.attrs.refStyle)) braucht = true; return !braucht; });
  if (!braucht) return { text: '', count: 0 };
  const drin = new Set<string>();
  for (const k of knoten) k.descendants(n => { if (n.type.name === 'link_def') drin.add(labelNorm(String(n.attrs.id))); return !n.isTextblock; });
  if (knoten.some(k => k.type.name === 'link_def')) for (const k of knoten) if (k.type.name === 'link_def') drin.add(labelNorm(String(k.attrs.id)));
  const rest = defs.filter(d => !drin.has(d.key));
  return { text: rest.map(d => d.md).join('\n'), count: rest.length };
}

/** Dokument → Markdown (LF, ohne BOM). Zeilenenden/BOM setzt saveMarkdown (index.ts). */
export function serializeDoc(doc: PMNode, base: Baseline | null, opt: SerOptionen = {}): SerErgebnis {
  const startLevel = opt.level ?? 0; // Index in STUFEN
  // gelöschte Referenz-Definition: Blöcke, die sie nutzen, werden ganz neu erzeugt (Links ausgeschrieben)
  const weg = entfernteDefs(doc, base);
  const { links, defs } = linksAus(doc, base, weg);
  const nodes: PMNode[] = [];
  let front: PMNode | null = null;
  doc.forEach((n, _o, i) => { if (i === 0 && n.type.name === 'frontmatter') front = n; else nodes.push(n); });
  const frontRaw = front ? String((front as PMNode).attrs.raw) : '';
  const ctx: Ctx = stufe({ base, level: 0, used: new Set(), links }, startLevel);
  const { plan, lead, tail } = plane(nodes, base?.root ?? null, ctx, '\n\n', true);
  const ohneBasis = new Set<Plan>();
  if (weg.size) for (const p of plan) if (p.entry && nutztRef(p.node, weg)) { ohneBasis.add(p); p.hint = p.entry; p.entry = null; p.local = false; }
  const usedTop = new Set(ctx.used);
  const texts = plan.map(p => (p.entry ? p.entry.raw : ''));
  const geprueft: [number, number][] = [];
  const seps = plan.map(p => p.sep);
  const levels: number[] = [];
  const problems: VerifyResult[] = [];
  let fresh = 0;
  const erzeuge = (k: number, c: Ctx) => {
    texts[k] = ohneBasis.has(plan[k]) ? serBlock(plan[k].node, null, { ...c, base: null, level: Math.max(c.level, 1) }) : serBlock(plan[k].node, plan[k].hint, c);
    // Trennlinie ganz vorn: "---" könnte mit einer späteren "---"-Zeile Front Matter werden
    const vorn = (x: number) => { for (let y = 0; y < x; y++) if (plan[y].entry || plan[y].node.type.name !== 'paragraph' || texts[y]) return false; return true; };
    if (!front && plan[k].node.type.name === 'horizontal_rule' && texts[k].startsWith('-') && vorn(k)) texts[k] = '***';
    // Vorgänger ohne leer gewordene Absätze (die fallen beim Zusammensetzen weg)
    let v = k - 1;
    while (v >= 0 && !plan[v].entry && plan[v].node.type.name === 'paragraph' && !texts[v]) v--;
    if (v >= 0) texts[k] = listenTrennung(plan[v].node, plan[k].node, texts[v], texts[k]);
  };

  const zusammen = (): string => {
    let md = frontRaw + lead;
    let erst = true;
    plan.forEach((p, k) => {
      // frisch erzeugter, leer gewordener Absatz (nur Leerraum) verschwindet samt Trennzeichen
      if (!texts[k] && !p.entry && p.node.type.name === 'paragraph' && plan.length > 1) return;
      md += (erst ? '' : seps[k]) + texts[k];
      erst = false;
    });
    md += plan.length ? (base ? tail : '\n') : '';
    if (!plan.length && base) md = frontRaw + base.root.tail;
    return md;
  };
  // Scheitert ein Fenster, entscheidet das ganze Dokument (marked trennt Blöcke je nach Umfeld anders; das Fenster ist nur
  // die schnelle Vorprüfung). Höchstens drei Ganz-Prüfungen je Speichern (Aufwand bei großen Dateien).
  let ganzVersuche = 0;
  const ganzOk = (): boolean => { if (opt.verify === 'none' || ganzVersuche >= 3) return false; ganzVersuche++; return pruefeGanz(doc, zusammen()).ok; };
  // Erst alle neuen Blöcke knapp erzeugen: jedes Prüffenster sieht so echte Nachbarn, nie leere Platzhalter späterer Läufe
  { const c0: Ctx = { ...stufe(ctx, startLevel), used: new Set(usedTop) }; for (let k = 0; k < plan.length; k++) if (!plan[k].entry) erzeuge(k, c0); }
  const fkV = { frontRaw, front, lead, tail, links, defs };
  // Alte Blöcke, deren neuer Nachbar sonst mit ihnen verschmölze (unvermeidliche Änderung, VERTRAEGE.md):
  // - alte Liste direkt nach einer neuen gleichartigen mit gleichem Marker: anderer Marker
  // - alter eingezäunter Code ohne Schluss-Fence (stand am Dateiende), jetzt mit Folgeblock: Fence schließen
  for (let k = 0; k < plan.length; k++) {
    const p = plan[k];
    if (!p.entry) continue;
    let v = k - 1;
    while (v >= 0 && !plan[v].entry && plan[v].node.type.name === 'paragraph' && !texts[v]) v--;
    if (v >= 0 && !plan[v].entry && texts[k] === p.entry.raw) {
      const t = listenTrennung(plan[v].node, p.node, texts[v], texts[k]);
      // nur wenn sie wirklich verschmölzen (marked trennt gleiche Marker z. B. nach leerem Punkt + Leerzeile selbst)
      if (t !== texts[k] && !(opt.verify !== 'none' && pruefeBereich(plan, texts, seps, v, k, fkV).ok)) { texts[k] = t; if (!/\n[ \t]*\n/.test(seps[k])) seps[k] = '\n\n'; }
    }
    if (k + 1 < plan.length && texts[k] === p.entry.raw && (p.node.type.name === 'code_block' || p.node.type.name === 'mermaid_block' || (p.node.type.name === 'math_block' && p.node.attrs.delim === 'fence'))) {
      const zu = offenerFence(texts[k]);
      if (zu) texts[k] += '\n' + zu;
    }
  }
  // Nähte zweier alter Blöcke (Block dazwischen gelöscht, verschoben): vor den Läufen reparieren, geprüft wird eng (nur die
  // zwei Blöcke samt Nachlauf), damit ein noch ungeprüfter Nachbar die Entscheidung nicht verfälscht; zwei Durchgänge, am
  // Ende prüft jede Naht noch einmal ihr volles Fenster
  const naehte: number[] = [];
  if (opt.verify !== 'none') for (let k = 1; k < plan.length; k++) {
    const a = plan[k - 1], b = plan[k];
    if (!a.entry || !b.entry) continue;
    if (a.local && b.local && b.entry.index === a.entry.index + 1) continue;
    naehte.push(k);
  }
  const fkN = { frontRaw, front, lead, tail, links, defs };
  const repariere = (k: number) => {
    const a = plan[k - 1], b = plan[k];
    let r = pruefeBereich(plan, texts, seps, k - 1, k, fkN);
    if (!r.ok && seps[k] !== '\n\n') { const alt = seps[k]; seps[k] = '\n\n'; r = pruefeBereich(plan, texts, seps, k - 1, k, fkN); if (!r.ok) seps[k] = alt; }
    // zwei eingerückte Code-Blöcke verschmelzen über Leerzeilen hinweg: den zweiten eingezäunt schreiben
    if (!r.ok && a.node.type.name === 'code_block' && b.node.type.name === 'code_block' && b.node.attrs.fence === 'indented') {
      const alt = texts[k]; texts[k] = serBlock(b.node, null, { ...stufe(ctx, STUFEN.length - 1), used: new Set(usedTop) }); seps[k] = '\n\n';
      r = pruefeBereich(plan, texts, seps, k - 1, k, fkN);
      if (!r.ok) texts[k] = alt;
    }
    if (!r.ok && gleicheListe(a.node, b.node) && texts[k] === b.entry!.raw) {
      const alt = texts[k]; texts[k] = markerWechsel(alt, b.node); seps[k] = '\n\n';
      r = pruefeBereich(plan, texts, seps, k - 1, k, fkN);
      if (!r.ok) texts[k] = alt;
    }
    return r.ok;
  };
  const offenN = naehte.filter(k => !repariere(k));
  for (let n = offenN.length - 1; n >= 0; n--) repariere(offenN[n]);
  // Läufe neu erzeugter Blöcke: im Fenster mit Nachbarn prüfen, sonst Stufe erhöhen
  const laeufe: [number, number][] = [];
  for (let a = 0; a < plan.length; a++) {
    if (plan[a].entry) continue;
    let b = a;
    while (b + 1 < plan.length && !plan[b + 1].entry) b++;
    laeufe.push([a, b]);
    fresh += b - a + 1;
    a = b;
  }
  // Trennzeichen vor den Läufen (nach den Naht-Reparaturen): Ausgangspunkt jedes Versuchs, auch im zweiten Durchgang
  const sepsVorher = seps.slice();
  /** Ein Lauf [i, j]: Stufe (-1 = gescheitert, dann steht die knappe erste Fassung) und letzter Befund. */
  const bearbeite = (i: number, j: number, zurueck: boolean): { level: number; befund: VerifyResult } => {
    const origSeps = sepsVorher.slice(i, j + 2);
    let letzter: VerifyResult = { ok: true };
    const fk0 = { frontRaw, front, lead, tail, links, defs };
    // Erst knapp für den ganzen Lauf; scheitert er, nur Blöcke hochstufen, die schon allein scheitern, dann Trennzeichen
    if (opt.verify !== 'none' && j > i) {
      const c0: Ctx = { ...stufe(ctx, startLevel), used: new Set(usedTop) };
      for (let k = i; k <= j; k++) erzeuge(k, c0);
      for (let k = i; k <= j + 1 && k < plan.length; k++) seps[k] = origSeps[k - i];
      let ok = pruefeFenster(plan, texts, seps, i, j, fk0).ok || ganzOk();
      let maxL = startLevel;
      if (!ok) {
        for (let k = i; k <= j; k++) {
          const d = defsFuer([plan[k].node], defs);
          if (pruefe(texts[k], [plan[k].node], links, d.text, d.count).ok) continue;
          for (let L = startLevel + 1; L < STUFEN.length; L++) {
            erzeuge(k, { ...stufe(ctx, L), used: new Set(usedTop) });
            if (pruefe(texts[k], [plan[k].node], links, d.text, d.count).ok) { maxL = Math.max(maxL, L); break; }
          }
        }
        ok = pruefeFenster(plan, texts, seps, i, j, fk0).ok;
        // Nähte einzeln: erst Leerzeile, dann beide Blöcke hochstufen
        if (!ok) {
          for (let k = Math.max(1, i); k <= j + 1 && k < plan.length; k++) {
            if (pruefeBereich(plan, texts, seps, k - 1, k, fk0).ok) continue;
            if (seps[k] !== '\n\n') { const alt = seps[k]; seps[k] = '\n\n'; if (pruefeBereich(plan, texts, seps, k - 1, k, fk0).ok) continue; seps[k] = alt; seps[k] = '\n\n'; }
            // erst nur den hinteren, dann nur den vorderen, dann beide Blöcke hochstufen
            let geheilt = false;
            for (const welche of [[k], [k - 1], [k - 1, k]]) {
              const sicher = welche.map(x => texts[x]);
              for (let L = startLevel + 1; L < STUFEN.length && !geheilt; L++) {
                for (const x of welche) if (x >= i && x <= j) erzeuge(x, { ...stufe(ctx, L), used: new Set(usedTop) });
                if (pruefeBereich(plan, texts, seps, k - 1, k, fk0).ok) { maxL = Math.max(maxL, L); geheilt = true; }
              }
              if (geheilt) break;
              welche.forEach((x, n) => { texts[x] = sicher[n]; });
            }
          }
          ok = pruefeFenster(plan, texts, seps, i, j, fk0).ok;
        }
      }
      if (ok) return { level: maxL, befund: { ok: true } };
    }
    // Ein einzelner neuer Block: scheitert er knapp nur an einer Naht (z. B. alter Absatz danach hinge sonst faul an der
    // neuen Liste), nur dort eine Leerzeile – nicht an beiden Seiten (Bytes außerhalb des Blocks)
    if (opt.verify !== 'none' && j === i) {
      erzeuge(i, { ...stufe(ctx, startLevel), used: new Set(usedTop) });
      for (let k = i; k <= j + 1 && k < plan.length; k++) seps[k] = origSeps[k - i];
      let ok = pruefeFenster(plan, texts, seps, i, j, fk0).ok || ganzOk();
      if (!ok) {
        let geaendert = false;
        for (const k of [i, i + 1]) {
          if (k < 1 || k >= plan.length || seps[k] === '\n\n' || pruefeBereich(plan, texts, seps, k - 1, k, fk0).ok) continue;
          const alt = seps[k]; seps[k] = '\n\n';
          if (pruefeBereich(plan, texts, seps, k - 1, k, fk0).ok) geaendert = true; else seps[k] = alt;
        }
        if (geaendert) ok = pruefeFenster(plan, texts, seps, i, j, fk0).ok;
      }
      if (ok) return { level: startLevel, befund: { ok: true } };
      for (let k = i; k <= j + 1 && k < plan.length; k++) seps[k] = origSeps[k - i];
    }
    // Versuche: (Stufe, Original-Trennzeichen?) – erst knapp mit Original-Leerzeilen, dann Standard-Trennung, dann vorsichtiger
    // Original-Trennzeichen haben Vorrang (Bytes außerhalb des Blocks), dann erst Standard-Trennung
    const versuche: [number, boolean][] = [];
    for (const erben of [true, false]) for (let L = startLevel; L < STUFEN.length; L++) versuche.push([L, erben]);
    for (const [L, erben] of versuche) {
      const c2: Ctx = { ...stufe(ctx, L), used: new Set(usedTop) };
      for (let k = i; k <= j; k++) erzeuge(k, c2);
      for (let k = i; k <= j + 1 && k < plan.length; k++) seps[k] = !erben && k > 0 ? '\n\n' : origSeps[k - i];
      if (opt.verify === 'none') return { level: L, befund: { ok: true } };
      letzter = pruefeFenster(plan, texts, seps, i, j, { frontRaw, front, lead, tail, links, defs });
      if (letzter.ok || (L === startLevel && erben && ganzOk())) return { level: L, befund: { ok: true } };
    }
    // Alles gescheitert: die knappe erste Fassung zurück (das ganze Dokument entscheidet am Ende, siehe ganzOk); bleibt der
    // Befund, ist ok = false und nichts wird geschrieben
    // im ersten Durchgang bleibt der letzte (vorsichtigste) Versuch stehen, damit spätere Läufe einen gültigen Nachbarn sehen
    if (zurueck) {
      const c3: Ctx = { ...stufe(ctx, startLevel), used: new Set(usedTop) };
      for (let k = i; k <= j; k++) erzeuge(k, c3);
      for (let k = i; k <= j + 1 && k < plan.length; k++) seps[k] = origSeps[k - i];
    }
    return { level: -1, befund: letzter };
  };
  const ergebnis = laeufe.map(([i, j]) => bearbeite(i, j, opt.verify === 'none'));
  // Gescheiterte Läufe noch einmal von vorn (knapp zuerst): ihr Fenster sah vielleicht einen späteren Lauf in seiner knappen,
  // noch falschen Fassung (zwei Läufe, deren Fenster sich überlappen). Scheitert es wieder: knappe erste Fassung
  if (opt.verify !== 'none') laeufe.forEach(([i, j], n) => { if (ergebnis[n].level < 0) ergebnis[n] = bearbeite(i, j, true); });
  laeufe.forEach(([i, j], n) => {
    levels.push(ergebnis[n].level);
    if (ergebnis[n].level >= 0) { if (opt.verify !== 'none') geprueft.push([i, j]); } else problems.push(ergebnis[n].befund);
  });
  // Neue Nachbarschaft zweier alter Blöcke (z. B. Block dazwischen gelöscht): Naht prüfen, sonst Leerzeile, sonst Marker wechseln
  // Dokumentanfang mit anderem erstem Block (oder geändertem Kopf): ein --- vorn könnte zum Front Matter werden
  if (opt.verify !== 'none' && plan.length && plan[0].entry && (!(plan[0].local && plan[0].entry.index === 0) || (base && base.frontRaw !== (front ? frontRaw : null)))) {
    const fk = { frontRaw, front, lead, tail, links, defs };
    let r = pruefeFenster(plan, texts, seps, 0, 0, fk);
    if (!r.ok && plan[0].node.type.name === 'horizontal_rule') { const alt = texts[0]; texts[0] = '***'; r = pruefeFenster(plan, texts, seps, 0, 0, fk); if (!r.ok) texts[0] = alt; }
    if (!r.ok) problems.push(r);
  }
  for (const k of naehte) { const r = pruefeFenster(plan, texts, seps, k, k, fkN); if (!r.ok) problems.push(r); }
  // Ein späterer Lauf (oder eine Naht-Reparatur) kann nach der Prüfung eines früheren Laufs etwas geändert haben: frühere Fenster nochmals prüfen
  if (opt.verify !== 'none') for (const [a, b] of geprueft) {
    const r = pruefeFenster(plan, texts, seps, a, b, { frontRaw, front, lead, tail, links, defs });
    if (!r.ok) problems.push(r);
  }
  let md = zusammen();
  // Fenster-Befunde, die das ganze Dokument nicht bestätigt, sind keine (siehe ganzOk)
  if (problems.length && opt.verify !== 'none' && pruefeGanz(doc, md).ok) problems.length = 0;
  if (opt.verify === 'full') {
    const r = pruefeGanz(doc, md);
    if (!r.ok) problems.push(r);
  }
  return { md, ok: problems.length === 0, problems, fresh, levels };
}

/** Eingezäunter Block ohne Schluss-Fence: die Fence-Zeile, die ihn schließt; sonst null. */
function offenerFence(raw: string): string | null {
  const z = raw.split('\n');
  const m = /^( {0,3})(`{3,}|~{3,})/.exec(z[0]);
  if (!m) return null;
  const re = new RegExp('^ {0,3}' + (m[2][0] === '`' ? '`' : '~') + '{' + m[2].length + ',}[ \\t]*$');
  return z.length > 1 && re.test(z[z.length - 1]) ? null : m[1] + m[2];
}

/** Neue Liste direkt nach einer gleichartigen mit gleichem Marker: anderen Marker nehmen, sonst verschmelzen beide. */
function listenTrennung(vorher: PMNode, node: PMNode, vorherText: string, t: string): string {
  if (!gleicheListe(vorher, node)) return t;
  const re = node.type.name === 'bullet_list' ? /^[ \t]*([-*+])/ : /^[ \t]*\d{1,9}([.)])/;
  // erste Zeile = erster Punkt; alle Punkte einer Liste teilen das Zeichen (sonst wären es zwei Listen)
  const a = re.exec(vorherText)?.[1] ?? null, b = re.exec(t)?.[1];
  return a && a === b ? markerWechsel(t, node) : t;
}

/** Zwei Listen gleicher Art, die marked zu einer verschmelzen würde. */
function gleicheListe(a: PMNode, b: PMNode): boolean {
  if (a.type !== b.type) return false;
  if (a.type.name === 'bullet_list') return true;
  return a.type.name === 'ordered_list';
}

/** Zweite von zwei benachbarten Listen bekommt einen anderen Marker (- ↔ *, . ↔ )), damit sie getrennt bleibt. */
function markerWechsel(raw: string, liste: PMNode): string {
  const bullet = liste.type.name === 'bullet_list';
  const alt = bullet ? String(liste.attrs.marker) : String(liste.attrs.delim);
  const neu = bullet ? (alt === '-' ? '*' : '-') : (alt === '.' ? ')' : '.');
  // nur Marker auf Listen-Ebene (gleiche Einrückung wie der erste Punkt)
  const ein = /^[ \t]*/.exec(raw)![0];
  const re = bullet ? new RegExp('^(' + ein + ')[-*+](?=[ \\t]|$)', 'gm') : new RegExp('^(' + ein + '\\d{1,9})[.)](?=[ \\t]|$)', 'gm');
  return raw.replace(re, (_m, p) => p + neu);
}

interface FensterKontext { frontRaw: string; front: PMNode | null; lead: string; tail: string; links: Links; defs: Def[] }

function pruefeFenster(plan: Plan[], texts: string[], seps: string[], i: number, j: number, k: FensterKontext): VerifyResult {
  // zwei Nachbarn je Seite: marked trennt Blöcke abhängig von den Folgezeilen (z. B. "2)" vor "  -")
  return pruefeBereich(plan, texts, seps, Math.max(0, i - 2), Math.min(plan.length - 1, j + 2), k, i);
}

/** Genau die Blöcke von..bis (mit Kopf/Anfang, wenn von = 0; mit Schluss, wenn bis der letzte ist). */
function pruefeBereich(plan: Plan[], texts: string[], seps: string[], von: number, bis: number, k: FensterKontext, i = von): VerifyResult {
  const r = pruefeBereichEinmal(plan, texts, seps, von, bis, k, i);
  // marked schneidet raw je nach Umfeld anders (Lücke → Fallback): dann mit dem ganzen Dokument als Umfeld prüfen
  if (r.ok || von === 0 && bis === plan.length - 1 || !('actual' in r && /"fb"/.test(String(r.actual)))) return r;
  return pruefeBereichEinmal(plan, texts, seps, 0, plan.length - 1, k, i);
}

function pruefeBereichEinmal(plan: Plan[], texts: string[], seps: string[], von: number, bis: number, k: FensterKontext, i = von): VerifyResult {
  // Unveränderter Fallback am Rand, durch Leerzeile getrennt: sein raw steht 1:1 da und kann nichts verschlucken (marked
  // schneidet raw in solchen Fällen je nach Umfeld anders) – er bleibt aus dem Fenster
  const fb = (x: number) => plan[x].node.type.name === 'raw_markdown_fallback' && !!plan[x].entry;
  while (von < bis && fb(von) && /\n[ \t]*\n/.test(seps[von + 1])) von++;
  while (bis > von && fb(bis) && /\n[ \t]*\n/.test(seps[bis])) bis--;
  // mitten im Dokument: führende Leerzeile, damit ein "---" vorn nicht als Front Matter gilt
  let text = von === 0 ? k.frontRaw + k.lead : '\n';
  for (let x = von; x <= bis; x++) text += (x === von ? '' : seps[x]) + texts[x];
  if (bis === plan.length - 1) text += k.tail;
  // Nachlauf: zwei folgende Blöcke als Umfeld (marked trennt Blöcke abhängig von Folgezeilen), verglichen wird nur das Fenster
  let nach = '';
  const nachKnoten: PMNode[] = [];
  for (let x = bis + 1; x <= Math.min(plan.length - 1, bis + 2); x++) { nach += seps[x] + texts[x]; nachKnoten.push(plan[x].node); }
  if (nach && bis + 2 >= plan.length - 1) nach += k.tail;
  const erwartet: PMNode[] = [];
  if (von === 0 && k.front) erwartet.push(k.front);
  for (let x = von; x <= bis; x++) erwartet.push(plan[x].node);
  const d = defsFuer(erwartet.concat(nachKnoten), k.defs);
  return pruefe(text, erwartet, k.links, d.text, d.count, i, nach);
}

/** Schreib-Prüfer: md neu parsen (gleicher Tokenizer) und kanonisch mit den erwarteten Knoten vergleichen. */
export function pruefe(md: string, erwartet: readonly PMNode[], links: Links, defs: string, defCount: number, blockIndex?: number, nachlauf = ''): VerifyResult {
  let ist: PMNode[];
  try {
    const voll = md + nachlauf;
    ist = parseBlocks(defs ? voll + '\n\n' + defs + '\n' : voll, links);
  } catch (e) {
    return { ok: false, reason: 'parse: ' + String(e), outMd: md, blockIndex };
  }
  if (defs) {
    const rest = ist.slice(ist.length - defCount);
    if (rest.length !== defCount || rest.some(n => n.type.name !== 'link_def')) {
      // offener Block am Ende (z. B. Fence) verschluckt die angehängten Definitionen: ohne sie prüfen, wenn keine Referenz-Links
      let ref = false;
      for (const k of erwartet) k.descendants(n => { if (n.marks.some(m => m.type.name === 'link' && m.attrs.refStyle)) ref = true; return !ref; });
      if (!ref) return pruefe(md, erwartet, links, '', 0, blockIndex, nachlauf);
      return { ok: false, reason: 'Referenzen verschluckt', outMd: md, blockIndex };
    }
    ist = ist.slice(0, ist.length - defCount);
  }
  const u = erstUnterschied(erwartet, ist, !!nachlauf);
  return u ? { ok: false, reason: 'Abweichung in Block ' + u.index, outMd: md, expected: u.expected, actual: u.actual, blockIndex } : { ok: true };
}

/** Ganzes Dokument gegenprüfen (Tests, Notbremse vor dem Schreiben). */
export function pruefeGanz(doc: PMNode, md: string): VerifyResult {
  const erwartet: PMNode[] = [];
  doc.forEach(n => erwartet.push(n));
  return pruefe(md, erwartet, {}, '', 0);
}
