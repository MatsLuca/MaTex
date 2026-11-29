// Etappe 1A: Markdown-Treue. Laden (Parser + Baseline), Speichern (Patching + Schreib-Prüfer), Vergleichsmaßstab.
import type { Node as PMNode } from 'prosemirror-model';
import type { SourceMeta, VerifyResult } from '../schema';
import { readSource, writeSource } from './source';
import { parseNorm, parseBlocks } from './parse';
import { serializeDoc, serBlock, pruefe, pruefeGanz, type SerOptionen, type SerErgebnis } from './serialize';
import { canonicalEqual, erstUnterschied, canonBlocks } from './canonical';
import type { Baseline } from './baseline';

export type { Baseline } from './baseline';
export type { SerOptionen, SerErgebnis } from './serialize';
export { canonicalEqual, erstUnterschied, canonBlocks, parseBlocks, pruefeGanz };

export interface Geladen {
  doc: PMNode;
  meta: SourceMeta;
  baseline: Baseline;
  /** Anzahl raw_markdown_fallback-Blöcke (Top-Level und verschachtelt). */
  fallbacks: number;
}

/** Datei-Text (wie gelesen, ggf. mit BOM und CRLF) → ProseMirror-Dokument + Baseline. */
export function loadMarkdown(text: string): Geladen {
  const { meta, norm } = readSource(text);
  const { doc, baseline } = parseNorm(norm, meta);
  let fallbacks = 0;
  doc.descendants(n => { if (n.type.name === 'raw_markdown_fallback') fallbacks++; return !n.isTextblock; });
  return { doc, meta, baseline: baseline!, fallbacks };
}

export interface Gespeichert extends SerErgebnis {
  /** Datei-Text: Original-Zeilenenden und BOM wiederhergestellt. */
  text: string;
}

/** Dokument → Datei-Text. ok=false heißt: nicht still schreiben (Neon-Plan 2, Notbremse). */
export function saveMarkdown(doc: PMNode, baseline: Baseline, opt: SerOptionen = {}): Gespeichert {
  const r = serializeDoc(doc, baseline, opt);
  return { ...r, text: writeSource(r.md, baseline.meta, baseline.src) };
}

/** Ohne Baseline (neues Dokument): alles frisch erzeugt, jeder Block geprüft. */
export function serializeFresh(doc: PMNode, opt: SerOptionen = {}): SerErgebnis {
  return serializeDoc(doc, null, opt);
}

/** Unverändert gegenüber dem Laden? (gleiche Top-Level-Folge, jeder Block referenz- oder strukturgleich) */
export function isClean(doc: PMNode, baseline: Baseline): boolean {
  const kids: PMNode[] = [];
  let front: PMNode | null = null;
  doc.forEach((n, _o, i) => { if (i === 0 && n.type.name === 'frontmatter') front = n; else kids.push(n); });
  if ((front ? (front as PMNode).attrs.raw : null) !== baseline.frontRaw) return false;
  const es = baseline.root.entries;
  if (kids.length !== es.length) return false;
  const used = new Set<any>();
  for (let i = 0; i < kids.length; i++) {
    const e = baseline.lookup(kids[i], baseline.root, i, used);
    if (!e || e !== es[i]) return false;
    used.add(e);
  }
  return true;
}

/** Nach dem Sichern (Vertrag C1 saved(rev)): neue Baseline aus dem geschriebenen Text, deren Einträge auf die Knoten des
 *  Editor-Baums zeigen – unveränderte Knoten bleiben so referenzgleich „sauber“. null, wenn der Text nicht zum Baum passt. */
export function rebaseline(doc: PMNode, text: string): Baseline | null {
  const L = loadMarkdown(text);
  const kids = (n: PMNode) => { const c: PMNode[] = []; n.forEach(x => c.push(x)); return c; };
  if (!canonicalEqual(kids(L.doc), kids(doc))) return null;
  // leere Absätze schreibt der Serializer nicht: beim Zuordnen überspringen
  const echteKids = (n: PMNode) => kids(n).filter(c => !(c.type.name === 'paragraph' && c.content.size === 0));
  const paare: [PMNode, PMNode, boolean][] = [];
  // Paar (Editor-Knoten, neu geladener Knoten). Gleich gebaut → Eintrag samt Inline-Gruppen; nur kanonisch gleich (z. B.
  // Leerraum am Zeilenende, weicher Umbruch) → Eintrag ohne Inline-Gruppen (deren Größen passen nicht zum Editor-Knoten),
  // sonst schriebe das nächste Speichern den ganzen Block neu und fasste Bytes außerhalb des Edits an.
  const lauf = (a: PMNode, b: PMNode) => {
    if (a.type !== b.type) return;
    if (a.isTextblock) {
      if (a.nodeSize === b.nodeSize && a.textContent === b.textContent) paare.push([b, a, true]);
      else if (canonicalEqual(a, b)) paare.push([b, a, false]);
      return;
    }
    if (!a.eq(b) && !canonicalEqual(a, b)) return;
    paare.push([b, a, true]);
    const ka = echteKids(a), kb = echteKids(b);
    if (ka.length === kb.length && !a.isAtom) for (let i = 0; i < ka.length; i++) lauf(ka[i], kb[i]);
  };
  const ka = echteKids(L.doc), kb = echteKids(doc);
  if (ka.length === kb.length) for (let i = 0; i < ka.length; i++) lauf(ka[i], kb[i]);
  for (const [editor, neu, inline] of paare) {
    if (!inline) { const e = L.baseline.map.get(neu); if (e) e.inline = null; }
    L.baseline.umhaengen(neu, editor);
  }
  return L.baseline;
}

/** Schreib-Prüfer für einen einzelnen Block (Neon: parseBlock(outMd, docLinks)). */
export function verifyBlock(node: PMNode | PMNode[], outMd: string, links: Record<string, { href: string; title?: string | null }> = {}, defs = ''): VerifyResult {
  const defCount = defs ? parseBlocks(defs).filter(n => n.type.name === 'link_def').length : 0;
  return pruefe(outMd, Array.isArray(node) ? node : [node], links, defs, defCount);
}

/** Einzelnen Block frisch serialisieren (ohne Baseline), z. B. für Zwischenablage/Tests. */
export function serializeBlock(node: PMNode, level = 0): string {
  return serBlock(node, null, { base: null, level, used: new Set(), links: {} });
}
