import Foundation

/// Stand einer Datei auf der Platte: Größe, Änderungszeit und Prüfsumme des Inhalts.
struct DateiStand: Equatable {
    var groesse: Int
    var aenderung: Date
    var pruefsumme: UInt64

    /// FNV-1a über die Bytes; stabil und schnell genug für Markdown-Dateien.
    static func pruefsumme(_ data: Data) -> UInt64 {
        var h: UInt64 = 0xcbf29ce484222325
        for b in data { h = (h ^ UInt64(b)) &* 0x100000001b3 }
        return h
    }

    init(groesse: Int, aenderung: Date, pruefsumme: UInt64) {
        self.groesse = groesse; self.aenderung = aenderung; self.pruefsumme = pruefsumme
    }

    init(data: Data, aenderung: Date) {
        self.init(groesse: data.count, aenderung: aenderung, pruefsumme: DateiStand.pruefsumme(data))
    }

    /// Liest Datei und Stand in einem Zug; nil, wenn die Datei fehlt oder nicht lesbar ist.
    static func lies(_ url: URL) -> (stand: DateiStand, data: Data)? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        // NSURL merkt sich Ressourcenwerte: ohne Leeren käme nach touch das alte Datum zurück.
        var u = url; u.removeAllCachedResourceValues()
        let date = (try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date()
        return (DateiStand(data: data, aenderung: date), data)
    }
}

enum DateiAenderung: Equatable { case unveraendert, geaendert, geloescht, erschienen }

enum DateiWechsel {
    /// Vergleicht zwei Stände. Nur der Inhalt zählt: ein bloßes Neuschreiben mit gleichem Inhalt (touch, atomisches
    /// Ersetzen durch einen Editor) ist keine Änderung.
    static func erkenne(alt: DateiStand?, neu: DateiStand?) -> DateiAenderung {
        switch (alt, neu) {
        case (nil, nil): return .unveraendert
        case (_?, nil): return .geloescht
        case (nil, _?): return .erschienen
        case let (a?, n?):
            return a.groesse == n.groesse && a.pruefsumme == n.pruefsumme ? .unveraendert : .geaendert
        }
    }
}
