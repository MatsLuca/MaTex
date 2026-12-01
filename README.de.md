<p align="center">
  <img src="docs/images/icon.png" width="112" height="112" alt="MaTex-Icon">
</p>

<h1 align="center">MaTex</h1>

<p align="center">
  Ein ruhiger Markdown-Editor für macOS, gemacht für Notizen voller Formeln.<br>
  Du schreibst in der fertigen Seite. Die Datei bleibt genau so, wie du sie hinterlassen hast.
</p>

<p align="center"><sub><a href="README.md">English</a> · <b>Deutsch</b></sub></p>

<p align="center">
  <a href="#funktionen">Funktionen</a> ·
  <a href="#datei-treue">Datei-Treue</a> ·
  <a href="#aufbau">Aufbau</a> ·
  <a href="#selbst-bauen">Selbst bauen</a>
</p>

<p align="center">
  <img src="docs/images/hero.png" width="900" alt="MaTex-Fenster mit einer Notiz zum gedämpften harmonischen Oszillator: Gliederung, gesetzte Gleichungen mit Nummern und eine Tabelle">
</p>

## Warum

Markdown ist das richtige Format für Notizen: reiner Text, überall lesbar, leicht zu versionieren. Bei Notizen, die
vor allem aus Formeln bestehen, stört aber die geteilte Ansicht aus Quelltext und Vorschau. Und die meisten visuellen
Editoren schreiben die Datei beim Speichern um: Listenzeichen, Escapes, Zeilenumbrüche und Abstände ändern sich.

In MaTex bearbeitest du das fertig gesetzte Dokument direkt, und zurückgeschrieben wird nur der Block, den du geändert
hast. Jedes andere Byte der Datei bleibt, wie es war. Das zählt, sobald dieselben Notizen in Git liegen, von Skripten
angefasst werden oder ein Coding-Agent sie bearbeitet, während du daran arbeitest.

MaTex bearbeitet eine Markdown-Datei je Fenster; es ist kein Vault und keine Notizdatenbank. Formeln setzt KaTeX,
keine volle TeX-Installation. Die Oberfläche ist auf Deutsch.

## Funktionen

<p align="center">
  <img src="docs/images/typing.gif" width="680" alt="Ein Satz mit Formel im Text und eine abgesetzte Formel werden getippt; das LaTeX wird zur gesetzten Formel, sobald das schließende Dollarzeichen kommt">
</p>

**Markdown formatiert beim Tippen.** `# ` beginnt eine Überschrift, `- ` eine Liste, `[ ] ` eine Aufgabe, und aus
`$…$` oder `$$…$$` wird eine gesetzte Formel. Die Rücktaste direkt danach macht es rückgängig.

**Formeln mit Live-Feld.** Die üblichen Begrenzer (`$…$`, `\(…\)`, `$$…$$`, `\[…\]`) und Umgebungen wie
`\begin{align}` mit Gleichungsnummern. Ein Klick auf eine Formel öffnet ihr LaTeX direkt darunter, mit Live-Vorschau.

<p align="center">
  <img src="docs/images/math-field.png" width="680" alt="Eine abgesetzte Formel in Bearbeitung: LaTeX-Quelltext in einem Feld unter der Formel mit Live-Vorschau">
</p>

**Tabellen zum Bearbeiten.** Tab springt in die nächste Zelle; eine kleine Leiste fügt Zeilen und Spalten hinzu, entfernt
sie und setzt die Ausrichtung. Formeln gehen auch in Zellen.

<p align="center">
  <img src="docs/images/tables.png" width="680" alt="Eine Tabelle mit Pendel-Messwerten, rechtsbündigen Spalten, Formeln im Kopf und der Tabellenleiste darüber">
</p>

**Mermaid-Diagramme.** Diagramme erscheinen an Ort und Stelle und öffnen sich im selben Feld wie Formeln: Quelltext
oben, Vorschau unten.

<p align="center">
  <img src="docs/images/mermaid.png" width="680" alt="Ein Mermaid-Flussdiagramm im Dokument, mit Quelltext und Live-Vorschau im Bearbeitungsfeld">
</p>

**Live-Änderungen aus anderen Programmen.** Ändert ein anderes Programm die Datei, etwa ein Coding-Agent, ein Skript
oder ein Sync-Dienst, führt MaTex die Änderung ins offene Dokument ein, während du weitertippst. Neuer Text wird Wort
für Wort markiert, daneben stehen *Behalten* und *Zurücknehmen*. Rückgängig nimmt nur dein eigenes Tippen zurück.
Haben beide Seiten dieselbe Stelle geändert, wartet das Speichern, bis du entscheidest.

<p align="center">
  <img src="docs/images/live-edits.png" width="680" alt="Ein Satz und eine Tabellenzeile, von einem anderen Programm ergänzt und grün markiert, jeweils mit den Knöpfen: extern geändert, behalten, zurücknehmen">
</p>

### Außerdem dabei

- **Quelltext-Modus** (⌘E) zeigt das reine Markdown an derselben Stelle, für alles, was du von Hand bearbeiten willst.
- **Quick Look**: Leertaste auf einer Markdown-Datei im Finder zeigt sie gesetzt, mit Formeln und Diagrammen.
- **PDF-Export** auf A4, gesetzt aus dem Markdown-Quelltext.
- **Gliederung** in der Seitenleiste, Suche, Zoom, helle und dunkle Darstellung.
- **Bilder**, die du hineinziehst oder einfügst, landen in `images/` neben der Datei.
- **Einfügen** aus Webseiten, Word oder Google Docs kommt als sauberes Markdown an; Kopieren liefert Markdown.
- **Front Matter und rohes HTML** bleiben, wie sie sind, und lassen sich als Quelltext bearbeiten.
- **Absturzschutz**: Ungespeichertes landet alle zwei Sekunden in einer Sicherungskopie und wird beim nächsten Öffnen
  angeboten.
- **Öffnen an einer Zeile** aus anderen Programmen: `open "matex://open?path=/absoluter/pfad/notiz.md&line=42"` zeigt die
  Datei mit dieser Zeile oben (Terminals und Coding-Agenten können so direkt auf eine Stelle verweisen). Angenommen werden
  nur Markdown-Dateien.

Alles wird offline gesetzt; nichts wird aus dem Netz geladen.

## Tastenkürzel

| Bearbeiten | Tasten | Ansicht und Datei | Tasten |
|:--|:--|:--|:--|
| Fett, kursiv | ⌘B, ⌘I | Quelltext-Modus | ⌘E |
| Durchgestrichen | ⇧⌘X | Gliederung | ⌘1 |
| Code im Text | ⇧⌘C | Suchen, weiter, zurück | ⌘F, ⌘G, ⇧⌘G |
| Link | ⌘K | Vergrößern, verkleinern, Originalgröße | ⌘+, ⌘−, ⌘0 |
| Formel im Text, abgesetzte Formel | ⌘L, ⇧⌘L | Zurück, vor (Links) | ⌘[, ⌘] |
| Formel fertig bearbeiten | ⌘↩ oder Esc | Als PDF exportieren | ⇧⌘E |
| Als reinen Text einfügen | ⇧⌘V | | |

## Datei-Treue

Zwei Ziele: Öffnen und Speichern ändert eine Datei nie, und wer einen Block bearbeitet, ändert nur diesen Block.

Der Editor merkt sich den Originaltext jedes Blocks. Beim Speichern werden unberührte Blöcke Byte für Byte übernommen;
nur bearbeitete Blöcke werden neu geschrieben, in den Gewohnheiten, die die Datei schon hat (Listenzeichen,
Hervorhebung, Zeilenenden). Bevor etwas auf die Platte geht, liest ein Schreib-Prüfer den neuen Text noch einmal ein
und vergleicht ihn mit dem Dokument im Editor. Weichen beide ab, speichert MaTex nicht und markiert stattdessen den
betroffenen Block.

Gemessen an einem privaten Bestand von 3.235 echten Markdown-Notizen:

| Test | Ergebnis |
|:--|:--|
| Öffnen und speichern | 3.235 von 3.235 Dateien Byte für Byte gleich |
| Zufällige Änderungen, 19 Arten | 42.460 Änderungen in 3.214 Dateien: 0 Fehler, 0 verweigerte Speicherungen |
| Verkettete Änderungen | 19.006 Schritte in zwei Läufen: kein Byte außerhalb der bearbeiteten Blöcke geändert |
| Formeln bearbeiten | 8.582 abgesetzte und 5.575 Formeln im Text: nur das TeX hat sich geändert |
| Echtes Fenster | 70 von 70 Dateien, mit echten Klicks, Tasten und ⌘S bearbeitet: nur im getippten Block geändert |

Die Änderungsarten umfassen Tippen, Löschen, Listen, Tabellen, Formeln, Code und mehr. Der Bestand ist nicht Teil
dieses Repos; seine Testläufe überspringen sich, wenn er fehlt. Wie du sie an eigenen Notizen laufen lässt, steht in
[CONTRIBUTING.md](CONTRIBUTING.md#fidelity-on-your-own-notes) (englisch).

## Aufbau

```mermaid
flowchart LR
  file[("note.md")]
  subgraph app ["MaTex.app · AppKit"]
    doc["Dokument<br/>Datei-Beobachtung, Drei-Wege-Merge"]
    win["Fenster<br/>Gliederung, Quelltext, PDF"]
  end
  subgraph web ["WKWebView"]
    pm["ProseMirror editor"]
    fid["Treue-Schicht<br/>Baseline-Patching, Schreib-Prüfer"]
  end
  kern["MaTexKern<br/>marked, KaTeX, Mermaid"]
  ql["Quick-Look-Erweiterung"]
  file <--> doc
  doc <--> win
  win <-->|bridge| pm
  pm --- fid
  kern --> pm
  kern --> ql
```

| Pfad | Inhalt |
|:--|:--|
| `App/Sources` | Die macOS-App in Swift: Dokument, Fenster, Menüs, Quelltext-Editor, PDF-Export, Drei-Wege-Merge |
| `App/Editor` | Der ProseMirror-Editor in TypeScript: Markdown-Parser und -Serializer, Schreib-Prüfer, Formeln, Tabellen, Markierungen fremder Änderungen. Baut `App/Sources/Shell/editor.bundle.js` |
| `App/QuickLook` | Quick-Look-Vorschau |
| `Kern` | `MaTexKern`, ein Swift-Package mit dem Renderer (marked, KaTeX, Mermaid, Bereinigung, Zeilenzuordnung), gemeinsam für App und Vorschau |
| `docs/demo` | Die Dokumente aus den Bildschirmfotos |

## Selbst bauen

Fertige Downloads gibt es noch nicht; die App ist nicht notarisiert. MaTex läuft ab macOS 14, auf Apple Silicon und
Intel. Zum Bauen braucht es Xcode 26 oder neuer (das App-Icon ist eine Icon-Composer-Datei); getestet mit Xcode 27.
Repo klonen, dann:

```bash
xcodebuild -project App/MaTex.xcodeproj -scheme MaTex -configuration Release -derivedDataPath .build build
cp -R .build/Build/Products/Release/MaTex.app /Applications/
```

Die App ist ad hoc signiert und läuft auf dem Mac, der sie gebaut hat. Einmal starten, damit macOS die
Quick-Look-Erweiterung anmeldet. Für eigenes Team und eigene Bundle-ID `App/Config/Local.xcconfig.example` nach
`App/Config/Local.xcconfig` kopieren und ausfüllen.

Das Editor-Bündel ist eingecheckt; Node.js braucht es nur, um am Editor zu arbeiten oder das Bündel selbst neu zu bauen
(`cd App/Editor && npm ci && npm run build`). Tests:

```bash
xcodebuild -project App/MaTex.xcodeproj -scheme MaTex -derivedDataPath .build test   # App-Logik
(cd Kern && swift test)                                                              # Renderer
(cd App/Editor && npm ci && npm test)                                                # Editor und Datei-Treue
```

Mehr in [CONTRIBUTING.md](CONTRIBUTING.md) (englisch).

## Dank

MaTex baut auf [ProseMirror](https://prosemirror.net), [KaTeX](https://katex.org),
[Mermaid](https://mermaid.js.org) und [marked](https://marked.js.org), alle unter MIT-Lizenz. Die mitgelieferten
Abhängigkeiten von Mermaid und alle Hinweise stehen in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Lizenz

[MIT](LICENSE)
