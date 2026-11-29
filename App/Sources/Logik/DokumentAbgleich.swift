import Foundation

/// Die vier Stände eines offenen Dokuments und der Abgleich mit der Platte (Etappe 1B).
/// Reine Logik ohne AppKit, damit Pre-Save-Prüfung und Merge testbar sind; `MarkdownDocument` ist die Hülle.
///
/// - `basisText`: letzter gemeinsamer Plattenstand (ohne BOM) — Basis jedes Drei-Wege-Merges.
/// - `gesehenText`: zuletzt vom Nutzer gesehener/bestätigter Stand (Öffnen, Sichern, Banner-Entscheidung);
///   externe Übernahmen ziehen ihn nicht nach. Etappe 4 zeigt daraus „Behalten / Zurücknehmen“.
/// - der lokale Text liegt im Dokument (`MarkdownDocument.text`).
/// - `stand`: Prüfsumme + Zeit von `basisText` auf der Platte; `bom`: Datei beginnt mit U+FEFF.
struct DokumentAbgleich {
    private(set) var basisText = ""
    private(set) var gesehenText = ""
    private(set) var stand: DateiStand?
    private(set) var bom = false
    /// Kodierung der Datei; Sichern schreibt in derselben zurück (Abschluss-Durchsicht: sonst wurde Windows-1252 still UTF-8).
    private(set) var kodierung: Kodierung = .utf8
    /// Lesen war verlustbehaftet (unlesbare Bytes, UTF-16/32, kaputtes UTF-8): dann ist Sichern gesperrt, Grund hier.
    private(set) var lesefehler: String?
    private(set) var konflikt: OffenerKonflikt?
    /// Kodierter Stand zwischen `data(ofType:)` und dem Ende des Schreibens. Erst ein gelungenes Schreiben macht ihn zur Basis.
    private(set) var ausstehend: (text: String, data: Data)?

    /// Externer Stand, der sich mit den lokalen Änderungen nicht vereinen ließ. `stand` bleibt solange beim alten Basisstand.
    struct OffenerKonflikt: Equatable {
        var externText: String
        var stand: DateiStand
        var bom: Bool
        var anzahl: Int
        var kodierung: Kodierung = .utf8
        var lesefehler: String?
    }

    enum Kodierung: Equatable { case utf8, cp1252 }

    /// Ergebnis des Lesens: Text (ohne BOM), BOM, erkannte Kodierung, Grund bei verlustbehaftetem Lesen.
    struct Gelesen { var text: String; var bom: Bool; var kodierung: Kodierung; var lesefehler: String? }

    enum Ergebnis: Equatable {
        case nichts
        /// Nur Stand/BOM nachgezogen (gleicher Text); Änderungsdatum des Dokuments nachziehen.
        case nachgezogen(Date)
        /// Dokument war sauber: externen Text direkt übernehmen.
        case uebernehmen(text: String, aenderung: Date)
        /// Ungespeichert, konfliktfrei vereint.
        case gemergt(text: String, stellen: Int, aenderung: Date)
        /// Echter Konflikt: nichts überschrieben, Banner zeigen.
        case konflikt(anzahl: Int)
        /// Ein vorher offener Konflikt hat sich erledigt (Platte wieder auf Basisstand); Datum steht in `stand`.
        case konfliktErledigt
    }

    static let bomBytes: [UInt8] = [0xEF, 0xBB, 0xBF]

    /// UTF-8 (BOM wird abgetrennt und gemeldet), sonst Windows-1252. Zeilenenden bleiben unverändert.
    /// Verlustbehaftet gelesen (UTF-16/32, ungültiges UTF-8 in sonst gültigem UTF-8, in Windows-1252 unbelegte Bytes):
    /// `lesefehler` ist gesetzt, Sichern wird gesperrt.
    static func dekodiere(_ data: Data) -> Gelesen {
        let b = [UInt8](data.prefix(4))
        if b.starts(with: [0xFF, 0xFE, 0x00, 0x00]) || b.starts(with: [0x00, 0x00, 0xFE, 0xFF]) {
            let s = String(data: data, encoding: .utf32) ?? String(decoding: data, as: UTF8.self)
            return Gelesen(text: s, bom: false, kodierung: .utf8, lesefehler: "Die Datei ist UTF-32-kodiert. MaTex kann sie anzeigen, aber nicht verlustfrei sichern.")
        }
        if b.starts(with: [0xFF, 0xFE]) || b.starts(with: [0xFE, 0xFF]) {
            let s = String(data: data, encoding: .utf16) ?? String(decoding: data, as: UTF8.self)
            return Gelesen(text: s, bom: false, kodierung: .utf8, lesefehler: "Die Datei ist UTF-16-kodiert. MaTex kann sie anzeigen, aber nicht verlustfrei sichern.")
        }
        // Foundation schneidet ein UTF-8-BOM selbst still ab — daher an den Bytes erkennen.
        let bom = data.starts(with: bomBytes)
        let rumpf = bom ? data.dropFirst(bomBytes.count) : data[...]
        if var s = String(data: Data(rumpf), encoding: .utf8) {
            if s.hasPrefix("\u{FEFF}") { s = String(s.unicodeScalars.dropFirst()) }
            return Gelesen(text: s, bom: bom, kodierung: .utf8, lesefehler: nil)
        }
        let kaputt = "Die Datei enthält ungültige UTF-8-Bytes. Beim Sichern gingen Zeichen verloren, deshalb ist Sichern gesperrt."
        // Mit BOM oder mit gültigen Mehrbyte-Folgen ist es UTF-8 mit einzelnen kaputten Bytes, kein Windows-1252.
        if bom || hatUTF8Folgen(rumpf) {
            return Gelesen(text: String(decoding: rumpf, as: UTF8.self), bom: bom, kodierung: .utf8, lesefehler: kaputt)
        }
        if let s = String(data: data, encoding: .windowsCP1252), s.data(using: .windowsCP1252, allowLossyConversion: false) == data {
            return Gelesen(text: s, bom: false, kodierung: .cp1252, lesefehler: nil)
        }
        return Gelesen(text: String(decoding: data, as: UTF8.self), bom: false, kodierung: .utf8, lesefehler: kaputt)
    }

    /// Enthält d mindestens eine gültige UTF-8-Mehrbytefolge (Indiz: UTF-8 mit einzelnen Fehlern statt Windows-1252)?
    static func hatUTF8Folgen(_ d: Data.SubSequence) -> Bool {
        let a = [UInt8](d)
        var i = 0
        while i < a.count {
            let c = a[i]
            let n = c >= 0xC2 && c <= 0xDF ? 1 : c >= 0xE0 && c <= 0xEF ? 2 : c >= 0xF0 && c <= 0xF4 ? 3 : 0
            if n > 0, i + n < a.count, (1...n).allSatisfy({ a[i + $0] & 0xC0 == 0x80 }) { return true }
            i += 1
        }
        return false
    }

    /// Bytes zum Schreiben: in der Kodierung der Datei, BOM wieder voran, wenn die Datei eins hatte.
    func kodiere(_ text: String) -> Data {
        if kodierung == .cp1252, let d = text.data(using: .windowsCP1252, allowLossyConversion: false) { return d }
        var d = Data(bom ? Self.bomBytes : [])
        d.append(contentsOf: Array(text.utf8))
        return d
    }

    /// Warum text nicht verlustfrei geschrieben werden kann (nil = darf). Vor jedem Schreiben prüfen.
    func schreibSperre(_ text: String) -> String? {
        if let lesefehler { return lesefehler }
        if kodierung == .cp1252, text.data(using: .windowsCP1252, allowLossyConversion: false) == nil {
            return "Die Datei ist Windows-1252-kodiert, der Text enthält aber Zeichen, die es dort nicht gibt."
        }
        return nil
    }

    /// Datei frisch gelesen (Öffnen, Zurücksetzen, Wechsel): alle Stände auf die Platte.
    mutating func geladen(_ data: Data, aenderung: Date) -> String {
        let g = Self.dekodiere(data)
        let t = g.text
        basisText = t; gesehenText = t; bom = g.bom; kodierung = g.kodierung; lesefehler = g.lesefehler
        stand = DateiStand(data: data, aenderung: aenderung)
        konflikt = nil
        return t
    }

    /// Eigener Schreibvorgang beginnt: `data` soll auf die Platte. Basis und Stand bleiben, bis das Schreiben gelingt —
    /// sonst hielte die Basis ungesicherten Text und die alte Platte sähe aus wie eine externe Rücknahme.
    mutating func vormerken(text: String, data: Data) { ausstehend = (text, data) }

    /// Schreiben beendet. Nur bei Erfolg wird der vorgemerkte Stand Basis; bei Fehler oder „Kopie sichern“ verworfen.
    mutating func schreibenBeendet(erfolg: Bool, aenderung: Date = Date()) {
        defer { ausstehend = nil }
        guard erfolg, let a = ausstehend else { return }
        gesichert(text: a.text, data: a.data, aenderung: aenderung)
    }

    /// Eigener Schreibvorgang gelungen: `data` liegt jetzt auf der Platte.
    mutating func gesichert(text: String, data: Data, aenderung: Date = Date()) {
        basisText = text; gesehenText = text
        stand = DateiStand(data: data, aenderung: aenderung)
        konflikt = nil
    }

    /// Änderungszeit des Basisstands nach dem Schreiben nachtragen (Prüfsumme bleibt).
    mutating func zeitNachziehen(_ d: Date) { stand?.aenderung = d }

    /// Platte gegen Basis prüfen. `platte` = frisch gelesener Stand (nil = Datei fehlt: nichts tun).
    mutating func plattePruefen(platte: (stand: DateiStand, data: Data)?, lokal: String, bearbeitet: Bool) -> Ergebnis {
        guard let platte else { return .nichts }
        if let k = konflikt, DateiWechsel.erkenne(alt: k.stand, neu: platte.stand) == .unveraendert {
            // Externer Stand nur neu datiert: Datum mitführen, sonst warnte NSDocument nach „Meine behalten“ selbst.
            konflikt?.stand.aenderung = platte.stand.aenderung
            return .nichts
        }
        if DateiWechsel.erkenne(alt: stand, neu: platte.stand) != .geaendert {
            // Gleicher Inhalt, evtl. neues Datum (touch, Neuschreiben, Rückkehr zur Basis): Datum nachziehen, damit
            // NSDocument beim Sichern nie seine eigene „von anderem Programm geändert“-Frage stellt.
            let neuesDatum = stand.map { $0.aenderung != platte.stand.aenderung } ?? false
            stand?.aenderung = platte.stand.aenderung
            if konflikt != nil { konflikt = nil; return .konfliktErledigt }
            return neuesDatum ? .nachgezogen(platte.stand.aenderung) : .nichts
        }
        let g = Self.dekodiere(platte.data)
        let extern = g.text, eBom = g.bom
        if extern == basisText {
            // Nur Kodierung/BOM anders: Stand übernehmen, Text bleibt.
            stand = platte.stand; bom = eBom; kodierung = g.kodierung; lesefehler = g.lesefehler; konflikt = nil
            return .nachgezogen(platte.stand.aenderung)
        }
        if !bearbeitet || lokal == basisText {
            basisText = extern; stand = platte.stand; bom = eBom; kodierung = g.kodierung; lesefehler = g.lesefehler; konflikt = nil
            return .uebernehmen(text: extern, aenderung: platte.stand.aenderung)
        }
        switch DreiWegeMerge.merge(basis: basisText, lokal: lokal, extern: extern) {
        case .sauber(let text, let stellen):
            basisText = extern; stand = platte.stand; bom = eBom; kodierung = g.kodierung; lesefehler = g.lesefehler; konflikt = nil
            return .gemergt(text: text, stellen: stellen, aenderung: platte.stand.aenderung)
        case .konflikt(let n):
            konflikt = OffenerKonflikt(externText: extern, stand: platte.stand, bom: eBom, anzahl: n, kodierung: g.kodierung, lesefehler: g.lesefehler)
            return .konflikt(anzahl: n)
        }
    }

    /// Vor jedem Sichern: Platte synchron prüfen. Ist danach ein Konflikt offen, darf nicht geschrieben werden.
    mutating func vorSichern(platte: (stand: DateiStand, data: Data)?, lokal: String) -> (ergebnis: Ergebnis, sichernErlaubt: Bool) {
        let e = plattePruefen(platte: platte, lokal: lokal, bearbeitet: true)
        return (e, konflikt == nil)
    }

    /// Banner „Extern übernehmen“: externer Stand wird Basis und lokaler Text. Gibt den neuen Text.
    mutating func externUebernehmen() -> (text: String, aenderung: Date)? {
        guard let k = konflikt else { return nil }
        basisText = k.externText; gesehenText = k.externText; stand = k.stand; bom = k.bom; kodierung = k.kodierung; lesefehler = k.lesefehler; konflikt = nil
        return (k.externText, k.stand.aenderung)
    }

    /// Banner „Meine behalten“: externer Stand wird Basis (gilt als gesehen), der lokale Text bleibt und überschreibt beim Sichern.
    /// Etappe 4: `gesehenText` zieht mit – der Nutzer hat entschieden, die externen Stellen werden nicht mehr markiert.
    mutating func meineBehalten() -> Date? {
        guard let k = konflikt else { return nil }
        basisText = k.externText; gesehenText = k.externText; stand = k.stand; bom = k.bom; kodierung = k.kodierung; lesefehler = k.lesefehler; konflikt = nil
        return k.stand.aenderung
    }

    /// Etappe 4: Der Nutzer hat die externen Änderungen gesehen/bestätigt.
    mutating func gesehenNachziehen(_ text: String) { gesehenText = text }
}

/// Absturz-Sicherung (Abschluss-Durchsicht): ohne Autosave an Ort und Stelle wäre nach einem Absturz von MaTex, hartem
/// Beenden oder Stromausfall alles seit dem letzten ⌘S weg. Der ungesicherte Text liegt deshalb gedrosselt in
/// `~/Library/Application Support/MaTex/Wiederherstellung/<Hash des Pfads>.json`, samt Pfad, Basis und Prüfsumme der
/// Platte. Nach Sichern oder Schließen wird er gelöscht; beim nächsten Öffnen der Datei bietet das Fenster ihn an.
struct Wiederherstellung {
    struct Eintrag: Codable, Equatable {
        var pfad: String
        /// Plattenstand, gegen den getippt wurde (für den Drei-Wege-Merge, falls die Datei sich seither geändert hat)
        var basis: String
        var basisPruefsumme: UInt64?
        var zeit: Date
        var text: String
    }

    let ordner: URL

    init(ordner: URL = Wiederherstellung.standardOrdner) { self.ordner = ordner }

    static var standardOrdner: URL {
        let as_ = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? URL(fileURLWithPath: NSHomeDirectory()).appendingPathComponent("Library/Application Support")
        return as_.appendingPathComponent("MaTex/Wiederherstellung", isDirectory: true)
    }

    func datei(fuer pfad: String) -> URL {
        let h = DateiStand.pruefsumme(Data(pfad.utf8))
        return ordner.appendingPathComponent(String(format: "%016llx", h) + ".json")
    }

    func sichern(_ e: Eintrag) throws {
        try FileManager.default.createDirectory(at: ordner, withIntermediateDirectories: true)
        let enc = JSONEncoder(); enc.dateEncodingStrategy = .iso8601
        try enc.encode(e).write(to: datei(fuer: e.pfad), options: .atomic)
    }

    /// Eintrag für genau diesen Pfad (Hash-Kollision: anderer Pfad gilt als keiner).
    func lies(pfad: String) -> Eintrag? {
        guard let d = try? Data(contentsOf: datei(fuer: pfad)) else { return nil }
        let dec = JSONDecoder(); dec.dateDecodingStrategy = .iso8601
        guard let e = try? dec.decode(Eintrag.self, from: d), e.pfad == pfad else { return nil }
        return e
    }

    func loesche(pfad: String) {
        let u = datei(fuer: pfad)
        guard lies(pfad: pfad) != nil else { return }
        try? FileManager.default.removeItem(at: u)
    }

    /// Text, der wiederhergestellt werden soll: hat sich die Platte seither geändert, wird gemergt (Konflikt: der
    /// Absturz-Stand gilt, Hinweis). nil: nichts zu tun (gleich dem jetzigen Text).
    static func wiederherzustellen(_ e: Eintrag, jetzt: String) -> (text: String, konflikt: Bool)? {
        guard e.text != jetzt else { return nil }
        if e.basis == jetzt { return (e.text, false) }
        switch DreiWegeMerge.merge(basis: e.basis, lokal: e.text, extern: jetzt) {
        case .sauber(let t, _): return t == jetzt ? nil : (t, false)
        case .konflikt: return (e.text, true)
        }
    }
}
