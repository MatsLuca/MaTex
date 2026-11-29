// Vertrag B: ProseMirror-Schema und Typen der Datei-Treue (Neon-Plan Abschnitt 1–2, Abweichungen in VERTRAEGE.md).
import { Schema, type NodeSpec, type MarkSpec, type Node as PMNode, type Attrs } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';

// ---------------------------------------------------------------- Attribut-Typen

export type HeadingStyle = 'atx' | 'setext';
export type BulletMarker = '-' | '*' | '+';
export type OrderedDelim = '.' | ')';
export type CodeFence = '\`\`\`' | '~~~' | 'indented';
export type MathBlockDelim = '$$' | '\\[' | 'env' | 'fence';
export type MathInlineDelim = '$' | '\\(' | '$$';
export type HardBreakStyle = 'spaces' | 'backslash' | 'br';
export type CellAlign = null | 'left' | 'center' | 'right';
export type LinkRefStyle = null | 'full' | 'collapsed' | 'shortcut';

/** Alle Werte der fest benannten Attribute, damit Parser, Serializer und NodeViews dieselben Namen nutzen. */
export const DEFAULTS = {
  bulletMarker: '-' as BulletMarker,
  codeFence: '\`\`\`' as Exclude<CodeFence, 'indented'>,
  indent: '  ',
} as const;

// ---------------------------------------------------------------- Hilfen fürs DOM (vorläufig; NodeViews kommen in Etappe 2/3)

const atomDOM = (tag: string, cls: string, attr: string) => (node: PMNode) =>
  [tag, { class: cls, 'data-raw': String(node.attrs[attr] ?? ''), contenteditable: 'false' }] as const;

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'frontmatter? block+' },

  frontmatter: {
    atom: true, isolating: true, selectable: true, draggable: false,
    attrs: { raw: { default: '' } },
    toDOM: atomDOM('div', 'pm-front', 'raw'),
  },

  // Weiche Umbrüche stehen als '\n' im Text (Etappe 1A). whitespace 'pre': ProseMirror liest geänderten DOM-Text mit
  // preserveWhitespace 'full' zurück – sonst würde jedes Tippen im Absatz alle '\n' zu Leerzeichen machen (Durchsicht 2, R2).
  // Die parseDOM-Regel bleibt ohne 'full': eingefügtes fremdes HTML bekommt keine Quelltext-Umbrüche und -Einrückung.
  paragraph: {
    group: 'block', content: 'inline*', whitespace: 'pre',
    parseDOM: [{ tag: 'p', preserveWhitespace: false }],
    toDOM: () => ['p', 0],
  },

  heading: {
    // Ohne whitespace 'pre' (anders als paragraph): Verbinden eines Absatzes mit der Überschrift davor macht dessen
    // Umbrüche zu Leerzeichen, wie es eine ATX-Überschrift braucht. Mehrzeilige Setext-Überschriften (selten) werden beim
    // Tippen darin einzeilig – gleiche Bedeutung.
    group: 'block', content: 'inline*', defining: true,
    attrs: { level: { default: 1 }, style: { default: 'atx' } },
    parseDOM: [1, 2, 3, 4, 5, 6].map(level => ({ tag: 'h' + level, attrs: { level } })),
    toDOM: node => ['h' + node.attrs.level, 0],
  },

  blockquote: {
    group: 'block', content: 'block+', defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },

  horizontal_rule: {
    group: 'block',
    attrs: { marker: { default: '---' } },
    parseDOM: [{ tag: 'hr' }],
    toDOM: () => ['hr'],
  },

  bullet_list: {
    group: 'block', content: 'list_item+',
    attrs: { marker: { default: '-' }, tight: { default: true }, indent: { default: null } },
    parseDOM: [{ tag: 'ul' }],
    toDOM: node => ['ul', { 'data-tight': node.attrs.tight ? 'true' : null }, 0],
  },

  ordered_list: {
    group: 'block', content: 'list_item+',
    attrs: { start: { default: 1 }, delim: { default: '.' }, tight: { default: true }, indent: { default: null } },
    parseDOM: [{ tag: 'ol', getAttrs: dom => ({ start: (dom as HTMLElement).hasAttribute('start') ? +((dom as HTMLElement).getAttribute('start') || 1) : 1 }) }],
    toDOM: node => ['ol', { start: node.attrs.start === 1 ? null : node.attrs.start, 'data-tight': node.attrs.tight ? 'true' : null }, 0],
  },

  // Abweichung B5: 'block+' statt 'paragraph block*' – im Korpus beginnen 84 Listenpunkte mit Liste, Code, Formel,
  // Zitat, Überschrift oder sind leer; mit 'paragraph block*' ginge das nur per Fallback oder künstlichem Absatz.
  list_item: {
    content: 'block+', defining: true,
    attrs: { checked: { default: null } },
    parseDOM: [{ tag: 'li', getAttrs: dom => {
      const box = (dom as HTMLElement).querySelector(':scope > input[type=checkbox]');
      return { checked: box ? (box as HTMLInputElement).checked : null };
    } }],
    toDOM: node => ['li', { 'data-checked': node.attrs.checked === null ? null : String(node.attrs.checked) }, 0],
  },

  code_block: {
    group: 'block', content: 'text*', marks: '', code: true, defining: true,
    attrs: { lang: { default: '' }, info: { default: '' }, fence: { default: '\`\`\`' }, fenceLen: { default: 3 } },
    parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
    toDOM: node => ['pre', { 'data-lang': node.attrs.lang || null, spellcheck: 'false' }, ['code', 0]],
  },

  math_block: {
    group: 'block', atom: true, isolating: true, selectable: true, draggable: false,
    attrs: { tex: { default: '' }, delim: { default: '$$' }, fenceLang: { default: null }, envName: { default: null }, multiline: { default: true } },
    toDOM: atomDOM('div', 'pm-math-block', 'tex'),
  },

  mermaid_block: {
    group: 'block', atom: true, isolating: true, selectable: true, draggable: false,
    attrs: { code: { default: '' }, fence: { default: '\`\`\`' }, fenceLen: { default: 3 } },
    toDOM: atomDOM('div', 'pm-mermaid', 'code'),
  },

  ...tableNodes({
    tableGroup: 'block',
    cellContent: 'paragraph',
    cellAttributes: {
      align: {
        default: null,
        getFromDOM: dom => (dom.style.textAlign || dom.getAttribute('align') || null) as CellAlign,
        setDOMAttr: (value, attrs) => { if (value) attrs.style = ((attrs.style as string) || '') + 'text-align: ' + value + ';'; },
      },
    },
  }),

  raw_html_block: {
    group: 'block', atom: true, selectable: true, draggable: false,
    attrs: { raw: { default: '' } },
    toDOM: atomDOM('div', 'pm-raw-html', 'raw'),
  },

  link_def: {
    group: 'block', atom: true, selectable: true, draggable: false,
    attrs: { id: { default: '' }, href: { default: '' }, title: { default: null }, raw: { default: '' } },
    toDOM: atomDOM('div', 'pm-link-def', 'raw'),
  },

  raw_markdown_fallback: {
    group: 'block', atom: true, selectable: true, draggable: false,
    attrs: { raw: { default: '' }, reason: { default: '' } },
    toDOM: atomDOM('div', 'pm-fallback', 'raw'),
  },

  // ---------------------------------------------------------------- Inline

  text: { group: 'inline' },

  hard_break: {
    group: 'inline', inline: true, selectable: false,
    attrs: { style: { default: 'spaces' } },
    parseDOM: [{ tag: 'br' }],
    toDOM: () => ['br'],
  },

  math_inline: {
    group: 'inline', inline: true, atom: true, selectable: true, draggable: false,
    attrs: { tex: { default: '' }, delim: { default: '$' }, origRaw: { default: null } },
    toDOM: atomDOM('span', 'pm-math-inline', 'tex'),
  },

  image: {
    group: 'inline', inline: true, atom: true, draggable: true,
    attrs: {
      src: { default: '' }, alt: { default: '' }, title: { default: null },
      width: { default: null }, height: { default: null }, htmlTag: { default: false }, origRaw: { default: null },
    },
    parseDOM: [{ tag: 'img[src]', getAttrs: dom => {
      const el = dom as HTMLElement;
      return { src: el.getAttribute('src'), alt: el.getAttribute('alt') || '', title: el.getAttribute('title'), width: el.getAttribute('width'), height: el.getAttribute('height') };
    } }],
    toDOM: node => ['img', { src: node.attrs.src, alt: node.attrs.alt, title: node.attrs.title, width: node.attrs.width, height: node.attrs.height }],
  },

  raw_html_inline: {
    group: 'inline', inline: true, atom: true, selectable: true, draggable: false,
    attrs: { raw: { default: '' } },
    toDOM: atomDOM('span', 'pm-raw-html-inline', 'raw'),
  },
};

// Reihenfolge = Rang: link liegt außen, dann strong, em, …, code innen (bestimmt die Verschachtelung beim Serialisieren).
const marks: Record<string, MarkSpec> = {
  link: {
    attrs: { href: { default: '' }, title: { default: null }, refId: { default: null }, refStyle: { default: null }, autolink: { default: false } },
    inclusive: false,
    parseDOM: [{ tag: 'a[href]', getAttrs: dom => ({ href: (dom as HTMLElement).getAttribute('href'), title: (dom as HTMLElement).getAttribute('title') }) }],
    toDOM: mark => ['a', { href: mark.attrs.href, title: mark.attrs.title }, 0],
  },
  strong: {
    attrs: { marker: { default: '**' } },
    parseDOM: [{ tag: 'strong' }, { tag: 'b' }],
    toDOM: () => ['strong', 0],
  },
  em: {
    attrs: { marker: { default: '*' } },
    parseDOM: [{ tag: 'em' }, { tag: 'i' }],
    toDOM: () => ['em', 0],
  },
  strike: {
    attrs: { marker: { default: '~~' } },
    parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }],
    toDOM: () => ['del', 0],
  },
  sub: { parseDOM: [{ tag: 'sub' }], toDOM: () => ['sub', 0] },
  sup: { parseDOM: [{ tag: 'sup' }], toDOM: () => ['sup', 0] },
  kbd: { parseDOM: [{ tag: 'kbd' }], toDOM: () => ['kbd', 0] },
  mark_hl: { parseDOM: [{ tag: 'mark' }], toDOM: () => ['mark', 0] },
  // Abweichung B1: kein excludes: '_' – Markdown erlaubt **`x`** und [`x`](u); siehe VERTRAEGE.md.
  code: {
    attrs: { ticks: { default: 1 } },
    code: true,
    parseDOM: [{ tag: 'code' }],
    // Keine Tipphilfen im Code (Smart Quotes, Gedankenstrich, Autokorrektur) – Neon-Risiko 5
    toDOM: () => ['code', { spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off' }, 0],
  },
};

export const schema = new Schema({ nodes, marks });

/** Alle Knotennamen laut Vertrag B (Test prüft, dass das Schema genau diese kennt). */
export const NODE_NAMES = Object.keys(nodes);
export const MARK_NAMES = Object.keys(marks);

// ---------------------------------------------------------------- Typen der Datei-Treue

/** Eigenschaften der Datei, die nicht im ProseMirror-Baum stehen. */
export interface SourceMeta {
  /** Datei begann mit U+FEFF. Im Bridge-Betrieb immer false (BOM gehört Swift, VERTRAEGE.md C). */
  bom: boolean;
  /** Überwiegendes Zeilenende; neue Zeilen bekommen es. */
  eol: '\n' | '\r\n';
  /** Nur bei gemischten Enden (oder einzelnem \r): Ende je Zeile des Originals; unveränderte Zeilen behalten es. */
  lineEndings: ('\n' | '\r\n' | '\r')[] | null;
  /** Datei endete mit einem Zeilenumbruch. */
  trailingNewline: boolean;
  /** Erkannte Konventionen für neu angelegte Blöcke. */
  bulletMarker: BulletMarker;
  indent: string;
  codeFence: Exclude<CodeFence, 'indented'>;
}

/** Ursprung eines geladenen Blocks (Top-Level oder list_item) für das Baseline-Patching. */
export interface BaselineEntry {
  /** Der beim Laden erzeugte Knoten; unverändert = referenzgleich (WeakMap) oder node.eq() (nach Undo). */
  origNode: PMNode;
  /** Exakter Quelltext des Blocks (ohne sepBefore). */
  raw: string;
  /** Trivia vor dem Block (Leerzeilen, bei Listenpunkten Einrückung/Umbruch), wie im Original. */
  sepBefore: string;
  /** Offset [from, to) von raw im normalisierten body (Diagnose, Scroll-Sync). */
  from: number;
  to: number;
}

/** Ergebnis des Schreib-Prüfers für einen neu serialisierten Block. */
export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: string; outMd: string; expected?: string; actual?: string; blockIndex?: number };

/** Typed Zugriff auf Knotentypen, damit Tippfehler beim Bauen auffallen. */
export type NodeName = keyof typeof nodes;
export type MarkName = keyof typeof marks;
export type { Attrs };
