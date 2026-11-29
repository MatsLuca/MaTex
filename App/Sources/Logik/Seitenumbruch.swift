import Foundation
import CoreGraphics

/// A4-Maße in PostScript-Punkten und die Rechnung, wo ein langes Dokument auf Seiten geschnitten wird.
enum Seitenumbruch {
    static let breite: CGFloat = 595.28
    static let hoehe: CGFloat = 841.89
    static let rand: CGFloat = 50
    static var inhaltBreite: CGFloat { breite - 2 * rand }
    static var inhaltHoehe: CGFloat { hoehe - 2 * rand }

    /// Schnittstellen (oben, unten) in Dokument-Koordinaten von oben nach unten. Je Seite wird der unterste Kandidat gewählt,
    /// der noch auf die Seite passt. Passt keiner (Block höher als eine Seite), wird hart bei der Seitenhöhe geschnitten.
    /// Kandidaten sind nur Oberkanten von Blöcken, die man teilen darf; so bleiben Formeln ganz und Überschriften bei ihrem Text.
    static func schnitte(gesamt: Double, kandidaten: [Double], seite: Double = Double(inhaltHoehe)) -> [(Double, Double)] {
        var out: [(Double, Double)] = []
        let sortiert = kandidaten.sorted()
        let mindest = seite * 0.10
        var oben = 0.0
        var waechter = 0
        while oben < gesamt - 0.5, waechter < 100_000 {
            waechter += 1
            let grenze = oben + seite
            if grenze >= gesamt { out.append((oben, gesamt)); break }
            let unten = sortiert.last(where: { $0 > oben + mindest && $0 <= grenze }) ?? grenze
            let sicher = max(unten, oben + 1)
            out.append((oben, sicher))
            oben = sicher
        }
        return out
    }
}
