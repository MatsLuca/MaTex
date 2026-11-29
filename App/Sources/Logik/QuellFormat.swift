import Foundation

/// Format-Menü in der Quelle (erste Probe 29.11.2026): dieselben Befehle wie im Editor (Vertrag C6), als Markdown-Text.
/// Reine Logik auf UTF-16-Bereichen (NSString/NSTextView), damit sie ohne Fenster prüfbar ist.
struct QuellAenderung: Equatable {
    /// Zu ersetzender Bereich im alten Text.
    var bereich: NSRange
    var ersatz: String
    /// Auswahl danach (im neuen Text).
    var auswahl: NSRange
}

enum QuellFormat {
    /// Änderung für Befehl `cmd` (`bold`, `heading` mit `ebene` …) an der Auswahl; nil = nicht möglich (Piepton).
    static func anwenden(_ cmd: String, ebene: Int = 0, text: String, auswahl: NSRange) -> QuellAenderung? {
        let s = text as NSString
        guard NSMaxRange(auswahl) <= s.length else { return nil }
        switch cmd {
        case "bold": return umschliessen("**", s, auswahl)
        case "italic": return umschliessen("*", s, auswahl)
        case "strike": return umschliessen("~~", s, auswahl)
        case "code": return umschliessen("`", s, auswahl)
        case "mathInline": return umschliessen("$", s, auswahl)
        case "link": return link(s, auswahl)
        case "mathBlock": return zaun("$$", "$$", s, auswahl)
        case "codeBlock": return zaun("```", "```", s, auswahl)
        case "heading": return zeilen(s, auswahl) { z in
            let ohne = z.replacingOccurrences(of: #"^ {0,3}#{1,6}(\s+|$)"#, with: "", options: .regularExpression)
            return ebene <= 0 ? ohne : String(repeating: "#", count: min(6, ebene)) + " " + ohne
        }
        case "bulletList": return praefix("- ", s, auswahl)
        case "orderedList": return praefix("1. ", s, auswahl)
        case "taskList": return praefix("- [ ] ", s, auswahl)
        case "blockquote": return praefix("> ", s, auswahl)
        case "table": return neuerBlock("| Spalte 1 | Spalte 2 |\n| --- | --- |\n|  |  |", s, auswahl, cursor: 2)
        case "horizontalRule": return neuerBlock("---", s, auswahl, cursor: 3)
        default: return nil
        }
    }

    /// Auswahl mit Markern umschließen; steht sie schon darin (innen oder direkt außen), Marker entfernen.
    private static func umschliessen(_ m: String, _ s: NSString, _ a: NSRange) -> QuellAenderung {
        let L = (m as NSString).length
        let innen = s.substring(with: a)
        func echt(_ lage: Int) -> Bool {
            // „*“ darf nicht Teil von „**“ sein (sonst würde Kursiv das Fett zerlegen)
            guard m == "*" else { return true }
            let vor = lage > 0 ? s.substring(with: NSRange(location: lage - 1, length: 1)) : ""
            let nach = lage + 1 < s.length ? s.substring(with: NSRange(location: lage + 1, length: 1)) : ""
            return vor != "*" && nach != "*"
        }
        // Marker außen: **[Wort]**
        if a.location >= L, NSMaxRange(a) + L <= s.length,
           s.substring(with: NSRange(location: a.location - L, length: L)) == m,
           s.substring(with: NSRange(location: NSMaxRange(a), length: L)) == m,
           echt(a.location - L), echt(NSMaxRange(a)) {
            return QuellAenderung(bereich: NSRange(location: a.location - L, length: a.length + 2 * L), ersatz: innen,
                                  auswahl: NSRange(location: a.location - L, length: a.length))
        }
        // Marker innen: [**Wort**]
        let ni = innen as NSString
        if a.length >= 2 * L, innen.hasPrefix(m), innen.hasSuffix(m), m != "*" || !innen.hasPrefix("**") || innen.hasPrefix("***") {
            let kern = ni.substring(with: NSRange(location: L, length: a.length - 2 * L))
            return QuellAenderung(bereich: a, ersatz: kern, auswahl: NSRange(location: a.location, length: (kern as NSString).length))
        }
        // Leerzeichen am Rand der Auswahl (Doppelklick nimmt manchmal eines mit) bleiben außerhalb der Marker
        var von = a.location, bis = NSMaxRange(a)
        while von < bis, s.character(at: von) == 32 { von += 1 }
        while bis > von, s.character(at: bis - 1) == 32 { bis -= 1 }
        let kern = s.substring(with: NSRange(location: von, length: bis - von))
        return QuellAenderung(bereich: NSRange(location: von, length: bis - von), ersatz: m + kern + m,
                              auswahl: NSRange(location: von + L, length: bis - von))
    }

    private static func link(_ s: NSString, _ a: NSRange) -> QuellAenderung {
        let t = s.substring(with: a)
        let ersatz = "[" + t + "]()"
        // Cursor zwischen die runden Klammern: dort kommt das Ziel hin
        return QuellAenderung(bereich: a, ersatz: ersatz, auswahl: NSRange(location: a.location + (ersatz as NSString).length - 1, length: 0))
    }

    /// Ganze Zeilen der Auswahl (ohne den Umbruch der letzten).
    private static func zeilenBereich(_ s: NSString, _ a: NSRange) -> NSRange {
        var start = 0, ende = 0, inhaltEnde = 0
        s.getLineStart(&start, end: &ende, contentsEnd: &inhaltEnde, for: a)
        if a.length > 0, NSMaxRange(a) == ende, ende > inhaltEnde, ende - 1 > a.location {
            // Auswahl endet direkt hinter einem Umbruch: die nächste Zeile gehört nicht dazu
            var s2 = 0, e2 = 0, c2 = 0
            s.getLineStart(&s2, end: &e2, contentsEnd: &c2, for: NSRange(location: a.location, length: max(0, a.length - 1)))
            return NSRange(location: s2, length: c2 - s2)
        }
        return NSRange(location: start, length: inhaltEnde - start)
    }

    private static func zeilen(_ s: NSString, _ a: NSRange, _ f: (String) -> String) -> QuellAenderung {
        let r = zeilenBereich(s, a)
        let alt = s.substring(with: r)
        let neu = alt.components(separatedBy: "\n").map { z -> String in
            let cr = z.hasSuffix("\r")
            let rein = cr ? String(z.dropLast()) : z
            return f(rein) + (cr ? "\r" : "")
        }.joined(separator: "\n")
        let n = (neu as NSString).length
        // Eine Zeile ohne Auswahl: Cursor ans Zeilenende; sonst die Zeilen markieren
        let aus = a.length == 0 ? NSRange(location: r.location + n, length: 0) : NSRange(location: r.location, length: n)
        return QuellAenderung(bereich: r, ersatz: neu, auswahl: aus)
    }

    /// Listen- und Zitat-Präfix umschalten: haben alle (nicht leeren) Zeilen ihn schon, fällt er weg; sonst ersetzt er einen anderen.
    private static func praefix(_ p: String, _ s: NSString, _ a: NSRange) -> QuellAenderung {
        let muster = #"^(\s*)(> |[-*+] \[[ xX]\] |[-*+] |\d{1,9}[.)] )"#
        let r = zeilenBereich(s, a)
        let zeilen = s.substring(with: r).components(separatedBy: "\n")
        let alle = zeilen.allSatisfy { z in z.trimmingCharacters(in: .whitespaces).isEmpty || hatPraefix(z, p) }
        return Self.zeilen(s, a) { z in
            if z.trimmingCharacters(in: .whitespaces).isEmpty && zeilen.count > 1 { return z }
            if alle { return entferne(p, z) }
            let ohne = z.replacingOccurrences(of: muster, with: "$1", options: .regularExpression)
            let einzug = String(ohne.prefix { $0 == " " || $0 == "\t" })
            return einzug + p + ohne.dropFirst(einzug.count)
        }
    }

    private static func hatPraefix(_ z: String, _ p: String) -> Bool {
        let ohne = z.drop { $0 == " " || $0 == "\t" }
        if p == "1. " { return ohne.range(of: #"^\d{1,9}[.)] "#, options: .regularExpression) != nil }
        if p == "- " { return ohne.range(of: #"^[-*+] (?!\[[ xX]\] )"#, options: .regularExpression) != nil }
        if p == "- [ ] " { return ohne.range(of: #"^[-*+] \[[ xX]\] "#, options: .regularExpression) != nil }
        return ohne.hasPrefix(p)
    }

    private static func entferne(_ p: String, _ z: String) -> String {
        let muster: String
        switch p {
        case "1. ": muster = #"^(\s*)\d{1,9}[.)] "#
        case "- ": muster = #"^(\s*)[-*+] "#
        case "- [ ] ": muster = #"^(\s*)[-*+] \[[ xX]\] "#
        default: muster = #"^(\s*)> "#
        }
        return z.replacingOccurrences(of: muster, with: "$1", options: .regularExpression)
    }

    /// Zeilen der Auswahl in einen Zaun (`$$`, ``````); ohne Auswahl ein leerer Block mit dem Cursor darin.
    private static func zaun(_ auf: String, _ zu: String, _ s: NSString, _ a: NSRange) -> QuellAenderung {
        let r = zeilenBereich(s, a)
        let innen = s.substring(with: r)
        if a.length == 0 && innen.trimmingCharacters(in: .whitespaces).isEmpty {
            let e = auf + "\n\n" + zu
            return QuellAenderung(bereich: r, ersatz: e, auswahl: NSRange(location: r.location + (auf as NSString).length + 1, length: 0))
        }
        let e = auf + "\n" + innen + "\n" + zu
        return QuellAenderung(bereich: r, ersatz: e, auswahl: NSRange(location: r.location + (auf as NSString).length + 1, length: (innen as NSString).length))
    }

    /// Neuer Block (Tabelle, Trennlinie) hinter der Zeile mit dem Cursor, mit Leerzeilen davor und danach.
    private static func neuerBlock(_ b: String, _ s: NSString, _ a: NSRange, cursor: Int) -> QuellAenderung {
        let r = zeilenBereich(s, a)
        let leer = s.substring(with: r).trimmingCharacters(in: .whitespaces).isEmpty
        let vor = leer ? (r.location == 0 || (r.location >= 2 && s.substring(with: NSRange(location: r.location - 2, length: 2)) == "\n\n") ? "" : "\n") : "\n\n"
        let nachEnde = NSMaxRange(r)
        let folgt = nachEnde < s.length ? s.substring(from: nachEnde) : ""
        let nach = folgt.hasPrefix("\n\n") || folgt.isEmpty ? "" : (folgt.hasPrefix("\n") ? "\n" : "\n\n")
        let ort = leer ? r : NSRange(location: nachEnde, length: 0)
        let e = vor + b + nach
        return QuellAenderung(bereich: ort, ersatz: e, auswahl: NSRange(location: ort.location + (vor as NSString).length + cursor, length: 0))
    }
}
