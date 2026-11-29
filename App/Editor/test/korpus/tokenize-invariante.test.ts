// Korpus: Lade-Invariante A1 von MaTexKern.tokenize über alle Dateien in .korpus/.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ladeKern } from '../../scripts/kern-laden.mjs';

const KORPUS = process.env.KORPUS || fileURLToPath(new URL('../../../../.korpus/', import.meta.url));
const vorhanden = existsSync(KORPUS + '_liste.txt');
// Bekannte marked-Lücke A1.1 (lazy Fortsetzung in verschachteltem Zitat verändert raw); 1A fängt sie per raw_markdown_fallback.
// Erlaubt nur für Dateien mit verschachteltem Zitat, höchstens 3.
const bekannt = (s: string) => /^>\s*>/m.test(s);

describe.skipIf(!vorhanden)('Korpus: tokenize-Invariante', () => {
  it('Kopf + raw aller Top-Level-Tokens ergibt den Text (außer bekannten Ausnahmen)', () => {
    const K = ladeKern();
    const liste = readFileSync(KORPUS + '_liste.txt', 'utf8').split('\n').filter(Boolean);
    const fehler: string[] = [], ausnahmen: string[] = [];
    for (const rel of liste) {
      let s = readFileSync(KORPUS + rel, 'utf8');
      if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
      const r = K.tokenize(s);
      if ((r.frontmatter ?? '') + r.tokens.map((t: { raw: string }) => t.raw).join('') !== r.src) (bekannt(r.src) ? ausnahmen : fehler).push(rel);
    }
    expect(liste.length).toBeGreaterThan(3000);
    expect(fehler).toEqual([]);
    expect(ausnahmen.length).toBeLessThanOrEqual(3);
  });
});
