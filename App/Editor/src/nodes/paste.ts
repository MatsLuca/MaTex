// Etappe 3C: Einfügen. Fremdes HTML (Web, Word, Google Docs) wird gesäubert und nur über das Schema gelesen,
// Markdown-Text (z. B. aus dem Claude-Chat) als Markdown, ⇧⌘V setzt immer Rohtext ein. Kopieren liefert als Text Markdown.
import { Plugin, PluginKey, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';
import { DOMParser as PMDOMParser, DOMSerializer, Fragment, Slice, type Mark, type Node as PMNode, type ResolvedPos, type TagParseRule } from 'prosemirror-model';
import { schema } from '../schema';
import { kern } from '../kern';
import { loadMarkdown, serializeFresh } from '../markdown';
import { istBildDatei, type BildAblage } from './image';
import { auswahlAusZelle, flachFuerZelle } from './table';

const N = schema.nodes, M = schema.marks;

// ---------------------------------------------------------------- Erkennen

const BLOCK_MD = /^ {0,3}(?:#{1,6}[ \t]|[-*+][ \t]+\S|\d{1,9}[.)][ \t]+\S|>|```|~~~|\$\$|\\\[|\\begin\{|\|.*\|[ \t]*$|(?:-{3,}|\*{3,}|_{3,})[ \t]*$)/m;
const INLINE_MD = /\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|!?\[[^\]\n]+\]\([^)\n]+\)|~~[^~\n]+~~|\\\(.+?\\\)|(?:^|[^\\$\w])\$[^\s$](?:[^$\n]*[^\s$\\])?\$(?![\w$])/;

/** Sieht der Text nach Markdown aus (Struktur oder eindeutige Inline-Auszeichnung)? */
export function istMarkdown(text: string): boolean {
  return BLOCK_MD.test(text) || INLINE_MD.test(text);
}

/** HTML mit Bedeutung (Absätze, Listen, Auszeichnung), nicht nur gefärbte Zeilen wie aus einem Code-Editor. */
export function htmlMitBedeutung(html: string): boolean {
  return /<(p|h[1-6]|li|ul|ol|strong|b|em|i|a|table|blockquote|pre|img|u|s|del|sub|sup)[\s>]/i.test(html) || /data-pm-slice/.test(html);
}

const inZelle = ($p: ResolvedPos) => { for (let d = $p.depth; d > 0; d--) { const t = $p.node(d).type; if (t === N.table_cell || t === N.table_header) return true; } return false; };

// ---------------------------------------------------------------- Markdown-Text → Slice

/** Markdown-Text als Slice für die Stelle $ctx (null = nicht als Markdown lesbar). */
export function markdownSlice(text: string, $ctx: ResolvedPos): Slice | null {
  const t = text.replace(/\r\n?/g, '\n');
  let doc: PMNode;
  try { doc = loadMarkdown(t).doc; } catch { return null; }
  // Eingefügt wird mitten ins Dokument: ein Kopf aus --- … --- ist dort Trennlinie + Text, kein Front Matter.
  // Leerzeile davor verhindert die Erkennung, sonst ginge der Kopf still verloren.
  if (doc.firstChild?.type === N.frontmatter) { try { doc = loadMarkdown('\n' + t).doc; } catch { return null; } }
  const kids: PMNode[] = [];
  doc.forEach(n => { if (n.type !== N.frontmatter) kids.push(n); });
  if (!kids.length) return null;
  if (inZelle($ctx)) {
    // Zelle = genau ein Absatz: nur Inline-Inhalt eines einzelnen Absatzes
    if (kids.length !== 1 || kids[0].type !== N.paragraph) return null;
    return new Slice(Fragment.from(kids[0]), 1, 1);
  }
  const offenA = kids[0].type === N.paragraph ? 1 : 0;
  const offenE = kids[kids.length - 1].type === N.paragraph ? 1 : 0;
  return new Slice(Fragment.fromArray(kids), offenA, offenE);
}

/** Reintext als Slice: Zeilen werden Absätze (in Zellen Leerzeichen), Leerraum bleibt wörtlich. */
export function textSlice(text: string, $ctx: ResolvedPos): Slice {
  const t = text.replace(/\r\n?/g, '\n');
  const marks = $ctx.marks();
  if (inZelle($ctx)) return new Slice(Fragment.from(N.paragraph.create(null, t ? schema.text(t.replace(/\n+/g, ' '), marks) : null)), 1, 1);
  const ps = t.split(/\n+/).map(z => N.paragraph.create(null, z ? schema.text(z, marks) : null));
  return new Slice(Fragment.fromArray(ps), 1, 1);
}

/** Markdown-Slice an der Auswahl einsetzen. Beginnt oder endet er mit einem anderen Block als einem Absatz (Überschrift,
 *  Liste …), zöge ProseMirror diesen in den Textblock unter dem Cursor; dann wird der Textblock dort geteilt und die
 *  Blöcke kommen geschlossen dazwischen. */
export function markdownEinsetzen(state: EditorState, slice: Slice): Transaction {
  const tr = state.tr;
  const { $from } = state.selection;
  if ((slice.openStart > 0 && slice.openEnd > 0) || !$from.parent.isTextblock || inZelle($from)) return tr.replaceSelection(slice);
  tr.deleteSelection();
  const $p = tr.doc.resolve(tr.selection.from);
  const tb = $p.parent;
  let ziel: number;
  if (tb.content.size === 0) {
    // leerer Textblock: durch die Blöcke ersetzen
    tr.replaceWith($p.before(), $p.after(), slice.content);
    return tr;
  } else if ($p.parentOffset === 0) ziel = $p.before();
  else if ($p.parentOffset === tb.content.size) ziel = $p.after();
  else { tr.split($p.pos); ziel = $p.pos + 1; }
  tr.insert(ziel, slice.content);
  return tr;
}

// ---------------------------------------------------------------- Fremdes HTML säubern

const STIL_FETT = /font-weight\s*:\s*(bold|[6-9]00)/i;
const STIL_KURSIV = /font-style\s*:\s*italic/i;
const STIL_DURCH = /text-decoration[^;]*line-through/i;
const STIL_HOCH = /vertical-align\s*:\s*super/i;
const STIL_TIEF = /vertical-align\s*:\s*sub/i;
const NBSP = /\xa0/g;

function wickle(el: Element, tag: string) {
  const w = el.ownerDocument.createElement(tag);
  while (el.firstChild) w.appendChild(el.firstChild);
  el.appendChild(w);
}

function auspacken(el: Element) {
  const p = el.parentNode;
  if (!p) return;
  while (el.firstChild) p.insertBefore(el.firstChild, el);
  p.removeChild(el);
}

/** Word-Listen (MsoListParagraph, mso-list) in echte <ul>/<ol> umbauen. */
function wordListen(body: HTMLElement) {
  const d = body.ownerDocument;
  const istPunkt = (e: Element | null): e is HTMLElement => !!e && e.tagName === 'P' && (/MsoListParagraph/i.test(e.className) || /mso-list\s*:\s*l\d/i.test(e.getAttribute('style') || ''));
  const listenId = (e: Element) => (/mso-list\s*:\s*(l\d+)/i.exec(e.getAttribute('style') || '') || [])[1] || '';
  const erledigt = new Set<Element>();
  for (const p0 of Array.from(body.querySelectorAll('p'))) {
    if (erledigt.has(p0) || !istPunkt(p0)) continue;
    // zusammenhängende Folge von Punkten
    const folge: HTMLElement[] = [];
    let x: Element | null = p0;
    while (istPunkt(x)) { folge.push(x); erledigt.add(x); x = x.nextElementSibling; }
    const stapel: { liste: HTMLElement; ebene: number; nr: boolean }[] = [];
    let id: string | null = null;
    const anker = d.createElement('div');
    p0.parentNode!.insertBefore(anker, p0);
    for (const p of folge) {
      const ebene = +((/level(\d+)/i.exec(p.getAttribute('style') || '') || [])[1] || 1);
      // Aufzählungszeichen: mso-list:Ignore-Span bzw. [if !supportLists]-Bereich (vorher als data-mk-zeichen gemerkt)
      let zeichen = p.getAttribute('data-mk-zeichen') || '';
      p.querySelectorAll('span').forEach(s => { if (/mso-list\s*:\s*Ignore/i.test(s.getAttribute('style') || '')) { zeichen += s.textContent || ''; s.remove(); } });
      const nummeriert = /^\s*(\d+|[a-zA-Z]|[ivxlcIVXLC]+)[.)]/.test(zeichen);
      // andere Word-Liste (l0 → l1): neue Liste
      if (id !== null && listenId(p) !== id) stapel.length = 0;
      id = listenId(p);
      while (stapel.length && stapel[stapel.length - 1].ebene > ebene) stapel.pop();
      // gleiche Ebene, andere Art (Punkte ↔ Nummern): neue Liste daneben
      if (stapel.length && stapel[stapel.length - 1].ebene === ebene && stapel[stapel.length - 1].nr !== nummeriert) stapel.pop();
      let oben = stapel[stapel.length - 1];
      if (!oben || oben.ebene < ebene) {
        const l = d.createElement(nummeriert ? 'ol' : 'ul');
        if (oben) { const li = oben.liste.lastElementChild || oben.liste.appendChild(d.createElement('li')); li.appendChild(l); }
        else anker.appendChild(l);
        stapel.push(oben = { liste: l, ebene, nr: nummeriert });
      }
      const li = d.createElement('li');
      const inhalt = d.createElement('p');
      while (p.firstChild) inhalt.appendChild(p.firstChild);
      li.appendChild(inhalt);
      oben.liste.appendChild(li);
      p.remove();
    }
    auspacken(anker);
  }
}

/** Fremdes HTML säubern: Stile → Auszeichnung, Word-/Docs-Reste weg, keine fremden Attribute. */
export function saeubereHTML(html: string): string {
  if (/data-pm-slice/.test(html)) return html; // aus diesem Editor
  const d = new globalThis.DOMParser().parseFromString(html, 'text/html');
  const body = d.body;
  // Word: [if !supportLists] … [endif] enthält das Aufzählungszeichen – am Absatz merken, dann weg
  const kommentare: Comment[] = [];
  const it = d.createTreeWalker(body, 128 /* SHOW_COMMENT */);
  for (let c = it.nextNode(); c; c = it.nextNode()) kommentare.push(c as Comment);
  for (const c of kommentare) {
    if (/\[if !supportLists\]/i.test(c.data)) {
      let n = c.nextSibling, zeichen = '';
      while (n && !(n.nodeType === 8 && /\[endif\]/i.test((n as Comment).data))) { const w = n.nextSibling; zeichen += n.textContent || ''; n.parentNode!.removeChild(n); n = w; }
      const p = c.parentElement?.closest('p');
      if (p) p.setAttribute('data-mk-zeichen', zeichen.replace(NBSP, ' ').trim());
    }
  }
  for (const c of kommentare) c.parentNode?.removeChild(c);
  body.querySelectorAll('style, script, meta, link, title, xml, template, noscript, object, iframe, br.Apple-interchange-newline').forEach(e => e.remove());
  // Namensraum-Tags aus Word (<o:p>, <v:shape>, <w:…>)
  Array.from(body.getElementsByTagName('*')).forEach(e => { if (e.tagName.includes(':')) { if (/^o:p$/i.test(e.tagName)) auspacken(e); else e.remove(); } });
  // Google Docs: alles in <b style="font-weight:normal" id="docs-internal-guid-…">
  body.querySelectorAll('b[id^="docs-internal-guid"], b[style*="font-weight:normal"], b[style*="font-weight: normal"]').forEach(auspacken);
  wordListen(body);
  // Stile → Auszeichnung
  body.querySelectorAll('span[style], font[style], a[style]').forEach(e => {
    const s = e.getAttribute('style') || '';
    if (STIL_FETT.test(s)) wickle(e, 'strong');
    if (STIL_KURSIV.test(s)) wickle(e, 'em');
    if (STIL_DURCH.test(s)) wickle(e, 's');
    if (STIL_HOCH.test(s)) wickle(e, 'sup');
    else if (STIL_TIEF.test(s)) wickle(e, 'sub');
  });
  // Bilder ohne erreichbare Datei (Word-Zwischenablage, data:, blob:) weglassen
  body.querySelectorAll('img').forEach(img => {
    const src = img.getAttribute('src') || '';
    if (!src || /^(data|blob|file|webkit-fake-url|cid):/i.test(src)) img.remove();
  });
  // Fremde Attribute weg (Klassen, Stile, IDs); erlaubt bleiben Ziel, Bilddaten, Listenstart, Ausrichtung
  // data-mk-*: Atome aus diesem Editor (Kopieren ohne data-pm-slice, wenn die Auswahl mit Text beginnt) –
  // nur mit der Kennung dieses Editors, sonst könnte fremdes HTML beliebige raw-/tex-Werte einschleusen
  const eigen = (e: Element) => e.getAttribute('data-mk-sitzung') === SITZUNG;
  const behalten = new Set(['href', 'title', 'src', 'alt', 'width', 'height', 'start', 'align', 'colspan', 'rowspan', 'type', 'checked']);
  const mk = new Set(['data-mk-node', 'data-mk-attrs', 'data-mk-sitzung']);
  body.querySelectorAll('*').forEach(e => {
    const istEigen = eigen(e);
    for (const a of Array.from(e.attributes)) {
      const ausr = a.name === 'style' && /^T[DH]$/.test(e.tagName) ? /text-align\s*:\s*(left|center|right)/i.exec(a.value) : null;
      if (ausr) e.setAttribute('align', ausr[1].toLowerCase());
      if (!behalten.has(a.name) && !(mk.has(a.name) && istEigen)) e.removeAttribute(a.name);
    }
  });
  // geschützte Leerzeichen (Word, Docs) sind gewöhnliche
  const tw = d.createTreeWalker(body, 4 /* SHOW_TEXT */);
  for (let t = tw.nextNode(); t; t = tw.nextNode()) { const x = t as Text; if (NBSP.test(x.data)) x.data = x.data.replace(NBSP, ' '); NBSP.lastIndex = 0; }
  return body.innerHTML;
}

// ---------------------------------------------------------------- Slice säubern (nach dem Lesen)

/** Bildquelle: relativ oder erlaubtes Schema (http, https, file nur aus dem eigenen Dokument). */
function bildQuelleOk(src: string): boolean {
  if (!src) return false;
  if (/^(data|blob|webkit-fake-url|cid|javascript|vbscript):/i.test(src)) return false;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(src)) return true;
  return kern().safeHref(src) !== null;
}

/** Fremde Bild-Attribute: Breite/Höhe nur nach der Kern-Regel, alt/title nie mit beiden Anführungszeichen
 *  (der Serializer setzt den Wert in " oder ', beides zugleich bräche das Tag auf). */
function bildAttrs(a: PMNode['attrs']): PMNode['attrs'] {
  const w = a.width == null ? null : String(a.width).trim();
  const h = a.height == null ? null : String(a.height).trim();
  const ein = (v: unknown) => (v == null ? v : /"/.test(String(v)) && /'/.test(String(v)) ? String(v).replace(/"/g, '') : v);
  return { ...a, width: w && /^\d+(%|px)?$/.test(w) ? w : null, height: h && /^\d+(px)?$/.test(h) ? h : null,
    alt: ein(a.alt) ?? '', title: ein(a.title) ?? null };
}

const linkOk = (m: Mark) => { const h = String(m.attrs.href ?? ''); return h.startsWith('#') || kern().safeHref(h) !== null; };

/** Links mit verbotenem Ziel und Bilder ohne gültige Quelle entfernen; in Zellen origRaw verwerfen (Pipe-Escaping). */
export function saeubereSlice(slice: Slice, zelle: boolean): Slice {
  const marken = (ms: readonly Mark[]) => ms.filter(m => m.type !== M.link || linkOk(m));
  const knoten = (n: PMNode): PMNode | null => {
    if (n.isText) { const ms = marken(n.marks); return ms.length === n.marks.length ? n : n.mark(ms); }
    if (n.type === N.image && !bildQuelleOk(String(n.attrs.src || ''))) return null;
    let attrs = n.attrs;
    if (n.type === N.image) attrs = bildAttrs(attrs);
    if (zelle && 'origRaw' in attrs && attrs.origRaw) attrs = { ...attrs, origRaw: null };
    const kids: PMNode[] = [];
    n.content.forEach(c => { const k = knoten(c); if (k) kids.push(k); });
    return n.type.create(attrs, Fragment.fromArray(kids), marken(n.marks));
  };
  const kids: PMNode[] = [];
  slice.content.forEach(c => { const k = knoten(c); if (k) kids.push(k); });
  return new Slice(Fragment.fromArray(kids), slice.openStart, slice.openEnd);
}

// ---------------------------------------------------------------- Zwischenablage innerhalb des Editors

/** Kennung dieses Editors (über Fenster hinweg gleich, für Seiten unbekannt): nur damit markierte Atome werden beim
 *  Einfügen mit ihren Attributen gelesen. */
const SITZUNG: string = (() => {
  const neu = () => { const a = new Uint32Array(4); globalThis.crypto.getRandomValues(a); return Array.from(a, x => x.toString(36)).join(''); };
  try {
    let k = globalThis.localStorage?.getItem('matexZwischenablage');
    if (!k) { k = neu(); globalThis.localStorage?.setItem('matexZwischenablage', k); }
    return k;
  } catch { return neu(); }
})();

/** Atomare Knoten tragen ihre Attribute beim Kopieren mit (sonst gingen Formel, HTML, Bildbreite verloren). */
const MIT_ATTRS = ['math_inline', 'math_block', 'mermaid_block', 'raw_html_block', 'raw_html_inline', 'link_def', 'raw_markdown_fallback', 'image', 'hard_break'];

function sichtText(n: PMNode): string {
  const a = n.attrs;
  switch (n.type.name) {
    case 'math_inline': return '$' + a.tex + '$';
    case 'math_block': return '$$' + a.tex + '$$';
    case 'mermaid_block': return String(a.code);
    default: return '';
  }
}

function zwischenablageSerializer(): DOMSerializer {
  const basis = DOMSerializer.fromSchema(schema);
  const nodes = { ...basis.nodes };
  for (const name of MIT_ATTRS) {
    const t = schema.nodes[name];
    nodes[name] = (n: PMNode) => {
      const e = document.createElement(name === 'image' ? 'img' : name === 'hard_break' ? 'br' : t.isInline ? 'span' : 'div');
      e.setAttribute('data-mk-node', name);
      e.setAttribute('data-mk-attrs', JSON.stringify(n.attrs));
      e.setAttribute('data-mk-sitzung', SITZUNG);
      if (name === 'image') { e.setAttribute('src', String(n.attrs.src)); e.setAttribute('alt', String(n.attrs.alt || '')); }
      else if (name !== 'hard_break') e.textContent = sichtText(n);
      return e;
    };
  }
  return new DOMSerializer(nodes, basis.marks);
}

function zwischenablageParser(): PMDOMParser {
  const regeln: TagParseRule[] = MIT_ATTRS.map(name => ({
    tag: '[data-mk-node="' + name + '"]', node: name, priority: 80,
    // fremde Kennung: Regel greift nicht (gilt auch für HTML mit gefälschtem data-pm-slice, das nicht gesäubert wird)
    getAttrs: (d: HTMLElement) => {
      if (d.getAttribute('data-mk-sitzung') !== SITZUNG) return false;
      try { return JSON.parse(d.getAttribute('data-mk-attrs') || '{}'); } catch { return false; }
    },
  }));
  const basis = PMDOMParser.fromSchema(schema);
  return new PMDOMParser(schema, [...regeln, ...basis.rules]);
}

/** Kopierte Auswahl als Markdown-Text (für andere Programme, die Quelle, Chats). */
export function alsMarkdown(slice: Slice): string {
  try {
    let content = slice.content;
    if (content.firstChild && content.firstChild.isInline) content = Fragment.from(N.paragraph.create(null, content));
    const doc = N.doc.createChecked(null, content);
    return serializeFresh(doc, { verify: 'none' }).md.replace(/\n+$/, '');
  } catch {
    return slice.content.textBetween(0, slice.content.size, '\n\n');
  }
}

// ---------------------------------------------------------------- Rohtext (⇧⌘V)

/** Rohtext einsetzen: nichts wird als Markdown oder HTML gelesen. Zeilen werden Absätze, in Zellen Leerzeichen. */
export function rohEinsetzen(text: string): Command {
  return (state: EditorState, dispatch) => {
    if (!dispatch) return true;
    const t = text.replace(/\r\n?/g, '\n');
    const { $from } = state.selection;
    if ($from.parent.type.spec.code) { dispatch(state.tr.insertText(t).scrollIntoView()); return true; }
    const zelle = inZelle($from);
    const zeilen = zelle ? [t.replace(/\n+/g, ' ')] : t.split('\n');
    const marks = state.storedMarks || $from.marks();
    if (zeilen.length === 1 && $from.parent.inlineContent) { dispatch(state.tr.insertText(zeilen[0]).scrollIntoView()); return true; }
    const ps = zeilen.map(z => N.paragraph.create(null, z ? schema.text(z, $from.parent.inlineContent ? marks : null) : null));
    dispatch(state.tr.replaceSelection(new Slice(Fragment.fromArray(ps), 1, 1)).scrollIntoView());
    return true;
  };
}

// ---------------------------------------------------------------- Plugin

export function einfuegen(bild: BildAblage, darf: () => boolean): Plugin {
  return new Plugin({
    key: new PluginKey('einfuegen'),
    props: {
      clipboardSerializer: zwischenablageSerializer(),
      clipboardParser: zwischenablageParser(),
      clipboardTextSerializer: (slice: Slice) => alsMarkdown(slice),
      transformPastedHTML: (html: string) => saeubereHTML(html),
      // Ein Ende in einer Zelle: Eingefügtes landet dort (Auswahl über den Tabellenrand), also wie in einer Zelle säubern
      transformPasted: (slice: Slice, view: EditorView) => saeubereSlice(slice, inZelle(view.state.selection.$from) || inZelle(view.state.selection.$to)),
      clipboardTextParser(text: string, $ctx: ResolvedPos, plain: boolean) {
        return (!plain && istMarkdown(text) && markdownSlice(text, $ctx)) || textSlice(text, $ctx);
      },
      handlePaste(view: EditorView, e: ClipboardEvent) {
        const cd = e.clipboardData;
        if (!cd || !darf()) return false;
        const html = cd.getData('text/html') || '';
        const text = cd.getData('text/plain') || '';
        // Bildschirmfoto/Bild in der Zwischenablage (ohne Text): ablegen statt einfügen
        const dateien = Array.from(cd.files || []).filter(istBildDatei);
        const htmlText = html ? html.replace(/<[^>]*>/g, '').replace(/&nbsp;|\s/g, '') : '';
        if (dateien.length && !text.trim() && !htmlText) {
          const { from, to } = view.state.selection;
          if (to > from) view.dispatch(auswahlAusZelle(view.state) ?? view.state.tr.deleteSelection());
          bild.ablegen(view, dateien, view.state.selection.from);
          return true;
        }
        // Markdown-Text (ohne HTML, oder HTML ohne Bedeutung wie aus einem Code-Editor): als Markdown einsetzen
        const $f = view.state.selection.$from;
        // Auswahl über den Tabellenrand: Zellen leeren, Markdown flach in die Zelle (Zeilen, Spalten, Ausrichtung bleiben)
        const geteilt = auswahlAusZelle(view.state);
        if (geteilt) {
          if (!text || (html && htmlMitBedeutung(html))) return false; // HTML: gfmSchutz
          // gelesen wie in der Zelle (beide Richtungen gleich): ein Absatz als Markdown, sonst Text
          const $c = inZelle($f) ? $f : view.state.selection.$to;
          const s = (istMarkdown(text) && markdownSlice(text, $c)) || textSlice(text, $c);
          view.dispatch(geteilt.replaceSelection(flachFuerZelle(saeubereSlice(s, true))).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'));
          return true;
        }
        if (text && !$f.parent.type.spec.code && (!html || !htmlMitBedeutung(html)) && istMarkdown(text)) {
          const s = markdownSlice(text, $f);
          if (s) { view.dispatch(markdownEinsetzen(view.state, saeubereSlice(s, inZelle($f))).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste')); return true; }
        }
        return false;
      },
    },
  });
}
