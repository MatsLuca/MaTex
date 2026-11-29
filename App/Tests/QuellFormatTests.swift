import XCTest

/// Format-Menü in der Quelle (erste Probe 29.11.2026: vorher piepte jeder Format-Eintrag in der Quelle nur).
final class QuellFormatTests: XCTestCase {
    /// Befehl auf Text mit Auswahl ausführen; „«“ und „»“ markieren die Auswahl im Eingabetext und im Ergebnis.
    func lauf(_ cmd: String, _ markiert: String, ebene: Int = 0) -> String? {
        let von = (markiert as NSString).range(of: "«").location
        var t = markiert.replacingOccurrences(of: "«", with: "")
        let bis = (t as NSString).range(of: "»").location
        t = t.replacingOccurrences(of: "»", with: "")
        guard let a = QuellFormat.anwenden(cmd, ebene: ebene, text: t, auswahl: NSRange(location: von, length: bis - von)) else { return nil }
        let neu = (t as NSString).replacingCharacters(in: a.bereich, with: a.ersatz) as NSString
        return neu.replacingCharacters(in: a.auswahl, with: "«" + neu.substring(with: a.auswahl) + "»")
    }

    func testFettUmschliessenUndZurueck() {
        XCTAssertEqual(lauf("bold", "ein «Wort» hier"), "ein **«Wort»** hier")
        XCTAssertEqual(lauf("bold", "ein **«Wort»** hier"), "ein «Wort» hier")
        XCTAssertEqual(lauf("bold", "ein «**Wort**» hier"), "ein «Wort» hier")
        XCTAssertEqual(lauf("bold", "ein «Wort »hier"), "ein **«Wort»** hier")
        XCTAssertEqual(lauf("bold", "ein «»hier"), "ein **«»**hier")
    }
    func testKursivZerlegtFettNicht() {
        XCTAssertEqual(lauf("italic", "ein «Wort» hier"), "ein *«Wort»* hier")
        XCTAssertEqual(lauf("italic", "ein *«Wort»* hier"), "ein «Wort» hier")
        XCTAssertEqual(lauf("italic", "ein **«Wort»** hier"), "ein ***«Wort»*** hier")
    }
    func testWeitereZeichenformate() {
        XCTAssertEqual(lauf("strike", "«a»"), "~~«a»~~")
        XCTAssertEqual(lauf("code", "«a»"), "`«a»`")
        XCTAssertEqual(lauf("mathInline", "«x^2»"), "$«x^2»$")
        XCTAssertEqual(lauf("link", "«Text»"), "[Text](«»)")
    }
    func testUeberschriftenJeZeile() {
        XCTAssertEqual(lauf("heading", "Tit«»el", ebene: 2), "## Titel«»")
        XCTAssertEqual(lauf("heading", "### Tit«»el", ebene: 1), "# Titel«»")
        XCTAssertEqual(lauf("heading", "## Tit«»el", ebene: 0), "Titel«»")
        XCTAssertEqual(lauf("heading", "a\nb«»\nc", ebene: 3), "a\n### b«»\nc")
    }
    func testListenUndZitatUmschalten() {
        XCTAssertEqual(lauf("bulletList", "«a\nb»"), "«- a\n- b»")
        XCTAssertEqual(lauf("bulletList", "«- a\n- b»"), "«a\nb»")
        XCTAssertEqual(lauf("orderedList", "«- a»"), "«1. a»")
        XCTAssertEqual(lauf("taskList", "«- a»"), "«- [ ] a»")
        XCTAssertEqual(lauf("taskList", "«- [x] a»"), "«a»")
        XCTAssertEqual(lauf("blockquote", "x«»y"), "> xy«»")
        XCTAssertEqual(lauf("blockquote", "> xy«»"), "xy«»")
        XCTAssertEqual(lauf("bulletList", "  «a»"), "«  - a»")
    }
    func testBloecke() {
        XCTAssertEqual(lauf("codeBlock", "«a\nb»"), "```\n«a\nb»\n```")
        XCTAssertEqual(lauf("mathBlock", "«»"), "$$\n«»\n$$")
        XCTAssertEqual(lauf("horizontalRule", "a«»\n\nb"), "a\n\n---«»\n\nb")
        XCTAssertEqual(lauf("table", "a«»"), "a\n\n| «»Spalte 1 | Spalte 2 |\n| --- | --- |\n|  |  |")
    }
    func testUnbekannterBefehlPiept() {
        XCTAssertNil(QuellFormat.anwenden("gibtsnicht", text: "a", auswahl: NSRange(location: 0, length: 0)))
    }
}
