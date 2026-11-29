// Fuzzing (fast-check): zufälliges Markdown und zufällige Bäume mit Sonderzeichen → Serialisieren, neu Parsen, Baumvergleich.
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { Node as PMNode } from 'prosemirror-model';
import { ladeKern } from '../../scripts/kern-laden.mjs';
import { schema } from '../../src/schema';
import { loadMarkdown, saveMarkdown, serializeFresh, isClean } from '../../src/markdown/index';
import { zustand, rueckgaengig, nurImBereich } from './edits';

ladeKern();
const S = schema;
const RUNS = Number(process.env.FUZZ_RUNS || 1500);
const SONDER = '* _ \\ $ [ ] ( ) | # > ~ ` < > & ! - + . : = ^ { @'.split(' ');
/** Adressen, die GFM ohne Klammern zu Links macht (https://…, www.…, E-Mail). */
const ADRESSEN = ['https://b.de', 'www.m.de', 'a@b.de', 'http://x.de/p?q=1', 'ftp://f.de'];

// ---------------------------------------------------------------- zufälliges Markdown

// Tabs nur im Byte-Test: in faulen Fortsetzungszeilen von Listenpunkten macht marked aus eingerückten Tabs Leerzeichen,
// Code mit Tab ist dort nicht darstellbar (Schreib-Prüfer meldet es; Absatz-Text bekommt &#9;).
const zeichenMitTab = fc.constantFrom(...'ab x1 $\\*_[]()|#~`<>&-+.:!^\t'.split(''), ' ', ' ', 'e', 'Wort', ...ADRESSEN);
// Strenges Alphabet ohne ~ und ` im Fließtext: Tilde/Backtick neben * _ treffen marked-Eigenheiten beim Flankieren
// (Durchgestrichen und Code werden nicht maskiert). Mit vollem Alphabet misst der letzte Test die Quote (Schreib-Prüfer
// erkennt jeden Fall, es wird nie still geschrieben).
const zeichen = fc.constantFrom(...'ab x1 $\\*_[]()|#<>&-+.:!^'.split(''), ' ', ' ', 'e', 'Wort');
const zeichenVoll = fc.constantFrom(...'ab x1 $\\*_[]()|#~`<>&-+.:!^@'.split(''), ' ', ' ', 'e', 'Wort', ...ADRESSEN);
const wortAus = (z: fc.Arbitrary<string>) => fc.array(z, { minLength: 1, maxLength: 12 }).map(a => a.join(''));
const zeilenKopf = fc.constantFrom('', '', '', '# ', '## ', '- ', '* ', '1. ', '2) ', '> ', '> > ', '    ', '  - ', '- [ ] ', '- [x] ', '| ', '');
const zeileAus = (wort: fc.Arbitrary<string>) => fc.oneof(
  { weight: 8, arbitrary: fc.tuple(zeilenKopf, fc.array(wort, { maxLength: 6 })).map(([k, w]) => k + w.join(' ')) },
  { weight: 2, arbitrary: fc.constantFrom('---', '***', '```', '```js', '~~~', '$$', '\\[', '\\]', '\\begin{align}', '\\end{align}', '| a | b |', '|---|:-:|', '| $\\|x\\|$ | `p\\|q` |', '[id]: http://x.de "T"', '<div>', '</div>', '<!-- k -->', '<details>', 'Titel', '===', '$x$ und \\(y\\) $$z$$ $5', '**f** *k* ~~d~~ <kbd>K</kbd> H<sub>2</sub>O', '[l](http://u.de) <http://a.de> ![b](c.png) [r][id]', '&amp; &rarr; &#42;', 'a  ', 'b\\') },
);
const mdAus = (z: fc.Arbitrary<string>) => fc.array(fc.tuple(zeileAus(wortAus(z)), fc.constantFrom('\n', '\n', '\n\n', '\n\n\n', '\n \n')), { maxLength: 14 })
  .map(a => a.map(([z, s]) => z + s).join(''));
const markdown = mdAus(zeichen);
const datei = fc.tuple(mdAus(zeichenMitTab), fc.boolean(), fc.boolean(), fc.boolean()).map(([md, crlf, bom, ohneSchluss]) => {
  let s = ohneSchluss ? md.replace(/\n+$/, '') : md;
  if (crlf) s = s.replace(/\n/g, '\r\n');
  return (bom ? String.fromCharCode(0xfeff) : '') + s;
});

describe('Fuzzing: zufälliges Markdown', () => {
  it('laden + speichern ist byte-gleich (CRLF, BOM, ohne Schlussumbruch)', () => {
    fc.assert(fc.property(datei, md => {
      const L = loadMarkdown(md);
      const out = saveMarkdown(L.doc, L.baseline);
      expect(out.text).toBe(md);
      expect(isClean(L.doc, L.baseline)).toBe(true);
    }), { numRuns: RUNS * 2 });
  });

});

function tippe(md: string, wahl: number, txt: string): { ok: boolean; region: boolean; undo: boolean; info: string } {
  const L = loadMarkdown(md);
  const st = zustand(L.doc);
  const stellen: { at: number; top: number }[] = [];
  L.doc.forEach((top, off, ti) => {
    if (top.type.name === 'frontmatter') return;
    top.descendants((n, p) => {
      if (n.isText && n.text!.length >= 2 && !n.marks.some(m => m.type.name === 'code' || m.type.name === 'link')) {
        for (let k = 1; k < n.text!.length; k++) stellen.push({ at: off + 1 + p + k, top: ti });
      }
      return n.type.name !== 'code_block';
    });
  });
  if (!stellen.length) return { ok: true, region: true, undo: true, info: '' };
  const s = stellen[wahl % stellen.length];
  const st1 = st.apply(st.tr.insertText(txt, s.at));
  const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
  // Bereich: der Block samt Trennzeichen zu den Nachbarn (eine Bearbeitung kann die Naht ändern müssen, z. B. wenn
  // aus "2)" ein Wort wird, das sonst faul an den Listenpunkt davor hängen würde)
  const e = L.baseline.map.get(L.doc.child(s.top));
  let region = true;
  if (e) {
    const es = L.baseline.root.entries, vor = es[e.index - 1], nach = es[e.index + 1];
    region = nurImBereich(L.baseline.src, out.md, [vor ? vor.to : 0, nach ? nach.from : L.baseline.src.length]);
  }
  const undo = saveMarkdown(rueckgaengig(st1).doc, L.baseline).text === md;
  return { ok: out.ok, region, undo, info: JSON.stringify({ md, txt, at: s.at, out: out.md, p: out.problems[0] }) };
}
const EINFUEGEN = fc.constantFrom(...SONDER, ...ADRESSEN, ' https://b.de ', ' Wort ', '$x$', '`a`', '**', '\\(', '1. ', '\n', '~~', '- [ ] ', '| ', '<b>', '&amp;');

describe('Messung: Zufalls-Markdown mit marked-Eigenheiten (Quote; nie still falsch)', () => {
  // Zufälliges Markdown trifft Randfälle, in denen marked anders flankiert/maskiert als CommonMark (Tilde, Backtick,
  // Mathe neben * _, faule Zitate). Dort kann der Serializer manche Bäume nicht neu schreiben; der Schreib-Prüfer meldet
  // jeden solchen Fall (ok = false), es wird nie still geschrieben. Gemessen wird die Quote, verlangt > 97 %.
  it('frisch serialisiert: schreibbar und Fixpunkt nach einer Runde', () => {
    let ok = 0, n = 0, fix = 0, streng = 0;
    fc.assert(fc.property(mdAus(zeichenVoll), md => {
      n++;
      const L = loadMarkdown(md);
      const f1 = serializeFresh(L.doc, { verify: 'full' });
      if (!f1.ok) return;
      ok++;
      const f2 = serializeFresh(loadMarkdown(f1.md).doc, { verify: 'full' });
      if (f2.ok && serializeFresh(loadMarkdown(f2.md).doc).md === f2.md) fix++;
      if (f1.md === f2.md) streng++;
    }), { numRuns: RUNS });
    console.log('Fuzz Zufalls-Markdown frisch: schreibbar ' + ok + '/' + n + ', Fixpunkt ' + fix + '/' + ok + ', streng idempotent ' + streng + '/' + ok);
    expect(ok / n).toBeGreaterThan(0.97);
    expect(fix / ok).toBeGreaterThan(0.99);
  });
  it('Sonderzeichen tippen in Zufalls-Markdown: Quote ok, Bereich, Undo', () => {
    let ok = 0, n = 0, region = 0, undo = 0;
    fc.assert(fc.property(mdAus(zeichenVoll), fc.nat(), EINFUEGEN, (md, w, t) => {
      const r = tippe(md, w, t);
      n++; if (r.ok) ok++; if (r.ok && r.region) region++; if (r.undo) undo++;
      if (r.ok && !r.region) console.log('Fuzz Bereich verletzt: ' + r.info);
    }), { numRuns: RUNS });
    console.log('Fuzz Zufalls-Markdown tippen: Prüfer ok ' + ok + '/' + n + ', Bereich ' + region + '/' + ok + ', Undo ' + undo + '/' + n);
    expect(ok / n).toBeGreaterThan(0.97);
    expect(region).toBe(ok);
    expect(undo).toBe(n);
  });
});

// ---------------------------------------------------------------- zufällige Bäume
// Aufgabenpunkte beginnen mit einem Absatz (GFM: die Box gehört zum ersten Absatz).

const innen = fc.array(fc.constantFrom(...'abcxyz019 '.split(''), ...SONDER, 'https://', 'www.', '@'), { minLength: 0, maxLength: 6 }).map(a => a.join(''));
// Text eines Segments beginnt und endet alphanumerisch, damit Marks an ihren Rändern flankieren können (CommonMark)
const segText = fc.tuple(fc.constantFrom('a', 'B', '7', 'z'), innen, fc.constantFrom('c', 'D', '3', 'q')).map(([a, b, c]) => a + b + c);
const markSet = fc.subarray(['strong', 'em', 'strike', 'code', 'sub', 'link'], { maxLength: 2 });
const tex = fc.array(fc.constantFrom(...'ab x^2_{}|+=\\frac'.split(''), '\\alpha', ' '), { minLength: 1, maxLength: 8 }).map(a => a.join('').trim() || 'x');
const segment = fc.oneof(
  { weight: 6, arbitrary: fc.tuple(segText, markSet).map(([t, ms]) => ({ t, ms })) },
  { weight: 1, arbitrary: fc.tuple(tex, fc.constantFrom('$', '\\(', '$$')).map(([x, d]) => ({ math: x.replace(/[\s\\]+$/, '').trim() || 'x', d })) },
  { weight: 1, arbitrary: fc.constant({ br: true }) },
);
type Seg = { t?: string; ms?: string[]; math?: string; d?: string; br?: boolean };
function inline(segs: Seg[], tabelle = false): PMNode[] {
  const out: PMNode[] = [];
  segs.forEach((s, i) => {
    if (i > 0) out.push(S.text(' '));
    // Code mit < > Backtick Backslash [ ] ~: marked maskiert <…> und `…` naiv beim Suchen von **/* und entmaskiert \[ in
    // Link-Texten (bekannte marked-Eigenheiten, der Schreib-Prüfer meldet solche Fälle), daher hier ohne diese Zeichen im Code
    if (s.t) out.push(S.text((s.ms || []).includes('code') ? s.t.replace(/[<>`\\[\]~]/g, 'x') : s.t, (s.ms || []).map(m => m === 'link' ? S.marks.link.create({ href: 'http://x.de/' + i }) : S.marks[m].create())));
    else if (s.math !== undefined) out.push(S.node('math_inline', { tex: s.math, delim: s.d }));
    else if (s.br && !tabelle && i > 0 && i < segs.length - 1) out.push(S.node('hard_break'));
  });
  return out;
}
const absatz = fc.array(segment, { minLength: 1, maxLength: 6 }).map(s => S.node('paragraph', null, inline(s as Seg[])));
const block: fc.Arbitrary<PMNode> = fc.letrec(tie => ({
  block: fc.oneof(
    { weight: 6, arbitrary: absatz },
    { weight: 2, arbitrary: fc.tuple(fc.integer({ min: 1, max: 6 }), fc.array(segment, { minLength: 1, maxLength: 4 })).map(([l, s]) => S.node('heading', { level: l }, inline((s as Seg[]).filter(x => !x.br)))) },
    { weight: 2, arbitrary: fc.tuple(fc.boolean(), fc.boolean(), fc.array(fc.tuple(fc.oneof(fc.constant(null), fc.boolean()), fc.array(tie('inner') as fc.Arbitrary<PMNode>, { minLength: 1, maxLength: 2 })), { minLength: 1, maxLength: 3 }))
      .map(([ord, tight, items]) => S.node(ord ? 'ordered_list' : 'bullet_list', { tight }, items.map(([c, kids]) => S.node('list_item', { checked: kids[0].type.name === 'paragraph' && kids[0].textContent.trim() ? c : null }, kids)))) },
    { weight: 1, arbitrary: fc.array(tie('inner') as fc.Arbitrary<PMNode>, { minLength: 1, maxLength: 2 }).map(k => S.node('blockquote', null, k)) },
    { weight: 1, arbitrary: fc.tuple(fc.constantFrom('', 'js', 'py'), fc.array(fc.constantFrom('x = 1', '```', '~~~', '    ein', '', '$$', '# h'), { minLength: 1, maxLength: 4 })).map(([l, z]) => S.node('code_block', { lang: l, info: l }, [S.text(z.join('\n') || 'x')])) },
    { weight: 1, arbitrary: fc.tuple(tex, fc.constantFrom('$$', '\\[', 'env')).map(([x, d]) => S.node('math_block', { tex: d === 'env' ? '\\begin{align}\n' + x + ' &= 1\n\\end{align}' : x, delim: d, envName: d === 'env' ? 'align' : null })) },
    { weight: 1, arbitrary: fc.tuple(fc.integer({ min: 1, max: 3 }), fc.array(fc.array(segment, { minLength: 1, maxLength: 2 }), { minLength: 2, maxLength: 9 }), fc.constantFrom(null, 'left', 'center', 'right'))
      .map(([cols, zellen, al]) => {
        const rows = Math.max(2, Math.floor(zellen.length / cols));
        // TeX-Norm \\| ist in einer GFM-Zelle nicht darstellbar (bekannt, Schreib-Prüfer meldet es) – hier ausgelassen
        const ohneNorm = (s: Seg[]) => s.map(x => (x.math !== undefined ? { ...x, math: x.math.replace(/\\+(?=\|)/g, '') || 'x' } : x));
        const z = (r: number, c: number) => S.node(r === 0 ? 'table_header' : 'table_cell', { align: c === 0 ? al : null }, [S.node('paragraph', null, inline(ohneNorm(zellen[(r * cols + c) % zellen.length] as Seg[]), true))]);
        return S.node('table', null, Array.from({ length: rows }, (_, r) => S.node('table_row', null, Array.from({ length: cols }, (_, c) => z(r, c)))));
      }) },
    { weight: 1, arbitrary: fc.constant(S.node('horizontal_rule')) },
  ),
  inner: fc.oneof({ weight: 4, arbitrary: absatz }, { weight: 1, arbitrary: tie('block') as fc.Arbitrary<PMNode> }),
})).block as fc.Arbitrary<PMNode>;
const dokument = fc.array(block, { minLength: 1, maxLength: 6 }).map(b => S.node('doc', null, b));

describe('Fuzzing: zufällige Bäume mit Sonderzeichen', () => {
  it('Serialisieren + neu Parsen ergibt denselben Baum (Schreib-Prüfer ganzes Dokument)', () => {
    fc.assert(fc.property(dokument, d => {
      d.check();
      const f = serializeFresh(d, { verify: 'full' });
      expect(f.ok, JSON.stringify({ md: f.md, p: f.problems })).toBe(true);
    }), { numRuns: RUNS });
  });
});

describe('Fuzzing: Sonderzeichen tippen in zufälligen Bäumen (Absätze, Überschriften, Listen, Tabellen, Formeln)', () => {
  it('Prüfer ok, nur der Block (samt Naht) ändert sich, Undo = Original', () => {
    fc.assert(fc.property(dokument, fc.nat(), EINFUEGEN, (d, w, t) => {
      const md = serializeFresh(d).md;
      const r = tippe(md, w, t);
      expect(r.ok, r.info).toBe(true);
      expect(r.region, r.info).toBe(true);
      expect(r.undo, r.info).toBe(true);
    }), { numRuns: RUNS });
  });
});

// Tabs in Code im Listenpunkt (Durchsicht 1A, Runde 2): marked liest sie in Fortsetzungszeilen als vier Leerzeichen.
const tabZeile = fc.tuple(fc.constantFrom('\t', '', '  \t', ' ', '\t\t'), fc.constantFrom('return 1', 'x\ty', 'a := b', 'f(\tg)', '{}'));
const tabPunkt = fc.tuple(fc.constantFrom('- ', '1. ', '-\t', '* ', '- [ ] '), fc.boolean(), fc.boolean(), fc.array(tabZeile, { minLength: 1, maxLength: 3 }), fc.boolean(), fc.constantFrom('go', '', 'sh'))
  .map(([kopf, spanne, mehr, code, eingerueckt, lang]) => {
    const ind = kopf === '-\t' ? '\t' : kopf === '1. ' ? '   ' : kopf === '- [ ] ' ? '  ' : '  ';
    let s = kopf + 'Punkt' + (spanne ? ' `c\td`' : '') + '\n';
    if (mehr) s += ind + 'mehr\tText `p\tq` x\n';
    if (eingerueckt) s += '\n' + code.map(([a, b]) => ind + '    ' + a + b).join('\n') + '\n';
    else s += '\n' + ind + '```' + lang + '\n' + code.map(([a, b]) => ind + a + b).join('\n') + '\n' + ind + '```\n';
    return s;
  });
const tabDatei = fc.tuple(fc.array(tabPunkt, { minLength: 1, maxLength: 3 }), fc.constantFrom('', '# Kopf\n\n', 'Absatz davor\n\n'), fc.constantFrom('', '\nSchluss\n'))
  .map(([p, vor, nach]) => vor + p.join('') + nach);

describe('Fuzzing: Tippen in Code mit Tabs im Listenpunkt', () => {
  it('Prüfer ok, kein Tab im Code geht verloren, außerhalb der Liste kein Byte anders, Undo = Original', () => {
    // jede Code-Zeile bzw. Code-Spanne mit Tab steht so in der Datei (sonst wäre der Tab zu Leerzeichen geworden)
    const tabStuecke = (d: PMNode) => { const a: string[] = []; d.descendants(c => { if (c.type.name === 'code_block') a.push(...c.textContent.split('\n').filter(z => z.includes('\t'))); else if (c.isText && c.marks.some(m => m.type.name === 'code') && c.text!.includes('\t')) a.push(c.text!); return true; }); return a; };
    fc.assert(fc.property(tabDatei, fc.nat(), fc.constantFrom('X', '\t', ' ', 'Y\tZ', '\n', '\n\t', '{}'), (md, wahl, txt) => {
      const L = loadMarkdown(md);
      const stellen: { at: number; code: boolean; list: number }[] = [];
      L.doc.forEach((top, off, ti) => top.descendants((n, p) => {
        if (n.isText) for (let k = 0; k <= n.text!.length; k++) {
          const at = off + 1 + p + k;
          const $p = L.doc.resolve(at);
          const imBlock = $p.parent.type.name === 'code_block', imSpan = n.marks.some(m => m.type.name === 'code');
          if (!imBlock && txt.includes('\n')) continue; // Zeilenumbruch nur im Code-Block (sonst teilt Enter den Absatz)
          if (top.type.name.endsWith('_list')) stellen.push({ at, code: imBlock || (imSpan && k > 0 && k < n.text!.length), list: ti });
        }
        return true;
      }));
      if (!stellen.length) return;
      const s = stellen[wahl % stellen.length];
      const st = zustand(L.doc);
      const st1 = st.apply(st.tr.insertText(txt, s.at));
      const out = saveMarkdown(st1.doc, L.baseline, { verify: 'full' });
      const info = JSON.stringify({ md, txt, at: s.at, out: out.md, p: out.problems[0] });
      expect(out.ok, info).toBe(true);
      for (const z of tabStuecke(st1.doc)) expect(out.md.includes(z), info + ' fehlt: ' + JSON.stringify(z)).toBe(true);
      const e = L.baseline.map.get(L.doc.child(s.list))!;
      expect(nurImBereich(L.baseline.src, out.md, [e.from, e.to]), info).toBe(true);
      expect(saveMarkdown(rueckgaengig(st1).doc, L.baseline).text, info).toBe(md);
    }), { numRuns: RUNS });
  });
});
