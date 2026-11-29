// Vertrag A: was der Editor von MaTexKern (Kern/…/kern.js) nutzt. kern.js wird in der Shell vor dem Bundle geladen
// (marked.min.js, katex.min.js, kern.js); der Editor bringt keinen eigenen Markdown-Parser mit.

/** marked-Token (marked 17) – nur die Felder, auf die sich der Editor verlässt. Weitere Felder je Typ. */
export interface KernToken {
  type: string;
  /** Exakter Quelltext des Tokens; Top-Level-Tokens decken body lückenlos ab (siehe VERTRAEGE.md, Invariante A1). */
  raw: string;
  text?: string;
  tokens?: KernToken[];
  [feld: string]: unknown;
}

export interface TokenizeResult {
  /** Eingabe mit \r\n und \r → \n, sonst unverändert (kein BOM-Abschneiden). */
  src: string;
  /** Front Matter roh inklusive Schlussumbruch, sonst null. */
  frontmatter: string | null;
  /** src ohne Front Matter. */
  body: string;
  /** marked-Lexer-Ausgabe mit den Mathe-Erweiterungen aus kern.js. */
  tokens: KernToken[];
  /** Referenz-Definitionen [id]: url "titel" (Schlüssel klein geschrieben, wie marked). */
  links: Record<string, { href: string; title?: string | null }>;
}

export interface TokenizeOptions {
  /** true: jeder Zeilenumbruch hart (wie render). Standard false. */
  breaks?: boolean;
  /** false: keine Mathe-Tokens. Standard true. */
  math?: boolean;
}

export interface MaTexKernAPI {
  render(md: string, opts?: Record<string, unknown>): { html: string; headings: { level: number; text: string; id: string; line: number }[]; lines: { line: number; id: string }[] };
  tokenize(md: string, opts?: TokenizeOptions): TokenizeResult;
  /** KaTeX-HTML; Fehler werden als .math-error-Span geliefert, nie geworfen. */
  renderKatex(tex: string, display: boolean): string;
  /** Rohes HTML auf die Kern-Whitelist reduziert (Kommentare fallen weg, <img> neu gebaut). */
  safeHTML(html: string): string;
  /** Link-Ziel prüfen: erlaubtes Ziel (unverändert), '' für leer, null für verbotenes Schema. Ohne baseURL. */
  safeHref(href: string): string | null;
  renderMermaid(root: Element, opts?: Record<string, unknown>): Promise<void>;
}

/** Zugriff auf das globale MaTexKern (wirft, wenn kern.js fehlt). */
export function kern(): MaTexKernAPI {
  const k = (globalThis as { MaTexKern?: MaTexKernAPI }).MaTexKern;
  if (!k || typeof k.tokenize !== 'function') throw new Error('MaTexKern.tokenize fehlt: kern.js vor editor.bundle.js laden');
  return k;
}
