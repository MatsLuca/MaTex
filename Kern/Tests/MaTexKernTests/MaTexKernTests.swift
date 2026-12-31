import XCTest
import JavaScriptCore
@testable import MaTexKern

/// Lädt marked + KaTeX + kern.js in JavaScriptCore (ohne DOM) und prüft render().
final class MaTexKernTests: XCTestCase {
    struct Result: Decodable {
        struct Heading: Decodable { let level: Int; let text: String; let id: String; let line: Int }
        struct Line: Decodable { let line: Int; let id: String }
        let html: String
        let headings: [Heading]
        let lines: [Line]
    }

    var js: JSContext!

    override func setUpWithError() throws {
        js = JSContext()
        var failure: String?
        js.exceptionHandler = { _, e in failure = e?.toString() }
        for name in ["marked.min.js", "katex.min.js", "kern.js"] {
            let url = try XCTUnwrap(MaTexKern.url(for: name), "\(name) fehlt im Bundle")
            js.evaluateScript(try String(contentsOf: url, encoding: .utf8), withSourceURL: url)
            XCTAssertNil(failure, "\(name): \(failure ?? "")")
        }
    }

    func render(_ md: String, options: [String: Any] = [:]) throws -> Result {
        let args = try JSONSerialization.data(withJSONObject: [md, options])
        let json = String(decoding: args, as: UTF8.self)
        let value = js.evaluateScript("(function(a){ return JSON.stringify(MaTexKern.render(a[0], a[1])); })(\(json))")
        let text = try XCTUnwrap(value?.toString(), "render lieferte nichts")
        return try JSONDecoder().decode(Result.self, from: Data(text.utf8))
    }

    func html(_ md: String, options: [String: Any] = [:]) throws -> String { try render(md, options: options).html }

    // MARK: Paket

    func testResourcesVorhanden() {
        for name in ["kern.js", "kern.css", "ruhig.css", "marked.min.js", "katex.min.js", "katex.min.css", "mermaid.min.js", "fonts/KaTeX_Main-Regular.woff2"] {
            XCTAssertNotNil(MaTexKern.url(for: name), name)
        }
        // ruhig.css: nur Dokument-Regeln (Variablen hell/dunkel, Lesebreite, Überschriften), kein Editor und keine Suchmarken.
        let ruhig = try? String(contentsOf: XCTUnwrap(MaTexKern.url(for: "ruhig.css")), encoding: .utf8)
        XCTAssertTrue(ruhig?.contains(":root[data-mk-theme=\"dark\"]") == true)
        XCTAssertTrue(ruhig?.contains("--mk-measure") == true)
        XCTAssertFalse(ruhig?.contains("ProseMirror") ?? true)
        XCTAssertNil(MaTexKern.url(for: "gibt-es-nicht.js"))
        XCTAssertEqual(MaTexKern.resourcesURL.lastPathComponent, "Resources")
    }

    func testAPIVorhanden() {
        XCTAssertEqual(js.evaluateScript("typeof MaTexKern.render + typeof MaTexKern.mount + typeof MaTexKern.renderMermaid")?.toString(),
                       "functionfunctionfunction")
        // Vertrag A (App/Editor/VERTRAEGE.md)
        XCTAssertEqual(js.evaluateScript("['tokenize','renderKatex','safeHTML','safeHref'].map(n => typeof MaTexKern[n]).join()")?.toString(),
                       "function,function,function,function")
    }

    // MARK: Vertrag A – tokenize, renderKatex, safeHTML, safeHref

    struct Tok: Decodable { let src: String; let frontmatter: String?; let body: String; let types: [String]; let joined: String; let links: [String: String] }

    func tokenize(_ md: String) throws -> Tok {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: [md]), as: UTF8.self)
        let v = js.evaluateScript("""
            (function(a){ const r = MaTexKern.tokenize(a[0]);
              const links = {}; for (const k in r.links) links[k] = r.links[k].href;
              return JSON.stringify({ src: r.src, frontmatter: r.frontmatter, body: r.body, types: r.tokens.map(t => t.type),
                joined: (r.frontmatter || '') + r.tokens.map(t => t.raw).join(''), links }); })(\(json))
            """)
        let text = try XCTUnwrap(v?.toString())
        return try JSONDecoder().decode(Tok.self, from: Data(text.utf8))
    }

    func testTokenizeInvarianteUndTypen() throws {
        let md = "---\ntitel: x\n---\n# Kopf\r\n\r\nText $x$ und [a][id].\n\n$$\na\n$$\n\n\\[\nb\n\\]\n\n- [ ] eins\n- [x] zwei\n\n| a | b |\n|---|---|\n| $|x|$ | 2 |\n\n[id]: https://x.de\n"
        let r = try tokenize(md)
        XCTAssertEqual(r.frontmatter, "---\ntitel: x\n---\n")
        XCTAssertFalse(r.src.contains("\r"))
        XCTAssertEqual(r.joined, r.src)
        XCTAssertEqual(r.src, (r.frontmatter ?? "") + r.body)
        XCTAssertEqual(r.types.filter { $0 != "space" }, ["heading", "paragraph", "mathBlockDollar", "mathBlockBracket", "list", "table", "def"])
        XCTAssertEqual(r.links["id"], "https://x.de")
    }

    func testTokenizeOhneFrontMatterUndLeer() throws {
        XCTAssertNil(try tokenize("Text\n\n---\n").frontmatter)
        let leer = try tokenize("")
        XCTAssertEqual(leer.types, [])
        XCTAssertEqual(leer.joined, "")
    }

    /// Unvollständige Blockformel am Zeilenanfang darf den Absatz nicht zerschneiden (Zeilenumbruch blieb sonst weg).
    func testTokenizeUnvollstaendigeBlockformel() throws {
        for md in ["a\n\\[", "a\n$$ b", "a\n\\begin{align} x"] {
            let r = try tokenize(md)
            XCTAssertEqual(r.joined, r.src, md)
            XCTAssertEqual(r.types, ["paragraph"], md)
        }
        XCTAssertTrue(try html("a\n\\[").contains("a\n["))
    }

    /// Viele offene Blockformeln: start() darf nicht überquadratisch werden. JSContext läuft hier ohne JIT (marked allein
    /// braucht für 3000 Absätze schon ~18 s), daher 400 Absätze: gemessen neu 0,2–0,4 s je Aufruf, vorher 2,4–4,7 s.
    func testVieleOffeneBlockformelnSchnell() throws {
        for offen in ["\\[ x", "$$ x", "\\begin{align} x"] {
            let md = (0..<400).map { "a\($0)\n\(offen)" }.joined(separator: "\n\n")
            let start = Date()
            let r = try tokenize(md)
            _ = try html(md)
            XCTAssertLessThan(Date().timeIntervalSince(start), 2.0, offen)
            XCTAssertEqual(r.joined, r.src, offen)
            XCTAssertEqual(Set(r.types), ["paragraph", "space"], offen)
        }
    }

    /// Offene Blockformel zwischen Zitaten und Listen (Durchsicht Runde 2): verschachtelte Lexer-Läufe dürfen die
    /// Prüfung nicht verteuern. Ohne JIT bestimmt marked selbst die Zeit; der Test hält Korrektheit und eine grobe Grenze.
    func testOffeneBlockformelZwischenZitatenUndListen() throws {
        let vorne = String(repeating: "p\n\n> q\n\n- l\n\n", count: 150), hinten = String(repeating: "p\n\n> q\n\n", count: 150)
        for offen in ["\\[", "$$", "\\begin{align}"] {
            let md = vorne + offen + "\n\n" + hinten
            let start = Date()
            let r = try tokenize(md)
            _ = try html(md)
            XCTAssertLessThan(Date().timeIntervalSince(start), 2.0, offen)
            XCTAssertEqual(r.joined, r.src, offen)
            XCTAssertEqual(Set(r.types), ["paragraph", "space", "blockquote", "list"], offen)
        }
        // Geschlossene Formel im Zitat hinter einer offenen im äußeren Text wird erkannt.
        XCTAssertTrue(try html("$$ offen\n\n> \\[\n> b\n> \\]\n").contains("math-block"))
    }

    func testRenderKatexExport() {
        XCTAssertTrue(js.evaluateScript("MaTexKern.renderKatex('x^2', false)")!.toString().contains("class=\"katex\""))
        XCTAssertTrue(js.evaluateScript("MaTexKern.renderKatex('x^2', true)")!.toString().contains("katex-display"))
        XCTAssertTrue(js.evaluateScript("MaTexKern.renderKatex('\\\\frac{1', false)")!.toString().contains("katex"))
    }

    func testSafeHTMLExport() {
        XCTAssertEqual(js.evaluateScript("MaTexKern.safeHTML('<kbd>a</kbd><script>x</script><!-- k --><img src=\"a.png\" onerror=\"y\">')")?.toString(),
                       "<kbd>a</kbd>&lt;script&gt;x&lt;/script&gt;<img src=\"a.png\" alt=\"\">")
    }

    func testSafeHrefExport() {
        XCTAssertEqual(js.evaluateScript("[MaTexKern.safeHref('javascript:alert(1)'), MaTexKern.safeHref('https://x.de'), MaTexKern.safeHref('kap.md'), MaTexKern.safeHref(' ')].map(String).join('|')")?.toString(),
                       "null|https://x.de|kap.md|")
    }

    // MARK: Mathe

    func testInlineDollar() throws {
        let h = try html("Text $x^2$ Ende")
        XCTAssertTrue(h.contains("class=\"katex\""))
        XCTAssertTrue(h.contains("<annotation encoding=\"application/x-tex\">x^2</annotation>"))
        XCTAssertFalse(h.contains("katex-display"))
    }

    func testInlineDoppelDollarIstAnzeigeMathe() throws {
        XCTAssertTrue(try html("Text $$a+b$$ Ende").contains("katex-display"))
    }

    func testInlineKlammern() throws {
        let h = try html(#"Text \(a_1\) Ende"#)
        XCTAssertTrue(h.contains("class=\"katex\""))
        XCTAssertFalse(h.contains("katex-display"))
    }

    func testBlockFormelNurAmZeilenanfang() throws {
        let h = try html("Satz mit $$a+b$$ mittendrin.\n")
        XCTAssertFalse(h.contains("math-block"))
        XCTAssertTrue(h.contains("katex-display"))
    }

    func testBlockDollar() throws {
        let h = try html("$$\n\\int_0^1 x\\,dx\n$$\n")
        XCTAssertTrue(h.contains("class=\"math-block\""))
        XCTAssertTrue(h.contains("katex-display"))
    }

    func testBlockEckigeKlammern() throws {
        let h = try html("\\[\n\\sum_{k=1}^n k\n\\]\n")
        XCTAssertTrue(h.contains("class=\"math-block\""))
        XCTAssertTrue(h.contains("katex-display"))
    }

    func testAlignUmgebung() throws {
        let h = try html("\\begin{align}\na &= b \\\\\nc &= d\n\\end{align}\n")
        XCTAssertTrue(h.contains("math-block"))
        XCTAssertTrue(h.contains("katex-display"))
        XCTAssertFalse(h.contains("math-error"))
    }

    func testWaehrungBleibtText() throws {
        let h = try html("Das kostet $5 und $10 zusammen.")
        XCTAssertFalse(h.contains("katex"))
        XCTAssertTrue(h.contains("$5 und $10"))
    }

    func testMatheInCodeBleibtCode() throws {
        let inline = try html("Wert: `$x^2$`.")
        XCTAssertFalse(inline.contains("katex"))
        XCTAssertTrue(inline.contains("<code>$x^2$</code>"))
        let fenced = try html("```\n$$a$$\n$b$\n```\n")
        XCTAssertFalse(fenced.contains("katex"))
        XCTAssertTrue(fenced.contains("$$a$$"))
    }

    func testEscapedDollarIstKeineMathe() throws {
        XCTAssertFalse(try html(#"Preis \$5 oder \$x\$"#).contains("katex"))
    }

    func testMatheAus() throws {
        let h = try html("$x^2$", options: ["math": false])
        XCTAssertFalse(h.contains("katex"))
    }

    func testMathefehlerBrichtNichtAb() throws {
        let h = try html("$\\frac{1$ danach Text")
        XCTAssertTrue(h.contains("danach Text"))
    }

    func testDreiUndVierAbleitungspunkte() throws {
        // KaTeX kennt \dddot/\ddddot nicht und setzt Unbekanntes in der Fehlerfarbe.
        XCTAssertTrue(try html(#"$\gibtesnicht y$"#).contains("#e5534b"))
        for tex in [#"\dddot{y}(t) + 3\ddot{y}"#, #"\dddot y"#, #"\ddddot{u} - 6\dddot{u}"#, #"\frac{\dddot y}{2}"#, #"e^{\dddot x_a^2}"#] {
            for h in [try html("Text $\(tex)$ Ende"), try html("$$\n\(tex)\n$$")] {
                XCTAssertTrue(h.contains("class=\"katex\""), tex)
                XCTAssertFalse(h.contains("#e5534b"), tex)
                XCTAssertFalse(h.contains("katex-error"), tex)
                XCTAssertFalse(h.contains("math-error"), tex)
            }
        }
    }

    func testKatexHrefNurSprungmarke() throws {
        let aussen = try html(#"$\href{https://boese.example}{klick}$"#)
        XCTAssertFalse(aussen.contains("href=\"https://boese.example\""))
    }

    // MARK: Überschriften und Zeilen

    func testUeberschriftenUndZeilen() throws {
        let r = try render("# Eins\n\nText\n\n## Zwei *fett*\n\n### Drei\n")
        XCTAssertEqual(r.headings.map(\.level), [1, 2, 3])
        XCTAssertEqual(r.headings.map(\.text), ["Eins", "Zwei fett", "Drei"])
        XCTAssertEqual(r.headings.map(\.line), [1, 5, 7])
        XCTAssertEqual(r.headings.map(\.id), ["eins", "zwei-fett", "drei"])
        XCTAssertTrue(r.html.contains("<h2 id=\"zwei-fett\">"))
        XCTAssertTrue(r.html.contains("data-l=\"5\""))
        XCTAssertEqual(r.lines.first(where: { $0.line == 5 })?.id, "mk-l5")
        XCTAssertEqual(r.lines.map(\.line), r.lines.map(\.line).sorted())
    }

    func testDoppelteUeberschriftenBekommenEindeutigeIDs() throws {
        let r = try render("# Titel\n\n## Titel\n\n## Titel\n")
        XCTAssertEqual(r.headings.map(\.id), ["titel", "titel-1", "titel-2"])
    }

    func testZeilenInListenUndTabellen() throws {
        let r = try render("Vorab\n\n- a\n  - b\n- c\n\n| x | y |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n")
        let lines = Set(r.lines.map(\.line))
        XCTAssertTrue(lines.isSuperset(of: [3, 4, 5, 7, 9, 10]), "\(lines.sorted())")
        XCTAssertTrue(r.html.contains("<li data-l=\"3\""))
        XCTAssertTrue(r.html.contains("<tr id=\"mk-l9\" data-l=\"9\" data-e=\"9\">"))
    }

    func testZeilenMitCRLF() throws {
        let r = try render("# A\r\n\r\n## B\r\n")
        XCTAssertEqual(r.headings.map(\.line), [1, 3])
    }

    func testLeererText() throws {
        let r = try render("")
        XCTAssertEqual(r.html, "")
        XCTAssertTrue(r.headings.isEmpty)
    }

    // MARK: Front Matter

    func testFrontMatter() throws {
        let r = try render("---\ntitel: x\n---\n\n# Kopf\n")
        XCTAssertTrue(r.html.contains("class=\"blk front\""))
        XCTAssertTrue(r.html.contains("titel: x"))
        XCTAssertFalse(r.html.contains("<hr"))
        XCTAssertEqual(r.headings.map(\.line), [5])
        XCTAssertEqual(r.headings.map(\.text), ["Kopf"])
    }

    func testTrennlinieOhneFrontMatterBleibtTrennlinie() throws {
        let h = try html("Text\n\n---\n\nMehr\n")
        XCTAssertTrue(h.contains("<hr"))
        XCTAssertFalse(h.contains("front"))
    }

    // MARK: Sanitizing

    func testScriptFaelltWeg() throws {
        let h = try html("Vorher <script>alert(1)</script> nachher\n\n<script>\nalert(2)\n</script>\n")
        XCTAssertFalse(h.contains("<script"))
        XCTAssertTrue(h.contains("&lt;script&gt;"))
    }

    func testOnerrorUndEventHandlerFallenWeg() throws {
        let h = try html("<img src=\"x.png\" onerror=\"alert(1)\">\n\n<div onclick=\"alert(2)\">k</div>\n\n<a href=\"x\" onmouseover=\"alert(3)\">m</a>")
        XCTAssertFalse(h.lowercased().contains("onerror"))
        XCTAssertFalse(h.contains("<div onclick"))
        XCTAssertFalse(h.contains("<a href=\"x\" onmouseover"))
        XCTAssertTrue(h.contains("<img src=\"x.png\" alt=\"\">"))
    }

    func testJavascriptLinksFallenWeg() throws {
        let h = try html("[klick](javascript:alert(1)) und [auch](JaVaScRiPt:alert(2)) und <javascript:alert(3)> und [v](vbscript:x) und [d](data:text/html,x)")
        XCTAssertFalse(h.lowercased().contains("href=\"javascript:"))
        XCTAssertFalse(h.lowercased().contains("vbscript:"))
        XCTAssertFalse(h.contains("data:text"))
        XCTAssertTrue(h.contains("klick"))
        XCTAssertFalse(h.contains("<a "))
    }

    func testJavascriptMitSteuerzeichenFaelltWeg() throws {
        let h = try html("[x](java&#x09;script:alert(1)) [y](<jav\tascript:alert(1)>)")
        // Das Zeichenentity wird als Text geschützt (&amp;), der Browser setzt daraus kein Schema zusammen.
        XCTAssertFalse(h.contains("&#x09;"))
        XCTAssertFalse(h.lowercased().contains("href=\"javascript"))
    }

    func testErlaubteLinks() throws {
        let h = try html("[a](https://example.org/x?a=1&b=2) [b](mailto:a@b.de) [c](#ziel) [d](kapitel.md)")
        XCTAssertTrue(h.contains("href=\"https://example.org/x?a=1&amp;b=2\""))
        XCTAssertTrue(h.contains("href=\"mailto:a@b.de\""))
        XCTAssertTrue(h.contains("href=\"#ziel\""))
        XCTAssertTrue(h.contains("href=\"kapitel.md\""))
    }

    func testBilderSchemataUndNetz() throws {
        XCTAssertFalse(try html("![x](javascript:alert(1))").contains("<img"))
        let netz = try html("![Logo](https://example.org/l.png)")
        XCTAssertFalse(netz.contains("<img"))
        XCTAssertTrue(netz.contains("class=\"net-img\""))
        XCTAssertTrue(try html("![Logo](https://example.org/l.png)", options: ["remoteImages": true]).contains("<img src=\"https://example.org/l.png\""))
    }

    func testNetzbilderUmgehungen() throws {
        for md in ["![a](//evil.com/x.png)", "<img src=\"//evil.com/x.png\">", "<img src=\"ht\ttp://evil.com/x.png\">"] {
            for o in [[:], ["baseURL": "https://site.example/"]] as [[String: Any]] {
                let h = try html(md, options: o)
                XCTAssertFalse(h.contains("<img"), md)
                XCTAssertTrue(h.contains("class=\"net-img\""), md)
            }
        }
    }

    func testRohesSchliessTagBrichtNichtAusDemBlock() throws {
        let h = try html("text </div>\n\nzweiter Absatz")
        XCTAssertEqual(h.components(separatedBy: "class=\"blk\"").count - 1, 2)
        XCTAssertEqual(h.components(separatedBy: "<div").count, h.components(separatedBy: "</div>").count)
        XCTAssertTrue(try html("<details><summary>s</summary>").contains("</details>"))
    }

    func testBaseURL() throws {
        let h = try html("![b](bilder/a%20b.png) [l](kap/eins.md) [h](#x) ![abs](/tmp/x.png)", options: ["baseURL": "file:///Users/x/Notizen"])
        XCTAssertTrue(h.contains("src=\"file:///Users/x/Notizen/bilder/a%20b.png\""))
        XCTAssertTrue(h.contains("href=\"file:///Users/x/Notizen/kap/eins.md\""))
        XCTAssertTrue(h.contains("href=\"#x\""))
        XCTAssertTrue(h.contains("src=\"/tmp/x.png\""))
    }

    func testHTMLImgWirdNeuGebaut() throws {
        let h = try html("<img src=\"a.png\" alt=\"Bild\" width=\"50%\" style=\"x\" onload=\"y\">", options: ["baseURL": "file:///b/"])
        XCTAssertTrue(h.contains("<img src=\"file:///b/a.png\" alt=\"Bild\" width=\"50%\">"))
        XCTAssertFalse(h.contains("style="))
        XCTAssertFalse(h.contains("onload"))
    }

    func testErlaubteTagsBleiben() throws {
        let h = try html("Taste <kbd>⌘</kbd> und H<sub>2</sub>O<br>Zeile")
        XCTAssertTrue(h.contains("<kbd>⌘</kbd>"))
        XCTAssertTrue(h.contains("<sub>2</sub>"))
        XCTAssertFalse(try html("<iframe src=\"x\"></iframe>").contains("<iframe"))
    }

    func testHTMLUeberschriftenUndLinks() throws {
        XCTAssertTrue(try html("<h2 align=\"center\" onclick=\"x\">Titel</h2>").contains("<h2 align=\"center\">Titel</h2>"))
        let h = try html("<p><a href=\"kap/eins.md\" class=\"x\">Kapitel</a></p>", options: ["baseURL": "file:///b"])
        XCTAssertTrue(h.contains("<a href=\"file:///b/kap/eins.md\">Kapitel</a>"))
        XCTAssertFalse(try html("<a href=\"JaVa&#x73;cript:alert(1)\">k</a>").lowercased().contains("href=\"javascript"))
        // Nicht geschlossener Link endet mit seinem Block
        let offen = try html("<div><a href=\"x\">k</div>\n\nzweiter Absatz")
        XCTAssertEqual(offen.components(separatedBy: "<a").count, offen.components(separatedBy: "</a>").count)
    }

    func testTextInCodeWirdEscaped() throws {
        XCTAssertTrue(try html("```\n<script>x</script>\n```\n").contains("&lt;script&gt;x&lt;/script&gt;"))
    }

    // MARK: Tabellen, Listen, Mermaid

    func testTabelle() throws {
        let h = try html("| A | B |\n|:--|--:|\n| 1 | 2 |\n")
        XCTAssertTrue(h.contains("<table>"))
        XCTAssertTrue(h.contains("<th align=\"left\">A</th>"))
        XCTAssertTrue(h.contains("<td align=\"right\">2</td>"))
    }

    func testTabelleMitMathe() throws {
        let h = try html("| m | n |\n|---|---|\n| $x$ | 5 |\n")
        XCTAssertTrue(h.contains("class=\"katex\""))
    }

    func testAufgabenliste() throws {
        let h = try html("- [x] fertig\n- [ ] offen\n")
        XCTAssertEqual(h.components(separatedBy: "type=\"checkbox\"").count - 1, 2)
        XCTAssertTrue(h.contains("checked"))
    }

    func testMermaidWirdLazyVorbereitet() throws {
        let h = try html("```mermaid\ngraph TD\n  A-->B\n```\n")
        XCTAssertTrue(h.contains("<div class=\"mermaid\" data-code=\""))
        XCTAssertFalse(h.contains("<svg"))
        XCTAssertTrue(h.contains("graph%20TD"))
    }

    func testWeicheUmbruecheUndBreaks() throws {
        XCTAssertFalse(try html("a\nb").contains("<br"))
        XCTAssertTrue(try html("a\nb", options: ["breaks": true]).contains("<br"))
    }

    func testCodeblockSprache() throws {
        XCTAssertTrue(try html("```swift\nlet x = 1\n```\n").contains("<code class=\"language-swift\">"))
    }
}
