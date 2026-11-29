// Etappe 4: Markierung externer Änderungen mit „Behalten | Zurücknehmen“ (Vertrag C setReview / reviewAction).
// Blöcke eines Hunks bekommen eine Knoten-Dekoration, der geänderte Text eine Inline-Dekoration, je Hunk-Gruppe schwebt
// ein kleiner Knopf rechts oben am ersten Block. Keine DOM-Mutation im Dokument (Neon-Plan 8.5).
import { Plugin, PluginKey, type EditorState, type Transaction } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';

/** Eine markierte Stelle: Blöcke [von, bis) auf oberster Ebene, alt = Quelltext dieser Blöcke vor der Änderung. */
export interface Marke {
  ids: string[]; von: number; bis: number; geloescht: boolean; alt: string; liste?: boolean;
  /** Darf unter dem letzten Block Platz für den Knopf entstehen? Nur, wenn der Cursor beim Setzen davor stand – sonst
   *  spränge die Zeile, in der gerade getippt wird (Abschluss-Durchsicht). false: Knopf schwebt innen am unteren Blockrand. */
  platz?: boolean;
}
interface Zustand { marken: Marke[]; bloecke: DecorationSet; text: DecorationSet }
interface Meta { setzen?: Marke[]; weg?: string[]; stellen?: { von: number; bis: number }[] }

export const reviewSchluessel = new PluginKey<Zustand>('review');
export type ReviewAktion = 'behalten' | 'zuruecknehmen';

function bloeckeDeko(doc: EditorState['doc'], marken: Marke[]): DecorationSet {
  const d: Decoration[] = [];
  for (const m of marken) {
    const letzter = letzterBlock(doc, m);
    doc.nodesBetween(m.von, m.bis, (n, pos) => {
      if (pos >= m.von && pos + n.nodeSize <= m.bis) {
        // review-ende: unter dem letzten Block Platz für den Knopf, wenn er nicht neben die Spalte passt (Etappe 5)
        d.push(Decoration.node(pos, pos + n.nodeSize, { class: (m.geloescht ? 'review-blk review-weg' : 'review-blk') + (pos === letzter && m.platz !== false ? ' review-ende' : '') }));
        return false;
      }
      return !n.isTextblock;   // Marke liegt in diesem Behälter (Listenpunkte): hineingehen
    });
  }
  return DecorationSet.create(doc, d);
}

const WORT = /[\p{L}\p{N}_]/u;

/** Geänderte Stellen auf ganze Wörter erweitern und nahe Stellen (nur Leer- oder Satzzeichen dazwischen, ≤ 3) verbinden –
 *  sonst zeigt ein Zeichen-Diff „(reiner O|verhea|d, k|eine …“ als Flickenteppich (Etappe 5, Szene 11). */
export function wortweise(doc: EditorState['doc'], stellen: { von: number; bis: number }[]): { von: number; bis: number }[] {
  const out: { von: number; bis: number }[] = [];
  for (const s of stellen) {
    let { von, bis } = s;
    if (bis <= von || von < 0 || bis > doc.content.size) continue;
    const $v = doc.resolve(von);
    if ($v.parent.isTextblock && $v.sameParent(doc.resolve(bis))) {
      const a = $v.start(), e = $v.end();
      const t = doc.textBetween(a, e, undefined, '\ufffc');
      while (von > a && WORT.test(t[von - 1 - a])) von--;
      while (bis < e && WORT.test(t[bis - a])) bis++;
      const vor = out[out.length - 1];
      if (vor && vor.bis <= von && von - vor.bis <= 3 && doc.resolve(vor.bis).sameParent($v)
        && !WORT.test(t.slice(vor.bis - a, von - a))) { vor.bis = Math.max(vor.bis, bis); continue; }
      if (vor && vor.bis > von) { vor.bis = Math.max(vor.bis, bis); continue; }
    }
    out.push({ von, bis });
  }
  return out;
}

/** Position des letzten markierten Blocks einer Marke (wie bloeckeDeko zählt), -1 ohne. */
function letzterBlock(doc: EditorState['doc'], m: Marke): number {
  let p = -1;
  doc.nodesBetween(m.von, m.bis, (n, pos) => {
    if (pos >= m.von && pos + n.nodeSize <= m.bis) { p = pos; return false; }
    return !n.isTextblock;
  });
  return p;
}

/** Inline-Dekorationen nur innerhalb markierter Blöcke behalten. */
function textFiltern(set: DecorationSet, marken: Marke[]): DecorationSet {
  const weg = set.find().filter(d => !marken.some(m => d.from >= m.von && d.to <= m.bis));
  return weg.length ? set.remove(weg) : set;
}

export function reviewPlugin(aktion: (m: Marke, a: ReviewAktion, view: EditorView) => void): Plugin<Zustand> {
  return new Plugin<Zustand>({
    key: reviewSchluessel,
    state: {
      init: () => ({ marken: [], bloecke: DecorationSet.empty, text: DecorationSet.empty }),
      apply(tr: Transaction, alt: Zustand, _a, neu: EditorState): Zustand {
        const meta = tr.getMeta(reviewSchluessel) as Meta | undefined;
        let marken = alt.marken;
        let text = alt.text.map(tr.mapping, tr.doc);
        let geaendert = false;
        if (tr.docChanged && marken.length) {
          // Blockgrenzen mitführen: Einfügen direkt davor bleibt außerhalb, Einfügen direkt dahinter auch
          marken = marken.map(m => ({ ...m, von: tr.mapping.map(m.von, 1), bis: tr.mapping.map(m.bis, -1) })).filter(m => m.bis > m.von);
          geaendert = true;
        }
        if (meta?.setzen) { marken = meta.setzen; geaendert = true; }
        if (meta?.weg) { const w = new Set(meta.weg); marken = marken.filter(m => !m.ids.some(i => w.has(i))); geaendert = true; }
        if (meta?.stellen) text = text.add(neu.doc, wortweise(neu.doc, [...meta.stellen].sort((x, y) => x.von - y.von)).map(s => Decoration.inline(s.von, s.bis, { class: 'review-text' })));
        if (!geaendert) return { marken, bloecke: alt.bloecke.map(tr.mapping, tr.doc), text };
        if (meta?.setzen || meta?.weg) text = textFiltern(text, marken);
        return { marken, bloecke: marken.length ? bloeckeDeko(neu.doc, marken) : DecorationSet.empty, text };
      },
    },
    props: {
      decorations(s) {
        const z = reviewSchluessel.getState(s)!;
        if (!z.marken.length) return DecorationSet.empty;
        return z.bloecke.add(s.doc, z.text.find());
      },
    },
    view(v) {
      stil();
      const box = document.createElement('div');
      box.className = 'review-knoepfe';
      document.body.appendChild(box);
      let uhr: number | null = null;
      const zeichne = () => {
        uhr = null;
        const z = reviewSchluessel.getState(v.state);
        box.replaceChildren();
        let schmal = false;
        if (!z) { document.body.classList.remove('review-schmal'); return; }
        for (const m of z.marken) {
          const dom = v.nodeDOM(m.von) as HTMLElement | null;
          if (!dom || !dom.getBoundingClientRect) continue;
          const r = dom.getBoundingClientRect();
          const k = document.createElement('div');
          k.className = 'review-knopf';
          k.dataset.hunk = m.ids.join(' ');
          const t = document.createElement('span');
          t.textContent = m.geloescht ? 'Von außen gelöscht' : 'Von außen geändert';
          k.appendChild(t);
          for (const [a, titel] of [['behalten', 'Behalten'], ['zuruecknehmen', 'Zurücknehmen']] as const) {
            const b = document.createElement('button');
            b.type = 'button'; b.dataset.a = a; b.textContent = titel; b.title = titel;
            b.dataset.z = a === 'behalten' ? '✓' : '↶';   // Zeichen für den schmalen Knopf im Rand
            b.addEventListener('mousedown', e => e.preventDefault());
            b.addEventListener('click', e => {
              e.preventDefault(); e.stopPropagation();
              const akt = reviewSchluessel.getState(v.state)?.marken.find(x => x.ids.join(' ') === m.ids.join(' '));
              if (akt) aktion(akt, a, v);
            });
            k.appendChild(b);
          }
          box.appendChild(k);
          // Rechts neben der Textspalte, wenn Platz ist (verdeckt nichts); sonst rechts oben über dem Block
          const spalte = v.dom.getBoundingClientRect();
          const breite = k.offsetWidth || 260;
          let neben = spalte.right + 16 + breite <= innerWidth - 8;
          if (neben) {
            k.classList.add('daneben');
            k.style.left = (spalte.right + 16 + scrollX) + 'px';
            k.style.top = (r.top + scrollY) + 'px';
          } else {
            // Kein Platz neben der Spalte (Etappe 5): rechts unter dem letzten Block, in dem Raum, den review-ende dort
            // freihält – über dem Block verdeckte der Knopf sonst die Zeile davor (Überschrift).
            const lp = letzterBlock(v.state.doc, m);
            const ld = (lp >= 0 ? v.nodeDOM(lp) : null) as HTMLElement | null;
            const lr = ld && ld.getBoundingClientRect ? ld.getBoundingClientRect() : r;
            k.style.left = (lr.right + scrollX) + 'px';
            if (m.platz !== false) {
              schmal = true;
              k.classList.add('unten');
              k.style.top = (lr.bottom + 6 + scrollY) + 'px';
            } else if (spalte.left >= 64) {
              // Cursor im oder hinter dem Block: kein Platz einschieben (der Text darunter spränge). Knopf schmal links im
              // Rand neben dem ersten Block (nur Zeichen, Namen als Tooltip) – verdeckt weder Text noch Markierung.
              k.classList.add('rand');
              k.title = t.textContent ?? '';
              k.style.left = (spalte.left - 20 + scrollX) + 'px';
              k.style.top = (r.top + scrollY) + 'px';
            } else {
              // Ohne linken Rand: innen am unteren Blockrand schweben
              k.classList.add('innen');
              k.style.top = (lr.bottom - 2 + scrollY) + 'px';
            }
          }
        }
        if (document.body.classList.contains('review-schmal') !== schmal) {
          document.body.classList.toggle('review-schmal', schmal);
          planen();   // Platz unter dem Block ändert die Lage: neu messen
        }
      };
      const planen = () => {
        if (uhr !== null) return;
        uhr = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(zeichne) as unknown as number : setTimeout(zeichne, 0) as unknown as number;
      };
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(planen) : null;
      ro?.observe(v.dom);
      addEventListener('resize', planen);
      return {
        update(view, vorher) {
          const a = reviewSchluessel.getState(vorher), b = reviewSchluessel.getState(view.state);
          if (a !== b || view.state.doc !== vorher.doc) planen();
        },
        destroy() { ro?.disconnect(); removeEventListener('resize', planen); box.remove(); },
      };
    },
  });
}

let stilDa = false;
function stil() {
  if (stilDa || typeof document === 'undefined') return;
  stilDa = true;
  const s = document.createElement('style');
  s.id = 'mk-review-stil';
  s.textContent = `
:root { --mk-review: #34c759; --mk-review-bg: rgba(52,199,89,.10); --mk-review-text: rgba(52,199,89,.22); --mk-review-weg: #ff9f0a; }
@media (prefers-color-scheme: dark) { :root { --mk-review: #30d158; --mk-review-bg: rgba(48,209,88,.12); --mk-review-text: rgba(48,209,88,.28); } }
:root[data-mk-theme="light"] { --mk-review: #34c759; --mk-review-bg: rgba(52,199,89,.10); --mk-review-text: rgba(52,199,89,.22); }
:root[data-mk-theme="dark"] { --mk-review: #30d158; --mk-review-bg: rgba(48,209,88,.12); --mk-review-text: rgba(48,209,88,.28); }
.mk .review-blk { position: relative; background: var(--mk-review-bg); box-shadow: -10px 0 0 0 var(--mk-review-bg); border-radius: 0 4px 4px 0; }
.mk .review-blk::before { content: ""; position: absolute; left: -13px; top: 0; bottom: 0; width: 3px; border-radius: 2px; background: var(--mk-review); }
.mk li.review-blk::before { left: -36px; }
.mk .review-weg::before { background: var(--mk-review-weg); }
.mk .review-text { background: var(--mk-review-text); border-radius: 2px; }
.review-knoepfe { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 20; }
.review-knopf.daneben { transform: translateY(-2px); }
.review-knopf { position: absolute; transform: translate(-100%, -100%); display: flex; align-items: center; gap: 2px; white-space: nowrap;
  font: 500 11.5px/1 -apple-system, system-ui, sans-serif; color: var(--mk-dim); background: var(--mk-bg);
  border: 1px solid var(--mk-review); border-radius: 999px; padding: 2px 3px 2px 9px; box-shadow: 0 1px 4px rgba(0,0,0,.12); }
.review-knopf span { margin-right: 4px; }
.review-knopf.unten { transform: translate(-100%, 0); }
.review-knopf.innen { opacity: .96; }
.review-knopf.rand { transform: translate(-100%, 0); padding: 2px; }
.review-knopf.rand span { display: none; }
.review-knopf.rand button { font-size: 0; padding: 3px 7px; }
.review-knopf.rand button::before { content: attr(data-z); font-size: 13px; }
body.review-schmal .mk .review-ende { margin-bottom: 2.4em; }
.review-knopf button { font: inherit; color: var(--mk-fg); background: transparent; border: 0; border-radius: 999px; padding: 3px 8px; cursor: default; }
.review-knopf button:hover { background: var(--mk-ground); }
.review-knopf button[data-a="behalten"] { color: var(--mk-review); font-weight: 650; }
body.export .review-knoepfe { display: none; }
`;
  document.head.appendChild(s);
}
