import AppKit
import Quartz
import WebKit
import MaTexKern
import os

/// QuickLook-Vorschau (Leertaste im Finder): gleiche Darstellung wie Matex beim Lesen, immer hell. Rendern nur über
/// MaTexKern (kern.js + kern.css + ruhig.css + app.css), Bilder über matex-doc:// nur unterhalb des Dateiordners, nur lesen.
/// Kein Springen: die Ansicht bleibt unsichtbar, bis Formeln, Schriften, Bilder und Diagramme fertig sind
/// (Notausgang nach 2,5 s); erst dann meldet preparePreviewOfFile fertig.
final class PreviewViewController: NSViewController, QLPreviewingController, WKNavigationDelegate {
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "MaTex.QuickLook", category: "zeit")
    private static let basis = URL(string: "matex-kern://app/vorschau.html")!

    /// Seite einmal je Prozess bauen: CSS und kleine Skripte inline (keine Nachlade-Runde), KaTeX und Mermaid
    /// werden erst geladen, wenn die Datei sie braucht.
    private static let seite: String = {
        let res = MaTexKern.resourcesURL
        let eigen = Bundle.main.resourceURL!
        func lies(_ u: URL) -> String { (try? String(contentsOf: u, encoding: .utf8)) ?? "" }
        let huelle = lies(eigen.appendingPathComponent("vorschau.html"))
        // KaTeX-Schriften als data:-Adressen: keine Nachlade-Runde über den Scheme-Handler, sobald eine Formel sie braucht.
        var katexCSS = lies(res.appendingPathComponent("katex.min.css"))
        if let schriften = try? FileManager.default.contentsOfDirectory(atPath: res.appendingPathComponent("fonts").path) {
            for name in schriften where name.hasSuffix(".woff2") {
                guard let d = try? Data(contentsOf: res.appendingPathComponent("fonts/" + name)) else { continue }
                katexCSS = katexCSS.replacingOccurrences(of: "url(fonts/\(name))", with: "url(data:font/woff2;base64,\(d.base64EncodedString()))")
            }
        }
        let css = [katexCSS, lies(res.appendingPathComponent("kern.css")), lies(res.appendingPathComponent("ruhig.css")), lies(eigen.appendingPathComponent("app.css"))].joined(separator: "\n")
        // "</script" in einem Skript würde das <script>-Element vorzeitig schließen (nur dieses Muster, "</" allein
        // steht auch in Regex-Literalen wie /</g).
        let js = [res.appendingPathComponent("marked.min.js"), res.appendingPathComponent("kern.js")].map {
            lies($0).replacingOccurrences(of: "</script", with: "<\\/script", options: .caseInsensitive)
        }
        return huelle
            .replacingOccurrences(of: "/*CSS*/", with: css)
            .replacingOccurrences(of: "<!--JS-->", with: js.map { "<script>\($0)</script>" }.joined(separator: "\n"))
    }()

    private let start = Date()
    private var web: WKWebView!
    private let dokHandler = DokumentSchemeHandler()
    private var geladen: CheckedContinuation<Void, Error>?
    private var istGeladen = false
    private var tGeladen: Date?

    override var nibName: NSNib.Name? { nil }

    override func loadView() {
        let conf = WKWebViewConfiguration()
        conf.setURLSchemeHandler(KernSchemeHandler(shell: Bundle.main.resourceURL!), forURLScheme: LinkRouter.kernSchema)
        conf.setURLSchemeHandler(dokHandler, forURLScheme: LinkRouter.dokumentSchema)
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 820, height: 900), configuration: conf)
        web.navigationDelegate = self
        web.appearance = NSAppearance(named: .aqua)
        web.autoresizingMask = [.width, .height]
        // QuickLook zeigt die Ansicht als entferntes Fenster: WebKit hält sie sonst für verdeckt und zeichnet nicht.
        if web.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) {
            web.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        }
        // Unsichtbar, bis alles gerendert ist (WebKit zeichnet trotzdem in seine Ebenen).
        web.alphaValue = 0
        let huelle = NSView(frame: web.frame)
        huelle.appearance = NSAppearance(named: .aqua)
        huelle.wantsLayer = true
        huelle.addSubview(web)
        view = huelle
        preferredContentSize = NSSize(width: 820, height: 900)
        // Seite sofort laden, während QuickLook die Datei übergibt.
        web.loadHTMLString(Self.seite, baseURL: Self.basis)
    }

    func preparePreviewOfFile(at url: URL) async throws {
        let t0 = Date()
        let daten = try Data(contentsOf: url)
        let text = String(data: daten, encoding: .utf8) ?? String(decoding: daten, as: UTF8.self)
        let ordner = url.deletingLastPathComponent()
        dokHandler.ordner = ordner
        let mathe = text.contains("$") || text.contains("\\(") || text.contains("\\[") || text.contains("\\begin") || text.contains("```math")
        if !istGeladen {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                if istGeladen { c.resume() } else { geladen = c }
            }
        }
        let t1 = Date()
        let info: Any?
        do {
            info = try await web.callAsyncJavaScript(Self.renderJS, arguments: [
                "md": text, "base": LinkRouter.basis(ordner: ordner), "lib": "matex-kern://app/", "mathe": mathe,
            ], in: nil, contentWorld: .page)
        } catch {
            info = "Fehler: \(error)"
        }
        let t2 = Date()
        web.layer?.backgroundColor = NSColor.white.cgColor
        view.layer?.backgroundColor = NSColor.white.cgColor
        web.alphaValue = 1
        let ms = { (a: Date, b: Date) in Int(b.timeIntervalSince(a) * 1000) }
        Self.log.notice("MatexQL \(url.lastPathComponent, privacy: .public): \(daten.count) B, Start→prepare \(ms(self.start, t0)) ms, Seite bereit +\(ms(t0, t1)) ms (geladen nach \(self.tGeladen.map { ms(self.start, $0) } ?? -1) ms), Rendern bis fertig \(ms(t1, t2)) ms, gesamt \(ms(self.start, t2)) ms, \(String(describing: info ?? "Fehler"), privacy: .public)")
    }

    // MARK: Navigation: nur die eigene Seite, Anker innerhalb bleiben möglich; alles andere wird nicht geöffnet.

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        istGeladen = true
        tGeladen = Date()
        geladen?.resume(); geladen = nil
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        geladen?.resume(throwing: error); geladen = nil
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        geladen?.resume(throwing: error); geladen = nil
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let u = action.request.url else { return .cancel }
        if u.scheme == LinkRouter.kernSchema, u.path == Self.basis.path { return .allow }
        if u.scheme == "about" { return .allow }
        return .cancel
    }

    /// Wie Matex: MaTexKern.mount, Diagramme hell. Wartet auf KaTeX (nur bei Mathe), Schriften, Bilder und Mermaid,
    /// höchstens 2,5 s. Liefert eine kurze Zeitaufstellung.
    private static let renderJS = """
    const t = [performance.now()];
    const lade = src => new Promise(ok => { const s = document.createElement('script'); s.src = src; s.onload = s.onerror = ok; document.head.appendChild(s); });
    if (mathe && typeof katex === 'undefined') await lade('katex.min.js');
    t.push(performance.now());
    const main = document.getElementById('doc');
    const r = MaTexKern.mount(main, md, { baseURL: base, libURL: lib, theme: 'default' });
    t.push(performance.now());
    void main.offsetHeight;   // Layout erzwingen: erst dann fordert WebKit die Schriften an
    t.push(performance.now());
    const bilder = [...main.querySelectorAll('img')].map(i => i.complete ? 0 : new Promise(ok => { i.addEventListener('load', ok, { once: true }); i.addEventListener('error', ok, { once: true }); }));
    const schriften = document.fonts.status === 'loaded' ? 0 : document.fonts.ready;
    const fertig = Promise.all([r.ready, schriften, ...bilder]).then(() => 'fertig');
    const notausgang = new Promise(ok => setTimeout(() => ok('Zeitgrenze'), 2500));
    const wie = await Promise.race([fertig, notausgang]);
    t.push(performance.now());
    void main.offsetHeight;
    t.push(performance.now());
    const d = t.slice(1).map((x, i) => Math.round(x - t[i]));
    return wie + ' Blöcke ' + main.children.length + ' (KaTeX ' + d[0] + ', mount ' + d[1] + ', Layout ' + d[2] + ', warten ' + d[3] + ', Layout2 ' + d[4] + ' ms, Schriften vorher ' + (schriften === 0 ? 'geladen' : 'offen') + ', Mermaid ' + (main.querySelector('.mermaid') ? 'ja' : 'nein') + ')';
    """
}
