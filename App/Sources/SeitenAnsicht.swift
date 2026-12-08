import AppKit
import WebKit

struct Ueberschrift: Equatable { var level: Int; var text: String; var id: String; var line: Int }

/// Ergebnis von `EditorApp.flushMarkdown()` (Vertrag C, Ergänzung C7: `ok`/`problem`).
/// `externOffen` (Ergänzung C10): eine zurückgestellte externe Änderung fehlt in `md` – nicht als Dokumentstand übernehmen.
struct EditorStand {
    var md: String; var rev: Int; var dirty: Bool; var ok: Bool; var problem: String?; var externOffen = false
    /// Seit dem Anfordern kam ein neuer Stand in den Editor (load/applyExternal): md ist überholt (Abschluss-Durchsicht).
    var ueberholt = false
}

/// WKWebView des Editors: eigener Undo-Speicher (WebKit trägt seine Tipp-Schritte sonst in den Undo-Stapel des Dokuments ein
/// und macht es „bearbeitet“), ⌘Z/⇧⌘Z gehen an ProseMirror (ein einziger Undo-Stapel, Neon-Plan 5).
final class EditorWebView: WKWebView {
    private let eigenerUndo = UndoManager()
    var befehl: ((String) -> Void)?
    var kannRueckgaengig = false
    var kannWiederholen = false

    override var undoManager: UndoManager? { eigenerUndo }

    #if DEBUG
    /// Prüfläufe bei gesperrtem Bildschirm (Fenster nie aktiv): erster Klick wirkt sofort. Nur mit MATEX_ERSTER_KLICK.
    private static let ersterKlick = ProcessInfo.processInfo.environment["MATEX_ERSTER_KLICK"] != nil
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { Self.ersterKlick || super.acceptsFirstMouse(for: event) }
    #endif

    @objc func undo(_ sender: Any?) { befehl?("undo") }
    @objc func redo(_ sender: Any?) { befehl?("redo") }

    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        switch item.action {
        case Selector(("undo:")): return kannRueckgaengig
        case Selector(("redo:")): return kannWiederholen
        default: return super.validateUserInterfaceItem(item)
        }
    }
}

/// Hält eine WKWebView mit dem Matex-Editor (Kern + editor.bundle.js). Kapselt die Brücke zu JavaScript (Vertrag C).
@MainActor
final class SeitenAnsicht: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    let web: EditorWebView
    private(set) var bereit = false
    private var wartend: [() -> Void] = []
    /// Letzter bekannter Text samt Basis: nach einem WebContent-Absturz wird er neu geladen.
    private var letzte: (text: String, basis: String)?
    private let dokHandler = DokumentSchemeHandler()
    private var thema = "auto"
    /// Letzte gemeldete Lesestelle (Ergänzung C8) für das Neuladen nach einem Absturz.
    private var lesestelle: Double?

    /// Text, der im Editor als unveränderter Stand gilt (geladen oder zuletzt gesichert).
    private(set) var geladenerText: String?
    /// Zuletzt bekannter Editor-Inhalt (geladen, Spiegel oder Flush) und seine Revision.
    private(set) var editorText: String?
    private(set) var editorRev = -1
    /// Aufgerufene, noch nicht gerenderte `load`s: Spiegel aus der Zeit davor gehören zum alten Stand und werden verworfen.
    private var offeneLadungen = 0
    /// Zählt Stände, die von außen in den Editor gehen (zeige, extern): ein Abholen von davor ist überholt.
    private var standNr = 0
    /// Laufende `applyExternal`-Aufrufe (Etappe 4): Spiegel aus der Zeit davor tragen den alten Stand.
    private var offeneExtern = 0
    /// Während einer Komposition zurückgestelltes `applyExternal` (Durchsicht R1): erst erledigt, wenn JS `externNachgeholt`
    /// meldet. Bis dahin bleibt `offeneExtern` gezählt (Spiegel ohne die Änderung werden verworfen).
    private var zurueckgestellt: (vorher: (String?, String?, (text: String, basis: String)?), fertig: ((String) -> Void)?)?
    /// Komposition im Editor (IME, Diktat, Akzent) seit – gemeldet per `eingabe` (Ergänzung C10).
    private var eingabeSeit: Date?
    /// Läuft im Editor gerade eine Komposition? Nach 30 s ohne Ende-Meldung nicht mehr (der Editor stellt selbst zurück).
    var eingabeLaeuft: Bool { eingabeSeit.map { Date().timeIntervalSince($0) < 30 } ?? false }
    private(set) var dirty = false
    private(set) var letzterFlush: EditorStand?

    var onGerendert: ((Double) -> Void)?
    var onGliederung: (([Ueberschrift]) -> Void)?
    var onAktuell: ((String?) -> Void)?
    var onTreffer: ((Int, Int) -> Void)?
    var onLink: ((LinkAktion, NSEvent.ModifierFlags) -> Void)?
    /// Link im Editor geöffnet (⌘-Klick oder „Öffnen“): rohes Markdown-Ziel.
    var onLinkZiel: ((String) -> Void)?
    var onStatus: ((_ dirty: Bool, _ rev: Int) -> Void)?
    var onSpiegel: ((String, Int) -> Void)?
    var onPruefFehler: ((String) -> Void)?
    var onAbsturz: (() -> Void)?
    /// Etappe 4: Knopf „Behalten“/„Zurücknehmen“ an einer markierten externen Stelle (Vertrag C `reviewAction`).
    var onReview: ((_ hunk: String, _ aktion: String) -> Void)?
    /// Datei-URL des Dokuments für die Bild-Ablage (nil = ungesichert, Etappe 3C).
    var dokumentURL: (() -> URL?)?

    static let shellURL = URL(string: "matex-kern://app/index.html")!

    override init() {
        let conf = WKWebViewConfiguration()
        conf.setURLSchemeHandler(KernSchemeHandler(), forURLScheme: LinkRouter.kernSchema)
        conf.setURLSchemeHandler(dokHandler, forURLScheme: LinkRouter.dokumentSchema)
        conf.suppressesIncrementalRendering = false
        web = EditorWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: conf)
        super.init()
        conf.userContentController.add(WeakHandler(self), name: "matex")
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsMagnification = false
        web.setValue(false, forKey: "drawsBackground")
        web.befehl = { [weak self] c in self?.exec(c) }
        web.load(URLRequest(url: Self.shellURL))
        Zeitmessung.marke("WebView geladen")
        #if DEBUG
        // Prüfhilfe (Etappe 3A): MATEX_SICHTBAR=1 – Ansicht gilt auch bei gesperrtem Bildschirm als sichtbar, damit
        // IntersectionObserver und requestAnimationFrame laufen (faules Zeichnen, Scroll-Messung).
        if ProcessInfo.processInfo.environment["MATEX_SICHTBAR"] == "1", web.responds(to: NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")) {
            web.setValue(false, forKey: "windowOcclusionDetectionEnabled")
        }
        #endif
    }

    // MARK: Aufrufe

    private func nachBereit(_ f: @escaping () -> Void) { if bereit { f() } else { wartend.append(f) } }

    private func js(_ body: String, _ args: [String: Any] = [:]) {
        nachBereit { [web] in web.callAsyncJavaScript(body, arguments: args, in: nil, in: .page) { _ in } }
    }

    /// Text in den Editor laden. `neueDatei`: andere Datei (oben beginnen, Verlauf leeren); sonst gleiche Datei neu
    /// (von außen geändert, aus der Quelle zurück) an derselben Lesestelle.
    func zeige(text: String, basis: String, zeile: Int? = nil, anker: String? = nil, neueDatei: Bool = false) {
        letzte = (text, basis)
        if neueDatei { lesestelle = nil }
        geladenerText = text
        editorText = text
        // Neuer Ausgangsstand: Revisionen davor zählen nicht mehr (nach einem Absturz beginnt der Editor wieder bei 1).
        editorRev = -1
        letzterFlush = nil   // Abhol-Stände der alten Ladung gelten nicht mehr (basisRev)
        standNr += 1
        offeneLadungen += 1
        dirty = false
        // Basis ist matex-doc://<Ordner>/ (leer bei ungesichertem Dokument): daraus den erlaubten Ordner ableiten.
        aktualisiereOrdner(aus: basis)
        var opts: [String: Any] = ["base": basis, "reset": neueDatei]
        if let zeile { opts["line"] = zeile }
        if let anker { opts["anchor"] = anker }
        js("EditorApp.load(text, opts); return null", ["text": text, "opts": opts])
    }

    /// Etappe 4: externen Stand minimal übernehmen (`applyExternal`): Cursor, Lesestelle und Rückgängig bleiben.
    /// `basisRev`: rev des Abholens, gegen dessen Text gemergt wurde; `historie`: als eigener Rückgängig-Schritt.
    /// `fertig` bekommt den Status (`applied`, `deferred`, `fallback`, `stale` = neu abholen und mergen).
    func extern(text: String, basis: String, lokalBearbeitet: Bool, basisRev: Int? = nil, historie: Bool = false,
                hunks: [[String: Any]] = [], fertig: ((String) -> Void)? = nil) {
        guard bereit, geladenerText != nil else { zeige(text: text, basis: basis); fertig?("fallback"); return }
        // Ist noch eine ältere zurückgestellt, gilt deren Vorher (sie war nie wirklich im Editor)
        let vorher = zurueckgestellt?.vorher ?? (geladenerText, editorText, letzte)
        geladenerText = text
        editorText = text
        letzte = (text, basis)
        standNr += 1
        offeneExtern += 1
        var o: [String: Any] = ["localDirty": lokalBearbeitet, "historie": historie, "hunks": hunks]
        if let basisRev { o["basisRev"] = basisRev }
        web.callAsyncJavaScript("return EditorApp.applyExternal(md, o)", arguments: ["md": text, "o": o], in: nil, in: .page) { [weak self] r in
            guard let self else { return }
            var status = "fallback"
            if case .success(let v) = r, let d = v as? [String: Any] { status = d["status"] as? String ?? "fallback" }
            if status == "deferred" {
                // Erst nach externNachgeholt fertig; eine schon zurückgestellte wird abgelöst (JS hält nur die neueste)
                if self.zurueckgestellt != nil { self.offeneExtern = max(0, self.offeneExtern - 1) }
                self.zurueckgestellt = (vorher, fertig)
                return
            }
            self.offeneExtern = max(0, self.offeneExtern - 1)
            if status != "stale", case .success(let v) = r, let d = v as? [String: Any], let rev = (d["rev"] as? NSNumber)?.intValue { self.editorRev = rev }
            if status == "stale" { (self.geladenerText, self.editorText, self.letzte) = vorher }
            fertig?(status)
        }
    }

    /// Markierungen für Behalten/Zurücknehmen setzen (Vertrag C `setReview`); [] löscht sie.
    func setReview(_ hunks: [[String: Any]]) { js("EditorApp.setReview(h); return null", ["h": hunks]) }

    func springe(zu id: String) { js("EditorApp.jump(id); return null", ["id": id]) }
    func springe(zeile: Int) { js("EditorApp.scrollToPos(n); return null", ["n": zeile]) }
    func suche(_ q: String) { js("EditorApp.find(q); return null", ["q": q]) }
    func naechster(_ richtung: Int) { js("EditorApp.findStep(d); return null", ["d": richtung]) }
    func sucheEnde() { js("EditorApp.findClear(); return null") }
    func setTheme(_ t: String) { thema = t; js("EditorApp.setTheme(t); return null", ["t": t]) }
    func setzeBasis(_ basis: String) {
        aktualisiereOrdner(aus: basis)
        if let l = letzte { letzte = (l.text, basis) }
        js("EditorApp.setBase(b); return null", ["b": basis])
    }
    func fokussiere() { js("EditorApp.focus(); return null") }

    private func aktualisiereOrdner(aus basis: String) {
        if !basis.isEmpty, let u = URL(string: basis) {
            dokHandler.ordner = URL(fileURLWithPath: u.path, isDirectory: true)
        } else {
            dokHandler.ordner = nil
        }
    }

    /// Format-Befehl (Vertrag C `exec`); `fertig(false)`: nicht möglich (Piepton beim Aufrufer).
    func exec(_ cmd: String, _ arg: Any? = nil, fertig: ((Bool) -> Void)? = nil) {
        guard bereit else { fertig?(false); return }
        var args: [String: Any] = ["c": cmd]
        if let arg { args["a"] = arg }
        web.callAsyncJavaScript("return EditorApp.exec(c, typeof a === 'undefined' ? undefined : a)", arguments: args, in: nil, in: .page) { r in
            if case .success(let v) = r { fertig?((v as? Bool) ?? ((v as? NSNumber)?.boolValue ?? false)) } else { fertig?(false) }
        }
    }

    /// Exakter aktueller Stand aus dem Editor (`flushMarkdown`). nil: Editor nicht bereit oder keine Antwort binnen 2 s
    /// (dann gilt der letzte Spiegel, den der Aufrufer schon im Dokument hat). `fuerMerge` (Ergänzung C11): Abholen für den
    /// Neu-Merge nach `stale` – nur dann kommt md ohne die noch offene externe Änderung ohne `externOffen`.
    func abholen(fuerMerge: Bool = false, _ fertig: @escaping (EditorStand?) -> Void) {
        guard bereit else { fertig(nil); return }
        var erledigt = false
        let nr = standNr
        let einmal: (EditorStand?) -> Void = { s in if !erledigt { erledigt = true; fertig(s) } }
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { einmal(nil) }
        web.callAsyncJavaScript("return await EditorApp.flushMarkdown(o)", arguments: ["o": ["fuerMerge": fuerMerge]], in: nil, in: .page) { [weak self] r in
            guard case .success(let v) = r, let d = v as? [String: Any], let md = d["md"] as? String else { einmal(nil); return }
            let s = EditorStand(md: md, rev: (d["rev"] as? NSNumber)?.intValue ?? 0, dirty: (d["dirty"] as? Bool) ?? false,
                                ok: (d["ok"] as? Bool) ?? false, problem: d["problem"] as? String,
                                externOffen: (d["externOffen"] as? Bool) ?? false, ueberholt: self.map { $0.standNr != nr } ?? false)
            // Überholt (Merge oder andere Datei kam danach): weder Stand noch Spiegel für den Absturz daraus machen
            if let self, !s.externOffen, !s.ueberholt {   // ohne die zurückgestellte Änderung: weder Stand noch Merge-Basis
                self.letzterFlush = s
                self.dirty = s.dirty
                if s.ok { self.editorText = md; self.editorRev = s.rev; self.letzte = (md, self.letzte?.basis ?? "") }
            }
            einmal(s)
        }
    }

    /// Nach gelungenem Sichern (Vertrag C1): Baseline im Editor nachziehen. `fertig(true)`: Editor gilt jetzt als sauber.
    func gesichert(rev: Int, text: String, fertig: @escaping (Bool) -> Void) {
        guard bereit else { fertig(false); return }
        web.callAsyncJavaScript("return EditorApp.saved(r)", arguments: ["r": rev], in: nil, in: .page) { [weak self] r in
            let ok: Bool
            if case .success(let v) = r { ok = (v as? Bool) ?? ((v as? NSNumber)?.boolValue ?? false) } else { ok = false }
            if ok, let self { self.geladenerText = text }
            fertig(ok)
        }
    }

    /// Lesestelle (Zeile als Kommazahl) am oberen Rand — für den Wechsel zur Quelle.
    func obersteStelle(_ fertig: @escaping (Double) -> Void) {
        nachBereit { [web] in
            web.callAsyncJavaScript("return EditorApp.topPos()", arguments: [:], in: nil, in: .page) { r in
                if case .success(let v) = r, let n = (v as? NSNumber)?.doubleValue { fertig(n) } else { fertig(1) }
            }
        }
    }

    /// An die Lesestelle springen; `fertig`, sobald die Seite dort steht.
    func springe(stelle: Double, fertig: @escaping () -> Void) {
        nachBereit { [web] in
            web.callAsyncJavaScript("EditorApp.scrollToPos(p); return null", arguments: ["p": stelle], in: nil, in: .page) { _ in fertig() }
        }
    }

    func obersteZeile(_ fertig: @escaping (Int) -> Void) {
        obersteStelle { fertig(max(1, Int($0))) }
    }

    #if DEBUG
    /// Prüfhilfe: beliebiges JavaScript im Editor (nur Debug).
    func pruefJS(_ code: String, fertig: @escaping (Any?) -> Void) {
        web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { r in
            switch r { case .success(let v): fertig(v); case .failure(let e): fertig("FEHLER: \(e)") }
        }
    }
    var webProzess: Int { (web.value(forKey: "_webProcessIdentifier") as? NSNumber)?.intValue ?? 0 }
    #endif

    // MARK: Nachrichten

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        guard let d = m.body as? [String: Any], let t = d["t"] as? String else { return }
        switch t {
        case "bereit":
            bereit = true
            Zeitmessung.marke("bereit")
            #if DEBUG
            if let z = d["zeit"] as? [String: Any], let o = (z["origin"] as? NSNumber)?.doubleValue {
                let start = (Zeitmessung.prozessStart() + kCFAbsoluteTimeIntervalSince1970) * 1000
                for k in ["bundle", "jetzt"] { if let v = (z[k] as? NSNumber)?.doubleValue { Zeitmessung.marke(String(format: "JS-%@ bei %.0f ms (Seite ab %.0f ms)", k, o - start + v, o - start)) } }
            }
            #endif
            editorRev = -1   // neue Editor-Instanz (erster Start oder nach Absturz): Zählung beginnt neu
            eingabeSeit = nil
            js("EditorApp.setTheme(t); return null", ["t": thema])
            let f = wartend; wartend = []
            f.forEach { $0() }
        case "gerendert":
            offeneLadungen = max(0, offeneLadungen - 1)
            onGerendert?((d["ms"] as? Double) ?? 0)
        case "gliederung":
            let hs = (d["h"] as? [[String: Any]] ?? []).map {
                Ueberschrift(level: $0["level"] as? Int ?? 1, text: $0["text"] as? String ?? "", id: $0["id"] as? String ?? "", line: $0["line"] as? Int ?? 0)
            }
            onGliederung?(hs)
        case "aktuell": onAktuell?(d["id"] as? String)
        case "treffer": onTreffer?(d["n"] as? Int ?? 0, d["i"] as? Int ?? 0)
        case "status":
            dirty = (d["dirty"] as? Bool) ?? false
            web.kannRueckgaengig = (d["canUndo"] as? Bool) ?? false
            web.kannWiederholen = (d["canRedo"] as? Bool) ?? false
            onStatus?(dirty, (d["rev"] as? NSNumber)?.intValue ?? 0)
        case "mirror":
            guard let md = d["md"] as? String else { return }
            let rev = (d["rev"] as? NSNumber)?.intValue ?? 0
            guard offeneLadungen == 0, offeneExtern == 0, rev >= editorRev else { return }
            editorText = md; editorRev = rev
            letzte = (md, letzte?.basis ?? "")
            onSpiegel?(md, rev)
        case "eingabe": eingabeSeit = (d["laeuft"] as? Bool) == true ? Date() : nil
        case "externNachgeholt":
            guard let z = zurueckgestellt else { return }
            zurueckgestellt = nil
            offeneExtern = max(0, offeneExtern - 1)
            let status = d["status"] as? String ?? "fallback"
            if status == "ersetzt" { return }   // neuerer externer Stand bzw. Laden hat übernommen
            if status == "stale" { (geladenerText, editorText, letzte) = z.vorher }
            else if let rev = (d["rev"] as? NSNumber)?.intValue { editorRev = rev }
            z.fertig?(status)
        case "link": if let h = d["href"] as? String { onLinkZiel?(h) }
        case "lesestelle": lesestelle = (d["pos"] as? NSNumber)?.doubleValue
        case "verifyError": onPruefFehler?(d["reason"] as? String ?? "")
        case "reviewAction": if let h = d["hunk"] as? String, let a = d["action"] as? String { onReview?(h, a) }
        case "saveImage":
            // Vertrag C: Bild aus Drag & Drop oder Einfügen nach images/ neben der .md (BildAblage), Antwort imageSaved.
            guard let id = d["reqId"] as? String else { return }
            var antwort: [String: Any]
            if let s = d["data"] as? String, let daten = Data(base64Encoded: s) {
                do { antwort = ["path": try BildAblage.speichere(daten, name: d["name"] as? String, mime: d["mime"] as? String, dokument: dokumentURL?())] }
                catch { antwort = ["error": (error as? LocalizedError)?.errorDescription ?? error.localizedDescription] }
            } else { antwort = ["error": BildAblage.Fehler.leer.errorDescription ?? "Das Bild ist leer."] }
            js("EditorApp.imageSaved(id, r); return null", ["id": id, "r": antwort])
        default: break
        }
    }

    // MARK: Navigation

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { decisionHandler(.cancel); return }
        // Erstes Laden der Shell (oder Neuladen nach Absturz) durchlassen, alles andere ist ein Klick auf einen Link.
        if url.scheme == LinkRouter.kernSchema, url.fragment == nil, url.path == "/index.html" { decisionHandler(.allow); return }
        decisionHandler(.cancel)
        onLink?(LinkRouter.route(url), action.modifierFlags)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { onLink?(LinkRouter.route(url), action.modifierFlags) }
        return nil
    }

    /// WebContent-Prozess abgestürzt: Shell neu laden und den letzten bekannten Stand (Spiegel) wieder einsetzen.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        bereit = false
        offeneLadungen = 0   // Ladungen der toten Instanz melden sich nie mehr
        if zurueckgestellt != nil { zurueckgestellt = nil; offeneExtern = max(0, offeneExtern - 1) }   // letzte trägt den Stand
        eingabeSeit = nil
        editorRev = -1
        web.kannRueckgaengig = false; web.kannWiederholen = false
        if let l = letzte {
            wartend.insert({ [weak self] in
                guard let self else { return }
                // Der Spiegel wird Basis des neuen Editors; weicht er von der Platte ab, bleibt das Dokument „bearbeitet“.
                self.zeige(text: l.text, basis: l.basis, neueDatei: false)
                if let p = self.lesestelle { self.springe(stelle: p) {} }
                self.onAbsturz?()
            }, at: 0)
        }
        web.load(URLRequest(url: Self.shellURL))
    }
}

/// Verhindert den Retain-Zyklus WKUserContentController -> Handler -> Ansicht.
final class WeakHandler: NSObject, WKScriptMessageHandler {
    weak var ziel: WKScriptMessageHandler?
    init(_ z: WKScriptMessageHandler) { ziel = z }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) { ziel?.userContentController(c, didReceive: m) }
}

/// Eine vorgewärmte Ansicht liegt bereit, damit ein neues Fenster sofort zeichnen kann.
@MainActor
final class SeitenPool {
    static let shared = SeitenPool()
    private var vorrat: SeitenAnsicht?

    func vorwaermen() { if vorrat == nil { vorrat = SeitenAnsicht() } }

    func nehmen() -> SeitenAnsicht {
        let s = vorrat ?? SeitenAnsicht()
        vorrat = nil
        // Ersatz erst bauen, wenn das Fenster steht: sonst konkurriert er mit dem ersten Zeichnen.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.vorwaermen() }
        return s
    }
}
