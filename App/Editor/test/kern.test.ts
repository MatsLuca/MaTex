// Vertrag A: Kern-Exports in Node (gleiche Dateien wie die App lädt).
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { ladeKern } from '../scripts/kern-laden.mjs';
import type { MaTexKernAPI } from '../src/kern';
import { kern } from '../src/kern';

const K: MaTexKernAPI = ladeKern();
const zusammen = (r: ReturnType<MaTexKernAPI['tokenize']>) => (r.frontmatter ?? '') + r.tokens.map(t => t.raw).join('');

describe('MaTexKern.tokenize', () => {
  it('ist global erreichbar', () => { expect(kern()).toBe(K); });

  it('liefert Kopf, body, raw-Tokens und Links', () => {
    const r = K.tokenize('---\na: 1\n---\n# H\r\n\r\nText $x$\n\n[l]: http://x\n');
    expect(r.frontmatter).toBe('---\na: 1\n---\n');
    expect(r.src).toBe('---\na: 1\n---\n# H\n\nText $x$\n\n[l]: http://x\n');
    expect(zusammen(r)).toBe(r.src);
    expect(r.tokens.map(t => t.type)).toEqual(['heading', 'paragraph', 'space', 'def']);
    expect(r.tokens[1].tokens!.map(t => t.type)).toEqual(['text', 'mathInlineDollar']);
    expect(r.links.l.href).toBe('http://x');
  });

  it('kennt alle Mathe-Begrenzer aus kern.js', () => {
    const r = K.tokenize('$$\na\n$$\n\n\\[\nb\n\\]\n\n\\begin{align}\nc &= d\n\\end{align}\n\nx \\(e\\) $$f$$ $5\n');
    const typen = r.tokens.filter(t => t.type !== 'space').map(t => t.type);
    expect(typen).toEqual(['mathBlockDollar', 'mathBlockBracket', 'mathEnvironment', 'paragraph']);
    const inl = r.tokens.at(-1)!.tokens!.map(t => t.type);
    expect(inl).toContain('mathInlineParen');
    expect(inl).toContain('mathInlineDollarPair');
    expect(inl).not.toContain('mathInlineDollar');
    expect(zusammen(r)).toBe(r.src);
  });

  it('math: false schaltet Mathe ab', () => {
    expect(K.tokenize('$x$', { math: false }).tokens[0].tokens!.map(t => t.type)).toEqual(['text']);
  });

  const zeichen = fc.constantFrom(...'ab $\\*_[]()|#~`<>&-+1.:!^\n\t '.split(''));
  const zufall = fc.array(zeichen, { maxLength: 80 }).map(a => a.join(''));

  it('wirft nie', () => {
    fc.assert(fc.property(zufall, s => { K.tokenize(s); }), { numRuns: 3000 });
  });

  it('Invariante A1 hält ohne die bekannten marked-Lücken (kein >, kein Leerraum am Zeilenende)', () => {
    fc.assert(fc.property(zufall, s => {
      const t = s.replace(/>/g, '').replace(/[ \t]+(?=\n|$)/g, '');
      const r = K.tokenize(t);
      expect(zusammen(r)).toBe(r.src);
    }), { numRuns: 3000 });
  });

  // A2: unvollständige Blockformeln dürfen start() nicht quadratisch machen (vorher 3000 Absätze mit \[: 40 s).
  it('viele offene Blockformeln bleiben schnell und lückenlos', () => {
    for (const offen of ['\\[ x', '$$ x', '\\begin{align} x']) {
      const md = Array.from({ length: 3000 }, (_, i) => 'a' + i + '\n' + offen).join('\n\n');
      const t = performance.now();
      const r = K.tokenize(md);
      K.render(md);
      expect(performance.now() - t, offen).toBeLessThan(1000);
      expect(zusammen(r)).toBe(r.src);
      expect(r.tokens.filter(x => x.type !== 'space').every(x => x.type === 'paragraph'), offen).toBe(true);
    }
  });

  // A2, Durchsicht Runde 2: Zitate und Listen lösen verschachtelte Lexer-Läufe aus. Ein Gedächtnis je Text wurde dabei
  // ständig verworfen, eine offene Formel in der Mitte machte jeden start()-Aufruf zur Regex über den ganzen Rest
  // (10 000 Blöcke: 1,4 s gegen 0,14 s ohne offene Formel). Maßstab: derselbe Text ohne die offene Zeile.
  it('offene Blockformel zwischen Zitaten und Listen bleibt so schnell wie ohne', () => {
    const vorne = 'p\n\n> q\n\n- l\n\n'.repeat(5000), hinten = 'p\n\n> q\n\n'.repeat(5000);
    const zeit = (md: string) => { const t = performance.now(); K.render(md); return performance.now() - t; };
    K.render(vorne + hinten);
    const ohne = Math.min(zeit(vorne + 'p\n\n' + hinten), zeit(vorne + 'p\n\n' + hinten));
    for (const offen of ['\\[', '$$', '\\begin{align}']) {
      const md = vorne + offen + '\n\n' + hinten;
      K.render(md);
      expect(Math.min(zeit(md), zeit(md)), offen).toBeLessThan(3 * ohne + 100);
      const r = K.tokenize(md);
      expect(zusammen(r)).toBe(r.src);
      expect(r.tokens.some(x => x.type.startsWith('math')), offen).toBe(false);
    }
  });

  it('keine geschlossene Formel wird übersehen (lange Texte, anderer Text vorher, verschachtelt)', () => {
    const fuell = 'x '.repeat(3000);
    const typen = (md: string) => K.tokenize(md).tokens.map(x => x.type).filter(x => x !== 'space');
    for (const [offen, zu, typ] of [['\\[ a', '\\[\nb\n\\]', 'mathBlockBracket'], ['$$ a', '$$\nb\n$$', 'mathBlockDollar']] as const) {
      K.tokenize(fuell + '\n\n' + offen);
      expect(typen(fuell + '\n' + zu + '\n\nu\n' + offen), offen).toEqual(['paragraph', typ, 'paragraph']);
    }
    // Offenes align, danach geschlossenes cases: geprüft wird je Umgebungsname.
    K.tokenize(fuell + '\n\n\\begin{cases} a');
    expect(typen('t\n\\begin{align} a\n\n' + fuell + '\n\\begin{cases} b \\end{cases}\n')).toEqual(['paragraph', 'paragraph', 'mathEnvironment']);
    // Gescheiterter Name schließt nur diesen Namen aus; "align*" ist ein anderer als "align".
    expect(typen('t\n\\begin{align} a\n\\begin{align*} b \\end{align*}\n')).toEqual(['paragraph', 'mathEnvironment']);
    // Formel im Zitat, offene Formel davor im äußeren Text.
    expect(typen('$$ offen\n\n> \\[\n> b\n> \\]\n')).toEqual(['paragraph', 'blockquote']);
    expect(K.tokenize('$$ offen\n\n> \\[\n> b\n> \\]\n').tokens.at(-1)!.tokens!.map(x => x.type)).toEqual(['mathBlockBracket']);
  });

  it('bekannte marked-Lücken der Invariante (VERTRAEGE.md A1) – 1A muss sie abfangen', () => {
    for (const s of ['- a\t', '+ a ', '#\n ', '>-\na']) {
      const r = K.tokenize(s);
      expect(zusammen(r), JSON.stringify(s)).not.toBe(r.src);
    }
  });
});

describe('MaTexKern.renderKatex / safeHTML / safeHref', () => {
  it('renderKatex rendert inline und display, Fehler ohne Wurf', () => {
    expect(K.renderKatex('x^2', false)).toContain('class="katex"');
    expect(K.renderKatex('x^2', true)).toContain('katex-display');
    expect(() => K.renderKatex('\\frac{1', false)).not.toThrow();
  });
  it('safeHTML: Überschriften, Ausrichtung und Links neu gebaut, alles andere an Attributen fällt weg', () => {
    expect(K.safeHTML('<h2 align="center" onclick="x">T</h2>')).toBe('<h2 align="center">T</h2>');
    expect(K.safeHTML('<div align="center" style="x">k</div><br />')).toBe('<div align="center">k</div><br>');
    expect(K.safeHTML('<a href="https://a.org/?x=1&amp;y=2" onmouseover="x">m</a>')).toBe('<a href="https://a.org/?x=1&amp;y=2">m</a>');
    expect(K.safeHTML('<a href="javascript:alert(1)">m</a><a href="java\tscript:x">n</a><a name="z">o</a>')).toBe('<a>m</a><a>n</a><a>o</a>');
    expect(K.safeHTML('<a href=\'"><script>x</script>\'>m</a>')).not.toContain('<script');
    expect(K.safeHTML('<abc x="1">')).toBe('&lt;abc x="1"&gt;');
  });

  it('safeHTML hält die Whitelist', () => {
    expect(K.safeHTML('<kbd>a</kbd><script>x</script><!-- k -->')).toBe('<kbd>a</kbd>&lt;script&gt;x&lt;/script&gt;');
  });
  it('safeHref lässt nur bekannte Schemata durch', () => {
    expect(K.safeHref('javascript:alert(1)')).toBeNull();
    expect(K.safeHref('https://x.de')).toBe('https://x.de');
    expect(K.safeHref('kap/eins.md')).toBe('kap/eins.md');
    expect(K.safeHref('')).toBe('');
  });
});
