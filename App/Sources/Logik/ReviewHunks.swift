import Foundation

/// Etappe 4: Markierungen „Behalten / Zurücknehmen“ für externe Änderungen.
/// Extern ist, was zwischen `gesehen` (zuletzt vom Nutzer gesehen/bestätigt) und `basis` (Plattenstand) liegt. Diese Stellen
/// werden in den lokalen Text abgebildet (`basis` → `lokal` = ungesicherte eigene Änderungen); wo der Nutzer selbst geändert hat,
/// entfällt die Markierung. Offsets: UTF-16 im LF-normalisierten lokalen Text (Vertrag C, `ReviewHunk`).
struct ReviewHunk: Equatable {
    var id: String
    var von: Int
    var bis: Int
    /// Text aus `gesehen` (LF), der bei „Zurücknehmen“ wieder an [von, bis) steht.
    var altText: String
    /// Zeilen in `gesehen` und `basis` (für „Behalten“).
    var gVon: Int, gBis: Int, bVon: Int, bBis: Int

    var alsJS: [String: Any] { ["id": id, "from": von, "to": bis, "oldRaw": altText] }
}

enum ReviewHunks {
    static func lf(_ s: String) -> String { s.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n") }

    static func berechne(gesehen: String, basis: String, lokal: String) -> [ReviewHunk] {
        if gesehen == basis { return [] }
        let zg = Zerleger.zeilen(lf(gesehen)), zb = Zerleger.zeilen(lf(basis)), zl = Zerleger.zeilen(lf(lokal))
        var t = DreiWegeMerge.Tabelle()
        let ig = t.ids(zg), ib = t.ids(zb), il = t.ids(zl)
        let extern = Diff.hunks(ig, ib), eigene = Diff.hunks(ib, il)
        var start = [0]
        for z in zl { start.append(start.last! + z.utf16.count) }
        var aus: [ReviewHunk] = []
        for (n, e) in extern.enumerated() {
            var delta = 0
            var beruehrt = false
            for m in eigene {
                let schnitt = max(e.bVon, m.aVon) < min(e.bBis, m.aBis)
                let leerInnen = (e.bVon == e.bBis && m.aVon < e.bVon && e.bVon < m.aBis) || (m.aVon == m.aBis && e.bVon < m.aVon && m.aVon < e.bBis)
                let gleicheStelle = e.bVon == e.bBis && m.aVon == m.aBis && m.aVon == e.bVon && m.bBis > m.bVon
                if schnitt || leerInnen || gleicheStelle { beruehrt = true; break }
                if m.aBis <= e.bVon { delta += (m.bBis - m.bVon) - (m.aBis - m.aVon) }
            }
            if beruehrt { continue }
            let lv = e.bVon + delta, lb = e.bBis + delta
            guard lv >= 0, lb <= zl.count, lv <= lb else { continue }
            aus.append(ReviewHunk(id: "h\(n)-\(e.aVon)-\(e.bVon)", von: start[lv], bis: start[lb], altText: zg[e.aVon..<e.aBis].joined(),
                                  gVon: e.aVon, gBis: e.aBis, bVon: e.bVon, bBis: e.bBis))
        }
        return aus
    }

    /// „Behalten“: `gesehen` übernimmt an dieser Stelle den Plattenstand (Original-Zeilenenden bleiben).
    static func behalten(_ h: ReviewHunk, gesehen: String, basis: String) -> String {
        let zg = Zerleger.zeilen(gesehen), zb = Zerleger.zeilen(basis)
        guard h.gBis <= zg.count, h.bBis <= zb.count, h.gVon <= h.gBis, h.bVon <= h.bBis else { return gesehen }
        return (zg[0..<h.gVon] + zb[h.bVon..<h.bBis] + zg[h.gBis...]).joined()
    }
}
