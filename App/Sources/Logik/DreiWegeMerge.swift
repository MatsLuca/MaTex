import Foundation

/// Drei-Wege-Merge für externe Änderungen (Agenten) an einer offenen Datei.
/// Zeilenbasiertes diff3 (Myers basis→lokal, basis→extern); überschneiden sich beide Seiten in denselben Zeilen,
/// prüft eine wortfeine Stufe nach: Änderungen in verschiedenen Sätzen werden vereint, im selben Satz ist es ein Konflikt.
enum DreiWegeMerge {

    enum Ergebnis: Equatable {
        /// Konfliktfrei; `stellen` = Zahl der übernommenen externen Änderungsstellen.
        case sauber(text: String, stellen: Int)
        /// Mindestens eine Stelle, an der beide Seiten dasselbe verschieden geändert haben.
        case konflikt(anzahl: Int)
    }

    static func merge(basis: String, lokal: String, extern: String) -> Ergebnis {
        if lokal == extern { return .sauber(text: lokal, stellen: 0) }
        if lokal == basis { return .sauber(text: extern, stellen: Diff.hunks(zeilenIDs(basis, extern)).count) }
        if extern == basis { return .sauber(text: lokal, stellen: 0) }
        var tab = Tabelle()
        let b = tab.ids(Zerleger.zeilen(basis)), l = tab.ids(Zerleger.zeilen(lokal)), e = tab.ids(Zerleger.zeilen(extern))
        var aus = ""
        var konflikte = 0, stellen = 0
        for teil in dreiWege(b, l, e) {
            switch teil {
            case .fest(let ids):
                aus += tab.text(ids)
            case .lokal(let ids):
                aus += tab.text(ids)
            case .extern(let ids):
                aus += tab.text(ids); stellen += 1
            case .beide(let bi, let li, let ei):
                // Gleiche Zeilen, verschieden geändert: wortfein nachprüfen.
                if let fein = feinMerge(basis: tab.text(bi), lokal: tab.text(li), extern: tab.text(ei)) {
                    aus += fein; stellen += 1
                } else { konflikte += 1 }
            }
        }
        return konflikte > 0 ? .konflikt(anzahl: konflikte) : .sauber(text: aus, stellen: stellen)
    }

    /// Wie `merge`, aber an Konfliktstellen gilt die externe Fassung; alle anderen lokalen Änderungen bleiben
    /// (Durchsicht R1: nach `stale` nur die kollidierende Stelle ersetzen, nicht alles seit dem Abholen Getippte).
    static func mergeVorrangExtern(basis: String, lokal: String, extern: String) -> String {
        if case .sauber(let t, _) = merge(basis: basis, lokal: lokal, extern: extern) { return t }
        var tab = Tabelle()
        let b = tab.ids(Zerleger.zeilen(basis)), l = tab.ids(Zerleger.zeilen(lokal)), e = tab.ids(Zerleger.zeilen(extern))
        var aus = ""
        for teil in dreiWege(b, l, e) {
            switch teil {
            case .fest(let ids), .lokal(let ids), .extern(let ids): aus += tab.text(ids)
            case .beide(let bi, let li, let ei):
                aus += feinMerge(basis: tab.text(bi), lokal: tab.text(li), extern: tab.text(ei)) ?? tab.text(ei)
            }
        }
        return aus
    }

    /// Wortfeine Stufe: Token-Diff beider Seiten; überschneiden sich die berührten Sätze, nil (Konflikt).
    static func feinMerge(basis: String, lokal: String, extern: String) -> String? {
        if lokal == extern { return lokal }
        var tab = Tabelle()
        let bt = Zerleger.tokens(basis)
        let b = tab.ids(bt), l = tab.ids(Zerleger.tokens(lokal)), e = tab.ids(Zerleger.tokens(extern))
        let hl = Diff.hunks(b, l), he = Diff.hunks(b, e)
        let satz = Zerleger.saetze(bt)
        func beruehrt(_ h: Diff.Hunk) -> Set<Int> {
            // -1 = vor dem Anfang, satz.count-Ende = nach dem Schluss (virtuelle Sätze)
            func s(_ i: Int) -> Int { i < 0 ? -1 : (i >= satz.count ? Int.max : satz[i]) }
            var m = Set<Int>()
            if h.aVon == h.aBis { m.insert(s(h.aVon - 1)); m.insert(s(h.aVon)) } else { for i in h.aVon..<h.aBis { m.insert(s(i)) } }
            return m
        }
        let sl = hl.reduce(into: Set<Int>()) { $0.formUnion(beruehrt($1)) }
        let se = he.reduce(into: Set<Int>()) { $0.formUnion(beruehrt($1)) }
        guard sl.isDisjoint(with: se) else { return nil }
        // Disjunkt: beide Hunk-Listen nach Basis-Position einweben.
        let paare: [(Diff.Hunk, [Int])] = hl.map { ($0, l) } + he.map { ($0, e) }
        let alle = paare.sorted { (x: (Diff.Hunk, [Int]), y: (Diff.Hunk, [Int])) -> Bool in vorher(x.0, y.0) }
        var aus: [Int] = [], pos = 0
        for (h, seite) in alle {
            guard h.aVon >= pos else { return nil }   // Überlappung trotz Satzprüfung: lieber Konflikt
            aus += b[pos..<h.aVon]; aus += seite[h.bVon..<h.bBis]; pos = h.aBis
        }
        aus += b[pos...]
        return tab.text(aus)
    }

    /// Sortierung nach Basis-Position; bei gleicher Position reines Einfügen zuerst.
    static func vorher(_ x: Diff.Hunk, _ y: Diff.Hunk) -> Bool {
        if x.aVon != y.aVon { return x.aVon < y.aVon }
        return x.aVon == x.aBis && y.aVon != y.aBis
    }

    // MARK: diff3 über Zeilen-IDs

    enum Teil: Equatable {
        case fest([Int])
        case lokal([Int])
        case extern([Int])
        case beide(basis: [Int], lokal: [Int], extern: [Int])
    }

    /// Klassisches diff3: Hunks beider Seiten, überlappende zu Gruppen zusammengefasst.
    static func dreiWege(_ b: [Int], _ l: [Int], _ e: [Int]) -> [Teil] {
        struct Seiten { var h: Diff.Hunk; var lokal: Bool }
        let hl: [Seiten] = Diff.hunks(b, l).map { Seiten(h: $0, lokal: true) }
        let he: [Seiten] = Diff.hunks(b, e).map { Seiten(h: $0, lokal: false) }
        let alle = (hl + he).sorted { (x: Seiten, y: Seiten) -> Bool in vorher(x.h, y.h) }
        func ueberlappt(_ x: Diff.Hunk, _ y: Diff.Hunk) -> Bool {
            (x.aVon < y.aBis && y.aVon < x.aBis) || (x.aVon == x.aBis && y.aVon == y.aBis && x.aVon == y.aVon)
        }
        var gruppen: [[Seiten]] = []
        for s in alle {
            if var g = gruppen.last, g.contains(where: { ueberlappt($0.h, s.h) }) { g.append(s); gruppen[gruppen.count - 1] = g }
            else { gruppen.append([s]) }
        }
        var teile: [Teil] = [], pos = 0
        func seitenText(_ g: [Seiten], lokal: Bool, von: Int, bis: Int) -> [Int] {
            let quelle = lokal ? l : e
            var aus: [Int] = [], p = von
            for s in g where s.lokal == lokal { aus += b[p..<s.h.aVon]; aus += quelle[s.h.bVon..<s.h.bBis]; p = s.h.aBis }
            aus += b[p..<bis]
            return aus
        }
        for g in gruppen {
            let von = g.map { $0.h.aVon }.min()!, bis = g.map { $0.h.aBis }.max()!
            if von > pos { teile.append(.fest(Array(b[pos..<von]))) }
            let hatL = g.contains { $0.lokal }, hatE = g.contains { !$0.lokal }
            let lt = seitenText(g, lokal: true, von: von, bis: bis)
            let et = seitenText(g, lokal: false, von: von, bis: bis)
            if hatL && hatE {
                teile.append(lt == et ? .lokal(lt) : .beide(basis: Array(b[von..<bis]), lokal: lt, extern: et))
            } else if hatL { teile.append(.lokal(lt)) } else { teile.append(.extern(et)) }
            pos = bis
        }
        if pos < b.count { teile.append(.fest(Array(b[pos...]))) }
        return teile
    }

    // MARK: Hilfen

    /// Ordnet gleichen Zeilen/Tokens dieselbe Zahl zu (schneller Vergleich im Diff).
    struct Tabelle {
        private var nr: [String: Int] = [:]
        private(set) var texte: [String] = []
        mutating func ids(_ teile: [String]) -> [Int] {
            teile.map { t in
                if let i = nr[t] { return i }
                texte.append(t); nr[t] = texte.count - 1; return texte.count - 1
            }
        }
        func text<S: Sequence>(_ ids: S) -> String where S.Element == Int { ids.reduce(into: "") { $0 += texte[$1] } }
    }

    static func zeilenIDs(_ a: String, _ b: String) -> ([Int], [Int]) {
        var t = Tabelle()
        return (t.ids(Zerleger.zeilen(a)), t.ids(Zerleger.zeilen(b)))
    }

    /// Zeilen-Unterschied für die Anzeige („Unterschied ansehen“).
    enum ZeilenArt: Equatable { case gleich, nurA, nurB }
    static func zeilenDiff(_ a: String, _ b: String) -> [(ZeilenArt, String)] {
        let za = Zerleger.zeilen(a), zb = Zerleger.zeilen(b)
        var t = Tabelle()
        let ia = t.ids(za), ib = t.ids(zb)
        var aus: [(ZeilenArt, String)] = [], p = 0
        for h in Diff.hunks(ia, ib) {
            for i in p..<h.aVon { aus.append((.gleich, za[i])) }
            for i in h.aVon..<h.aBis { aus.append((.nurA, za[i])) }
            for i in h.bVon..<h.bBis { aus.append((.nurB, zb[i])) }
            p = h.aBis
        }
        for i in p..<za.count { aus.append((.gleich, za[i])) }
        return aus
    }
}

// MARK: - Zerlegen in Zeilen, Tokens, Sätze

enum Zerleger {
    /// Zeilen samt Zeilenende (\n, \r\n oder einzelnes \r); die letzte Zeile ggf. ohne.
    static func zeilen(_ s: String) -> [String] {
        var aus: [String] = []
        var akt = String.UnicodeScalarView()
        var it = s.unicodeScalars.makeIterator()
        var vor: Unicode.Scalar? = nil
        while let c = vor ?? it.next() {
            vor = nil
            akt.append(c)
            if c == "\n" { aus.append(String(akt)); akt = .init() }
            else if c == "\r" {
                if let n = it.next() {
                    if n == "\n" { akt.append(n); aus.append(String(akt)); akt = .init() }
                    else { aus.append(String(akt)); akt = .init(); vor = n }
                } else { aus.append(String(akt)); akt = .init() }
            }
        }
        if !akt.isEmpty { aus.append(String(akt)) }
        return aus
    }

    enum Art { case wort, leer, ende, zeichen }

    static func art(_ c: Unicode.Scalar) -> Art {
        if c == "\n" || c == "\r" { return .ende }
        if c == " " || c == "\t" { return .leer }
        if CharacterSet.alphanumerics.contains(c) || c == "_" { return .wort }
        return .zeichen
    }

    /// Wörter, Leerraum-Läufe, Zeilenenden (\r\n als eins) und jedes andere Zeichen einzeln.
    static func tokens(_ s: String) -> [String] {
        var aus: [String] = []
        let u = Array(s.unicodeScalars)
        var i = 0
        while i < u.count {
            let a = art(u[i])
            var j = i + 1
            switch a {
            case .wort, .leer: while j < u.count, art(u[j]) == a { j += 1 }
            case .ende: if u[i] == "\r", j < u.count, u[j] == "\n" { j += 1 }
            case .zeichen:
                // kombinierende Zeichen (Akzente) beim Grundzeichen lassen
                while j < u.count, u[j].properties.generalCategory == .nonspacingMark { j += 1 }
            }
            var v = String.UnicodeScalarView(); v.append(contentsOf: u[i..<j])
            aus.append(String(v)); i = j
        }
        return aus
    }

    /// Satznummer je Token. Ein Satz endet nach Zeilenende oder nach Leerraum, der auf . ! ? ; : folgt
    /// (der Leerraum gehört noch zum alten Satz).
    static func saetze(_ t: [String]) -> [Int] {
        var aus: [Int] = [], s = 0, letztesZeichen: String? = nil
        for tok in t {
            aus.append(s)
            let erstes = tok.unicodeScalars.first.map(art) ?? .zeichen
            if erstes == .ende { s += 1; letztesZeichen = nil; continue }
            if erstes == .leer {
                if let z = letztesZeichen, [".", "!", "?", ";", ":"].contains(z) { s += 1 }
                letztesZeichen = nil
            } else { letztesZeichen = tok }
        }
        return aus
    }
}

// MARK: - Myers-Diff

enum Diff {
    /// Ersetzung a[aVon..<aBis] → b[bVon..<bBis].
    struct Hunk: Equatable { var aVon, aBis, bVon, bBis: Int }

    static func hunks(_ p: ([Int], [Int])) -> [Hunk] { hunks(p.0, p.1) }

    /// Myers O((N+M)·D); ab `grenze` Bearbeitungsschritten ein einziger Hunk über den Mittelteil.
    static func hunks(_ a: [Int], _ b: [Int], grenze: Int = 3000) -> [Hunk] {
        var vorn = 0
        while vorn < a.count, vorn < b.count, a[vorn] == b[vorn] { vorn += 1 }
        var hinten = 0
        while hinten < a.count - vorn, hinten < b.count - vorn, a[a.count - 1 - hinten] == b[b.count - 1 - hinten] { hinten += 1 }
        let n = a.count - vorn - hinten, m = b.count - vorn - hinten
        if n == 0 && m == 0 { return [] }
        if n == 0 || m == 0 { return [Hunk(aVon: vorn, aBis: vorn + n, bVon: vorn, bBis: vorn + m)] }
        let max = n + m, off = max + 1
        var v = [Int](repeating: 0, count: 2 * max + 3)
        var spur: [[Int]] = []   // spur[d] = v[-(d-1)...(d-1)] vor Schritt d
        var gefunden = -1
        schleife: for d in 0...max {
            if d > grenze { break }
            spur.append(d == 0 ? [] : Array(v[(off - d + 1)...(off + d - 1)]))
            for k in stride(from: -d, through: d, by: 2) {
                var x = (k == -d || (k != d && v[off + k - 1] < v[off + k + 1])) ? v[off + k + 1] : v[off + k - 1] + 1
                var y = x - k
                while x < n, y < m, a[vorn + x] == b[vorn + y] { x += 1; y += 1 }
                v[off + k] = x
                if x >= n && y >= m { gefunden = d; break schleife }
            }
        }
        if gefunden < 0 { return [Hunk(aVon: vorn, aBis: vorn + n, bVon: vorn, bBis: vorn + m)] }
        // Rückweg vom Ziel zum Anfang: Schritte rückwärts sammeln.
        enum Op { case gleich, loesch, einfueg }
        var ops: [Op] = []
        var x = n, y = m
        for d in stride(from: gefunden, to: 0, by: -1) {
            let w = spur[d]
            func vk(_ k: Int) -> Int { w[k + d - 1] }
            let k = x - y
            let vorK = (k == -d || (k != d && vk(k - 1) < vk(k + 1))) ? k + 1 : k - 1
            let vx = vk(vorK), vy = vx - vorK
            let sx = vorK == k + 1 ? vx : vx + 1   // nach dem Bearbeitungsschritt
            while x > sx, y > sx - k { ops.append(.gleich); x -= 1; y -= 1 }
            ops.append(vorK == k + 1 ? .einfueg : .loesch)
            x = vx; y = vy
        }
        while x > 0, y > 0 { ops.append(.gleich); x -= 1; y -= 1 }
        // Vorwärts zu Hunks zusammenfassen.
        var aus: [Hunk] = []
        var ax = vorn, by = vorn
        var offen: Hunk? = nil
        for op in ops.reversed() {
            switch op {
            case .gleich:
                if let o = offen { aus.append(o); offen = nil }
                ax += 1; by += 1
            case .loesch:
                if offen == nil { offen = Hunk(aVon: ax, aBis: ax, bVon: by, bBis: by) }
                ax += 1; offen!.aBis = ax
            case .einfueg:
                if offen == nil { offen = Hunk(aVon: ax, aBis: ax, bVon: by, bBis: by) }
                by += 1; offen!.bBis = by
            }
        }
        if let o = offen { aus.append(o) }
        return aus
    }
}

// MARK: - Änderungen zwischen zwei Texten (für Cursor und Editor-Patch)

/// Ersetzung im alten Text, Offsets in UTF-16 (NSString/NSTextView).
struct TextAenderung: Equatable {
    var von: Int
    var laenge: Int
    var ersatz: String

    /// Minimale Ersetzungen alt → neu, aufsteigend und überlappungsfrei: Zeilen-Diff, je Hunk Zeichen-Präfix/-Suffix gekürzt.
    static func zwischen(_ alt: String, _ neu: String) -> [TextAenderung] {
        let za = Zerleger.zeilen(alt), zb = Zerleger.zeilen(neu)
        var t = DreiWegeMerge.Tabelle()
        let ia = t.ids(za), ib = t.ids(zb)
        var startA = [0], startB = [0]
        for z in za { startA.append(startA.last! + z.utf16.count) }
        for z in zb { startB.append(startB.last! + z.utf16.count) }
        // Hunks mit gleich vielen Zeilen zeilenweise teilen: ein Cursor in einer Nachbarzeile bleibt dann stehen.
        var stuecke: [Diff.Hunk] = []
        for h in Diff.hunks(ia, ib) {
            if h.aBis - h.aVon == h.bBis - h.bVon, h.aBis - h.aVon > 1 {
                for i in 0..<(h.aBis - h.aVon) where ia[h.aVon + i] != ib[h.bVon + i] {
                    stuecke.append(Diff.Hunk(aVon: h.aVon + i, aBis: h.aVon + i + 1, bVon: h.bVon + i, bBis: h.bVon + i + 1))
                }
            } else { stuecke.append(h) }
        }
        return stuecke.map { h in
            let a = Array(za[h.aVon..<h.aBis].joined().utf16), b = Array(zb[h.bVon..<h.bBis].joined().utf16)
            var p = 0
            while p < a.count, p < b.count, a[p] == b[p] { p += 1 }
            var s = 0
            while s < a.count - p, s < b.count - p, a[a.count - 1 - s] == b[b.count - 1 - s] { s += 1 }
            // nicht mitten in einem Surrogat-Paar schneiden
            while p > 0, (p < a.count && UTF16.isTrailSurrogate(a[p])) || (p < b.count && UTF16.isTrailSurrogate(b[p])) { p -= 1 }
            while s > 0, UTF16.isTrailSurrogate(a[a.count - s]) || UTF16.isTrailSurrogate(b[b.count - s]) { s -= 1 }
            let ersatz = String(decoding: b[p..<(b.count - s)], as: UTF16.self)
            return TextAenderung(von: startA[h.aVon] + p, laenge: a.count - p - s, ersatz: ersatz)
        }
    }

    /// Wendet die Änderungen auf `alt` an (Prüfhilfe und Fallback).
    static func anwenden(_ aenderungen: [TextAenderung], auf alt: String) -> String {
        var u = Array(alt.utf16)
        for a in aenderungen.reversed() { u.replaceSubrange(a.von..<(a.von + a.laenge), with: Array(a.ersatz.utf16)) }
        return String(decoding: u, as: UTF16.self)
    }

    /// Wohin rückt eine Position (Cursor) im alten Text? Vor oder am Anfang einer Änderung: bleibt; dahinter: verschoben;
    /// mitten in einer ersetzten Stelle: an deren Ende.
    static func verschiebe(_ pos: Int, durch aenderungen: [TextAenderung]) -> Int {
        var delta = 0
        for a in aenderungen {
            if pos <= a.von { break }   // Einfügen genau am Cursor: Cursor bleibt davor
            if pos >= a.von + a.laenge { delta += a.ersatz.utf16.count - a.laenge; continue }
            return a.von + delta + a.ersatz.utf16.count
        }
        return pos + delta
    }
}
