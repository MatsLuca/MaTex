import Foundation

/// Bild-Ablage für Drag & Drop und Einfügen (Neon-Plan 5, Vertrag C `saveImage` → `imageSaved`):
/// legt Bilder in `images/` neben der .md ab, nie überschreibend, und liefert den relativen Pfad fürs Markdown.
enum BildAblage {
    static let ordnerName = "images"

    enum Fehler: LocalizedError, Equatable {
        case ungesichert, leer, keinBild, ordnerBelegt, schreiben(String)
        var errorDescription: String? {
            switch self {
            case .ungesichert: return "Erst sichern: Das Dokument hat noch keinen Ort für Bilder."
            case .leer: return "Das Bild ist leer."
            case .keinBild: return "Das ist kein unterstütztes Bild."
            case .ordnerBelegt: return "Neben dem Dokument liegt eine Datei „images“, kein Ordner."
            case .schreiben(let s): return "Das Bild konnte nicht gesichert werden: \(s)"
            }
        }
    }

    /// Endungen, die die Ansicht zeigt (DokumentSchemeHandler lässt nur Bilder durch).
    static let endungen: Set<String> = ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "heif", "tif", "tiff", "bmp", "avif"]
    private static let mimeEndung: [String: String] = [
        "image/png": "png", "image/jpeg": "jpg", "image/jpg": "jpg", "image/gif": "gif", "image/webp": "webp",
        "image/svg+xml": "svg", "image/heic": "heic", "image/heif": "heif", "image/tiff": "tiff", "image/bmp": "bmp", "image/avif": "avif",
    ]

    /// Sichert `daten` unter einem freien Namen in `<Ordner der Datei>/images/`. `dokument`: Datei-URL der .md (nil = ungesichert).
    /// Liegt unter dem Wunschnamen schon genau dieses Bild, wird es wiederverwendet statt verdoppelt.
    /// Rückgabe: relativer Pfad mit `/`, z. B. `images/Skizze_2.png` — ohne Leerzeichen und Klammern, also direkt in `![](…)` nutzbar.
    static func speichere(_ daten: Data, name: String?, mime: String?, dokument: URL?, jetzt: Date = Date()) throws -> String {
        guard let dokument else { throw Fehler.ungesichert }
        guard !daten.isEmpty else { throw Fehler.leer }
        guard let (stamm, endung) = dateiname(name: name, mime: mime, jetzt: jetzt) else { throw Fehler.keinBild }
        let fm = FileManager.default
        let ordner = dokument.deletingLastPathComponent().appendingPathComponent(ordnerName, isDirectory: true)
        var istOrdner: ObjCBool = false
        if fm.fileExists(atPath: ordner.path, isDirectory: &istOrdner) {
            guard istOrdner.boolValue else { throw Fehler.ordnerBelegt }
        } else {
            do { try fm.createDirectory(at: ordner, withIntermediateDirectories: true) } catch { throw Fehler.schreiben(error.localizedDescription) }
        }
        for n in 1...10_000 {
            let datei = n == 1 ? "\(stamm).\(endung)" : "\(stamm)_\(n).\(endung)"
            let ziel = ordner.appendingPathComponent(datei)
            if fm.fileExists(atPath: ziel.path) {
                if fm.contents(atPath: ziel.path) == daten { return ordnerName + "/" + datei }
                continue
            }
            // withoutOverwriting = O_EXCL: legt ein anderer Prozess dieselbe Datei gleichzeitig an, scheitert dieser Versuch.
            do { try daten.write(to: ziel, options: .withoutOverwriting); return ordnerName + "/" + datei } catch {
                if fm.fileExists(atPath: ziel.path) { continue }
                throw Fehler.schreiben(error.localizedDescription)
            }
        }
        throw Fehler.schreiben("kein freier Name")
    }

    /// Bereinigter Stamm und Endung. Endung aus dem Namen, wenn sie ein Bild ist, sonst aus dem MIME-Typ; nil = kein Bild.
    /// Ohne brauchbaren Namen (Bildschirmfoto aus der Zwischenablage heißt oft „image.png“): `Bild_<Datum>_<Zeit>`.
    static func dateiname(name: String?, mime: String?, jetzt: Date = Date()) -> (stamm: String, endung: String)? {
        // Nur der letzte Pfadteil: ../ und absolute Pfade fallen weg.
        let roh = (name ?? "").split(whereSeparator: { $0 == "/" || $0 == "\\" || $0 == ":" }).last.map(String.init) ?? ""
        let ns = roh as NSString
        var endung = ns.pathExtension.lowercased()
        var stamm = endung.isEmpty ? roh : ns.deletingPathExtension
        if !endungen.contains(endung) {
            guard let m = mime?.lowercased().split(separator: ";").first.map({ $0.trimmingCharacters(in: .whitespaces) }),
                  let e = mimeEndung[m] else { return nil }
            stamm = roh   // „um 10.15.30“: Punkt-Teil ist keine Endung, bleibt im Namen
            endung = e
        }
        if endung == "jpeg" { endung = "jpg" }
        stamm = bereinige(stamm)
        if stamm.isEmpty || ["image", "unbenannt", "untitled"].contains(stamm.lowercased()) {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "yyyy-MM-dd_HHmmss"
            stamm = "Bild_" + f.string(from: jetzt)
        }
        return (stamm, endung)
    }

    /// Buchstaben (auch Umlaute), Ziffern, `-` und `_` bleiben; Leerzeichen und alles andere werden `_` (Unterstriche statt Leerzeichen).
    /// Kein Punkt am Anfang (versteckte Datei), höchstens 80 Zeichen.
    static func bereinige(_ s: String) -> String {
        var aus = ""
        for ch in s.precomposedStringWithCanonicalMapping {
            if ch.isLetter || ch.isNumber || ch == "-" || ch == "_" { aus.append(ch) }
            else if ch == "." { aus.append(".") }
            else if !aus.hasSuffix("_") { aus.append("_") }
        }
        while aus.contains("__") { aus = aus.replacingOccurrences(of: "__", with: "_") }
        aus = aus.trimmingCharacters(in: CharacterSet(charactersIn: "._-"))
        return String(aus.prefix(80)).trimmingCharacters(in: CharacterSet(charactersIn: "._-"))
    }
}
