import XCTest

final class BildAblageTests: XCTestCase {
    private var dir: URL!
    private var dok: URL { dir.appendingPathComponent("Notiz.md") }
    private let png = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("matex-bild-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try "# Notiz\n".write(to: dok, atomically: true, encoding: .utf8)
    }
    override func tearDownWithError() throws { try? FileManager.default.removeItem(at: dir) }

    private func inhalt(_ rel: String) -> Data? { FileManager.default.contents(atPath: dir.appendingPathComponent(rel).path) }

    func testLegtImagesNebenDerDateiAnUndLiefertRelativenPfad() throws {
        let rel = try BildAblage.speichere(png, name: "Skizze.png", mime: "image/png", dokument: dok)
        XCTAssertEqual(rel, "images/Skizze.png")
        XCTAssertEqual(inhalt(rel), png)
    }

    func testKollisionUeberschreibtNieUndZaehltHoch() throws {
        let a = try BildAblage.speichere(png, name: "Skizze.png", mime: nil, dokument: dok)
        let b = try BildAblage.speichere(Data([1]), name: "Skizze.png", mime: nil, dokument: dok)
        let c = try BildAblage.speichere(Data([2]), name: "Skizze.png", mime: nil, dokument: dok)
        XCTAssertEqual([a, b, c], ["images/Skizze.png", "images/Skizze_2.png", "images/Skizze_3.png"])
        XCTAssertEqual(inhalt(a), png)
        XCTAssertEqual(inhalt(b), Data([1]))
        XCTAssertEqual(inhalt(c), Data([2]))
    }

    func testFremdeDateiMitGleichemNamenBleibtUnberuehrt() throws {
        let ordner = dir.appendingPathComponent("images")
        try FileManager.default.createDirectory(at: ordner, withIntermediateDirectories: true)
        try Data("alt".utf8).write(to: ordner.appendingPathComponent("foto.jpg"))
        let rel = try BildAblage.speichere(png, name: "foto.JPEG", mime: "image/jpeg", dokument: dok)
        XCTAssertEqual(rel, "images/foto_2.jpg")
        XCTAssertEqual(inhalt("images/foto.jpg"), Data("alt".utf8))
    }

    func testGleichesBildNochmalWirdWiederverwendet() throws {
        let a = try BildAblage.speichere(png, name: "x.png", mime: nil, dokument: dok)
        let b = try BildAblage.speichere(png, name: "x.png", mime: nil, dokument: dok)
        XCTAssertEqual(a, b)
        let liste = try FileManager.default.contentsOfDirectory(atPath: dir.appendingPathComponent("images").path)
        XCTAssertEqual(liste, ["x.png"])
    }

    func testUngesichertLeerUndKeinBild() {
        XCTAssertThrowsError(try BildAblage.speichere(png, name: "a.png", mime: nil, dokument: nil)) { XCTAssertEqual($0 as? BildAblage.Fehler, .ungesichert) }
        XCTAssertThrowsError(try BildAblage.speichere(Data(), name: "a.png", mime: nil, dokument: dok)) { XCTAssertEqual($0 as? BildAblage.Fehler, .leer) }
        XCTAssertThrowsError(try BildAblage.speichere(png, name: "skript.sh", mime: "text/plain", dokument: dok)) { XCTAssertEqual($0 as? BildAblage.Fehler, .keinBild) }
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.appendingPathComponent("images").path), "ohne Bild kein Ordner")
    }

    func testImagesAlsDateiWirdGemeldet() throws {
        try Data("x".utf8).write(to: dir.appendingPathComponent("images"))
        XCTAssertThrowsError(try BildAblage.speichere(png, name: "a.png", mime: nil, dokument: dok)) { XCTAssertEqual($0 as? BildAblage.Fehler, .ordnerBelegt) }
    }

    func testPfadteileUndSonderzeichenFallenWeg() throws {
        let rel = try BildAblage.speichere(png, name: "../../etc/Mein Bild (1).png", mime: nil, dokument: dok)
        XCTAssertEqual(rel, "images/Mein_Bild_1.png")
        XCTAssertTrue(FileManager.default.fileExists(atPath: dir.appendingPathComponent(rel).path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: dir.deletingLastPathComponent().appendingPathComponent("etc").path))
    }

    func testNamensregeln() {
        let t = Date(timeIntervalSince1970: 0)
        func n(_ name: String?, _ mime: String? = nil) -> String? { BildAblage.dateiname(name: name, mime: mime, jetzt: t).map { "\($0.stamm).\($0.endung)" } }
        XCTAssertEqual(n("Größe Übersicht.PNG"), "Größe_Übersicht.png")
        XCTAssertEqual(n(".versteckt.png"), "versteckt.png")
        XCTAssertEqual(n("Bildschirmfoto 2026-11-28 um 10.15.30", "image/png"), "Bildschirmfoto_2026-11-28_um_10.15.30.png")
        XCTAssertEqual(n("bild.jpeg"), "bild.jpg")
        XCTAssertEqual(n(nil, "image/svg+xml; charset=utf-8")?.hasSuffix(".svg"), true)
        XCTAssertEqual(n("image.png")?.hasPrefix("Bild_"), true, "Zwischenablage-Name ersetzen")
        XCTAssertEqual(n("   ", "image/gif")?.hasPrefix("Bild_"), true)
        XCTAssertNil(n("notiz.md"))
        XCTAssertNil(n(nil, nil))
        XCTAssertEqual(n(String(repeating: "a", count: 200) + ".png")?.count, 80 + 4)
    }

    func testPfadIstMarkdownTauglich() throws {
        let rel = try BildAblage.speichere(png, name: "a [b] <c> (d) e#f.png", mime: nil, dokument: dok)
        XCTAssertNil(rel.rangeOfCharacter(from: CharacterSet(charactersIn: " ()[]<>#\\")), rel)
    }
}

final class PillenZoneTests: XCTestCase {
    func testNurUntererStreifen() {
        XCTAssertTrue(PillenZone.zeigen(x: 400, abstandUnten: 10, breite: 800, hoeheGesamt: 700))
        XCTAssertTrue(PillenZone.zeigen(x: 0, abstandUnten: PillenZone.hoehe, breite: 800, hoeheGesamt: 700))
        XCTAssertFalse(PillenZone.zeigen(x: 400, abstandUnten: PillenZone.hoehe + 1, breite: 800, hoeheGesamt: 700))
        XCTAssertFalse(PillenZone.zeigen(x: 400, abstandUnten: 350, breite: 800, hoeheGesamt: 700))
    }
    func testAusserhalbDesInhalts() {
        XCTAssertFalse(PillenZone.zeigen(x: -5, abstandUnten: 10, breite: 800, hoeheGesamt: 700), "Seitenleiste")
        XCTAssertFalse(PillenZone.zeigen(x: 400, abstandUnten: -3, breite: 800, hoeheGesamt: 700))
    }
}
