<p align="center">
  <img src="docs/images/icon.png" width="112" height="112" alt="MaTex icon">
</p>

<h1 align="center">MaTex</h1>

<p align="center">
  A calm Markdown editor for macOS, built for math-heavy notes.<br>
  You write in the rendered page. The file stays exactly as you left it.
</p>

<p align="center"><sub><b>English</b> · <a href="README.de.md">Deutsch</a></sub></p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#fidelity">Fidelity</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#build-from-source">Build from source</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="900" alt="MaTex window with a note on the damped harmonic oscillator: outline sidebar, typeset equations with numbers and a table">
</p>

## Why

Markdown is the right format for notes: plain text, readable anywhere, easy to version. For notes that are mostly
equations, though, a split view of source and preview gets in the way, and most visual editors rewrite the file on
save, changing list markers, escapes, line breaks and spacing.

MaTex lets you edit the rendered document directly and writes back only the block you changed. Every other byte of
the file stays as it was. That matters as soon as the same notes live in Git, are touched by scripts, or are edited by
a coding agent while you work on them.

MaTex edits one Markdown file per window; it is not a vault or a notes database. Math is typeset with KaTeX, not a full
TeX installation. The interface is currently in German.

## Features

<p align="center">
  <img src="docs/images/typing.gif" width="680" alt="Typing a sentence with inline math and a display formula; the LaTeX turns into typeset math as soon as the closing dollar sign is typed">
</p>

**Markdown formats as you type.** `# ` starts a heading, `- ` a list, `[ ] ` a task, and `$…$` or `$$…$$` becomes
typeset math. Backspace right after a shortcut undoes it.

**Math with a live field.** Standard delimiters (`$…$`, `\(…\)`, `$$…$$`, `\[…\]`) and environments such as
`\begin{align}` with equation numbers. Click a formula to edit its LaTeX directly below it, with a live preview.

<p align="center">
  <img src="docs/images/math-field.png" width="680" alt="A display formula opened for editing: LaTeX source in a field below the formula with a live preview">
</p>

**Tables you can edit.** Tab moves to the next cell; a small toolbar adds and removes rows and columns and sets the
alignment. Formulas work inside cells.

<p align="center">
  <img src="docs/images/tables.png" width="680" alt="A table of pendulum measurements with right-aligned columns, formulas in the header and the table toolbar above it">
</p>

**Mermaid diagrams.** Diagrams render in place and open in the same field as formulas: source above, preview below.

<p align="center">
  <img src="docs/images/mermaid.png" width="680" alt="A Mermaid flowchart rendered in the document, with its source and a live preview in the editing field">
</p>

**Live edits from other programs.** When another program changes the file, such as a coding agent, a script or a
sync client, MaTex merges the change into the open document while you keep typing. New text is highlighted word by
word, with Keep and Revert next to it (*Behalten* and *Zurücknehmen* in the German interface). Undo only takes back
your own typing. If both sides changed the same spot, saving waits until you decide.

<p align="center">
  <img src="docs/images/live-edits.png" width="680" alt="A sentence and a table row added by another program, highlighted in green, each with the buttons: changed externally, keep, revert">
</p>

### Also included

- **Source mode** (⌘E) shows the plain Markdown at the same position, for anything you want to edit by hand.
- **Quick Look**: press Space on a Markdown file in Finder to see it rendered, with math and diagrams.
- **PDF export** to A4, typeset from the Markdown source.
- **Outline sidebar**, find, zoom, light and dark appearance.
- **Images** dropped or pasted into a note are stored in `images/` next to the file.
- **Paste** from web pages, Word or Google Docs arrives as clean Markdown; copying gives you Markdown.
- **Front matter and raw HTML** are kept as they are and can be edited as source.
- **Crash recovery**: unsaved changes go to a recovery copy every two seconds and are offered when you reopen the file.
- **Open at a line** from other programs: `open "matex://open?path=/absolute/path/notes.md&line=42"` shows the file with
  that line at the top (terminals and coding agents can link straight to a place). Only Markdown files are accepted.

Everything renders offline; nothing is loaded from the network.

## Keyboard shortcuts

| Editing | Keys | View and file | Keys |
|:--|:--|:--|:--|
| Bold, italic | ⌘B, ⌘I | Source mode | ⌘E |
| Strikethrough | ⇧⌘X | Outline | ⌘1 |
| Inline code | ⇧⌘C | Find, next, previous | ⌘F, ⌘G, ⇧⌘G |
| Link | ⌘K | Zoom in, out, actual size | ⌘+, ⌘−, ⌘0 |
| Inline formula, display formula | ⌘L, ⇧⌘L | Back, forward (links) | ⌘[, ⌘] |
| Finish editing a formula | ⌘↩ or Esc | Export as PDF | ⇧⌘E |
| Paste as plain text | ⇧⌘V | | |

## Fidelity

Two goals: opening and saving a file never changes it, and editing one block changes only that block.

The editor keeps the original text of every block. On save, untouched blocks are copied byte for byte and only edited
blocks are re-serialized, in the conventions the file already uses (list markers, emphasis style, line endings).
Before anything reaches the disk, a write checker parses the new text again and compares it with the document in the
editor. If the two disagree, MaTex does not save and marks the affected block instead.

Measured on a private corpus of 3,235 real-world Markdown notes:

| Test | Result |
|:--|:--|
| Open and save | 3,235 of 3,235 files byte-identical |
| Random edits, 19 kinds | 42,460 edits in 3,214 files: 0 errors, 0 save refusals |
| Chained edits | 19,006 steps in two runs: no byte changed outside the edited blocks |
| Formula edits | 8,582 display and 5,575 inline formulas: only the TeX changed |
| Real window | 70 of 70 files, edited with real clicks, keys and ⌘S: changed only in the typed block |

The edit kinds cover typing, deleting, lists, tables, formulas, code and more. The corpus is not part of this
repository; its test suites skip themselves when it is missing. To run them on your own notes, see
[CONTRIBUTING.md](CONTRIBUTING.md#fidelity-on-your-own-notes).

## Architecture

```mermaid
flowchart LR
  file[("note.md")]
  subgraph app ["MaTex.app · AppKit"]
    doc["Document<br/>file watcher, three-way merge"]
    win["Window<br/>outline, source mode, PDF"]
  end
  subgraph web ["WKWebView"]
    pm["ProseMirror editor"]
    fid["Fidelity layer<br/>baseline patching, write checker"]
  end
  kern["MaTexKern<br/>marked, KaTeX, Mermaid"]
  ql["Quick Look extension"]
  file <--> doc
  doc <--> win
  win <-->|bridge| pm
  pm --- fid
  kern --> pm
  kern --> ql
```

| Path | Contents |
|:--|:--|
| `App/Sources` | The macOS app in Swift: document, window, menus, source editor, PDF export, three-way merge |
| `App/Editor` | The ProseMirror editor in TypeScript: Markdown parser and serializer, write checker, formulas, tables, review marks. Builds `App/Sources/Shell/editor.bundle.js` |
| `App/QuickLook` | Quick Look preview extension |
| `Kern` | `MaTexKern`, a Swift package with the renderer (marked, KaTeX, Mermaid, sanitizing, line mapping) shared by app and preview |
| `docs/demo` | The documents shown in the screenshots |

## Build from source

There are no prebuilt downloads yet; the app is not notarized. MaTex runs on macOS 14 or later, on Apple silicon and
Intel. Building needs Xcode 26 or later (the app icon is an Icon Composer file); it is tested with Xcode 27.
Clone the repository, then:

```bash
xcodebuild -project App/MaTex.xcodeproj -scheme MaTex -configuration Release -derivedDataPath .build build
cp -R .build/Build/Products/Release/MaTex.app /Applications/
```

The app is signed ad hoc and runs on the Mac that built it. Launch it once so that macOS registers the Quick Look extension. To sign with your own team and bundle identifier, copy
`App/Config/Local.xcconfig.example` to `App/Config/Local.xcconfig` and fill it in.

The editor bundle is checked in, so Node.js is only needed to work on the editor or to rebuild the bundle yourself
(`cd App/Editor && npm ci && npm run build`). Tests:

```bash
xcodebuild -project App/MaTex.xcodeproj -scheme MaTex -derivedDataPath .build test   # app logic
(cd Kern && swift test)                                                              # renderer
(cd App/Editor && npm ci && npm test)                                                # editor and file fidelity
```

More in [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

MaTex is built on [ProseMirror](https://prosemirror.net), [KaTeX](https://katex.org),
[Mermaid](https://mermaid.js.org) and [marked](https://marked.js.org), all MIT-licensed. Mermaid's bundled
dependencies and all notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

[MIT](LICENSE)
