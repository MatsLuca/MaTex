// Etappe 3C: Bild-Ansicht und Bild-Ablage. Drag & Drop und eingefügte Bilder gehen über Vertrag C
// (saveImage → Swift BildAblage → imageSaved) nach images/ neben der .md; bis zur Antwort steht ein Platzhalter.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView, type NodeView, type NodeViewConstructor } from 'prosemirror-view';
import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
import { dropPoint } from 'prosemirror-transform';
import { schema } from '../schema';
import { post } from '../bridge-types';
import { aufloesen, type AnsichtUmfeld } from '../editor/ansichten';

const N = schema.nodes;
const el = (tag: string, cls?: string, text?: string) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };

/** Endungen wie BildAblage.endungen (Swift); entscheidet, ob eine Datei als Bild abgelegt wird. */
const BILD_ENDUNG = /\.(png|jpe?g|gif|webp|svg|heic|heif|tiff?|bmp|avif)$/i;
export const istBildDatei = (f: { name?: string; type?: string }) => /^image\//i.test(f.type || '') || BILD_ENDUNG.test(f.name || '');

/** Antwortzeit von Swift, danach gilt die Ablage als gescheitert. */
const WARTE_MS = 20000;

// ---------------------------------------------------------------- Hinweis (kurz, oben mittig)

let hinweisEl: HTMLElement | null = null;
let hinweisUhr: ReturnType<typeof setTimeout> | null = null;
export function zeigeHinweis(text: string, ms = 4500) {
  if (typeof document === 'undefined') return;
  if (!hinweisEl) { hinweisEl = el('div', 'mk-hinweis'); hinweisEl.setAttribute('role', 'status'); document.body.append(hinweisEl); }
  hinweisEl.textContent = text;
  hinweisEl.hidden = false;
  if (hinweisUhr) clearTimeout(hinweisUhr);
  hinweisUhr = setTimeout(() => { if (hinweisEl) hinweisEl.hidden = true; }, ms);
}
export const letzterHinweis = () => (hinweisEl && !hinweisEl.hidden ? hinweisEl.textContent : null);

// ---------------------------------------------------------------- Ansicht

export function bildAnsicht(u: AnsichtUmfeld): NodeViewConstructor {
  return (node: PMNode): NodeView => {
    const dom = el('span', 'pm-atom pm-bild');
    dom.contentEditable = 'false';
    // Ziehen verschiebt den Bild-Knoten (ProseMirror), nicht das <img> als Datei
    dom.draggable = true;
    let aktuell = node;
    const fuellen = (n: PMNode) => {
      const src = String(n.attrs.src || '');
      const alt = String(n.attrs.alt || '');
      dom.title = (alt ? alt + ' – ' : '') + src;
      if (/^https?:/i.test(src)) {
        // Netz-Bilder lädt die Ansicht nicht (CSP); wie im Kern als leiser Hinweis
        dom.replaceChildren(el('span', 'net-img', 'Bild: ' + (alt || src)));
        return;
      }
      const img = document.createElement('img');
      img.src = aufloesen(src, u.base());
      img.alt = alt;
      if (n.attrs.width) img.setAttribute('width', String(n.attrs.width));
      if (n.attrs.height) img.setAttribute('height', String(n.attrs.height));
      img.draggable = false;
      img.addEventListener('error', () => {
        // Fehlt die Datei: Pfad zeigen statt eines leeren Rahmens
        const f = el('span', 'bild-fehlt', 'Bild fehlt: ' + (src || '(kein Pfad)'));
        if (dom.contains(img)) dom.replaceChildren(f);
      }, { once: true });
      dom.replaceChildren(img);
    };
    fuellen(node);
    return {
      dom,
      update(n) {
        if (n.type !== aktuell.type) return false;
        if (n.attrs.src !== aktuell.attrs.src || n.attrs.alt !== aktuell.attrs.alt || n.attrs.width !== aktuell.attrs.width || n.attrs.height !== aktuell.attrs.height) fuellen(n);
        aktuell = n;
        return true;
      },
      ignoreMutation: () => true,
    };
  };
}

// ---------------------------------------------------------------- Ablage (Drag & Drop, Einfügen)

interface Ausstehend { id: string; name: string; uhr: ReturnType<typeof setTimeout> | null }
type Meta = { dazu?: { id: string; pos: number; name: string } } | { weg?: string };

const ablageSchluessel = new PluginKey<DecorationSet>('bildAblage');

function platzhalter(name: string): HTMLElement {
  const s = el('span', 'bild-laedt', 'Bild wird abgelegt …');
  s.title = name;
  return s;
}

/** Datei als base64 (ohne data:-Kopf). */
function base64(f: Blob): Promise<string> {
  return new Promise((ok, fehler) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result || ''); ok(s.slice(s.indexOf(',') + 1)); };
    r.onerror = () => fehler(r.error || new Error('Lesen fehlgeschlagen'));
    r.readAsDataURL(f);
  });
}

/** Alt-Text aus dem abgelegten Pfad: Dateiname ohne Endung. */
export const altAusPfad = (p: string) => (p.split('/').pop() || '').replace(/\.[^.]+$/, '');

/** Wo ein Bild an pos landen darf: im Text (inline) oder als eigener Absatz zwischen Blöcken. */
function einfuegeStelle(state: EditorState, pos: number): { pos: number; block: boolean } {
  const doc = state.doc;
  const p = Math.max(0, Math.min(pos, doc.content.size));
  const $p = doc.resolve(p);
  if ($p.parent.inlineContent && $p.parent.canReplaceWith($p.index(), $p.index(), N.image)) return { pos: p, block: false };
  const inline = dropPoint(doc, p, new Slice(Fragment.from(N.image.create({ src: 'x' })), 0, 0));
  if (inline != null && doc.resolve(inline).parent.inlineContent) return { pos: inline, block: false };
  const blk = dropPoint(doc, p, new Slice(Fragment.from(N.paragraph.create(null, N.image.create({ src: 'x' }))), 0, 0));
  return { pos: blk ?? p, block: true };
}

export interface BildAblage {
  plugin: Plugin<DecorationSet>;
  /** Dateien an pos ablegen (Platzhalter sofort, Bild nach Swifts Antwort). Gibt die Zahl angenommener Bilder zurück. */
  ablegen(view: EditorView, dateien: ArrayLike<File>, pos: number): number;
  /** Vertrag C: Swifts Antwort auf saveImage. */
  gespeichert(reqId: string, r: { path: string } | { error: string }): void;
  /** Für Tests: offene Anfragen. */
  offen(): string[];
}

export function bildAblage(darf: () => boolean): BildAblage {
  let view: EditorView | null = null;
  let zaehler = 0;
  const warte = new Map<string, Ausstehend>();

  const plugin = new Plugin<DecorationSet>({
    key: ablageSchluessel,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        set = set.map(tr.mapping, tr.doc);
        const m = tr.getMeta(ablageSchluessel) as Meta | undefined;
        if (m && 'dazu' in m && m.dazu) {
          const { id, pos, name } = m.dazu;
          set = set.add(tr.doc, [Decoration.widget(pos, () => platzhalter(name), { id, side: -1, ignoreSelection: true })]);
        }
        if (m && 'weg' in m && m.weg) { const id = m.weg; set = set.remove(set.find(undefined, undefined, s => s.id === id)); }
        return set;
      },
    },
    props: {
      decorations: s => ablageSchluessel.getState(s),
      handleDrop(v, e, _slice, moved) {
        if (moved) return false;
        const dt = (e as DragEvent).dataTransfer;
        const files = dt ? Array.from(dt.files || []) : [];
        if (!files.length || !files.some(istBildDatei)) return false;
        e.preventDefault();
        if (!darf()) return true;
        const at = v.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY });
        ablegen(v, files, at ? at.pos : v.state.selection.from);
        return true;
      },
    },
    view(v) { view = v; return { update(nv) { view = nv; }, destroy() { view = null; } }; },
  });

  function stelle(id: string): number | null {
    if (!view) return null;
    const f = ablageSchluessel.getState(view.state)!.find(undefined, undefined, s => s.id === id);
    return f.length ? f[0].from : null;
  }

  function weg(id: string) {
    const a = warte.get(id);
    if (a?.uhr) clearTimeout(a.uhr);
    warte.delete(id);
    if (view) view.dispatch(view.state.tr.setMeta(ablageSchluessel, { weg: id }).setMeta('addToHistory', false));
  }

  function ablegen(v: EditorView, dateien: ArrayLike<File>, pos: number): number {
    view = v;
    const bilder = Array.from(dateien).filter(istBildDatei);
    if (!bilder.length) return 0;
    const { pos: p } = einfuegeStelle(v.state, pos);
    for (const f of bilder) {
      const id = 'bild-' + (++zaehler);
      warte.set(id, { id, name: f.name || '', uhr: setTimeout(() => {
        if (!warte.has(id)) return;
        weg(id);
        zeigeHinweis('Bild konnte nicht abgelegt werden (keine Antwort).');
      }, WARTE_MS) });
      v.dispatch(v.state.tr.setMeta(ablageSchluessel, { dazu: { id, pos: p, name: f.name || 'Bild' } }).setMeta('addToHistory', false));
      base64(f).then(data => {
        if (!warte.has(id)) return;
        post({ t: 'saveImage', reqId: id, name: f.name || '', mime: f.type || '', data });
      }, () => { weg(id); zeigeHinweis('Bild konnte nicht gelesen werden.'); });
    }
    return bilder.length;
  }

  function gespeichert(reqId: string, r: { path: string } | { error: string }) {
    if (!warte.has(reqId)) return;
    const pos = stelle(reqId);
    weg(reqId);
    if (!view) return;
    if (!('path' in r) || !r.path) { zeigeHinweis(('error' in r && r.error) || 'Bild konnte nicht abgelegt werden.'); return; }
    if (pos == null) return;
    const bild = N.image.create({ src: r.path, alt: altAusPfad(r.path) });
    const s = einfuegeStelle(view.state, pos);
    const tr = view.state.tr.insert(s.pos, s.block ? N.paragraph.create(null, bild) : bild);
    view.dispatch(tr.scrollIntoView());
  }

  return { plugin, ablegen, gespeichert, offen: () => [...warte.keys()] };
}
