// Inline-Serializer: ProseMirror-Inline → Markdown mit minimalem, kontextabhängigem Escaping.
// Stufen (level): 0/1 knapp, 2 vorsichtig (alle Sonderzeichen), 3 Notfall (numerische Entities). Der Schreib-Prüfer
// entscheidet, welche Stufe gilt; nie wird ungeprüft geschrieben.
import type { Fragment, Mark, Node as PMNode } from 'prosemirror-model';
import { kern } from '../kern';
import { imgAttrs } from './parse';

export type Links = Record<string, { href: string; title?: string | null }>;

export interface InCtx {
  /** 0 Patch · 1 neu erzeugt · 2 zusätzlich * statt _ und ausgeschriebene Links · 3 vorsichtig · 4 Entities */
  level: number;
  /** Escaping für * _ ~ [ ]: knapp (Heuristik), ohneTilde (~ nie), roh (nur Zeilenanfang, Code, Mathe, HTML) */
  esc?: 'knapp' | 'ohneTilde' | 'roh';
  table: boolean;
  heading: boolean;
  links: Links;
  /** In Listenpunkten: marked macht aus Tabs Leerzeichen, daher Tab als Entity. */
  liste?: boolean;
}

const OBJ = String.fromCharCode(0xfffc);
const PUNKT = /[!-\/:-@\[-`{-~]/;
/** Satz- und Symbolzeichen im Sinn der Flankier-Regeln von marked (Unicode P und S). */
const PUNKT_U = /[\p{P}\p{S}]/u;
const isWs = (c: string) => c === '' || c === ' ' || c === '\t' || c === '\n';
const isAlnum = (c: string) => !!c && /[\p{L}\p{N}]/u.test(c);
const EMPH = new Set(['strong', 'em', 'strike']);
const MATH_D = /^\$(?!\s)((?:\\.|[^\$\n\\])+?)(?<![\s\\])\$(?!\d)/;
const MATH_DD = /^\$\$([^\n]+?)\$\$/;
const ENT = /^&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);/;

export const labelNorm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

interface Seg { text: string | null; node: PMNode | null; marks: readonly Mark[] }

// Zeichenweise zerlegen, Leerraum an den Rändern von strong/em/strike-Spannen aus der Markierung schieben, neu gruppieren.
function segmente(frag: Fragment): Seg[] {
  type Z = { ch: string | null; node: PMNode | null; marks: Mark[] };
  const z: Z[] = [];
  frag.forEach(n => {
    if (n.isText) for (const ch of n.text!) z.push({ ch, node: null, marks: n.marks.slice() });
    else z.push({ ch: null, node: n, marks: n.marks.slice() });
  });
  for (const name of EMPH) {
    let i = 0;
    while (i < z.length) {
      const m = z[i].marks.find(x => x.type.name === name);
      if (!m) { i++; continue; }
      let j = i;
      while (j < z.length && z[j].marks.some(x => markGleich(x, m))) j++;
      let a = i, b = j - 1;
      while (a <= b && z[a].ch !== null && isWs(z[a].ch!)) { z[a].marks = z[a].marks.filter(x => !markGleich(x, m)); a++; }
      while (b >= a && z[b].ch !== null && isWs(z[b].ch!)) { z[b].marks = z[b].marks.filter(x => !markGleich(x, m)); b--; }
      i = j;
    }
  }
  const out: Seg[] = [];
  for (const c of z) {
    const last = out[out.length - 1];
    if (c.ch !== null && last && last.text !== null && gleicheMarks(last.marks, c.marks)) last.text += c.ch;
    else out.push(c.ch !== null ? { text: c.ch, node: null, marks: c.marks } : { text: null, node: c.node, marks: c.marks });
  }
  return out;
}

/** Marks gleich im Sinn des Markdowns: Marker-Varianten (** / __) zählen nicht, Link-Ziel und -Titel schon. */
export function markGleich(a: Mark, b: Mark): boolean {
  if (a.type !== b.type) return false;
  if (a.type.name === 'link') return a.attrs.href === b.attrs.href && (a.attrs.title ?? null) === (b.attrs.title ?? null);
  return true;
}

function gleicheMarks(a: readonly Mark[], b: readonly Mark[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!b.some(x => markGleich(x, a[i]))) return false;
  return true;
}
const RANG = ['link', 'strong', 'em', 'strike', 'sub', 'sup', 'kbd', 'mark_hl', 'code'];
const rang = (m: Mark) => RANG.indexOf(m.type.name);
const sortiert = (ms: readonly Mark[]) => ms.slice().sort((x, y) => rang(x) - rang(y));

// ---------------------------------------------------------------- Atome

const bildOk = new WeakMap<PMNode, boolean>();

/** origRaw eines Bildes nur, wenn es noch genau diese Attribute ergibt. */
function bildRawOk(n: PMNode): boolean {
  const raw = n.attrs.origRaw as string | null;
  if (!raw) return false;
  let ok = bildOk.get(n);
  if (ok !== undefined) return ok;
  const a = n.attrs;
  if (a.htmlTag) {
    const b = imgAttrs(raw);
    ok = b.src === a.src && b.alt === a.alt && b.title === a.title && b.width === a.width && b.height === a.height;
  } else {
    let t: any = null;
    try { t = kern().tokenize(raw).tokens[0]?.tokens?.[0]; } catch { t = null; }
    ok = !!t && t.type === 'image' && t.raw === raw && String(t.href) === a.src && String(t.text) === a.alt && (t.title ?? null) === a.title && a.width === null && a.height === null;
  }
  bildOk.set(n, ok);
  return ok;
}

function attrWert(v: string): string { return v.includes('"') ? "'" + v + "'" : '"' + v + '"'; }

function ziel(href: string): string {
  if (href === '') return '<>';
  if (/[\s<>()\\]/.test(href)) return '<' + href.replace(/[<>\\]/g, c => '\\' + c) + '>';
  return href;
}
function titel(t: string | null): string { return t == null ? '' : ' "' + t.replace(/["\\]/g, c => '\\' + c) + '"'; }

function mathRaw(n: PMNode): string {
  const { tex, delim, origRaw } = n.attrs as { tex: string; delim: string; origRaw: string | null };
  if (origRaw) {
    if (delim === '$' && origRaw === '$' + tex + '$') return origRaw;
    const [a, b] = delim === '$$' ? ['$$', '$$'] : delim === '\\(' ? ['\\(', '\\)'] : ['', ''];
    if (a && origRaw.startsWith(a) && origRaw.endsWith(b) && origRaw.slice(a.length, -b.length).trim() === tex.trim()) return origRaw;
  }
  if (delim === '$') return '$' + tex.trim() + '$';
  if (delim === '$$') return '$$' + tex + '$$';
  return '\\(' + tex + '\\)';
}

function atom(n: PMNode, c: InCtx, letzter: boolean): string {
  switch (n.type.name) {
    case 'math_inline': return mathRaw(n);
    case 'hard_break':
      if (letzter) return '';
      if (c.table || c.heading) return '<br>';
      return n.attrs.style === 'backslash' ? '\\\n' : n.attrs.style === 'br' ? '<br>' : '  \n';
    case 'image': {
      if (bildRawOk(n)) return n.attrs.origRaw;
      const a = n.attrs;
      if (a.htmlTag || a.width != null || a.height != null) {
        let s = '<img src=' + attrWert(a.src);
        if (a.alt) s += ' alt=' + attrWert(a.alt);
        if (a.title != null) s += ' title=' + attrWert(a.title);
        if (a.width != null) s += ' width=' + attrWert(a.width);
        if (a.height != null) s += ' height=' + attrWert(a.height);
        return s + '>';
      }
      return '![' + a.alt + '](' + ziel(a.src) + titel(a.title) + ')';
    }
    case 'raw_html_inline': return n.attrs.raw;
    default: return '';
  }
}

// ---------------------------------------------------------------- Text-Escaping

interface Lage {
  out: string; zeilenKopf: boolean; nachDollarMathe: boolean; inLink: boolean; ohneWs?: boolean;
  /** Direkt davor schließt ** / * nach einem Satzzeichen: ein folgender Buchstabe nähme dem Marker das Schließen
   *  ("**a:**b"), daher wird er als Entity geschrieben (für marked dann Satzzeichen). */
  entNaechst?: boolean;
  /** Länge von out nach dem letzten Text-Zeichen (nur dort darf ein Zeichen nachträglich zur Entity werden). */
  textEnde?: number;
}

/** Kann die Tilde an Stelle p mit einer anderen ein Durchgestrichen bilden? (öffnen: danach kein Leerraum; schließen: davor keiner) */
function tildePaar(plain: string, p: number): boolean {
  const auf = (k: number) => k + 1 < plain.length && !isWs(plain[k + 1]);
  const zu = (k: number) => k > 0 && !isWs(plain[k - 1]);
  if (auf(p)) for (let k = p + 1; k < plain.length; k++) if (plain[k] === '~' && zu(k)) return true;
  if (zu(p)) for (let k = p - 1; k >= 0; k--) if (plain[k] === '~' && auf(k)) return true;
  return false;
}

const KONSERVATIV = new Set('\\`*_~[]<>$&|#+-=!:@{}()^"\'.'.split(''));

function escText(s: string, c: InCtx, L: Lage, next: string, plain: string, pos: number, tildes: number, u0 = ''): string {
  let r = '';
  // in Listen wird ein Tab zu &#9; – für das Flankieren von * _ ~ zählt er dann nicht als Leerraum
  const isWs = (ch: string) => ch === '' || ch === ' ' || ch === '\n' || (ch === '\t' && !c.liste);
  const outPrev = () => (r.length ? r[r.length - 1] : L.out.length ? L.out[L.out.length - 1] : '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const prev = i > 0 ? s[i - 1] : outPrev();
    const nx = i + 1 < s.length ? s[i + 1] : next;
    const kopf = L.zeilenKopf;
    const rest = () => plain.slice(pos + i);
    if (ch === '\n' || (L.ohneWs && (ch === ' ' || ch === '\t'))) {
      // Überschrift/Zelle: Umbruch samt Leerraum drumherum wird ein Leerzeichen
      if (c.table || c.heading) {
        if (ch === '\n') {
          r = r.replace(/[ \t]+$/, ''); if (!r.length) L.out = L.out.replace(/[ \t]+$/, '');
          const danach = plain[pos + i + 1] ?? '';
          if (!(danach === ' ' || danach === '\t' || danach === '\n') || i + 1 < s.length) r += ' ';
          L.ohneWs = true;
        }
        L.zeilenKopf = false; continue;
      }
    }
    L.ohneWs = false;
    if (L.entNaechst) {
      L.entNaechst = false;
      if (!isWs(ch) && ch !== '\n' && !PUNKT_U.test(ch)) { const cp = s.codePointAt(i)!; r += '&#' + cp + ';'; L.zeilenKopf = false; L.nachDollarMathe = false; if (cp > 0xffff) i++; continue; }
    }
    if (ch === '\n') {
      // weicher Umbruch: Leerraum davor wäre ein harter Umbruch
      r = r.replace(/[ \t]+$/, '');
      if (!r.length) L.out = L.out.replace(/[ \t]+$/, '');
      const bisher = u0 + L.out + r;
      if (!bisher.length) continue; // Blockanfang: Umbruch trägt nichts
      // Zeile nur aus Leerraum wäre eine Leerzeile (Absatzende): mit Entity sichtbar halten
      if (/\n[ \t]*$/.test(bisher)) r += '&#32;';
      r += '\n'; L.zeilenKopf = true; L.nachDollarMathe = false; continue;
    }
    // Leerraum am Zeilenanfang trägt im Absatz keine Bedeutung (marked entfernt ihn); weglassen hält das Ergebnis stabil
    if ((ch === ' ' || ch === '\t') && kopf) continue;
    L.zeilenKopf = false;
    if (ch === '\t' && c.liste) { r += '&#9;'; L.nachDollarMathe = false; continue; }
    const dollarZiffer = L.nachDollarMathe && i === 0 && /[0-9]/.test(ch);
    L.nachDollarMathe = false;
    if (dollarZiffer) { r += '&#' + ch.charCodeAt(0) + ';'; continue; }
    if (c.level >= 4) {
      if (KONSERVATIV.has(ch) || (ch === '.' && kopfZahl(r, L))) { r += '&#' + ch.charCodeAt(0) + ';'; continue; }
      if (kopf && ch === ' ') continue;
      r += ch; continue;
    }
    const vorsichtig = c.level >= 3;
    const roh = !vorsichtig && c.esc === 'roh', ohneTilde = !vorsichtig && (c.esc === 'ohneTilde' || roh);
    let esc = false;
    switch (ch) {
      case '\\': esc = vorsichtig || PUNKT.test(nx) || nx === '\n' || (kopf && /^\\begin\{/.test(rest())); break;
      case '`': esc = !roh || vorsichtig; break;
      case '*': esc = vorsichtig || kopf || (!roh && !(isWs(prev) && isWs(nx))); break;
      case '_': esc = vorsichtig || kopf || (!roh && !((isAlnum(prev) && isAlnum(nx)) || (isWs(prev) && isWs(nx)))); break;
      case '~': esc = vorsichtig || (!ohneTilde && (prev === '~' || nx === '~' || (tildes > 1 && tildePaar(plain, pos + i)))); break;
      case '[': esc = vorsichtig || L.inLink || (!roh && rest().indexOf(']') > 0) || (roh && /^\[[^\]]*\](?:[([:]|$)/.test(rest())); break;
      case ']': esc = vorsichtig || L.inLink; break;
      case '<': esc = vorsichtig || /[A-Za-z\/!?]/.test(nx); break;
      case '>': esc = vorsichtig || kopf; break;
      case '#': esc = kopf && (isWs(nx) || nx === '#'); break;
      case '-': case '+': case '=':
        esc = kopf && (isWs(nx) || (ch !== '+' && /^([-=])[ \t]*(?:\1[ \t]*)*(?:\n|$)/.test(rest()))); break;
      case '$': esc = vorsichtig || prev === '$' || MATH_D.test(rest()) || MATH_DD.test(rest()) || (kopf && nx === '$'); break;
      case '&': esc = vorsichtig || ENT.test(rest()); break;
      case '|': esc = vorsichtig && !c.table; break;
      // GFM-Autolinks ohne Klammern (https://…, www.…, a@b.de): ein Backslash an der Schlüsselstelle hält sie Text
      case ':': esc = (rest().startsWith('://') && /(?:https?|ftp)$/i.test(vorText(u0, plain, pos + i))); break;
      case '@': esc = (/[A-Za-z0-9._+-]$/.test(vorText(u0, plain, pos + i)) && /[A-Za-z0-9_-]/.test(nx)); break;
      case '.': esc = (isWs(nx) && kopfZahl(r, L)) || (/(?:^|[^A-Za-z0-9])?www$/i.test(vorText(u0, plain, pos + i)) && /[A-Za-z0-9-]/.test(nx)); break;
      case ')': esc = isWs(nx) && kopfZahl(r, L); break;
    }
    if (!esc && kopf && (ch === '*' || ch === '_' || ch === '-') && /^([-*_])[ \t]*(?:\1[ \t]*){2,}(?:\n|$)/.test(rest())) esc = true;
    r += esc ? '\\' + ch : ch;
  }
  return r;
}

/** Klartext unmittelbar vor plain[p] (bei Patches samt Rohtext davor). */
function vorText(u0: string, plain: string, p: number): string {
  return p >= 8 ? plain.slice(p - 8, p) : (u0 + plain.slice(0, p)).slice(-8);
}

/** Steht vor dem aktuellen Zeichen am Zeilenanfang nur eine Zahl (1–9 Ziffern)? Dann wäre ". " / ") " eine Liste. */
function kopfZahl(r: string, L: Lage): boolean {
  const s = L.out + r;
  const zeile = s.slice(s.lastIndexOf('\n') + 1);
  return /^[ \t]*\d{1,9}$/.test(zeile);
}

// ---------------------------------------------------------------- Hauptfunktion

export interface Umfeld { zeilenAnfang: boolean; davor: string; danach: string }

/** Serialisiert einen Inline-Ausschnitt. Umfeld: steht er am Zeilenanfang, was steht davor/danach (für Escaping). */
export function serInline(frag: Fragment, c: InCtx, u: Umfeld): string {
  const segs = segmente(frag);
  const atomText = segs.map((s, i) => (s.node ? atom(s.node, c, isLetzterInhalt(segs, i)) : ''));
  const teile = segs.map((s, i) => (s.text !== null ? s.text : s.node!.type.name === 'math_inline' ? atomText[i] : OBJ));
  const segStart: number[] = [];
  { let p = 0; for (const t of teile) { segStart.push(p); p += t.length; } }
  const plain = teile.join('') + u.danach;
  const tildes = (plain.match(/~/g) || []).length;
  // In ATX-Überschriften und Tabellenzellen gelten keine Zeilenanfangs-Regeln (Liste, Zitat, Überschrift).
  const L: Lage = { out: '', zeilenKopf: u.zeilenAnfang && !c.heading && !c.table, nachDollarMathe: false, inLink: false };
  const offen: Mark[] = [];
  const vorZeichen = () => (L.out.length ? L.out[L.out.length - 1] : u.davor.slice(-1));

  // Wo endet die Spanne von Mark m ab Segment i? (für Marker-Wahl _/* und Autolinks)
  const spanne = (i: number, m: Mark) => { let j = i; while (j < segs.length && segs[j].marks.some(x => markGleich(x, m))) j++; return j; };
  const naechstesZeichen = (j: number) => {
    for (let k = j; k < segs.length; k++) { if (segs[k].text) return segs[k].text![0]; if (segs[k].node) return OBJ; }
    return u.danach[0] ?? '';
  };

  const oeffne = (m: Mark, i: number): string => {
    switch (m.type.name) {
      case 'link': return '[';
      case 'strong': case 'em': {
        let mk = String(m.attrs.marker || (m.type.name === 'strong' ? '**' : '*'));
        if (mk[0] === '_' && (isAlnum(vorZeichen()) || isAlnum(naechstesZeichen(spanne(i, m))) || c.level >= 2)) mk = mk.replace(/_/g, '*');
        // direkt nach einem Marker gleichen Zeichens ("*a****b**") verschmölzen die Läufe: anderes Zeichen nehmen
        const ende = /(?:^|[^\\])([*_])$/.exec(L.out)?.[1];
        if (ende && mk[0] === ende) mk = mk.replace(/[*_]/g, ende === '*' ? '_' : '*');
        (m as any)._mk = mk;
        return mk;
      }
      case 'strike': return c.level >= 3 ? '~~' : String(m.attrs.marker || '~~');
      case 'sub': return '<sub>';
      case 'sup': return '<sup>';
      case 'kbd': return '<kbd>';
      case 'mark_hl': return '<mark>';
      default: return '';
    }
  };
  const schliesse = (m: Mark, linkText: string): string => {
    switch (m.type.name) {
      case 'link': {
        const a = m.attrs;
        const def = a.refId ? c.links[labelNorm(String(a.refId))] : undefined;
        if (def && def.href === a.href && (def.title ?? null) === (a.title ?? null) && c.level < 3) {
          const gleich = labelNorm(linkText) === labelNorm(String(a.refId));
          if (a.refStyle === 'collapsed' && gleich) return '][]';
          if (a.refStyle === 'shortcut' && gleich) return ']';
          return '][' + a.refId + ']';
        }
        return '](' + ziel(a.href) + titel(a.title) + ')';
      }
      case 'strong': case 'em': return (m as any)._mk || String(m.attrs.marker);
      case 'strike': return c.level >= 3 ? '~~' : String(m.attrs.marker || '~~');
      case 'sub': return '</sub>';
      case 'sup': return '</sup>';
      case 'kbd': return '</kbd>';
      case 'mark_hl': return '</mark>';
      default: return '';
    }
  };
  const linkStart: number[] = [];

  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    const ms = sortiert(s.marks.filter(m => m.type.name !== 'code'));
    // offene Marks bleiben offen, solange sie weiter gelten (Reihenfolge der Öffnung, nicht Rang)
    let k = 0;
    while (k < offen.length && ms.some(m => markGleich(m, offen[k]))) k++;
    while (offen.length > k) {
      const m = offen.pop()!;
      const lt = m.type.name === 'link' ? L.out.slice(linkStart.pop()!) : '';
      const vor = L.out.slice(-1);
      L.out += schliesse(m, lt);
      if (m.type.name === 'link') L.inLink = offen.some(x => x.type.name === 'link');
      L.entNaechst = (m.type.name === 'strong' || m.type.name === 'em') && PUNKT_U.test(vor);
    }
    // neue Marks: die am weitesten reichende zuerst öffnen (außen), bei Gleichstand nach Rang
    const neu = ms.filter(m => !offen.some(o => markGleich(o, m))).map(m => ({ m, e: spanne(i, m) })).sort((x, y) => y.e - x.e || rang(x.m) - rang(y.m)).map(x => x.m);
    let geschrieben = false;
    // Autolink: ganze Link-Spanne ist schlichter Text, der genau die Adresse ist
    for (k = 0; k < neu.length; k++) {
      const m = neu[k];
      if (m.type.name === 'link' && m.attrs.autolink && (c.level < 3 || m.attrs.autolink === 'angle')) {
        const j = spanne(i, m);
        const nurText = offen.length === 0 && segs.slice(i, j).every(x => x.text !== null && x.marks.length === 1);
        const t = segs.slice(i, j).map(x => x.text).join('');
        const href = String(m.attrs.href);
        if (nurText && !/[\s<>]/.test(t)) {
          // ohne Klammern nur, wenn danach Leerraum oder Ende folgt (sonst verlängerte GFM den Link)
          const nach = naechstesZeichen(j);
          if (m.attrs.autolink === 'bare' && c.level <= 1 && (nach === '' || nach === ' ' || nach === '\n' || nach === '\t') && (href === t || href === 'http://' + t || href === 'mailto:' + t)) { L.out += t; L.entNaechst = false; L.zeilenKopf = false; i = j - 1; geschrieben = true; break; }
          if ((m.attrs.autolink === 'angle' || (/^[a-z][a-z0-9+.-]{1,31}:/i.test(href) && !/[\\]/.test(t))) && (href === t || href === 'mailto:' + t)) { L.out += '<' + t + '>'; L.entNaechst = false; L.zeilenKopf = false; i = j - 1; geschrieben = true; break; }
        }
      }
      // "a**:b**": vor dem öffnenden Marker ein Buchstabe, dahinter ein Satzzeichen oder Atom → kein Öffnen; das letzte
      // Text-Zeichen davor wird Entity (für marked dann Satzzeichen)
      if ((m.type.name === 'strong' || m.type.name === 'em') && L.out.length && L.textEnde === L.out.length) {
        const nz = naechstesZeichen(i), vz = L.out.slice(-1);
        if (!isWs(vz) && !PUNKT_U.test(vz) && (nz === OBJ || nz === '`' || PUNKT_U.test(nz))) {
          const cp = L.out.codePointAt(L.out.length - 1)!;
          const hi = L.out.length >= 2 ? L.out.codePointAt(L.out.length - 2)! : 0;
          if (hi > 0xffff) L.out = L.out.slice(0, -2) + '&#' + hi + ';';
          else L.out = L.out.slice(0, -1) + '&#' + cp + ';';
        }
      }
      L.out += oeffne(m, i);
      L.entNaechst = false;
      offen.push(m);
      if (m.type.name === 'link') { linkStart.push(L.out.length); L.inLink = true; }
      L.zeilenKopf = false;
    }
    if (geschrieben) continue;
    const code = s.marks.find(m => m.type.name === 'code');
    if (s.node) {
      let t = atomText[i];
      // $$…$$ am Zeilenanfang, danach Zeilenende, wäre eine Blockformel: ein Leerzeichen davor hält sie im Satz
      // (marked rückt Blockanfänge bis zu 3 Leerzeichen aus, daher Entity statt Leerzeichen; der Blockregex sucht bis zur
      // nächsten $$-Zeile, auch weit hinten im Dokument)
      if (L.zeilenKopf && s.node.type.name === 'math_inline' && s.node.attrs.delim === '$$') t = '&#32;' + t;
      // harter Umbruch am Zeilenanfang: "  \n" wäre eine Leerzeile, daher Backslash; ganz am Blockanfang trägt er nichts
      if (s.node.type.name === 'hard_break' && t.endsWith('\n')) {
        if (!L.out.length && !u.davor) t = '';
        else if (L.zeilenKopf || /\n[ \t]*$/.test(u.davor + L.out)) t = '\\\n';
      }
      L.out += t;
      if (t !== '') L.entNaechst = false;
      if (s.node.type.name === 'hard_break' && t.endsWith('\n')) L.zeilenKopf = true;
      else if (t !== '') L.zeilenKopf = false;
      L.nachDollarMathe = s.node.type.name === 'math_inline' && t.endsWith('$');
      continue;
    }
    const text = s.text!;
    if (code) {
      const inhalt = text.replace(/\n/g, ' ');
      const laengste = Math.max(0, ...(inhalt.match(/`+/g) || []).map(x => x.length));
      let n = Math.max(1, Number(code.attrs.ticks) || 1);
      if (n <= laengste) n = laengste + 1;
      while (inhalt.includes('`'.repeat(n)) ) n++;
      // Polster: Backtick am Rand, beidseitiges Leerzeichen, oder Backslash am Ende (marked maskiert sonst \` als Escape)
      const pad = inhalt.startsWith('`') || inhalt.endsWith('`') || inhalt.endsWith('\\') || (/^ .* $/.test(inhalt) && /[^ ]/.test(inhalt)) ? ' ' : '';
      L.out += '`'.repeat(n) + pad + inhalt + pad + '`'.repeat(n);
      L.entNaechst = false;
      L.zeilenKopf = false; L.nachDollarMathe = false;
      continue;
    }
    const next = i + 1 < segs.length ? (gleicheMarks(segs[i + 1].marks, s.marks) ? (segs[i + 1].text?.[0] ?? OBJ) : '*') : (offen.length ? '*' : (u.danach[0] ?? ''));
    L.out += escText(text, c, L, next, plain, segStart[i], tildes, u.davor);
    L.textEnde = L.out.length;
  }
  while (offen.length) {
    const m = offen.pop()!;
    const lt = m.type.name === 'link' ? L.out.slice(linkStart.pop()!) : '';
    L.out += schliesse(m, lt);
  }
  return L.out;
}

function isLetzterInhalt(segs: Seg[], i: number): boolean {
  for (let k = i + 1; k < segs.length; k++) {
    const s = segs[k];
    if (s.node && s.node.type.name !== 'hard_break') return false;
    if (s.text !== null && /\S/.test(s.text)) return false;
  }
  return true;
}
