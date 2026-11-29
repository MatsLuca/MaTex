import Foundation
import UniformTypeIdentifiers

/// Was ein Klick auf einen Link im gerenderten Dokument auslöst.
enum LinkAktion: Equatable {
    case anker(String)
    case markdown(URL, anker: String?)
    case browser(URL)
    case datei(URL)
    case ignorieren
}

enum LinkRouter {
    static let dokumentSchema = "matex-doc"
    static let kernSchema = "matex-kern"
    static let markdownEndungen: Set<String> = ["md", "markdown", "mdown"]

    /// Basis-URL für relative Bilder und Links: Ordner der Datei im Schema matex-doc (Pfad absolut).
    static func basis(ordner: URL) -> String {
        var pfad = ordner.path
        if !pfad.hasSuffix("/") { pfad += "/" }
        return dokumentSchema + "://" + (pfad.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? pfad)
    }

    static let programmEndungen: Set<String> = ["app", "command", "terminal", "workflow", "tool", "pkg", "mpkg", "sh", "bash", "zsh", "csh", "ksh", "scpt", "scptd", "action", "dmg", "jar", "pl", "py", "rb", "bat", "exe"]

    /// Dateien, die ein Klick nicht starten darf: Programme, Skripte, ausführbare Dateien. Sie werden nur im Finder gezeigt.
    static func startetProgramm(_ datei: URL) -> Bool {
        if programmEndungen.contains(datei.pathExtension.lowercased()) { return true }
        if let t = UTType(filenameExtension: datei.pathExtension),
           [UTType.application, .executable, .unixExecutable, .shellScript, .script, .applicationBundle, .package].contains(where: { t.conforms(to: $0) }) { return true }
        var ordner: ObjCBool = false
        let da = FileManager.default.fileExists(atPath: datei.path, isDirectory: &ordner)
        return da && !ordner.boolValue && FileManager.default.isExecutableFile(atPath: datei.path)
    }

    static func route(_ url: URL) -> LinkAktion {
        let schema = (url.scheme ?? "").lowercased()
        switch schema {
        case dokumentSchema, "file":
            let datei = URL(fileURLWithPath: url.path).standardizedFileURL
            if markdownEndungen.contains(datei.pathExtension.lowercased()) {
                let a = url.fragment.flatMap { $0.isEmpty ? nil : $0 }
                return .markdown(datei, anker: a)
            }
            return .datei(datei)
        case kernSchema:
            if let f = url.fragment, !f.isEmpty { return .anker(f) }
            return .ignorieren
        case "http", "https", "mailto", "tel":
            return .browser(url)
        default:
            return .ignorieren
        }
    }
}
