# MaTexKern

Gemeinsamer Markdown-Kern für Matex und andere Apps: Markdown zu HTML mit Mathe (KaTeX), Diagrammen (Mermaid),
Zeilen-Mapping und Sanitizing. Lokales Swift-Package, keine externen Abhängigkeiten, macOS 14.

## Inhalt

- `Sources/MaTexKern/Resources/`: `kern.js`, `kern.css` (neutral), `ruhig.css` (Aussehen „Ruhig“), `marked.min.js` (17.0.1), `katex.min.js` + `katex.min.css` (0.16.9, nur woff2), `mermaid.min.js`, `fonts/`, `KATEX-LICENSE`
- `Sources/MaTexKern/MaTexKern.swift`: `MaTexKern.resourcesURL`, `MaTexKern.url(for:)`
- `Tests/`: XCTest, lädt marked + KaTeX + kern.js in JavaScriptCore (`swift test`)
- `demo/index.html`: Ansicht im Browser (im Ordner `Kern/` `python3 -m http.server`, dann `/demo/` öffnen; oder per Doppelklick und `beispiel.md` auf die Seite ziehen)

## JavaScript-API (`window.MaTexKern`)

Ladereihenfolge: `marked.min.js`, `katex.min.js`, `kern.js`. Mermaid wird erst bei Bedarf nachgeladen.

- `render(markdown, opts)` gibt `{ html, headings: [{level, text, id, line}], lines: [{line, id}] }`. Kein DOM nötig (läuft auch in JavaScriptCore).
  Jeder Block trägt `data-l`/`data-e` (Quellzeilen), Überschriften ihre `id`; `lines` ordnet Zeilen Element-IDs (`mk-l<Zeile>`) zu.
- `mount(element, markdown, opts)` setzt das DOM (Klasse `mk`), markiert kaputte Bilder, bereitet Mermaid lazy vor. Gibt `{ headings, lines, ready }`.
- `renderMermaid(root, { theme, loader, libURL })` zeichnet Diagramme unter `root`; `theme` ist `'dark'` oder `'default'`, ein Wechsel zeichnet neu.
- `opts`: `baseURL` (Bilder und relative Links), `libURL` (Ordner mit `mermaid.min.js`), `breaks` (harte Umbrüche), `math` (Standard `true`), `remoteImages` (Standard `false`: Netzbilder nur als Link), `theme`, `loader`.
- Formeln: KaTeX plus eigene Makros für `\eqref`, `\dddot` und `\ddddot` (kennt KaTeX nicht).
- Keine App-Brücken, keine festen Pfade, keine Themes. Aussehen über CSS-Variablen `--mk-fg`, `--mk-bg`, `--mk-accent`, `--mk-link`, `--mk-code-bg`, `--mk-font-body`, `--mk-font-mono`, `--mk-measure` und weitere (Kopf von `kern.css`). Hell/Dunkel folgt dem System, `<html data-mk-theme="dark|light">` erzwingt es.
- `ruhig.css` ist ein fertiges Aussehen nur für das Dokument (hell/dunkel, 15,5 px, Lesebreite 40,5 rem, Überschriften ohne Linien, Systemblau); es liegt zwischen `kern.css` und dem Eigenen der App und lässt sich mit eigenen `--mk-*`-Werten überschreiben. Ohne die Datei bleibt das Aussehen neutral.
- Rohes HTML nur über eine Tag-Whitelist, Tags werden ohne Attribute neu gebaut (Ausnahmen: `<img>` mit Quelle und Größe, `<a>` mit geprüftem `href`, `align` an Absätzen, Kästen und Überschriften); Links nur `http(s)`, `mailto`, `tel`, `file`, relativ und `#`; KaTeX-`\href` nur auf `#`; Mermaid `securityLevel: 'strict'`.

## Swift-API

```swift
MaTexKern.resourcesURL          // Ordner mit allen Ressourcen (für loadFileURL(_:allowingReadAccessTo:))
MaTexKern.url(for: "kern.js")   // einzelne Datei, nil wenn sie fehlt
```

## Einbinden

Lokales Package per relativem Pfad, keine Kopie. In Xcode: Projekt, Package Dependencies, Add Local, Ordner `Kern`.
Oder in einer `Package.swift`: `.package(path: "../MaTex/Kern")` und Abhängigkeit `.product(name: "MaTexKern", package: "Kern")`.
Die App lädt in ihr HTML `katex.min.css` + `kern.css` (+ optional `ruhig.css`) und die drei Skripte aus `resourcesURL`, setzt die `--mk-*`-Variablen und ruft `MaTexKern.mount(...)`.

## Herkunft

`kern.js` und `kern.css` sind aus einem älteren Markdown-Renderer abgeleitet (Sanitizing, Zeilen-Mapping, Front Matter, Lazy-Mermaid),
ohne App-Brücke und feste Pfade, mit DOM-freiem `render()`. Die Mathe-Erweiterungen stammen aus dem `renderer.js` des alten Matex.
