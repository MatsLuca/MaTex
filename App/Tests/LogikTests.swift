import XCTest

final class DateiWechselTests: XCTestCase {
    func stand(_ s: String, _ t: Double = 0) -> DateiStand { DateiStand(data: Data(s.utf8), aenderung: Date(timeIntervalSince1970: t)) }

    func testGleicherInhaltIstUnveraendertAuchBeiNeuerZeit() {
        XCTAssertEqual(DateiWechsel.erkenne(alt: stand("a", 1), neu: stand("a", 99)), .unveraendert)
    }
    func testAndererInhaltGleicheLaengeIstGeaendert() {
        XCTAssertEqual(DateiWechsel.erkenne(alt: stand("abc"), neu: stand("abd")), .geaendert)
    }
    func testGeloeschtUndErschienen() {
        XCTAssertEqual(DateiWechsel.erkenne(alt: stand("a"), neu: nil), .geloescht)
        XCTAssertEqual(DateiWechsel.erkenne(alt: nil, neu: stand("a")), .erschienen)
        XCTAssertEqual(DateiWechsel.erkenne(alt: nil, neu: nil), .unveraendert)
    }
    func testAtomischesErsetzenAufDerPlatte() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("matex-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let f = dir.appendingPathComponent("a.md")
        try "eins".write(to: f, atomically: true, encoding: .utf8)
        let alt = DateiStand.lies(f)?.stand
        try "zwei".write(to: f, atomically: true, encoding: .utf8) // atomisch: neuer Inode
        let neu = DateiStand.lies(f)?.stand
        XCTAssertEqual(DateiWechsel.erkenne(alt: alt, neu: neu), .geaendert)
        try FileManager.default.removeItem(at: f)
        XCTAssertNil(DateiStand.lies(f))
    }
}

final class LinkRouterTests: XCTestCase {
    func url(_ s: String) -> URL { URL(string: s)! }

    func testProgrammeWerdenNichtGestartet() {
        XCTAssertTrue(LinkRouter.startetProgramm(URL(fileURLWithPath: "/a/Tool.app")))
        XCTAssertTrue(LinkRouter.startetProgramm(URL(fileURLWithPath: "/a/setup.command")))
        XCTAssertTrue(LinkRouter.startetProgramm(URL(fileURLWithPath: "/a/x.WORKFLOW")))
        XCTAssertFalse(LinkRouter.startetProgramm(URL(fileURLWithPath: "/a/skript.pdf")))
        XCTAssertEqual(LinkRouter.route(url("file:///a/Tool.app")), .datei(URL(fileURLWithPath: "/a/Tool.app")))
        XCTAssertEqual(LinkRouter.route(url("matex-doc:///a/tools/setup.command")), .datei(URL(fileURLWithPath: "/a/tools/setup.command")))
    }
    func testAusfuehrbareDateiOhneEndungWirdErkannt() throws {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("matex-exec-\(UUID().uuidString)")
        try "#!/bin/sh\n".write(to: f, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: f) }
        XCTAssertFalse(LinkRouter.startetProgramm(f))
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: f.path)
        XCTAssertTrue(LinkRouter.startetProgramm(f))
    }

    func testBasisKodiertLeerzeichenUndUmlaute() {
        let b = LinkRouter.basis(ordner: URL(fileURLWithPath: "/Users/x/Übersicht Projekte"))
        XCTAssertTrue(b.hasPrefix("matex-doc:///Users/x/") && b.hasSuffix("bersicht%20Projekte/") && !b.contains(" "))
        XCTAssertEqual(URL(string: b)?.path.precomposedStringWithCanonicalMapping, "/Users/x/Übersicht Projekte")
    }
    func testMarkdownImSelbenFenster() {
        XCTAssertEqual(LinkRouter.route(url("matex-doc:///a/b%20c/andere.md")), .markdown(URL(fileURLWithPath: "/a/b c/andere.md"), anker: nil))
        XCTAssertEqual(LinkRouter.route(url("matex-doc:///a/x.MARKDOWN#teil-2")), .markdown(URL(fileURLWithPath: "/a/x.MARKDOWN"), anker: "teil-2"))
    }
    func testPunktPunktWirdVomURLParserAufgeloest() {
        let u = URL(string: "matex-doc:///a/b/../c.md", relativeTo: nil)!
        XCTAssertEqual(LinkRouter.route(u), .markdown(URL(fileURLWithPath: "/a/c.md"), anker: nil))
    }
    func testAnderesWirdMitSystemGeoeffnet() {
        XCTAssertEqual(LinkRouter.route(url("matex-doc:///a/skript.pdf")), .datei(URL(fileURLWithPath: "/a/skript.pdf")))
        XCTAssertEqual(LinkRouter.route(url("file:///a/bild.png")), .datei(URL(fileURLWithPath: "/a/bild.png")))
    }
    func testWebLinksImBrowser() {
        XCTAssertEqual(LinkRouter.route(url("https://example.org/x")), .browser(url("https://example.org/x")))
        XCTAssertEqual(LinkRouter.route(url("mailto:a@b.de")), .browser(url("mailto:a@b.de")))
    }
    func testAnkerUndFremdesSchema() {
        XCTAssertEqual(LinkRouter.route(url("matex-kern://app/index.html#kapitel")), .anker("kapitel"))
        XCTAssertEqual(LinkRouter.route(url("matex-kern://app/index.html")), .ignorieren)
        XCTAssertEqual(LinkRouter.route(url("javascript:alert(1)")), .ignorieren)
    }
}

final class OeffnenURLTests: XCTestCase {
    func testDateiUndZeile() {
        let z = OeffnenURL.lies(URL(string: "matex://open?path=/x/gibt-es-nicht/plan.md&line=42")!)
        XCTAssertEqual(z, .init(datei: URL(fileURLWithPath: "/x/gibt-es-nicht/plan.md"), zeile: 42))
    }
    func testOhneZeileUndMitLeerzeichen() {
        let z = OeffnenURL.lies(URL(string: "matex://open?path=/x/a%20b/Notiz%20eins.markdown")!)
        XCTAssertEqual(z?.datei.path, "/x/a b/Notiz eins.markdown")
        XCTAssertNil(z?.zeile)
    }
    func testHinUndZurueck() {
        let datei = URL(fileURLWithPath: "/x/Übersicht & Pläne/a+b.md")
        let u = OeffnenURL.url(datei: datei, zeile: 7)!
        XCTAssertEqual(OeffnenURL.lies(u), .init(datei: datei, zeile: 7))
    }
    func testPfadWirdBereinigt() {
        XCTAssertEqual(OeffnenURL.lies(URL(string: "matex://open?path=/x/a/../b/./c.md")!)?.datei.path, "/x/b/c.md")
    }
    func testUnsinnigeZeileZaehltNicht() {
        XCTAssertNil(OeffnenURL.lies(URL(string: "matex://open?path=/x/a.md&line=0")!)?.zeile)
        XCTAssertNil(OeffnenURL.lies(URL(string: "matex://open?path=/x/a.md&line=abc")!)?.zeile)
        XCTAssertNotNil(OeffnenURL.lies(URL(string: "matex://open?path=/x/a.md&line=abc")!))
    }
    func testSymlinkZeigtAufDieEchteDatei() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("matex-url-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let echt = dir.appendingPathComponent("echt.md"), link = dir.appendingPathComponent("link.md")
        try "a".write(to: echt, atomically: true, encoding: .utf8)
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: echt)
        let z = OeffnenURL.lies(OeffnenURL.url(datei: link, zeile: 3)!)
        XCTAssertEqual(z?.datei.path, OeffnenURL.kanonisch(echt).path)
        XCTAssertEqual(OeffnenURL.schluessel(link), OeffnenURL.schluessel(echt))
        XCTAssertEqual(z?.zeile, 3)
    }
    func testVerworfen() {
        for s in ["matex://open?path=/x/a.sh", "matex://open?path=/x/a.app", "matex://open?path=relativ/a.md", "matex://open",
                  "matex://start?path=/x/a.md", "file:///x/a.md", "https://example.org/a.md", "matex://open?pfad=/x/a.md"] {
            XCTAssertNil(OeffnenURL.lies(URL(string: s)!), s)
        }
    }
}

final class FensterZustandTests: XCTestCase {
    func suite() -> UserDefaults {
        let n = "matex-test-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: n)!
        d.removePersistentDomain(forName: n)
        return d
    }
    func zustand(_ x: Double) -> FensterZustand { FensterZustand(rahmen: CGRect(x: x, y: 100, width: 800, height: 600), seitenleiste: true, quelle: false) }

    func testSichernUndLaden() {
        let s = FensterZustandSpeicher(defaults: suite())
        XCTAssertNil(s.laden("/a.md"))
        s.sichern(zustand(10), fuer: "/a.md")
        XCTAssertEqual(s.laden("/a.md"), zustand(10))
        s.sichern(zustand(20), fuer: "/a.md")
        XCTAssertEqual(s.laden("/a.md")?.x, 20)
    }
    func testGrenzeBehaeltNeuesteEintraege() {
        var s = FensterZustandSpeicher(defaults: suite()); s.grenze = 3
        for i in 0..<5 { s.sichern(zustand(Double(i)), fuer: "/\(i).md", zeit: Date(timeIntervalSince1970: Double(i))) }
        XCTAssertNil(s.laden("/0.md")); XCTAssertNil(s.laden("/1.md"))
        XCTAssertNotNil(s.laden("/4.md")); XCTAssertNotNil(s.laden("/2.md"))
    }
    func testRahmenAufSichtbarenBildschirm() {
        let schirm = CGRect(x: 0, y: 0, width: 1440, height: 900)
        XCTAssertEqual(zustand(100).sichtbarerRahmen(bildschirme: [schirm])?.origin.x, 100)
        XCTAssertNil(zustand(5000).sichtbarerRahmen(bildschirme: [schirm]))          // Monitor weg
        let halb = zustand(1200).sichtbarerRahmen(bildschirme: [schirm])             // ragt rechts hinaus
        XCTAssertEqual(halb?.maxX, 1440)
        let gross = FensterZustand(rahmen: CGRect(x: 0, y: 0, width: 3000, height: 2000), seitenleiste: false, quelle: false)
        XCTAssertEqual(gross.sichtbarerRahmen(bildschirme: [schirm])?.size, CGSize(width: 1440, height: 900))
    }
}

final class SeitenumbruchTests: XCTestCase {
    func testSehrLangesDokumentWirdNichtGekappt() {
        let h = Double(Seitenumbruch.inhaltHoehe)
        let gesamt = 60000.0   // weit über 14400 pt
        let s = Seitenumbruch.schnitte(gesamt: gesamt, kandidaten: [0])
        XCTAssertGreaterThanOrEqual(s.count, Int((gesamt / h).rounded(.up)))
        XCTAssertEqual(s.last!.1, gesamt, accuracy: 0.001)
    }
    func testKurzesDokumentEineSeite() {
        let s = Seitenumbruch.schnitte(gesamt: 300, kandidaten: [0, 100, 200])
        XCTAssertEqual(s.count, 1); XCTAssertEqual(s[0].1, 300)
    }
    func testSchnittAmUnterstenPassendenKandidaten() {
        let h = Double(Seitenumbruch.inhaltHoehe)
        let s = Seitenumbruch.schnitte(gesamt: h * 1.8, kandidaten: [0, 300, h - 40, h + 10, h * 1.5])
        XCTAssertEqual(s.count, 2)
        XCTAssertEqual(s[0].1, h - 40, accuracy: 0.001)   // h+10 passt nicht mehr
        XCTAssertEqual(s[1].0, h - 40, accuracy: 0.001)
    }
    func testOhneKandidatHartGeschnittenUndLueckenlos() {
        let h = Double(Seitenumbruch.inhaltHoehe)
        let s = Seitenumbruch.schnitte(gesamt: h * 2.5, kandidaten: [0])   // ein Block höher als zwei Seiten
        XCTAssertEqual(s.count, 3)
        for i in 1..<s.count { XCTAssertEqual(s[i].0, s[i - 1].1, accuracy: 0.001) }
        XCTAssertEqual(s.last!.1, h * 2.5, accuracy: 0.001)
        XCTAssertTrue(s.allSatisfy { $0.1 - $0.0 <= h + 0.001 })
    }
    func testKeineSeiteHoeherAlsDieSeiteUndImmerVorwaerts() {
        let h = Double(Seitenumbruch.inhaltHoehe)
        let kand = stride(from: 0.0, to: 5000, by: 37).map { $0 }
        let s = Seitenumbruch.schnitte(gesamt: 5000, kandidaten: kand)
        XCTAssertTrue(s.allSatisfy { $0.1 > $0.0 && $0.1 - $0.0 <= h + 0.001 })
        XCTAssertEqual(s.last!.1, 5000, accuracy: 0.001)
    }
    func testKandidatDirektNachSeitenanfangWirdIgnoriert() {
        // Kandidat bei 5 pt (unter 10 % der Seite) würde eine fast leere Seite erzeugen: stattdessen hart schneiden.
        let h = Double(Seitenumbruch.inhaltHoehe)
        let s = Seitenumbruch.schnitte(gesamt: h * 1.5, kandidaten: [0, 5])
        XCTAssertEqual(s[0].1, h, accuracy: 0.001)
    }
}

final class NeuesDokumentLogikTests: XCTestCase {
    func testAbgleichNachErstemSichernErkenntExterneAenderung() {
        var a = DokumentAbgleich()
        let t1 = "Hallo Welt\n"
        let d1 = a.kodiere(t1)
        a.vormerken(text: t1, data: d1)
        a.schreibenBeendet(erfolg: true, aenderung: Date(timeIntervalSince1970: 100))
        XCTAssertEqual(a.basisText, t1)
        XCTAssertNotNil(a.stand)

        let t2 = "Hallo Welt\nVon aussen\n"
        let d2 = Data(t2.utf8)
        let st2 = DateiStand(data: d2, aenderung: Date(timeIntervalSince1970: 101))
        let erg = a.plattePruefen(platte: (st2, d2), lokal: t1, bearbeitet: false)
        XCTAssertEqual(erg, .uebernehmen(text: t2, aenderung: Date(timeIntervalSince1970: 101)))
    }
}
