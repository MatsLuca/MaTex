import Foundation

/// Öffnen von außen: `matex://open?path=<absoluter Pfad>&line=<Zeile>`. Zeigt nur an: akzeptiert werden allein
/// Markdown-Dateien mit absolutem Pfad, die Zeile ist optional (ab 1). Alles andere wird verworfen.
enum OeffnenURL {
    static let schema = "matex"

    struct Ziel: Equatable {
        var datei: URL
        var zeile: Int?
    }

    static func lies(_ url: URL) -> Ziel? {
        guard (url.scheme ?? "").lowercased() == schema, (url.host ?? "").lowercased() == "open",
              let teile = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let pfad = teile.first(where: { $0.name == "path" })?.value, pfad.hasPrefix("/") else { return nil }
        let datei = kanonisch(URL(fileURLWithPath: pfad))
        guard LinkRouter.markdownEndungen.contains(datei.pathExtension.lowercased()) else { return nil }
        let zeile = teile.first(where: { $0.name == "line" })?.value.flatMap { Int($0) }.flatMap { $0 >= 1 ? $0 : nil }
        return Ziel(datei: datei, zeile: zeile)
    }

    /// Gegenstück für Aufrufer und Tests.
    static func url(datei: URL, zeile: Int? = nil) -> URL? {
        var c = URLComponents()
        c.scheme = schema
        c.host = "open"
        c.queryItems = [URLQueryItem(name: "path", value: datei.path)] + (zeile.map { [URLQueryItem(name: "line", value: String($0))] } ?? [])
        return c.url
    }

    /// Ein Pfad, eine Schreibweise: sonst öffnete ein Symlink dieselbe Datei ein zweites Mal, und Gemerktes (Fenster,
    /// Quelle) hinge an einem anderen Pfad als beim Öffnen aus dem Finder. Gibt es die Datei nicht, bleibt der bereinigte Pfad.
    static func kanonisch(_ datei: URL) -> URL {
        // Erst Symlinks auflösen (auch den letzten Pfadteil), dann die kanonische Schreibweise (/private/tmp statt /tmp).
        let s = datei.standardizedFileURL.resolvingSymlinksInPath()
        if let p = (try? s.resourceValues(forKeys: [.canonicalPathKey]))?.canonicalPath { return URL(fileURLWithPath: p) }
        return s
    }

    /// Schlüssel für eine vorgemerkte Zeile: gleiche Schreibweise wie `lies`.
    static func schluessel(_ datei: URL) -> String { kanonisch(datei).path }
}
