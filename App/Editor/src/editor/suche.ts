// Suche als reine Dekoration (Neon-Plan 5): kein <mark> im DOM, nichts am Dokument geändert.
// Treffer in atomar gezeigten Blöcken (Tabellen in Etappe 2) markieren den ganzen Block.
import { Plugin, PluginKey, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import type { Node as PMNode } from 'prosemirror-model';

export interface Treffer { from: number; to: number; /** Position des atomaren Blocks, in dem der Treffer liegt, sonst -1 */ atom: number }
interface SuchZustand { q: string; treffer: Treffer[]; cur: number; deko: DecorationSet }

export const suchSchluessel = new PluginKey<SuchZustand>('suche');
const ATOMZEICHEN = String.fromCharCode(0xfffc);

/** Alle Treffer (ohne Groß/Klein) in Textblöcken; Atome (Formeln usw.) zählen als ein Platzhalterzeichen. */
export function findeAlle(doc: PMNode, q: string, atomar: Set<string>): Treffer[] {
  const out: Treffer[] = [];
  if (!q) return out;
  const nadel = q.toLowerCase();
  if (nadel.length !== q.length) return out;
  let atomPos = -1, atomEnde = -1;
  doc.descendants((n, pos) => {
    if (pos >= atomEnde) atomPos = -1;
    if (atomar.has(n.type.name)) { atomPos = pos; atomEnde = pos + n.nodeSize; }
    if (!n.isTextblock) return true;
    let text = '';
    const start: number[] = [];
    n.forEach((c, o) => {
      const t = c.isText ? c.text! : ATOMZEICHEN;
      for (let i = 0; i < t.length; i++) start.push(pos + 1 + o + i);
      text += t;
    });
    const hay = text.toLowerCase();
    if (hay.length !== text.length) return false;
    for (let i = hay.indexOf(nadel); i >= 0; i = hay.indexOf(nadel, i + nadel.length)) {
      out.push({ from: start[i], to: start[i + nadel.length - 1] + 1, atom: atomPos });
    }
    return false;
  });
  return out;
}

function dekos(doc: PMNode, t: Treffer[], cur: number): DecorationSet {
  const d: Decoration[] = [];
  const atome = new Map<number, boolean>();
  t.forEach((x, i) => {
    if (x.atom >= 0) { atome.set(x.atom, (atome.get(x.atom) ?? false) || i === cur); return; }
    d.push(Decoration.inline(x.from, x.to, { class: i === cur ? 'fund cur' : 'fund' }));
  });
  for (const [pos, istCur] of atome) {
    const n = doc.nodeAt(pos);
    if (n) d.push(Decoration.node(pos, pos + n.nodeSize, { class: istCur ? 'fund-blk cur' : 'fund-blk' }));
  }
  return DecorationSet.create(doc, d);
}

export function suchPlugin(atomar: Set<string>) {
  return new Plugin<SuchZustand>({
    key: suchSchluessel,
    state: {
      init: () => ({ q: '', treffer: [], cur: -1, deko: DecorationSet.empty }),
      apply(tr, alt, _a, neu) {
        const m = tr.getMeta(suchSchluessel) as { q: string; cur?: number } | undefined;
        if (m) {
          const treffer = findeAlle(neu.doc, m.q, atomar);
          const cur = treffer.length ? Math.min(Math.max(0, m.cur ?? 0), treffer.length - 1) : -1;
          return { q: m.q, treffer, cur, deko: dekos(neu.doc, treffer, cur) };
        }
        if (tr.docChanged && alt.q) {
          // Nach dem Tippen neu suchen, aktuellen Treffer etwa halten
          const treffer = findeAlle(neu.doc, alt.q, atomar);
          const cur = treffer.length ? Math.min(Math.max(0, alt.cur), treffer.length - 1) : -1;
          return { q: alt.q, treffer, cur, deko: dekos(neu.doc, treffer, cur) };
        }
        return alt;
      },
    },
    props: { decorations: (s: EditorState) => suchSchluessel.getState(s)?.deko },
  });
}
