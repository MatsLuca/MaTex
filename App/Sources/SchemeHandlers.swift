import Foundation
import WebKit
import UniformTypeIdentifiers
import MaTexKern

/// Gemeinsame Antwort-Logik: Datei lesen, mit Typ und ohne Cache beantworten.
private func antworte(_ task: WKURLSchemeTask, datei: URL?) {
    guard let url = task.request.url else { task.didFailWithError(URLError(.badURL)); return }
    guard let datei, let data = try? Data(contentsOf: datei) else {
        let r = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Length": "0"])!
        task.didReceive(r); task.didFinish(); return
    }
    let mime: String
    switch datei.pathExtension.lowercased() {
    case "js": mime = "text/javascript"
    case "css": mime = "text/css"
    case "html": mime = "text/html"
    case "woff2": mime = "font/woff2"
    case "svg": mime = "image/svg+xml"
    default: mime = UTType(filenameExtension: datei.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }
    let head = ["Content-Type": mime, "Content-Length": String(data.count), "Cache-Control": "no-store"]
    task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: head)!)
    task.didReceive(data)
    task.didFinish()
}

/// matex-kern://app/<datei>: eigene Shell-Dateien (index.html, app.js, app.css), sonst Kern-Ressourcen (kern.js, kern.css, ruhig.css, katex, fonts/, mermaid).
final class KernSchemeHandler: NSObject, WKURLSchemeHandler {
    private let shell: URL

    /// `shell`: Ordner mit den eigenen Dateien (App: Resources/Shell; QuickLook-Erweiterung: ihr Resources-Ordner).
    init(shell: URL = Bundle.main.resourceURL!.appendingPathComponent("Shell", isDirectory: true)) {
        self.shell = shell
        super.init()
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        var rel = task.request.url?.path ?? ""
        if rel.hasPrefix("/") { rel.removeFirst() }
        if rel.isEmpty { rel = "index.html" }
        guard !rel.contains("..") else { antworte(task, datei: nil); return }
        let eigen = shell.appendingPathComponent(rel)
        let kern = MaTexKern.resourcesURL.appendingPathComponent(rel)
        antworte(task, datei: FileManager.default.fileExists(atPath: eigen.path) ? eigen : kern)
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

/// matex-doc:///<absoluter Pfad>: Bilder und andere Dateien relativ zum Ordner des Dokuments.
final class DokumentSchemeHandler: NSObject, WKURLSchemeHandler {
    /// Ordner des geöffneten Dokuments; nur darunter wird etwas ausgeliefert (und nur Bilder und PDF).
    var ordner: URL?

    /// Ist die Datei ein Bild (oder PDF) unterhalb des Dokumentordners? Symlinks werden vorher aufgelöst.
    static func erlaubt(_ datei: URL, ordner: URL?) -> Bool {
        guard let ordner else { return false }
        let basis = ordner.resolvingSymlinksInPath().standardizedFileURL.path
        let echt = datei.resolvingSymlinksInPath().standardizedFileURL
        guard echt.path.hasPrefix(basis.hasSuffix("/") ? basis : basis + "/") else { return false }
        guard let t = UTType(filenameExtension: echt.pathExtension) else { return false }
        return t.conforms(to: .image) || t.conforms(to: .pdf)
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        var ziel: URL?
        if let url = task.request.url {
            let datei = URL(fileURLWithPath: url.path)
            var istOrdner: ObjCBool = false
            if FileManager.default.fileExists(atPath: datei.path, isDirectory: &istOrdner), !istOrdner.boolValue,
               Self.erlaubt(datei, ordner: ordner) { ziel = datei }
        }
        antworte(task, datei: ziel)
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
