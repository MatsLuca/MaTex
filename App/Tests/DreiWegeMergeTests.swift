import XCTest

final class DreiWegeMergeTests: XCTestCase {
    func sauber(_ b: String, _ l: String, _ e: String, file: StaticString = #filePath, line: UInt = #line) -> String? {
        guard case .sauber(let t, _) = DreiWegeMerge.merge(basis: b, lokal: l, extern: e) else { return nil }
        return t
    }

    // MARK: Zeilen

    func testDisjunkteZeilen() {
        let b = "eins\nzwei\ndrei\nvier\n"
        XCTAssertEqual(sauber(b, "EINS\nzwei\ndrei\nvier\n", "eins\nzwei\ndrei\nVIER\n"), "EINS\nzwei\ndrei\nVIER\n")
    }
    func testNachbarzeilenSindKeinKonflikt() {
        let b = "a\nb\nc\n"
        XCTAssertEqual(sauber(b, "a\nB\nc\n", "a\nb\nC\n"), "a\nB\nC\n")
    }
    func testEinfuegenUndLoeschen() {
        let b = "a\nb\nc\nd\n"
        XCTAssertEqual(sauber(b, "a\nneu\nb\nc\nd\n", "a\nb\nc\n"), "a\nneu\nb\nc\n")
    }
    func testGleicheAenderungBeiderSeiten() {
        let b = "a\nb\n"
        XCTAssertEqual(sauber(b, "a\nX\n", "a\nX\n"), "a\nX\n")
        XCTAssertEqual(sauber("a\nb\nc\n", "a\nX\nc\nlokal\n", "a\nX\nc\n"), "a\nX\nc\nlokal\n")
    }
    func testEinfuegenAnDerselbenStelleIstKonflikt() {
        XCTAssertEqual(DreiWegeMerge.merge(basis: "a\nb\n", lokal: "a\nL\nb\n", extern: "a\nE\nb\n"), .konflikt(anzahl: 1))
    }
    func testEinseitig() {
        XCTAssertEqual(sauber("a\n", "a\n", "a\nb\n"), "a\nb\n")
        XCTAssertEqual(sauber("a\n", "a\nb\n", "a\n"), "a\nb\n")
        XCTAssertEqual(sauber("", "lokal", "extern\n"), nil)   // beide ändern dieselbe leere Stelle verschieden
    }

    // MARK: Vorrang extern (Durchsicht R1, Etappe 4: Konflikt nach stale)

    func testVorrangExternErsetztNurDieKonfliktstelle() {
        let b = "Eins.\n\nZwei.\n\nDrei.\n"
        let l = "Eins lokal.\n\nZweiX.\n\nDrei.\n"   // Nutzer: anderer Absatz und genau die Stelle
        let e = "Eins.\n\nZwei extern!\n\nDrei.\n"
        XCTAssertEqual(DreiWegeMerge.merge(basis: b, lokal: l, extern: e), .konflikt(anzahl: 1))
        XCTAssertEqual(DreiWegeMerge.mergeVorrangExtern(basis: b, lokal: l, extern: e), "Eins lokal.\n\nZwei extern!\n\nDrei.\n")
    }
    func testVorrangExternOhneKonfliktWieMerge() {
        let b = "a\nb\nc\n"
        XCTAssertEqual(DreiWegeMerge.mergeVorrangExtern(basis: b, lokal: "A\nb\nc\n", extern: "a\nb\nC\n"), "A\nb\nC\n")
    }

    // MARK: Szene 11: Der Nutzer tippt im 1. Satz, Claude ändert die Klammer im 2. Satz derselben Zeile

    func testSzene11SatzMerge() {
        let b = "Die Spannung steigt linear. Sie folgt aus (U = R I) mit dem Widerstand.\n"
        let l = "Die Spannung steigt linear an. Sie folgt aus (U = R I) mit dem Widerstand.\n"
        let e = "Die Spannung steigt linear. Sie folgt aus $U = R \\cdot I$ mit dem Widerstand.\n"
        XCTAssertEqual(sauber(b, l, e), "Die Spannung steigt linear an. Sie folgt aus $U = R \\cdot I$ mit dem Widerstand.\n")
        if case .sauber(_, let n) = DreiWegeMerge.merge(basis: b, lokal: l, extern: e) { XCTAssertEqual(n, 1) } else { XCTFail() }
    }
    func testSzene11MitWeiterenZeilenUndCRLF() {
        let b = "# Titel\r\nSatz eins hier. Satz zwei (alt).\r\nEnde\r\n"
        let l = "# Titel\r\nSatz eins hier, getippt. Satz zwei (alt).\r\nEnde\r\n"
        let e = "# Titel\r\nSatz eins hier. Satz zwei (neu).\r\nEnde\r\nNachtrag\r\n"
        XCTAssertEqual(sauber(b, l, e), "# Titel\r\nSatz eins hier, getippt. Satz zwei (neu).\r\nEnde\r\nNachtrag\r\n")
    }
    func testGleicherSatzIstKonflikt() {
        let b = "Ein Satz mit vielen Wörtern darin.\n"
        let l = "Ein Satz mit sehr vielen Wörtern darin.\n"
        let e = "Ein Satz mit vielen Wörtern dort.\n"
        XCTAssertEqual(DreiWegeMerge.merge(basis: b, lokal: l, extern: e), .konflikt(anzahl: 1))
    }
    func testFormelZeileIstEinSatz() {
        let b = "$$a + b = c$$\n"
        XCTAssertEqual(DreiWegeMerge.merge(basis: b, lokal: "$$a + b = d$$\n", extern: "$$x + b = c$$\n"), .konflikt(anzahl: 1))
    }
    func testKonfliktZaehltStellen() {
        let b = "Satz eins.\nmitte\nSatz zwei.\n"
        XCTAssertEqual(DreiWegeMerge.merge(basis: b, lokal: "Satz EINS.\nmitte\nSatz ZWEI.\n", extern: "Satz 1.\nmitte\nSatz 2.\n"), .konflikt(anzahl: 2))
    }
    func testZeilenendeGetrenntVomWort() {
        // extern stellt nur auf LF um, lokal ändert ein Wort: beides bleibt
        XCTAssertEqual(sauber("abc def\r\n", "abc XYZ\r\n", "abc def\n"), nil)   // selber Satz (Zeile) → Konflikt
        XCTAssertEqual(sauber("Satz. abc def\r\n", "Satz! abc def\r\n", "Satz. abc def\n"), "Satz! abc def\n")
    }
    func testUmlauteUndEmoji() {
        let b = "Größe ä. Zweiter 👍 Satz.\n"
        XCTAssertEqual(sauber(b, "Größe ö. Zweiter 👍 Satz.\n", "Größe ä. Zweiter 👎 Satz.\n"), "Größe ö. Zweiter 👎 Satz.\n")
    }

    // MARK: Diff und Zerleger

    func testMyersGegenBruteForce() {
        var rng = SystemRandomNumberGenerator()
        for _ in 0..<400 {
            let a = (0..<Int.random(in: 0...12, using: &rng)).map { _ in Int.random(in: 0...3, using: &rng) }
            let b = (0..<Int.random(in: 0...12, using: &rng)).map { _ in Int.random(in: 0...3, using: &rng) }
            let h = Diff.hunks(a, b)
            // Anwenden ergibt b
            var aus: [Int] = [], p = 0
            for x in h { XCTAssertGreaterThanOrEqual(x.aVon, p); aus += a[p..<x.aVon]; aus += b[x.bVon..<x.bBis]; p = x.aBis }
            aus += a[p...]
            XCTAssertEqual(aus, b, "\(a) → \(b)")
            // minimal: Zahl der Änderungen = n + m − 2·LCS
            let edits = h.reduce(0) { $0 + ($1.aBis - $1.aVon) + ($1.bBis - $1.bVon) }
            XCTAssertEqual(edits, a.count + b.count - 2 * lcs(a, b))
        }
    }
    func lcs(_ a: [Int], _ b: [Int]) -> Int {
        var t = [[Int]](repeating: [Int](repeating: 0, count: b.count + 1), count: a.count + 1)
        for i in 0..<a.count { for j in 0..<b.count { t[i + 1][j + 1] = a[i] == b[j] ? t[i][j] + 1 : max(t[i][j + 1], t[i + 1][j]) } }
        return t[a.count][b.count]
    }
    func testZeilenBehaltenEnden() {
        XCTAssertEqual(Zerleger.zeilen("a\r\nb\rc\nd"), ["a\r\n", "b\r", "c\n", "d"])
        XCTAssertEqual(Zerleger.zeilen("a\r\nb\rc\nd").joined(), "a\r\nb\rc\nd")
        XCTAssertEqual(Zerleger.zeilen(""), [])
    }
    func testTokensLueckenlos() {
        let s = "Größe (x_1) = 5,3 m/s\r\n\t👍🏽 e\u{301}nde."
        XCTAssertEqual(Zerleger.tokens(s).joined(), s)
        XCTAssertTrue(Zerleger.tokens("a\r\nb").contains("\r\n"))
    }
    func testGrosseDateiSchnell() {
        let zeilen = (0..<4220).map { "Zeile \($0) mit $x_{\($0)}$ und Text.\n" }
        let b = zeilen.joined()
        var l = zeilen; l[100] = "lokal\n"; l[3000] = "auch lokal\n"
        var e = zeilen; e[2000] = "extern\n"; e.insert("neu\n", at: 4000)
        let t0 = Date()
        let r = DreiWegeMerge.merge(basis: b, lokal: l.joined(), extern: e.joined())
        XCTAssertLessThan(Date().timeIntervalSince(t0), 1.0)
        var soll = l; soll[2000] = "extern\n"; soll.insert("neu\n", at: 4000)
        XCTAssertEqual(r, .sauber(text: soll.joined(), stellen: 2))
        // komplett neu geschrieben: Grenze greift, kein Speicherproblem
        let neu = (0..<4220).map { "Anders \($0)\n" }.joined()
        let t1 = Date()
        _ = DreiWegeMerge.merge(basis: b, lokal: l.joined(), extern: neu)
        XCTAssertLessThan(Date().timeIntervalSince(t1), 3.0)
    }

    // MARK: Cursor

    func testTextAenderungUndCursor() {
        let alt = "Satz eins. Satz zwei (alt).\nZweite Zeile\n"
        let neu = "Satz eins. Satz zwei (neu).\nNeu: Zweite Zeile\n"
        let a = TextAenderung.zwischen(alt, neu)
        XCTAssertEqual(TextAenderung.anwenden(a, auf: alt), neu)
        XCTAssertEqual(a.count, 2)
        // Cursor hinter „eins“ bleibt, Cursor am Ende der zweiten Zeile rückt um 5
        XCTAssertEqual(TextAenderung.verschiebe(9, durch: a), 9)
        let ende = (alt as NSString).length - 1
        XCTAssertEqual(TextAenderung.verschiebe(ende, durch: a), ende + 5)
        // Emoji: kein Schnitt im Surrogat-Paar
        let x = TextAenderung.zwischen("a👍b", "a👎b")
        XCTAssertEqual(TextAenderung.anwenden(x, auf: "a👍b"), "a👎b")
        XCTAssertEqual(x.first?.ersatz, "👎")
    }
}

final class DokumentAbgleichTests: XCTestCase {
    var dir: URL!
    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("matex-abgleich-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    func laden(_ f: URL) -> (DokumentAbgleich, String) {
        var a = DokumentAbgleich()
        let (st, d) = DateiStand.lies(f)!
        let t = a.geladen(d, aenderung: st.aenderung)
        return (a, t)
    }

    func testBOMBleibtErhalten() throws {
        let f = dir.appendingPathComponent("bom.md")
        try Data([0xEF, 0xBB, 0xBF] + Array("# Titel\r\nText\r\n".utf8)).write(to: f)
        let (a, t) = laden(f)
        XCTAssertEqual(t, "# Titel\r\nText\r\n")   // ohne BOM, CRLF unverändert
        XCTAssertTrue(a.bom)
        XCTAssertEqual(Array(a.kodiere(t)), [0xEF, 0xBB, 0xBF] + Array("# Titel\r\nText\r\n".utf8))
        let (b, _) = laden({ let g = dir.appendingPathComponent("ohne.md"); try? Data("x".utf8).write(to: g); return g }())
        XCTAssertFalse(b.bom)
        XCTAssertEqual(Array(b.kodiere("x")), Array("x".utf8))
    }

    /// Abschluss-Durchsicht: Bytes über den echten Lese-/Schreibweg. Latin-1 bleibt Latin-1, verlustbehaftetes Lesen sperrt.
    func testKodierungBytegenauOderGesperrt() throws {
        func rund(_ bytes: [UInt8]) throws -> (DokumentAbgleich, String) {
            let f = dir.appendingPathComponent("k-\(UUID().uuidString).md")
            try Data(bytes).write(to: f)
            return laden(f)
        }
        // Latin-1/Windows-1252 „Hällo“: unverändert zurück, nicht als UTF-8
        let latin: [UInt8] = [0x48, 0xE4, 0x6C, 0x6C, 0x6F, 0x0A]
        let (a, t) = try rund(latin)
        XCTAssertEqual(t, "Hällo\n")
        XCTAssertEqual(a.kodierung, .cp1252)
        XCTAssertNil(a.schreibSperre(t))
        XCTAssertEqual(Array(a.kodiere(t)), latin)
        XCTAssertEqual(Array(a.kodiere("Hällö\n")), [0x48, 0xE4, 0x6C, 0x6C, 0xF6, 0x0A])
        XCTAssertNotNil(a.schreibSperre("Pfeil →\n"))     // in Windows-1252 nicht darstellbar: gesperrt statt still UTF-8
        // 0x81 ist in Windows-1252 unbelegt: Lesen verlustbehaftet, Sichern gesperrt
        let (b, _) = try rund([0x41, 0x81, 0x42, 0x0A])
        XCTAssertNotNil(b.schreibSperre("A\u{FFFD}B\n"))
        // UTF-16LE mit BOM: richtig gelesen, Sichern gesperrt
        let (c, tc) = try rund([0xFF, 0xFE, 0x41, 0x00, 0x0A, 0x00])
        XCTAssertEqual(tc, "A\n")
        XCTAssertNotNil(c.schreibSperre(tc))
        // UTF-8 mit einem kaputten Byte: nicht als Windows-1252 („Ã¤“), Sichern gesperrt
        let (d, td) = try rund(Array("Hä ".utf8) + [0xFF] + Array("ö\n".utf8))
        XCTAssertTrue(td.hasPrefix("Hä "))
        XCTAssertEqual(d.kodierung, .utf8)
        XCTAssertNotNil(d.schreibSperre(td))
        // Gewöhnliches UTF-8 bleibt frei
        let (e, te) = try rund(Array("Grüße\n".utf8))
        XCTAssertNil(e.schreibSperre(te))
        XCTAssertEqual(Array(e.kodiere(te)), Array("Grüße\n".utf8))
    }

    /// Absturz-Sicherung: sichern, lesen (nur gleicher Pfad), mergen gegen eine seither geänderte Platte, löschen.
    func testWiederherstellung() throws {
        let w = Wiederherstellung(ordner: dir.appendingPathComponent("wh"))
        let e = Wiederherstellung.Eintrag(pfad: "/x/a.md", basis: "a\nb\nc\n", basisPruefsumme: 1, zeit: Date(), text: "a\nB\nc\n")
        try w.sichern(e)
        XCTAssertEqual(w.lies(pfad: "/x/a.md")?.text, "a\nB\nc\n")
        XCTAssertNil(w.lies(pfad: "/x/b.md"))
        XCTAssertEqual(Wiederherstellung.wiederherzustellen(e, jetzt: "a\nb\nc\n")?.text, "a\nB\nc\n")
        XCTAssertEqual(Wiederherstellung.wiederherzustellen(e, jetzt: "a\nb\nC\n")?.text, "a\nB\nC\n")   // Platte seither geändert
        XCTAssertNil(Wiederherstellung.wiederherzustellen(e, jetzt: "a\nB\nc\n"))
        w.loesche(pfad: "/x/a.md")
        XCTAssertNil(w.lies(pfad: "/x/a.md"))
    }

    func testCRLFMergeBehaeltEnden() throws {
        let f = dir.appendingPathComponent("crlf.md")
        try Data("eins\r\nzwei\r\ndrei\r\n".utf8).write(to: f)
        var (a, t) = laden(f)
        let lokal = t.replacingOccurrences(of: "eins", with: "EINS")
        try Data([0xEF, 0xBB, 0xBF] + Array("eins\r\nzwei\r\nDREI\r\n".utf8)).write(to: f)   // extern, jetzt mit BOM
        let e = a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: true)
        guard case .gemergt(let m, 1, _) = e else { return XCTFail("\(e)") }
        XCTAssertEqual(m, "EINS\r\nzwei\r\nDREI\r\n")
        XCTAssertTrue(a.bom)
        XCTAssertEqual(a.basisText, "eins\r\nzwei\r\nDREI\r\n")
    }

    func testSauberesDokumentUebernimmt() throws {
        let f = dir.appendingPathComponent("a.md")
        try Data("a\n".utf8).write(to: f)
        var (a, t) = laden(f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: t, bearbeitet: false), .nichts)
        try Data("b\n".utf8).write(to: f)
        guard case .uebernehmen("b\n", _) = a.plattePruefen(platte: DateiStand.lies(f), lokal: t, bearbeitet: false) else { return XCTFail() }
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "b\n", bearbeitet: false), .nichts)
        XCTAssertEqual(a.gesehenText, "a\n")   // externe Übernahme zieht „gesehen“ nicht nach
    }

    /// Pre-Save-Race: Der Nutzer tippt, Claude schreibt, der Nutzer drückt ⌘S, bevor der Beobachter feuert → erst mergen, nichts verlieren.
    func testPreSaveRaceMergtVorDemSchreiben() throws {
        let f = dir.appendingPathComponent("race.md")
        try Data("Titel\n\nSatz eins. Satz zwei (alt).\n\nEnde\n".utf8).write(to: f)
        var (a, t) = laden(f)
        let lokal = t.replacingOccurrences(of: "Satz eins.", with: "Satz eins ist neu.")
        try "Titel\n\nSatz eins. Satz zwei (neu).\n\nEnde\nvon Claude\n".write(to: f, atomically: true, encoding: .utf8)
        let (e, erlaubt) = a.vorSichern(platte: DateiStand.lies(f), lokal: lokal)
        XCTAssertTrue(erlaubt)
        guard case .gemergt(let m, _, _) = e else { return XCTFail("\(e)") }
        XCTAssertEqual(m, "Titel\n\nSatz eins ist neu. Satz zwei (neu).\n\nEnde\nvon Claude\n")
        // schreiben wie NSDocument
        let d = a.kodiere(m)
        try d.write(to: f, options: .atomic)
        a.gesichert(text: m, data: d, aenderung: DateiStand.lies(f)!.stand.aenderung)
        XCTAssertEqual(try String(contentsOf: f, encoding: .utf8), m)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: m, bearbeitet: false), .nichts)   // eigener Schreibvorgang
    }

    func testKonfliktSperrtSichernBisEntscheidung() throws {
        let f = dir.appendingPathComponent("k.md")
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        var (a, _) = laden(f)
        let lokal = "Ein Satz dort.\n"
        try Data("Ein Satz da.\n".utf8).write(to: f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: true), .konflikt(anzahl: 1))
        XCTAssertEqual(a.basisText, "Ein Satz hier.\n")   // Stand nicht still vorgespult
        // erneute Prüfung derselben Platte: still
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: true), .nichts)
        XCTAssertFalse(a.vorSichern(platte: DateiStand.lies(f), lokal: lokal).sichernErlaubt)
        // Meine behalten → Sichern erlaubt, überschreibt
        XCTAssertNotNil(a.meineBehalten())
        XCTAssertEqual(a.basisText, "Ein Satz da.\n")
        let v = a.vorSichern(platte: DateiStand.lies(f), lokal: lokal)
        XCTAssertTrue(v.sichernErlaubt); XCTAssertEqual(v.ergebnis, .nichts)
    }

    func testKonfliktExternUebernehmenUndErledigt() throws {
        let f = dir.appendingPathComponent("k2.md")
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        var (a, _) = laden(f)
        try Data("Ein Satz da.\n".utf8).write(to: f)
        _ = a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dort.\n", bearbeitet: true)
        let u = a.externUebernehmen()
        XCTAssertEqual(u?.text, "Ein Satz da.\n")
        XCTAssertNil(a.konflikt)
        XCTAssertEqual(a.gesehenText, "Ein Satz da.\n")
        // Konflikt, dann setzt Claude zurück → erledigt
        try Data("Ein Satz dahin.\n".utf8).write(to: f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dorthin.\n", bearbeitet: true), .konflikt(anzahl: 1))
        try Data("Ein Satz da.\n".utf8).write(to: f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dorthin.\n", bearbeitet: true), .konfliktErledigt)
        XCTAssertNil(a.konflikt)
    }

    func testKonfliktLoestSichDurchWeitereExterneAenderung() throws {
        let f = dir.appendingPathComponent("k3.md")
        try Data("A eins.\nB zwei.\n".utf8).write(to: f)
        var (a, _) = laden(f)
        let lokal = "A EINS.\nB zwei.\n"
        try Data("A 1.\nB zwei.\n".utf8).write(to: f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: true), .konflikt(anzahl: 1))
        try Data("A eins.\nB 2.\n".utf8).write(to: f)   // Claude nimmt die Zeile zurück und ändert eine andere
        guard case .gemergt("A EINS.\nB 2.\n", _, _) = a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: true) else { return XCTFail() }
        XCTAssertNil(a.konflikt)
    }

    func testNurBOMGeaendertZiehtStandNach() throws {
        let f = dir.appendingPathComponent("b.md")
        try Data("x\n".utf8).write(to: f)
        var (a, _) = laden(f)
        try Data([0xEF, 0xBB, 0xBF] + Array("x\n".utf8)).write(to: f)
        guard case .nachgezogen = a.plattePruefen(platte: DateiStand.lies(f), lokal: "y\n", bearbeitet: true) else { return XCTFail() }
        XCTAssertTrue(a.bom)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "y\n", bearbeitet: true), .nichts)
    }

    // MARK: Nur Datum geändert (Durchsicht 1B, Runde 2)

    /// touch / gleicher Inhalt neu geschrieben: Datum nachziehen, sonst fragt NSDocument beim Sichern selbst nach.
    func testNurDatumGeaendertWirdNachgezogen() throws {
        let f = dir.appendingPathComponent("touch.md")
        try Data("a\n".utf8).write(to: f)
        var (a, _) = laden(f)
        let neu = Date(timeIntervalSinceNow: 120)
        try FileManager.default.setAttributes([.modificationDate: neu], ofItemAtPath: f.path)
        let p = DateiStand.lies(f)!
        XCTAssertEqual(a.plattePruefen(platte: p, lokal: "a b\n", bearbeitet: true), .nachgezogen(p.stand.aenderung))
        XCTAssertEqual(a.stand?.aenderung, p.stand.aenderung)
        XCTAssertEqual(a.basisText, "a\n")
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "a b\n", bearbeitet: true), .nichts)
        // auch vor dem Sichern
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 240)], ofItemAtPath: f.path)
        let v = a.vorSichern(platte: DateiStand.lies(f), lokal: "a b\n")
        guard case .nachgezogen = v.ergebnis else { return XCTFail("\(v.ergebnis)") }
        XCTAssertTrue(v.sichernErlaubt)
    }

    /// Konflikt erledigt sich, weil die Platte auf die Basis-Bytes zurückspringt (neues Datum): Datum mitnehmen.
    func testKonfliktErledigtZiehtDatumNach() throws {
        let f = dir.appendingPathComponent("zurueck.md")
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        var (a, _) = laden(f)
        try Data("Ein Satz da.\n".utf8).write(to: f)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dort.\n", bearbeitet: true), .konflikt(anzahl: 1))
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 300)], ofItemAtPath: f.path)
        let p = DateiStand.lies(f)!
        XCTAssertEqual(a.plattePruefen(platte: p, lokal: "Ein Satz dort.\n", bearbeitet: true), .konfliktErledigt)
        XCTAssertEqual(a.stand?.aenderung, p.stand.aenderung)
    }

    /// Offener Konflikt, externer Stand nur neu datiert: „Meine behalten“ liefert das neue Datum.
    func testKonfliktExternNeuDatiertMeineBehaltenMitNeuemDatum() throws {
        let f = dir.appendingPathComponent("neudatiert.md")
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        var (a, _) = laden(f)
        try Data("Ein Satz da.\n".utf8).write(to: f)
        _ = a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dort.\n", bearbeitet: true)
        try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: 300)], ofItemAtPath: f.path)
        let p = DateiStand.lies(f)!
        XCTAssertEqual(a.plattePruefen(platte: p, lokal: "Ein Satz dort.\n", bearbeitet: true), .nichts)
        XCTAssertNotNil(a.konflikt)
        XCTAssertEqual(a.meineBehalten(), p.stand.aenderung)
    }

    // MARK: Fehlgeschlagenes Sichern (Durchsicht 1B, Runde 1)

    /// Schreiben scheitert (Ordner schreibgeschützt, Platte voll): die Basis darf nicht auf den ungesicherten Text springen,
    /// sonst sähe die alte Platte wie eine externe Rücknahme aus und überschriebe den eigenen Text.
    func testFehlgeschlagenesSichernBehaeltLokalenText() throws {
        let f = dir.appendingPathComponent("fehl.md")
        let alt = "Erste Zeile.\nZweite Zeile.\nDritte Zeile.\n"
        try Data(alt.utf8).write(to: f)
        var (a, _) = laden(f)
        let lokal = "MEINE ARBEIT " + alt
        // wie NSDocument: data(ofType:) kodiert und merkt vor, das Schreiben scheitert
        a.vormerken(text: lokal, data: a.kodiere(lokal))
        XCTAssertEqual(a.basisText, alt)   // vor dem Ende des Schreibens unverändert
        a.schreibenBeendet(erfolg: false)
        XCTAssertNil(a.ausstehend)
        XCTAssertEqual(a.basisText, alt)
        XCTAssertEqual(a.gesehenText, alt)
        // Platte noch alt: Prüfung und nächstes ⌘S lassen den lokalen Text stehen
        let bearbeitet = lokal != a.basisText
        XCTAssertTrue(bearbeitet)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: lokal, bearbeitet: bearbeitet), .nichts)
        let v = a.vorSichern(platte: DateiStand.lies(f), lokal: lokal)
        XCTAssertEqual(v.ergebnis, .nichts); XCTAssertTrue(v.sichernErlaubt)
        // dann ändert Claude eine andere Zeile: Merge behält MEINE ARBEIT
        let mehr = lokal.replacingOccurrences(of: "Dritte", with: "Dritte, mehr getippt,")
        try Data("Erste Zeile.\nZweite Zeile von Claude.\nDritte Zeile.\n".utf8).write(to: f)
        guard case .gemergt(let m, _, _) = a.plattePruefen(platte: DateiStand.lies(f), lokal: mehr, bearbeitet: true) else { return XCTFail() }
        XCTAssertEqual(m, "MEINE ARBEIT Erste Zeile.\nZweite Zeile von Claude.\nDritte, mehr getippt, Zeile.\n")
    }

    /// Gelungenes Schreiben: erst danach ist der Text Basis; der eigene Schreibvorgang löst nichts aus.
    func testGelungenesSichernZiehtBasisErstDanachNach() throws {
        let f = dir.appendingPathComponent("gut.md")
        try Data("a\n".utf8).write(to: f)
        var (a, _) = laden(f)
        let d = a.kodiere("b\n")
        a.vormerken(text: "b\n", data: d)
        try d.write(to: f, options: .atomic)
        a.schreibenBeendet(erfolg: true, aenderung: DateiStand.lies(f)!.stand.aenderung)
        XCTAssertEqual(a.basisText, "b\n"); XCTAssertEqual(a.gesehenText, "b\n"); XCTAssertNil(a.ausstehend)
        XCTAssertEqual(a.plattePruefen(platte: DateiStand.lies(f), lokal: "b\n", bearbeitet: false), .nichts)
        // „Kopie sichern“ (erfolg: false aus Sicht der Basis) und Ende ohne Vormerkung ändern nichts
        a.vormerken(text: "c\n", data: a.kodiere("c\n"))
        a.schreibenBeendet(erfolg: false)
        a.schreibenBeendet(erfolg: true)
        XCTAssertEqual(a.basisText, "b\n")
    }
}

/// Zufallstest des Merges (fester Seed): disjunkte Änderungen beider Seiten müssen sauber und vollständig vereint werden,
/// Änderungen am selben Satz müssen Konflikt geben.
final class DreiWegeMergeZufallTests: XCTestCase {
    /// SplitMix64: reproduzierbar, unabhängig von der Plattform.
    struct Zufall {
        var s: UInt64
        mutating func next() -> UInt64 { s &+= 0x9E3779B97F4A7C15; var z = s; z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9; z = (z ^ (z >> 27)) &* 0x94D049BB133111EB; return z ^ (z >> 31) }
        mutating func int(_ n: Int) -> Int { Int(next() % UInt64(n)) }
    }

    func basisZeile(_ i: Int) -> String { "Satz a\(i) eins. Satz b\(i) zwei." }

    /// Eine Seite ändert Zeile i: ganz ersetzen, Wort im Satz ändern, löschen oder danach einfügen.
    func aendere(_ z: String, _ i: Int, _ seite: String, _ art: Int) -> [String] {
        switch art {
        case 0: return ["Neue Zeile \(seite)\(i)."]
        case 1: return [z.replacingOccurrences(of: seite == "L" ? "eins" : "zwei", with: "\(seite)wort\(i)")]
        case 2: return []
        default: return [z, "Eingefügt \(seite)\(i)."]
        }
    }

    func testDisjunkteAenderungenWerdenVollstaendigVereint() {
        var r = Zufall(s: 0x4D61_5465_7831_42)
        for runde in 0..<400 {
            let n = 3 + r.int(28)
            let ende = r.int(2) == 0 ? "\n" : "\r\n"
            // Besitzer je Zeile: 0 keiner, 1 lokal, 2 extern, 3 beide (verschiedene Sätze).
            // Änderungen verschiedener Besitzer liegen nie direkt nebeneinander (mindestens eine unberührte Zeile dazwischen).
            var besitzer = [Int]()
            for i in 0..<n {
                var o = r.int(3) == 0 ? 0 : 1 + r.int(3)
                if i > 0, besitzer[i - 1] != 0, o != 0, o != besitzer[i - 1] || o == 3 { o = 0 }
                besitzer.append(o)
            }
            var b = [String](), l = [String](), e = [String](), m = [String]()
            for i in 0..<n {
                let z = basisZeile(i)
                b.append(z)
                switch besitzer[i] {
                case 1: let x = aendere(z, i, "L", r.int(4)); l += x; e.append(z); m += x
                case 2: let x = aendere(z, i, "E", r.int(4)); l.append(z); e += x; m += x
                case 3:
                    let zl = z.replacingOccurrences(of: "eins", with: "Lwort\(i)"), ze = z.replacingOccurrences(of: "zwei", with: "Ewort\(i)")
                    l.append(zl); e.append(ze); m.append(zl.replacingOccurrences(of: "zwei", with: "Ewort\(i)"))
                default: l.append(z); e.append(z); m.append(z)
                }
            }
            func text(_ zs: [String]) -> String { zs.map { $0 + ende }.joined() }
            let erwartet = text(m)
            let info = "Runde \(runde), Besitzer \(besitzer)"
            guard case .sauber(let t, _) = DreiWegeMerge.merge(basis: text(b), lokal: text(l), extern: text(e)) else {
                XCTFail("Konflikt statt sauber: \(info)"); continue
            }
            XCTAssertEqual(t, erwartet, info)
            // symmetrisch: Seiten tauschen ergibt denselben Text
            if case .sauber(let t2, _) = DreiWegeMerge.merge(basis: text(b), lokal: text(e), extern: text(l)) { XCTAssertEqual(t2, erwartet, info) } else { XCTFail("symmetrisch Konflikt: \(info)") }
        }
    }

    func testUeberlappendeAenderungenSindKonflikt() {
        var r = Zufall(s: 0x4B6F_6E66_6C69_6B74)
        for runde in 0..<300 {
            let n = 1 + r.int(25)
            let k = r.int(n)
            let art = r.int(3)
            var b = [String](), l = [String](), e = [String]()
            for i in 0..<n {
                let z = basisZeile(i)
                b.append(z)
                if i == k {
                    switch art {
                    case 0:   // dasselbe Wort verschieden
                        l.append(z.replacingOccurrences(of: "eins", with: "LINKS")); e.append(z.replacingOccurrences(of: "eins", with: "RECHTS"))
                    case 1:   // ganze Zeile verschieden ersetzt
                        l.append("Ganz anders L\(runde)."); e.append("Ganz anders E\(runde).")
                    default:  // verschiedene Wörter im selben Satz
                        l.append(z.replacingOccurrences(of: "Satz b\(i)", with: "Satzteil b\(i)")); e.append(z.replacingOccurrences(of: "zwei", with: "drei"))
                    }
                } else if abs(i - k) > 1, r.int(4) == 0 {
                    // zusätzlich eine einseitige Änderung weiter weg: darf den Konflikt nicht verdecken
                    if r.int(2) == 0 { l.append(z + " L"); e.append(z) } else { l.append(z); e.append(z + " E") }
                } else { l.append(z); e.append(z) }
            }
            func text(_ zs: [String]) -> String { zs.map { $0 + "\n" }.joined() }
            guard case .konflikt(let a) = DreiWegeMerge.merge(basis: text(b), lokal: text(l), extern: text(e)) else {
                XCTFail("sauber statt Konflikt: Runde \(runde), Zeile \(k), Art \(art)"); continue
            }
            XCTAssertEqual(a, 1, "Runde \(runde)")
        }
    }
}
