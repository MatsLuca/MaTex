// Rohe HTML-Links im Absatz (<a href="…">Text</a>): die Tags sind eigene, unsichtbare Atome (raw_html_inline), der Text
// dazwischen bekommt eine Inline-Dekoration (.html-link) und sieht damit wie ein Link aus; ⌘-Klick öffnet (editor.ts).
// Bewusst ein <span> mit data-href statt <a href>: Aus dem DOM gelesen würde ein <a> zu einem Markdown-Link – die Datei
// bekäme eine andere Schreibweise.
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { kern } from '../kern';
import { blockDekorationen, nachziehen, type ImBlock } from './weich';

const schluessel = new PluginKey<DecorationSet>('htmlLink');

/** Ziel aus dem öffnenden Tag, vom Kern geprüft (verbotene Schemata: kein Link). */
function ziel(raw: string): string {
  const t = document.createElement('template');
  t.innerHTML = kern().safeHTML(raw);
  return t.content.querySelector('a')?.getAttribute('href') ?? '';
}

const imBlock: ImBlock = (block, pos, out) => {
  let ab = -1, href = '';
  block.forEach((c, o) => {
    if (c.type.name !== 'raw_html_inline') return;
    const raw = String(c.attrs.raw);
    if (/^<a\s/i.test(raw)) { ab = pos + 1 + o + c.nodeSize; href = ziel(raw); }
    else if (/^<\/a\s*>$/i.test(raw) && ab >= 0) {
      const bis = pos + 1 + o;
      if (href && bis > ab) out.push(Decoration.inline(ab, bis, { class: 'html-link', 'data-href': href, title: href }));
      ab = -1;
    }
  });
};

export function htmlLinks(): Plugin {
  return new Plugin<DecorationSet>({
    key: schluessel,
    state: {
      init: (_c, s) => blockDekorationen(s.doc, imBlock),
      apply: (tr, alt) => (tr.docChanged ? nachziehen(tr, alt, imBlock) : alt),
    },
    props: { decorations: s => schluessel.getState(s) },
  });
}
