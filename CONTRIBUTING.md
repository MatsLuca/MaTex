# Contributing

Thanks for taking a look. MaTex is a small project with one hard rule: **a save must never change bytes the user did
not edit.** Every change to the editor is judged against that rule first.

## Layout

- `App/`: the macOS app. `project.yml` generates `MaTex.xcodeproj` with [XcodeGen](https://github.com/yonaskolb/XcodeGen);
  run `xcodegen generate` in `App/` after changing `project.yml` or adding files. The generated project is checked in,
  so you only need XcodeGen for those two cases.
- `App/Editor/`: the ProseMirror editor in TypeScript. `npm run build` writes `App/Sources/Shell/editor.bundle.js`,
  which is checked in so that building the app needs no Node.js. Run it after every change in `App/Editor/src/`.
- `Kern/`: the `MaTexKern` Swift package (renderer: marked, KaTeX, Mermaid). Its README is in German.

Code comments and identifiers are in German, and some comments refer to an internal design log that is not part of
this repository.

## Signing

`App/Config/MaTex.xcconfig` builds with the bundle prefix `org.example`, ad hoc signed, without a team. For your own
signature copy `App/Config/Local.xcconfig.example` to `App/Config/Local.xcconfig` (ignored by Git).

## Tests

```bash
(cd App/Editor && npm ci && npm test && npm run typecheck)   # editor, Markdown fidelity, fuzzing
(cd Kern && swift test)                                       # renderer in JavaScriptCore
xcodebuild -project App/MaTex.xcodeproj -scheme MaTex -derivedDataPath .build test   # merge and app logic
```

## Fidelity on your own notes

The corpus suites in `App/Editor/test/korpus/` run against a copy of Markdown files in `.korpus/` at the repository
root and skip themselves when it is missing. To build one from your own notes (the originals are only read):

```bash
cd App/Editor
KORPUS_QUELLE=~/Notes npm run korpus:kopieren   # copies every .md below ~/Notes into .korpus/
npm run korpus                                   # long run; TABELLEN_DATEIEN=300 for a sample
```

`.korpus/` is ignored by Git. Please never commit real notes, file names or paths from it, also not in tests or comments.

## Debug-only test hooks

Debug builds accept distributed notifications for scripted UI tests (`MaTex.pruef2`, sender in
`App/Editor/scripts/pruef-post.swift`) and a few environment variables (`MATEX_AUSSERHALB`, `MATEX_SICHTBAR`,
`MATEX_PDF`, `MATEX_ZEIT`). They are compiled out of Release builds.
