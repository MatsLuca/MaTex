// Vertrag B: Schema baut, kennt alle Knoten/Marks und erlaubt die vereinbarten Formen.
import { describe, it, expect } from 'vitest';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import { splitListItem, sinkListItem, liftListItem, wrapInList } from 'prosemirror-schema-list';
import type { Node as PMNode } from 'prosemirror-model';
import { schema, NODE_NAMES, MARK_NAMES } from '../src/schema';

// Hilfen für die Listen-Befehle (B5): Zustand bauen, Cursor an Text setzen, Befehl anwenden.
const s = schema;
const p = (t: string) => s.node('paragraph', null, t ? [s.text(t)] : []);
const li = (...c: PMNode[]) => s.node('list_item', null, c);
const ul = (...c: PMNode[]) => s.node('bullet_list', null, c);
const doc = (...c: PMNode[]) => s.node('doc', null, c);
function nach(d: PMNode, text: string, cmd: Command, offset = text.length): PMNode | null {
  let pos = -1;
  d.descendants((n, at) => { if (pos < 0 && n.isText && n.text!.includes(text)) pos = at + n.text!.indexOf(text) + offset; });
  expect(pos, text).toBeGreaterThan(0);
  const st = EditorState.create({ doc: d, selection: TextSelection.create(d, pos) });
  let out: PMNode | null = null;
  cmd(st, tr => { out = tr.doc; });
  if (out) (out as PMNode).check();
  return out;
}
// Kurzform zum Vergleichen: Struktur ohne Attribute.
const form = (n: PMNode): string => n.isText ? JSON.stringify(n.text) : n.type.name + (n.childCount ? '(' + n.children.map(form).join(',') + ')' : '');
const item = s.nodes.list_item;

describe('schema', () => {
  it('kennt genau die vereinbarten Knoten und Marks', () => {
    expect(new Set(Object.keys(schema.nodes))).toEqual(new Set(NODE_NAMES));
    for (const n of ['doc', 'frontmatter', 'paragraph', 'heading', 'blockquote', 'horizontal_rule', 'bullet_list', 'ordered_list',
      'list_item', 'code_block', 'math_block', 'mermaid_block', 'table', 'table_row', 'table_header', 'table_cell',
      'raw_html_block', 'link_def', 'raw_markdown_fallback', 'text', 'hard_break', 'math_inline', 'image', 'raw_html_inline']) {
      expect(schema.nodes[n], n).toBeDefined();
    }
    expect(MARK_NAMES).toEqual(['link', 'strong', 'em', 'strike', 'sub', 'sup', 'kbd', 'mark_hl', 'code']);
  });

  it('baut ein Dokument mit Kopf, Liste, Tabelle und Mathe', () => {
    const s = schema;
    const p = (t: string) => s.node('paragraph', null, t ? [s.text(t)] : []);
    const doc = s.node('doc', null, [
      s.node('frontmatter', { raw: '---\na: 1\n---\n' }),
      s.node('heading', { level: 2, style: 'setext' }, [s.text('T')]),
      s.node('bullet_list', { marker: '*', tight: true }, [s.node('list_item', { checked: false }, [p('a')])]),
      s.node('table', null, [
        s.node('table_row', null, [s.node('table_header', { align: 'left' }, [p('A')])]),
        s.node('table_row', null, [s.node('table_cell', null, [s.node('paragraph', null, [s.node('math_inline', { tex: '|x|', delim: '$' })])])]),
      ]),
      s.node('math_block', { tex: 'a &= b', delim: 'env', envName: 'align' }),
      s.node('paragraph', null, [s.text('code', [s.mark('link', { href: 'u' }), s.mark('strong'), s.mark('code')])]),
    ]);
    expect(() => doc.check()).not.toThrow();
    expect(doc.child(5).firstChild!.marks.map(m => m.type.name)).toEqual(['link', 'strong', 'code']);
  });

  it('Tabellenzellen haben genau einen Absatz', () => {
    const cell = schema.nodes.table_cell;
    expect(cell.spec.content).toBe('paragraph');
    expect(() => cell.create(null, [schema.node('paragraph'), schema.node('paragraph')]).check()).toThrow();
  });

  it('list_item erlaubt jeden Block als ersten Inhalt (B5)', () => {
    for (const first of [ul(li(p('x'))), s.node('code_block', null, [s.text('c')]), s.node('math_block', { tex: 'h' }),
      s.node('blockquote', null, [p('q')]), s.node('heading', { level: 2 }, [s.text('h')]), s.node('horizontal_rule'), p('')]) {
      expect(() => doc(ul(li(first, p('danach')))).check(), first.type.name).not.toThrow();
    }
    expect(() => doc(ul(s.node('list_item', null, []))).check()).toThrow();
  });

  it('prosemirror-schema-list arbeitet mit block+ (splitListItem, sinkListItem, liftListItem, wrapInList)', () => {
    // Normalfall: Absatz zuerst.
    expect(form(nach(doc(ul(li(p('ab')))), 'ab', splitListItem(item), 1)!)).toBe('doc(bullet_list(list_item(paragraph("a")),list_item(paragraph("b"))))');
    expect(form(nach(doc(ul(li(p('a')), li(p('b')))), 'b', sinkListItem(item))!)).toBe('doc(bullet_list(list_item(paragraph("a"),bullet_list(list_item(paragraph("b"))))))');
    expect(form(nach(doc(ul(li(p('a')), li(p('b')))), 'b', liftListItem(item))!)).toBe('doc(bullet_list(list_item(paragraph("a"))),paragraph("b"))');
    expect(form(nach(doc(p('w')), 'w', wrapInList(s.nodes.bullet_list))!)).toBe('doc(bullet_list(list_item(paragraph("w"))))');
    // Leerer Punkt ("-" → leerer Absatz) bleibt gültig, wenn der Punkt davor herausgehoben wird.
    expect(form(nach(doc(ul(li(p('a')), li(p('')))), 'a', liftListItem(item))!)).toBe('doc(paragraph("a"),bullet_list(list_item(paragraph)))');
    // Punkt beginnt mit verschachtelter Liste ("- - x"): Teilen im inneren Punkt bleibt innen.
    expect(form(nach(doc(ul(li(ul(li(p('xy')))))), 'xy', splitListItem(item), 1)!))
      .toBe('doc(bullet_list(list_item(bullet_list(list_item(paragraph("x")),list_item(paragraph("y"))))))');
    // Punkt beginnt mit Zitat ("- > q"): Teilen trifft nicht das Zitat-Innere (Absatz liegt nicht direkt im Punkt).
    expect(nach(doc(ul(li(s.node('blockquote', null, [p('qr')])))), 'qr', splitListItem(item), 1)).toBeNull();
    // Zweiter Absatz nach Formel ("- $$h$$\n  text"): Teilen am Ende legt einen neuen Punkt an.
    expect(form(nach(doc(ul(li(s.node('math_block', { tex: 'h' }), p('t')))), 't', splitListItem(item))!))
      .toBe('doc(bullet_list(list_item(math_block,paragraph("t")),list_item(paragraph)))');
    // Achtung für 1B: im Code-Block eines Punkts würde splitListItem den Block teilen → Enter-Keymap: newlineInCode zuerst.
    expect(form(nach(doc(ul(li(s.node('code_block', null, [s.text('cd')])))), 'cd', splitListItem(item), 1)!))
      .toBe('doc(bullet_list(list_item(code_block("c")),list_item(code_block("d"))))');
    // Einrücken eines Punkts, der mit Code beginnt.
    expect(form(nach(doc(ul(li(p('a')), li(s.node('code_block', null, [s.text('c')])))), 'c', sinkListItem(item))!))
      .toBe('doc(bullet_list(list_item(paragraph("a"),bullet_list(list_item(code_block("c"))))))');
  });

  it('frontmatter nur ganz vorn', () => {
    const fm = schema.node('frontmatter', { raw: '' });
    expect(() => schema.node('doc', null, [schema.node('paragraph'), fm]).check()).toThrow();
  });
});
