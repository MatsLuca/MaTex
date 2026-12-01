import AppKit
import WebKit
import MaTexKern

/// PDF-Export: A4, Seitenumbruch an Blockgrenzen. Das Markdown wird frisch mit MaTexKern.render in einer eigenen,
/// unsichtbaren Ansicht gerendert (nicht aus dem Fenster-DOM). Ressourcen und Bilder kommen als file://-Adressen:
/// WKWebView.createPDF startet einen Prozess, in dem eigene Scheme-Handler hängen können.
@MainActor
enum PDFExporter {
    enum Fehler: LocalizedError {
        case leer, laden(String), pdf
        var errorDescription: String? {
            switch self {
            case .leer: return "Das Dokument ist leer."
            case .laden(let s): return "Die Seite konnte nicht aufgebaut werden: \(s)"
            case .pdf: return "Das PDF konnte nicht erzeugt werden."
            }
        }
    }

    static func exportiere(dok: MarkdownDocument, fenster: NSWindow) {
        let panel = NSSavePanel()
        panel.allowedContentTypes = [.pdf]
        panel.nameFieldStringValue = dok.fileURL.map { $0.deletingPathExtension().lastPathComponent + ".pdf" } ?? "Dokument.pdf"
        panel.directoryURL = dok.fileURL?.deletingLastPathComponent()
        // Text jetzt festhalten: was beim Klick zu sehen war, nicht was bis zum Ende des Dialogs dazukommt.
        let text = dok.text
        let ordner = dok.fileURL?.deletingLastPathComponent()
        panel.beginSheetModal(for: fenster) { antwort in
            guard antwort == .OK, let url = panel.url else { return }
            Task { @MainActor in
                do {
                    let data = try await erzeuge(text: text, ordner: ordner)
                    try data.write(to: url, options: .atomic)
                } catch {
                    let a = NSAlert(error: error)
                    a.messageText = "PDF-Export fehlgeschlagen"
                    _ = await a.beginSheetModal(for: fenster)
                }
            }
        }
    }

    /// PDF-Daten ohne Dialog (auch für Tests und Prüfung). Rendert frisch mit MaTexKern.render aus dem Markdown —
    /// nie aus dem DOM der Fensteransicht (Neon-Plan 8.5: dort liegt bald der Editor). `ordner`: Ordner der Datei für relative Bilder.
    static func erzeuge(text: String, ordner: URL?) async throws -> Data {
        let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("matex-export-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: tmp, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let res = MaTexKern.resourcesURL
        let shell = Bundle.main.resourceURL!.appendingPathComponent("Shell")
        let css = ["katex.min.css", "kern.css", "ruhig.css"].map { res.appendingPathComponent($0) } + [shell.appendingPathComponent("app.css")]
        let js = ["marked.min.js", "katex.min.js", "kern.js"].map { res.appendingPathComponent($0) }
        // Gleiche Hülle wie im Fenster (index.html), nur file:// statt matex-kern:// und hell erzwungen.
        let html = """
        <!doctype html><html data-mk-theme="light"><head><meta charset="utf-8">
        \(css.map { "<link rel=\"stylesheet\" href=\"\($0.absoluteString)\">" }.joined(separator: "\n"))
        </head><body class="export"><main class="mk"></main>
        \(js.map { "<script src=\"\($0.absoluteString)\"></script>" }.joined(separator: "\n"))
        </body></html>
        """
        let datei = tmp.appendingPathComponent("export.html")
        try html.write(to: datei, atomically: true, encoding: .utf8)

        let breite = Seitenumbruch.inhaltBreite
        let web = WKWebView(frame: NSRect(x: 0, y: 0, width: breite, height: 1000))
        let fenster = NSWindow(contentRect: NSRect(x: -30000, y: -30000, width: breite, height: 1000), styleMask: .borderless, backing: .buffered, defer: false)
        fenster.contentView = web
        fenster.alphaValue = 0
        fenster.ignoresMouseEvents = true
        fenster.orderFrontRegardless()
        defer { fenster.orderOut(nil) }

        try await laden(web, datei: datei)
        let basis = ordner.map(Self.basisURL) ?? ""
        let gerendert = try await web.callAsyncJavaScript(Self.renderJS, arguments: ["md": text, "base": basis, "lib": res.absoluteString], in: nil, contentWorld: .page)
        guard let n = (gerendert as? NSNumber)?.intValue, n > 0 else { throw Fehler.leer }
        let gemessen = try await web.callAsyncJavaScript(Self.messJS, arguments: [:], in: nil, contentWorld: .page)
        guard let m = gemessen as? [String: Any], let hoehe = m["h"] as? Double, hoehe > 0 else { throw Fehler.pdf }
        let kandidaten = (m["k"] as? [Double]) ?? [0, hoehe]

        // Nie eine einzige hohe Seite: PDF/CoreGraphics kappen bei etwa 14400 pt. Je Schnitt ein eigenes Stück.
        let schnitte = Seitenumbruch.schnitte(gesamt: hoehe, kandidaten: kandidaten)
        let ausgabe = NSMutableData()
        guard let konsument = CGDataConsumer(data: ausgabe) else { throw Fehler.pdf }
        var box = CGRect(x: 0, y: 0, width: Seitenumbruch.breite, height: Seitenumbruch.hoehe)
        guard let ctx = CGContext(consumer: konsument, mediaBox: &box, nil) else { throw Fehler.pdf }
        for (oben, unten) in schnitte where unten > oben {
            let konf = WKPDFConfiguration()
            konf.rect = CGRect(x: 0, y: oben, width: Double(breite), height: unten - oben)
            let stueck = try await web.pdf(configuration: konf)
            guard let prov = CGDataProvider(data: stueck as CFData), let quelle = CGPDFDocument(prov), let seite = quelle.page(at: 1) else { throw Fehler.pdf }
            let sh = seite.getBoxRect(.mediaBox).height
            ctx.beginPDFPage(nil)
            ctx.saveGState()
            ctx.clip(to: CGRect(x: Seitenumbruch.rand, y: Seitenumbruch.hoehe - Seitenumbruch.rand - sh, width: Seitenumbruch.inhaltBreite, height: sh))
            ctx.translateBy(x: Seitenumbruch.rand, y: Seitenumbruch.hoehe - Seitenumbruch.rand - sh)
            ctx.drawPDFPage(seite)
            ctx.restoreGState()
            ctx.endPDFPage()
        }
        ctx.closePDF()
        return ausgabe as Data
    }

    private final class LadeWaechter: NSObject, WKNavigationDelegate {
        var weiter: CheckedContinuation<Void, Error>?
        func webView(_ w: WKWebView, didFinish n: WKNavigation!) { weiter?.resume(); weiter = nil }
        func webView(_ w: WKWebView, didFail n: WKNavigation!, withError e: Error) { weiter?.resume(throwing: Fehler.laden(e.localizedDescription)); weiter = nil }
        func webView(_ w: WKWebView, didFailProvisionalNavigation n: WKNavigation!, withError e: Error) { weiter?.resume(throwing: Fehler.laden(e.localizedDescription)); weiter = nil }
    }

    private static func laden(_ web: WKWebView, datei: URL) async throws {
        let w = LadeWaechter()
        web.navigationDelegate = w
        try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
            w.weiter = c
            web.loadFileURL(datei, allowingReadAccessTo: URL(fileURLWithPath: "/"))
        }
        web.navigationDelegate = nil
    }

    /// file://-Basis für relative Bilder und Links: dieselbe Kodierung wie die Fensteransicht (LinkRouter.basis), nur file://.
    static func basisURL(_ ordner: URL) -> String {
        "file://" + LinkRouter.basis(ordner: ordner).dropFirst(LinkRouter.dokumentSchema.count + 3)
    }

    /// Rendert wie app.js show(): MaTexKern.render, Diagramme hell. Liefert die Zahl der Blöcke.
    private static let renderJS = """
    const main = document.querySelector('main');
    const r = MaTexKern.render(md, { baseURL: base });
    main.innerHTML = r.html;
    // Kaputte Bilder markieren wie app.js (kern.css zeigt sie als gestrichelten Platzhalter).
    await Promise.all([...main.querySelectorAll('img')].map(img => new Promise(ok => {
      const mark = () => { img.classList.add('broken'); ok(); };
      if (img.complete) { if (img.naturalWidth === 0) mark(); else ok(); }
      else { img.addEventListener('load', ok, { once: true }); img.addEventListener('error', mark, { once: true }); }
    })));
    await MaTexKern.renderMermaid(main, { theme: 'default', libURL: lib }).catch(() => {});
    return main.children.length;
    """

    /// Wartet auf Schriften und Bilder, liefert Höhe und mögliche Schnittstellen (nur Oberkanten teilbarer Blöcke).
    /// Eine Überschrift bleibt bei ihrem Folgeblock: der Block nach einer Überschrift ist kein Kandidat.
    private static let messJS = """
    await document.fonts.ready;
    await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    const root = document.querySelector('main');
    const top = el => el.getBoundingClientRect().top + scrollY;
    const k = new Set([0]);
    let vorher = null;
    for (const b of root.children) {
      const nachUeberschrift = vorher && /^H[1-6]$/.test(vorher.firstElementChild ? vorher.firstElementChild.tagName : vorher.tagName);
      if (!nachUeberschrift) k.add(top(b));
      // Lange Listen dürfen zwischen Einträgen geteilt werden.
      const l = b.querySelector(':scope > ul, :scope > ol');
      if (l && b.getBoundingClientRect().height > 300) for (const li of l.children) k.add(top(li));
      vorher = b;
    }
    // Höhe nur aus dem Inhalt: scrollHeight von html/body ist mindestens so hoch wie die WebView (1000) und erzeugte leere Seiten.
    const h = Math.ceil(Math.max(root.getBoundingClientRect().bottom + scrollY, top(root) + root.scrollHeight));
    k.add(h);
    return { h, k: [...k].filter(v => v >= 0 && v <= h).sort((a, b) => a - b) };
    """
}
