# Changelog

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
