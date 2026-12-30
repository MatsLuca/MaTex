# Changelog

## Unreleased

- Page margins follow the window instead of the zoom level, and small windows or large zoom use a tighter layout, so more
  text and more whole tables fit.
- Wide tables and formulas may extend past the text column to the window edge; if they still do not fit, the edge fades out
  to show there is more to scroll (needs macOS 26 or later). Equation numbers no longer overlap long formulas.
- Raw HTML headings, links and `align` are rendered instead of shown as tags, also in Quick Look.
- The space for the table toolbar appears only while editing that table; the clicked cell stays in place.
- Notices appear at the bottom of the window and no longer cover the table toolbar.
- PDF export no longer cuts off wide tables and long code lines. Tables that do not fit get slightly smaller type, then
  breaks inside long words, then are split into tables below each other that each repeat the first column. Tables longer
  than a page break between rows.
- PDF export no longer cuts off wide display formulas, and equation numbers no longer overlap them. Formulas that do not fit
  get smaller, then break after operators and relations; the number stays on the last line.
- Left, centered and right-aligned table columns keep their alignment in PDF export and Quick Look.

## 2.1 · 2026-12-01

- Open a file at a line from other programs: `matex://open?path=<absolute path>&line=<n>`. Works whether MaTex is
  running or not, also in source mode; a file that is already open jumps there instead of opening twice.

## 2.0 – Rebuild (Neubau) · 2026-11-29

MaTex was rewritten from scratch. The old split editor/preview app is gone; you now write directly in the
rendered document.

- WYSIWYG editing on ProseMirror inside a native AppKit document app (NSDocument, macOS 14+).
- Byte-exact file fidelity: only the block you change is rewritten. A write checker re-parses every save and
  refuses to save anything it cannot reproduce.
- Math in every common notation (`$…$`, `\(…\)`, `$$…$$`, `\[…\]`, `\begin{…}`) with an inline LaTeX field and
  live preview; Mermaid diagrams edited the same way.
- Tables edited in place (Tab to the next cell, toolbar for rows, columns and alignment, math in cells).
- Live external edits: changes written by another program or a coding agent appear immediately, word by word,
  with Keep / Revert. Undo only reverts your own typing; real conflicts stop saving until you decide.
- Source mode (⌘E) as a plain-text escape hatch, A4 PDF export, outline sidebar, find, image drop into `images/`.
- Quick Look preview for Markdown files in Finder.
- Rendering through the shared `MaTexKern` package (marked, KaTeX, Mermaid), fully offline.
