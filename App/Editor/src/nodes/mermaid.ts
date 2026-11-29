// Etappe 3A: Mermaid-Diagramme im Editor. Faul gezeichnet (erst im Sichtbereich + Puffer; mermaid.min.js lädt der Kern nur
// bei Bedarf), Höhen-Zwischenspeicher, Ausgleich, wenn ein Diagramm oberhalb des Fensters fertig wird. Bearbeiten im Feld
// (wie Formeln) mit entprellter Vorschau; geschrieben wird live als ProseMirror-Transaktion.
import type { Node as PMNode } from 'prosemirror-model';
import type { NodeView, NodeViewConstructor } from 'prosemirror-view';
import { kern } from '../kern';
import { Faul, VERANKERT } from './faul';
import { feldArt, LRU, stil } from './math';

const LIB = 'matex-kern://app/';
const hoehe = new LRU<number>(500);

const dunkel = () => {
  const t = typeof document !== 'undefined' ? document.documentElement.dataset.mkTheme : undefined;
  return t === 'dark' || (t !== 'light' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches);
};

function diagramm(code: string): HTMLElement {
  const d = document.createElement('div');
  d.className = 'mermaid';
  d.dataset.code = encodeURIComponent(code);
  return d;
}

/** Steht der Cursor in einer offenen Beschriftung der Zeile (`A[Du tippst]`, `B{…}`, `C(…)`, `"…"`, `-->|…|`)?
 *  Dort ist ein Zeilenumbruch fast immer ein Versehen (erste Probe 29.11.: Enter nach „Ich“ ergab `A[Ich\n tippe]`). */
export function inBeschriftung(text: string, cursor: number): boolean {
  const zeile = text.slice(text.lastIndexOf('\n', cursor - 1) + 1, cursor);
  const zu: Record<string, string> = { '[': ']', '(': ')', '{': '}' };
  const stapel: string[] = [];
  let zitat = false, rohr = false;
  for (const c of zeile) {
    if (zitat) { if (c === '"') zitat = false; continue; }
    if (c === '"') zitat = true;
    else if (c === '|' && !stapel.length) rohr = !rohr;
    else if (zu[c]) stapel.push(zu[c]);
    else if (stapel.length && c === stapel[stapel.length - 1]) stapel.pop();
  }
  return zitat || rohr || stapel.length > 0;
}

feldArt('mermaid_block', {
  attr: 'code', mehrzeilig: true, verzoegerung: 350, enterFertig: inBeschriftung,
  async vorschau(el, code) {
    if (!code.trim()) { el.textContent = ''; return ''; }
    el.replaceChildren(diagramm(code));
    try { await kern().renderMermaid(el, { theme: dunkel() ? 'dark' : 'default', libURL: LIB }); } catch { /* Fehler zeigt das Diagramm */ }
    const f = el.querySelector('.render-error');
    return f ? (f.textContent || '').replace(/^Mermaid: /, '') : '';
  },
  tipp: 'Mermaid · Enter: neue Zeile (in einer Beschriftung: fertig) · ⌘Enter oder Esc: fertig · ⌘Z nimmt zurück',
});

/** mermaid(): alle Diagramme im Editor zeichnen (editor.ts, entprellt, mit Farbschema). */
export function mermaidAnsicht(faul: Faul, mermaid: () => void): Record<string, NodeViewConstructor> {
  stil();
  return {
    mermaid_block(node: PMNode): NodeView {
      const dom = document.createElement('div');
      dom.className = 'pm-atom pm-mermaid-hülle';
      dom.contentEditable = 'false';
      let aktuell = node;
      let gezeichnet = false;
      let zuletzt = 0;
      const code = () => String(aktuell.attrs.code);

      const zeichne = () => {
        gezeichnet = true;
        if (!code().trim()) { dom.style.minHeight = ''; dom.textContent = 'Leeres Diagramm'; dom.classList.add('pm-leer-formel'); return; }
        // Höhe halten, bis das Diagramm steht (Mermaid zeichnet asynchron); dann gibt der ResizeObserver sie frei
        if (dom.offsetHeight) dom.style.minHeight = dom.offsetHeight + 'px';
        dom.classList.remove('pm-leer-formel');
        const d = diagramm(code());
        dom.replaceChildren(d);
        ro?.observe(d);   // meldet, sobald das SVG drin ist (auch wenn die Hülle wegen min-height gleich hoch bleibt)
        mermaid();
      };
      const platzhalter = () => {
        gezeichnet = false;
        dom.textContent = '';
        dom.style.minHeight = (hoehe.get(code()) ?? 220) + 'px';
      };
      // Fertiges Diagramm oberhalb des Fensters: Höhenänderung ausgleichen, Höhe merken
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
        if (gezeichnet && dom.style.minHeight && dom.querySelector('.mermaid[data-done]')) dom.style.minHeight = '';
        const h = dom.offsetHeight;
        if (!h || h === zuletzt) return;
        const d = zuletzt ? h - zuletzt : 0;
        zuletzt = h;
        if (d && !VERANKERT && dom.getBoundingClientRect().bottom - d <= 0) scrollBy(0, d);
        if (gezeichnet && dom.querySelector('.mermaid[data-done]')) hoehe.set(code(), h);
      }) : null;
      ro?.observe(dom);
      const ziel = { el: dom, zeichne };
      if (faul.faul) { platzhalter(); faul.anmelden(ziel); } else zeichne();

      return {
        dom,
        update(n) {
          if (n.type !== aktuell.type) return false;
          const gleich = n.attrs.code === aktuell.attrs.code;
          aktuell = n;
          if (!gleich) { if (gezeichnet) zeichne(); else platzhalter(); }
          return true;
        },
        ignoreMutation: () => true,
        destroy() { faul.abmelden(ziel); ro?.disconnect(); },
      };
    },
  };
}
