import Foundation
import CoreGraphics

/// Was Matex je Datei merkt: Fensterrahmen, Seitenleiste, Quelle/Gerendert.
struct FensterZustand: Codable, Equatable {
    var x: Double, y: Double, breite: Double, hoehe: Double
    var seitenleiste: Bool
    var quelle: Bool

    var rahmen: CGRect { CGRect(x: x, y: y, width: breite, height: hoehe) }

    init(rahmen: CGRect, seitenleiste: Bool, quelle: Bool) {
        x = rahmen.origin.x; y = rahmen.origin.y; breite = rahmen.width; hoehe = rahmen.height
        self.seitenleiste = seitenleiste; self.quelle = quelle
    }

    /// Rahmen auf einen sichtbaren Bildschirm bringen (Monitor weg, Fenster außerhalb): nil, wenn kein Bildschirm den Rahmen
    /// ausreichend zeigt; sonst der Rahmen, bei Bedarf verkleinert auf die Bildschirmgröße.
    func sichtbarerRahmen(bildschirme: [CGRect]) -> CGRect? {
        var r = rahmen
        guard r.width >= 200, r.height >= 150 else { return nil }
        for s in bildschirme {
            let schnitt = r.intersection(s)
            if !schnitt.isNull, schnitt.width >= 120, schnitt.height >= 80 {
                r.size.width = min(r.width, s.width)
                r.size.height = min(r.height, s.height)
                if r.maxX > s.maxX { r.origin.x = s.maxX - r.width }
                if r.minX < s.minX { r.origin.x = s.minX }
                if r.maxY > s.maxY { r.origin.y = s.maxY - r.height }
                if r.minY < s.minY { r.origin.y = s.minY }
                return r
            }
        }
        return nil
    }
}

/// Ablage in UserDefaults; behält die zuletzt benutzten Einträge (Standard 200).
struct FensterZustandSpeicher {
    private struct Eintrag: Codable { var pfad: String; var zeit: Double; var zustand: FensterZustand }
    var defaults: UserDefaults = .standard
    var schluessel = "FensterZustaende"
    var grenze = 200

    private func lade() -> [Eintrag] {
        guard let d = defaults.data(forKey: schluessel), let e = try? JSONDecoder().decode([Eintrag].self, from: d) else { return [] }
        return e
    }

    func laden(_ pfad: String) -> FensterZustand? { lade().first { $0.pfad == pfad }?.zustand }

    func sichern(_ zustand: FensterZustand, fuer pfad: String, zeit: Date = Date()) {
        var e = lade().filter { $0.pfad != pfad }
        e.append(Eintrag(pfad: pfad, zeit: zeit.timeIntervalSince1970, zustand: zustand))
        if e.count > grenze { e = Array(e.sorted { $0.zeit > $1.zeit }.prefix(grenze)) }
        if let d = try? JSONEncoder().encode(e) { defaults.set(d, forKey: schluessel) }
    }
}
