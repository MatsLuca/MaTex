// Etappe 3C: Front Matter, rohes HTML und Fallback-Blöcke als Ansicht mit Quellfeld.
// Das Feld schreibt bei jeder Eingabe live in ProseMirror (ein Undo-Stapel, Neon-Plan 5); beim Schließen wird der
// Text neu gelesen: bleibt er derselbe Knotentyp, ändert sich nur raw, sonst ersetzen ihn die gelesenen Blöcke.
import { Plugin, PluginKey, NodeSelection, Selection } from 'prosemirror-state';
import type { EditorView, NodeView, NodeViewConstructor } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';
import { schema } from '../schema';
import { kern } from '../kern';
import { parseBlocks } from '../markdown';
import { aufloesen, type AnsichtUmfeld } from '../editor/ansichten';

const N = schema.nodes;
const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const ohneTipphilfen = (e: HTMLElement) => { e.setAttribute('spellcheck', 'false'); e.setAttribute('autocorrect', 'off'); e.setAttribute('autocapitalize', 'off'); e.setAttribute('autocomplete', 'off'); };

/** Feld mit Esc verlassen (erste Probe): Cursor hinter den Block, wie bei Formel- und Mermaid-Feld. */
function hinterBlock(view: EditorView, pos: number | undefined) {
  view.focus();
  const n = pos === undefined ? null : view.state.doc.nodeAt(pos);
  if (pos === undefined || !n) return;
  view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos + n.nodeSize), 1)).scrollIntoView());
}

/** Knoten mit Quellfeld. */
export const OPAK = new Set(['frontmatter', 'raw_html_block', 'raw_markdown_fallback']);

// Offene Felder je Editor, damit flushMarkdown sie vor dem Speichern abschließen kann.
const offeneFelder = new WeakMap<EditorView, Set<() => void>>();
const oeffner = new WeakMap<HTMLElement, () => void>();

/** Alle offenen Quellfelder abschließen (vor ⌘S, ⌘E, Abholen). */
export function felderAbschliessen(view: EditorView) {
  const s = offeneFelder.get(view);
  if (s) for (const f of [...s]) f();
}

// ---------------------------------------------------------------- Front Matter: raw ↔ Feldtext

/** Front Matter zerlegen: Kopfzeile, Inhalt (ohne Schlusszeilenumbruch), Fuß ab der schließenden ---. */
export function frontTeile(raw: string): { kopf: string; inhalt: string; fuss: string } {
  const nl = raw.indexOf('\n');
  const kopf = nl < 0 ? raw : raw.slice(0, nl + 1);
  const rest = raw.slice(kopf.length);
  const zeilen = rest.split('\n');
  // schließende Zeile: letzte, die nur aus --- besteht
  let off = rest.length, acc = 0, schluss = -1;
  for (let i = 0; i < zeilen.length; i++) { if (/^---[ \t]*$/.test(zeilen[i])) schluss = acc; acc += zeilen[i].length + 1; }
  if (schluss >= 0) off = schluss;
  let inhalt = rest.slice(0, off);
  if (inhalt.endsWith('\n')) inhalt = inhalt.slice(0, -1);
  return { kopf, inhalt, fuss: rest.slice(off) };
}

/** Neues raw aus Feldtext; null, wenn es kein gültiges Front Matter mehr wäre. */
export function frontAusFeld(alt: string, feld: string): string | null {
  const t = frontTeile(alt);
  const inhalt = feld.replace(/\r\n?/g, '\n');
  if (/^---[ \t]*$/m.test(inhalt)) return null;
  const raw = t.kopf + (inhalt ? inhalt + '\n' : '') + t.fuss;
  try { if (kern().tokenize(raw).frontmatter !== raw) return null; } catch { return null; }
  return raw;
}

// ---------------------------------------------------------------- Quelltext eines Blocks neu lesen

/** Feldtext eines HTML-/Fallback-Blocks übernehmen: gleicher Typ → nur raw, sonst durch die gelesenen Blöcke ersetzen. */
export function quelleUebernehmen(view: EditorView, pos: number, text: string): void {
  const node = view.state.doc.nodeAt(pos);
  if (!node) return;
  const t = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '');
  const tr = view.state.tr;
  if (!t.trim()) {
    // leer: Block weg; einziger Block → leerer Absatz
    const $p = view.state.doc.resolve(pos);
    if ($p.parent.childCount === 1) tr.replaceWith(pos, pos + node.nodeSize, N.paragraph.create());
    else tr.delete(pos, pos + node.nodeSize);
    view.dispatch(tr);
    return;
  }
  let kids: PMNode[] = [];
  try { kids = parseBlocks(t); } catch { kids = []; }
  // Feldtext steht mitten im Dokument: --- … --- am Anfang ist dort Trennlinie + Text, kein Front Matter
  // (Leerzeile davor verhindert die Erkennung, sonst ginge der Text still verloren)
  if (kids[0]?.type === N.frontmatter) { try { kids = parseBlocks('\n' + t); } catch { kids = []; } }
  kids = kids.filter(k => k.type !== N.frontmatter);
  if (kids.length === 1 && kids[0].type === node.type) {
    const raw = String(kids[0].attrs.raw);
    if (raw !== node.attrs.raw) view.dispatch(tr.setNodeMarkup(pos, null, { ...node.attrs, raw }));
    return;
  }
  if (!kids.length) return;
  try {
    tr.replaceWith(pos, pos + node.nodeSize, kids);
    view.dispatch(tr.scrollIntoView());
  } catch {
    // passt nicht an diese Stelle (z. B. in einer Zelle): Text bleibt als raw stehen
    if (t !== node.attrs.raw) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...node.attrs, raw: t }));
  }
}

// ---------------------------------------------------------------- Ansicht mit Quellfeld

interface Art {
  /** Text im Feld. */
  feldText(n: PMNode): string;
  /** Live-Wert fürs Attribut raw; null = ungültig (Feld rot, nichts geschrieben). */
  rawAus(n: PMNode, feld: string): string | null;
  /** Anzeige füllen. */
  zeigen(anzeige: HTMLElement, n: PMNode): void;
  /** Beim Schließen; Standard: nichts weiter (raw ist schon live geschrieben). */
  abschluss?(view: EditorView, pos: number, start: string, feld: string): void;
  knopf: string;
}

function quellAnsicht(art: Art, cls: string, u: AnsichtUmfeld): NodeViewConstructor {
  return (node, view, getPos): NodeView => {
    let aktuell = node;
    const dom = el('div', 'pm-atom ' + cls);
    dom.contentEditable = 'false';
    const anzeige = el('div', 'pm-opak-anzeige');
    const knopf = el('button', 'pm-quelle-knopf', art.knopf) as HTMLButtonElement;
    knopf.type = 'button'; knopf.tabIndex = -1;
    knopf.title = 'Quelltext bearbeiten (Enter)';
    const feld = document.createElement('textarea');
    feld.className = 'pm-quelle-feld';
    ohneTipphilfen(feld);
    feld.hidden = true;
    dom.append(knopf, anzeige, feld);
    art.zeigen(anzeige, node);

    let offen = false;
    let start = '';
    const passeHoehe = () => { feld.style.height = 'auto'; feld.style.height = Math.min(feld.scrollHeight + 2, 520) + 'px'; };

    const oeffnen = () => {
      if (offen || !view.editable) return;
      offen = true;
      start = art.feldText(aktuell);
      feld.value = start;
      feld.hidden = false;
      dom.classList.add('pm-bearbeiten');
      passeHoehe();
      feld.focus();
      let s = offeneFelder.get(view);
      if (!s) offeneFelder.set(view, s = new Set());
      s.add(schliessen);
    };
    const schliessen = () => {
      if (!offen) return;
      offen = false;
      offeneFelder.get(view)?.delete(schliessen);
      feld.hidden = true;
      dom.classList.remove('pm-bearbeiten', 'pm-ungueltig');
      const pos = getPos();
      if (pos !== undefined && feld.value !== start && art.abschluss) art.abschluss(view, pos, start, feld.value);
    };
    oeffner.set(dom, oeffnen);

    knopf.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); oeffnen(); });
    dom.addEventListener('dblclick', e => { if (!feld.contains(e.target as Node)) { e.preventDefault(); oeffnen(); } });
    feld.addEventListener('input', () => {
      passeHoehe();
      const pos = getPos();
      if (pos === undefined) return;
      const n = view.state.doc.nodeAt(pos);
      if (!n) return;
      const raw = art.rawAus(n, feld.value);
      dom.classList.toggle('pm-ungueltig', raw === null);
      if (raw !== null && raw !== n.attrs.raw) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...n.attrs, raw }));
    });
    feld.addEventListener('keydown', e => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        schliessen();
        const pos = getPos();
        // Esc und ⌘Enter: Cursor hinter den Block (einheitlich mit Formel, Mermaid, Front Matter, Tabelle)
        if (pos !== undefined && view.state.doc.nodeAt(pos)?.type === aktuell.type) hinterBlock(view, pos);
        else view.focus();
      } else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        const a = feld.selectionStart, b = feld.selectionEnd;
        feld.setRangeText('  ', a, b, 'end');
        feld.dispatchEvent(new Event('input'));
      }
    });
    feld.addEventListener('blur', () => { setTimeout(() => { if (document.activeElement !== feld) schliessen(); }, 0); });

    return {
      dom,
      update(n) {
        if (n.type !== aktuell.type) return false;
        const vorher = aktuell;
        aktuell = n;
        if (n.attrs.raw !== vorher.attrs.raw || !n.sameMarkup(vorher)) {
          art.zeigen(anzeige, n);
          // Rückgängig während das Feld offen ist: Feld folgt dem Dokument
          if (offen) { const t = art.feldText(n); if (art.rawAus(n, feld.value) !== n.attrs.raw) { feld.value = t; passeHoehe(); } }
        }
        return true;
      },
      selectNode() { dom.classList.add('ProseMirror-selectednode'); },
      deselectNode() { dom.classList.remove('ProseMirror-selectednode'); },
      stopEvent: e => {
        const t = e.target as HTMLElement;
        if (feld.contains(t) || knopf.contains(t)) return true;
        // Aufklappen von <details> in der Anzeige, nicht als Knotenauswahl
        return (e.type === 'mousedown' || e.type === 'click') && !!t.closest?.('summary');
      },
      ignoreMutation: () => true,
      destroy() { if (offen) { offen = false; offeneFelder.get(view)?.delete(schliessen); } },
    };
  };
}

// ---------------------------------------------------------------- Front Matter: eingeklappt, aufgeklappt = Feld

function frontAnsicht(): NodeViewConstructor {
  return (node, view, getPos): NodeView => {
    let aktuell = node;
    const dom = el('div', 'front pm-atom');
    dom.contentEditable = 'false';
    const det = el('details') as HTMLDetailsElement, sum = el('summary', '', 'Eigenschaften');
    const feld = document.createElement('textarea');
    feld.className = 'pm-quelle-feld pm-front-feld';
    ohneTipphilfen(feld);
    det.append(sum, feld);
    dom.append(det);
    const passeHoehe = () => { feld.style.height = 'auto'; feld.style.height = Math.min(feld.scrollHeight + 2, 600) + 'px'; };
    feld.value = frontTeile(String(node.attrs.raw)).inhalt;
    feld.readOnly = !view.editable;
    det.addEventListener('toggle', () => { if (det.open) passeHoehe(); });

    feld.addEventListener('input', () => {
      passeHoehe();
      const pos = getPos();
      if (pos === undefined) return;
      const n = view.state.doc.nodeAt(pos);
      if (!n) return;
      const raw = frontAusFeld(String(n.attrs.raw), feld.value);
      dom.classList.toggle('pm-ungueltig', raw === null);
      feld.title = raw === null ? 'Keine Zeile darf nur aus --- bestehen' : '';
      if (raw !== null && raw !== n.attrs.raw) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...n.attrs, raw }));
    });
    feld.addEventListener('keydown', e => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        det.open = false;
        hinterBlock(view, getPos());
      } else if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        feld.setRangeText('  ', feld.selectionStart, feld.selectionEnd, 'end');
        feld.dispatchEvent(new Event('input'));
      }
    });
    oeffner.set(dom, () => { det.open = true; passeHoehe(); feld.focus(); });

    return {
      dom,
      update(n) {
        if (n.type !== aktuell.type) return false;
        aktuell = n;
        // Undo/Redo oder externe Änderung: Feld nachziehen, solange es nicht schon denselben Stand zeigt
        if (frontAusFeld(String(n.attrs.raw), feld.value) !== n.attrs.raw) { feld.value = frontTeile(String(n.attrs.raw)).inhalt; passeHoehe(); }
        feld.readOnly = !view.editable;
        return true;
      },
      stopEvent: e => {
        const t = e.target as HTMLElement;
        return feld.contains(t) || ((e.type === 'mousedown' || e.type === 'click') && sum.contains(t));
      },
      ignoreMutation: () => true,
    };
  };
}

/** Nur für die Anzeige: Attribute an Tags außer <img> weglassen, sonst maskiert safeHTML das ganze Tag als Text
 *  (z. B. <div align="center">). Gespeichert wird immer raw. */
export function nurAnzeige(raw: string): string {
  return raw.replace(/<([a-zA-Z][a-zA-Z0-9]*)(\s[^<>]*?)?(\/?)>/g, (m, tag: string, _a, zu: string) => (tag.toLowerCase() === 'img' ? m : '<' + tag + zu + '>'));
}

// ---------------------------------------------------------------- Zusammenstellung

export function opakAnsichten(u: AnsichtUmfeld): Record<string, NodeViewConstructor> {
  return {
    frontmatter: frontAnsicht(),

    raw_html_block: quellAnsicht({
      knopf: 'HTML bearbeiten',
      feldText: n => String(n.attrs.raw),
      rawAus: (_n, f) => f.replace(/\r\n?/g, '\n'),
      zeigen(a, n) {
        const raw = String(n.attrs.raw);
        a.innerHTML = kern().safeHTML(nurAnzeige(raw));
        // Bilder relativ zur Datei (safeHTML kennt keine Basis)
        a.querySelectorAll('img').forEach(i => { const s = i.getAttribute('src') || ''; if (s && !/^https?:/i.test(s)) i.setAttribute('src', aufloesen(s, u.base())); });
        const leer = !a.textContent?.trim() && !a.querySelector('img,hr,details');
        a.parentElement?.classList.toggle('pm-leer', leer);
        // Leere Blöcke (Kommentare): Marke am Rand, damit sie erreichbar bleiben
        a.parentElement?.setAttribute('data-art', /^\s*<!--/.test(raw) ? 'Kommentar' : 'HTML');
        a.parentElement && (a.parentElement.title = raw.length > 300 ? raw.slice(0, 300) + ' …' : raw);
      },
      abschluss: (view, pos, _s, feld) => quelleUebernehmen(view, pos, feld),
    }, 'pm-html', u),

    raw_markdown_fallback: quellAnsicht({
      knopf: 'Quelle bearbeiten',
      feldText: n => String(n.attrs.raw),
      rawAus: (_n, f) => f.replace(/\r\n?/g, '\n'),
      zeigen(a, n) {
        a.innerHTML = kern().render(String(n.attrs.raw), { baseURL: u.base() }).html;
        a.parentElement && (a.parentElement.title = 'Als Quelltext bewahrt – Doppelklick bearbeitet');
        u.mermaid();
      },
      abschluss: (view, pos, _s, feld) => quelleUebernehmen(view, pos, feld),
    }, 'pm-fallback', u),
  };
}

/** Enter auf einem gewählten Block mit Quellfeld öffnet das Feld. Muss vor baseKeymap stehen. */
export function opakTasten() {
  return new Plugin({
    key: new PluginKey('opakTasten'),
    props: {
      handleKeyDown(view, e) {
        if (e.key !== 'Enter' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
        const s = view.state.selection;
        if (!(s instanceof NodeSelection) || !OPAK.has(s.node.type.name) || !view.editable) return false;
        const dom = view.nodeDOM(s.from) as HTMLElement | null;
        const f = dom && oeffner.get(dom);
        if (!f) return false;
        f();
        return true;
      },
    },
  });
}
