import XCTest

/// Etappe 4: Markierungen externer Änderungen (gesehen → Platte, abgebildet in den lokalen Text).
final class ReviewHunksTests: XCTestCase {
    func testOhneExterneAenderungKeineMarke() {
        XCTAssertEqual(ReviewHunks.berechne(gesehen: "a\nb\n", basis: "a\nb\n", lokal: "a\nX\n").count, 0)
    }

    func testExterneZeileOffsetsImLokalenText() {
        let g = "eins\nzwei\ndrei\n", b = "eins\nZWEI neu\ndrei\n"
        let h = ReviewHunks.berechne(gesehen: g, basis: b, lokal: b)
        XCTAssertEqual(h.count, 1)
        XCTAssertEqual(h[0].von, 5); XCTAssertEqual(h[0].bis, 5 + "ZWEI neu\n".utf16.count)
        XCTAssertEqual(h[0].altText, "zwei\n")
    }

    func testEigeneZeileDavorVerschiebt() {
        let g = "eins\nzwei\ndrei\n", b = "eins\nzwei\nDREI\n"
        let l = "Neu von Hand\neins\nzwei\nDREI\n"
        let h = ReviewHunks.berechne(gesehen: g, basis: b, lokal: l)
        XCTAssertEqual(h.count, 1)
        let u = Array(l.utf16)
        XCTAssertEqual(String(decoding: u[h[0].von..<h[0].bis], as: UTF16.self), "DREI\n")
    }

    func testEigeneAnDerselbenZeileKeineMarke() {
        let g = "eins\nzwei\n", b = "eins\nzwei extern\n", l = "eins\nzwei extern und eigenes\n"
        XCTAssertEqual(ReviewHunks.berechne(gesehen: g, basis: b, lokal: l).count, 0)
    }

    func testBehaltenZiehtGesehenNach() {
        let g = "a\r\nb\r\nc\r\n", b = "a\r\nB\r\nc\r\nd\r\n"
        let h = ReviewHunks.berechne(gesehen: g, basis: b, lokal: b)
        XCTAssertEqual(h.count, 2)
        // Offsets im LF-Text
        XCTAssertEqual(h[0].von, 2); XCTAssertEqual(h[0].bis, 4); XCTAssertEqual(h[0].altText, "b\n")
        let g2 = ReviewHunks.behalten(h[0], gesehen: g, basis: b)
        XCTAssertEqual(g2, "a\r\nB\r\nc\r\n")
        let rest = ReviewHunks.berechne(gesehen: g2, basis: b, lokal: b)
        XCTAssertEqual(rest.count, 1)
        XCTAssertEqual(rest[0].altText, "")
        XCTAssertEqual(ReviewHunks.behalten(rest[0], gesehen: g2, basis: b), b)
    }

    func testMeineBehaltenZiehtGesehenNach() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("rv-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let f = dir.appendingPathComponent("k.md")
        try Data("Ein Satz hier.\n".utf8).write(to: f)
        var a = DokumentAbgleich()
        _ = a.geladen(try Data(contentsOf: f), aenderung: Date())
        try Data("Ein Satz da.\n".utf8).write(to: f)
        _ = a.plattePruefen(platte: DateiStand.lies(f), lokal: "Ein Satz dort.\n", bearbeitet: true)
        XCTAssertNotNil(a.meineBehalten())
        XCTAssertEqual(a.gesehenText, "Ein Satz da.\n")
    }
}
