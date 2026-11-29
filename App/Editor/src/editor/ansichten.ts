// Darstellung der Knoten, die ProseMirror nicht selbst zeichnet (Etappe 2: atomare Platzhalter mit Kern-Rendering).
// Welle 2 ersetzt einzelne Einträge (nodes/math.ts, mermaid.ts, table.ts, opaque.ts, image.ts) über dieselbe Tabelle.
import type { Node as PMNode } from 'prosemirror-model';
import type { EditorView, NodeView, NodeViewConstructor } from 'prosemirror-view';
import { kern } from '../kern';
import { serializeBlock } from '../markdown';

/** Was die Ansichten vom Editor brauchen. */
export interface AnsichtUmfeld {
  /** matex-doc://<Ordner>/ der Datei. */
  base(): string;
  /** Originaltext eines geladenen Knotens (Baseline), falls unverändert. */
  raw(node: PMNode): string | null;
  /** Nach dem Einfügen neuer Diagramme: Mermaid nachziehen. */
  mermaid(): void;
}

// KaTeX-HTML-Zwischenspeicher: gleiche Formeln ($x$, $t_s$) nur einmal rendern.
const katexCache = new Map<string, string>();
export function katex(tex: string, display: boolean): string {
  const key = (display ? 'D' : 'I') + tex;
  let h = katexCache.get(key);
  if (h === undefined) {
    h = kern().renderKatex(tex, display);
    if (katexCache.size > 4000) katexCache.clear();
    katexCache.set(key, h);
  }
  return h;
}

/** Ziel eines Bildes/Links relativ zur Datei auflösen (wie kern.render mit baseURL). */
export function aufloesen(src: string, base: string): string {
  if (!src) return src;
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) {
    if (/^file:/i.test(src)) { try { return 'matex-doc://' + new URL(src).pathname; } catch { return src; } }
    return src;
  }
  if (src.startsWith('/')) return 'matex-doc://' + encodeURI(src);
  try { return new URL(src, base || 'matex-doc:///').href; } catch { return src; }
}

/** Atomarer Block: DOM einmal bauen, Mutationen (KaTeX, Mermaid, <details>) gehören nicht ProseMirror. */
function atom(dom: HTMLElement, node: PMNode, neu: (n: PMNode) => void, stop?: (e: Event) => boolean): NodeView {
  let aktuell = node;
  return {
    dom,
    update(n) {
      if (n.type !== aktuell.type) return false;
      if (!n.sameMarkup(aktuell) || !n.content.eq(aktuell.content)) { aktuell = n; neu(n); }
      return true;
    },
    ignoreMutation: () => true,
    stopEvent: stop,
  };
}

const el = (tag: string, cls?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
const ohneTipphilfen = (e: HTMLElement) => { e.setAttribute('spellcheck', 'false'); e.setAttribute('autocorrect', 'off'); e.setAttribute('autocapitalize', 'off'); };

export function ansichten(u: AnsichtUmfeld): Record<string, NodeViewConstructor> {
  return {
    frontmatter(node) {
      const dom = el('div', 'front pm-atom');
      dom.contentEditable = 'false';
      const det = el('details'), sum = el('summary'), pre = el('pre');
      sum.textContent = 'Eigenschaften';
      ohneTipphilfen(pre);
      det.append(sum, pre); dom.append(det);
      const fuellen = (n: PMNode) => { pre.textContent = String(n.attrs.raw).replace(/^---[ \t]*\n/, '').replace(/\n?---[ \t]*\n?$/, ''); };
      fuellen(node);
      // Auf- und Zuklappen selbst behandeln, nicht als Knotenauswahl
      return atom(dom, node, fuellen, e => e.type === 'mousedown' || e.type === 'click');
    },

    math_block(node) {
      const dom = el('div', 'math-block pm-atom');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => { dom.innerHTML = katex(String(n.attrs.tex), true); dom.title = 'Formel – Bearbeiten in der Quelle (⌘E)'; };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    math_inline(node) {
      const dom = el('span', 'pm-math-inline pm-atom');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => { dom.innerHTML = katex(String(n.attrs.tex), n.attrs.delim === '$$'); };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    mermaid_block(node) {
      const dom = el('div', 'pm-atom pm-mermaid-hülle');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        const d = el('div', 'mermaid');
        d.dataset.code = encodeURIComponent(String(n.attrs.code));
        dom.replaceChildren(d);
        u.mermaid();
      };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    table(node) {
      const dom = el('div', 'pm-atom pm-tabelle');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        const md = u.raw(n) ?? serializeBlock(n);
        dom.innerHTML = kern().render(md, { baseURL: u.base() }).html;
        dom.title = 'Tabelle – Bearbeiten in der Quelle (⌘E)';
      };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    raw_html_block(node) {
      const dom = el('div', 'pm-atom pm-html');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        const raw = String(n.attrs.raw);
        dom.innerHTML = kern().safeHTML(raw);
        dom.title = raw.length > 300 ? raw.slice(0, 300) + ' …' : raw;
        dom.classList.toggle('pm-leer', !dom.textContent?.trim() && !dom.querySelector('img,hr,details'));
      };
      fuellen(node);
      return atom(dom, node, fuellen, e => e.type === 'click' && !!(e.target as HTMLElement).closest?.('summary'));
    },

    raw_html_inline(node) {
      const dom = el('span', 'pm-atom pm-html-inline');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        const raw = String(n.attrs.raw);
        dom.innerHTML = kern().safeHTML(raw);
        dom.title = raw;
        dom.classList.toggle('pm-leer', !dom.textContent && !dom.querySelector('img,br'));
      };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    link_def(node) {
      const dom = el('div', 'pm-atom pm-leer pm-linkdef');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => { dom.title = String(n.attrs.raw); };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    raw_markdown_fallback(node) {
      const dom = el('div', 'pm-atom pm-fallback');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        dom.innerHTML = kern().render(String(n.attrs.raw), { baseURL: u.base() }).html;
        dom.title = 'Nur in der Quelle bearbeitbar (⌘E)';
        u.mermaid();
      };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    image(node) {
      const dom = el('span', 'pm-atom pm-bild');
      dom.contentEditable = 'false';
      const fuellen = (n: PMNode) => {
        const src = String(n.attrs.src || '');
        if (/^https?:/i.test(src)) {
          // Netz-Bilder lädt die Ansicht nicht (CSP); wie im Kern als leiser Link zeigen
          const a = el('span', 'net-img'); a.textContent = 'Bild: ' + (n.attrs.alt || src);
          dom.replaceChildren(a);
          return;
        }
        const img = document.createElement('img');
        img.src = aufloesen(src, u.base());
        img.alt = String(n.attrs.alt || '');
        if (n.attrs.title) img.title = String(n.attrs.title);
        if (n.attrs.width) img.setAttribute('width', String(n.attrs.width));
        if (n.attrs.height) img.setAttribute('height', String(n.attrs.height));
        img.draggable = false;
        img.addEventListener('error', () => img.classList.add('broken'), { once: true });
        dom.replaceChildren(img);
      };
      fuellen(node);
      return atom(dom, node, fuellen);
    },

    // Aufgabenpunkt: Kästchen direkt anklickbar, Inhalt bleibt ProseMirror
    list_item(node, view: EditorView, getPos) {
      if (node.attrs.checked === null) {
        const li = document.createElement('li');
        return { dom: li, contentDOM: li, update: n => n.type === node.type && n.attrs.checked === null };
      }
      const li = el('li', 'aufgabe');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = !!node.attrs.checked;
      const halter = el('span', 'aufgabe-box');
      halter.contentEditable = 'false';
      halter.append(box);
      const inhalt = el('div', 'aufgabe-inhalt');
      li.append(halter, inhalt);
      li.dataset.checked = String(!!node.attrs.checked);
      box.addEventListener('mousedown', e => {
        e.preventDefault();
        const pos = getPos();
        if (pos === undefined) return;
        const n = view.state.doc.nodeAt(pos);
        if (!n) return;
        view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...n.attrs, checked: !n.attrs.checked }));
      });
      box.addEventListener('click', e => e.preventDefault());
      return {
        dom: li, contentDOM: inhalt,
        update(n) {
          if (n.type !== node.type || n.attrs.checked === null) return false;
          box.checked = !!n.attrs.checked;
          li.dataset.checked = String(!!n.attrs.checked);
          return true;
        },
        stopEvent: e => e.target === box,
        ignoreMutation: m => m.type === 'attributes' || halter.contains(m.target as Node),
      };
    },
  };
}
