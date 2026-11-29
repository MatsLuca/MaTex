import Foundation

/// Zugang zu den gebündelten Web-Ressourcen des Kerns (kern.js, kern.css, marked, katex, mermaid, fonts/).
public enum MaTexKern {
    /// Ordner mit allen Ressourcen; WebView-Apps geben ihn als Lese-Zugriff frei (loadFileURL(_:allowingReadAccessTo:)).
    public static var resourcesURL: URL {
        Bundle.module.resourceURL!.appendingPathComponent("Resources", isDirectory: true)
    }

    /// Datei im Ressourcenordner, z. B. url(for: "kern.js") oder url(for: "fonts/KaTeX_Main-Regular.woff2"); nil, wenn sie fehlt.
    public static func url(for resource: String) -> URL? {
        let url = resourcesURL.appendingPathComponent(resource)
        return FileManager.default.fileExists(atPath: url.path) ? url : nil
    }
}
