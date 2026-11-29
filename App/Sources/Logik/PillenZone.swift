import CoreGraphics

/// Wann die Werkzeugpille erscheint: nur, wenn die Maus im unteren Streifen des Inhalts steht (Neon-Plan 5).
/// Sonst stört sie beim Lesen und Schreiben bei jeder Mausbewegung.
enum PillenZone {
    /// Höhe des Streifens über dem unteren Rand in Punkten (Pille: 22 Abstand + 46 hoch, dazu Luft).
    static let hoehe: CGFloat = 110

    /// `abstandUnten`: Abstand der Maus vom unteren Rand des Inhalts; `breite`/`x`: waagrecht innerhalb des Inhalts?
    static func zeigen(x: CGFloat, abstandUnten: CGFloat, breite: CGFloat, hoeheGesamt: CGFloat) -> Bool {
        guard x >= 0, x <= breite, abstandUnten >= 0, abstandUnten <= hoeheGesamt else { return false }
        return abstandUnten <= hoehe
    }
}
