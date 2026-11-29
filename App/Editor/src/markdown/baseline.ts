// Baseline: Ursprung jedes geladenen Blocks (Top-Level, verschachtelt, Listenpunkt, Tabellenzeile) für das Patching.
// Zuordnung nie per Index: primär WeakMap (referenzgleicher Knoten), sekundär Struktur-Hash + node.eq() (nach Undo).
import type { Node as PMNode } from 'prosemirror-model';
import type { BaselineEntry, SourceMeta } from '../schema';

/** Inline-Gruppe: ein Top-Level-Inline-Token (Text zeichenweise) mit seinem Quelltext und der Zahl erzeugter Positionen. */
export interface Gruppe { raw: string; n: number }

/** Quelltext eines Absatzes/einer Überschrift, zerlegt in Gruppen; pre/post = Rohtext vor/nach dem Inline-Teil. */
export interface InlineBasis { gruppen: Gruppe[]; pre: string; post: string }

/** Folge von Einträgen eines Behälters (Dokument, Zitat, Listenpunkt-Inhalt, Liste, Tabelle). */
export interface Behaelter { entries: Eintrag[]; lead: string; tail: string }

export interface Eintrag extends BaselineEntry {
  parent: Behaelter;
  index: number;
  /** Kinder in Koordinaten des Behälter-Inhalts (Zitat ohne '>', Listenpunkt ausgerückt, Liste → Punkte, Tabelle → Zeilen). */
  kids?: Behaelter | null;
  inline?: InlineBasis | null;
  /** Nur Tabellen: Trennzeile im Original. */
  delimLine?: string;
}

export class Baseline {
  readonly map = new WeakMap<PMNode, Eintrag>();
  private byHash: Map<string, Eintrag[]> | null = null;
  private alle: Eintrag[] = [];
  constructor(
    readonly root: Behaelter,
    /** Normalisierter Ausgangstext (LF, ohne BOM) – für Zeilenenden und Diagnose. */
    readonly src: string,
    readonly meta: SourceMeta,
    readonly frontRaw: string | null,
    readonly links: Record<string, { href: string; title?: string | null }>,
  ) {}

  add(node: PMNode, e: Eintrag) { this.map.set(node, e); this.alle.push(e); this.byHash = null; }

  /** Eintrag auf einen anderen (gleichwertigen) Knoten umhängen – nach dem Sichern zeigt die Baseline auf den Editor-Baum. */
  umhaengen(alt: PMNode, neu: PMNode): boolean {
    const e = this.map.get(alt);
    if (!e) return false;
    this.map.delete(alt);
    e.origNode = neu;
    this.map.set(neu, e);
    this.byHash = null;
    return true;
  }

  /** Eintrag zu einem Knoten: erst Identität, dann Struktur-Hash + eq (bevorzugt im selben Behälter, erwarteter Index). */
  lookup(node: PMNode, cont: Behaelter | null, expect: number, used: Set<Eintrag>, ausser?: Set<Eintrag>): Eintrag | null {
    const m = this.map.get(node);
    if (m) return m;
    if (!this.byHash) { this.byHash = new Map(); for (const e of this.alle) { const h = strukturHash(e.origNode); const l = this.byHash.get(h); l ? l.push(e) : this.byHash.set(h, [e]); } }
    const kand = this.byHash.get(strukturHash(node));
    if (!kand) return null;
    let best: Eintrag | null = null, score = -1;
    for (const e of kand) {
      // ausser: Einträge, die ein anderer Knoten des Behälters per Identität hält (gleicher Absatz zweimal: der neue stiehlt
      // dem alten sonst Eintrag und Trennzeichen)
      if ((ausser && ausser.has(e)) || !e.origNode.eq(node)) continue;
      const s = (e.parent === cont ? 4 : 0) + (e.index === expect ? 2 : 0) + (used.has(e) ? 0 : 1);
      if (s > score) { best = e; score = s; }
    }
    return best;
  }
}

/** Billiger Struktur-Hash: Typ, Größe, Textlänge, Text-Hash. Kollisionen löst node.eq(). */
export function strukturHash(n: PMNode): string {
  const t = n.textContent;
  let h = 2166136261;
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 16777619); }
  return n.type.name + ':' + n.nodeSize + ':' + t.length + ':' + (h >>> 0).toString(36);
}
