import AppKit
import WebKit

extension Notification.Name {
    static let matexZoom = Notification.Name("MatexZoom")
    static let matexThema = Notification.Name("MatexThema")
}

/// Inhaltsbereich: gerenderte Ansicht, Quelle, Werkzeugpille und Suchleiste übereinander.
@MainActor
final class InhaltController: NSViewController {
    let seite: SeitenAnsicht
    let quelle = QuelleEditor()
    let pille = WerkzeugPille()
    let suche = SuchLeiste()

    init(seite: SeitenAnsicht) { self.seite = seite; super.init(nibName: nil, bundle: nil) }
    required init?(coder: NSCoder) { fatalError() }

    override func loadView() {
        let v = NSView()
        view = v
        let web = seite.web
        for sub in [web, quelle.scroll, pille, suche] as [NSView] { sub.translatesAutoresizingMaskIntoConstraints = false; v.addSubview(sub) }
        let g = v.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            web.leadingAnchor.constraint(equalTo: v.leadingAnchor), web.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            web.topAnchor.constraint(equalTo: g.topAnchor), web.bottomAnchor.constraint(equalTo: v.bottomAnchor),
            quelle.scroll.leadingAnchor.constraint(equalTo: v.leadingAnchor), quelle.scroll.trailingAnchor.constraint(equalTo: v.trailingAnchor),
            quelle.scroll.topAnchor.constraint(equalTo: g.topAnchor), quelle.scroll.bottomAnchor.constraint(equalTo: v.bottomAnchor),
            pille.centerXAnchor.constraint(equalTo: v.centerXAnchor), pille.bottomAnchor.constraint(equalTo: v.bottomAnchor, constant: -22),
            suche.trailingAnchor.constraint(equalTo: v.trailingAnchor, constant: -16), suche.topAnchor.constraint(equalTo: g.topAnchor, constant: 10),
        ])
        v.setFrameSize(NSSize(width: 800, height: 700))
    }
}

/// Merkt die besuchten Dateien eines Fensters für Zurück/Vor (⌘[ ⌘]).
struct Verlauf {
    struct Ort { var url: URL; var zeile: Int }
    private(set) var zurueck: [Ort] = []
    private(set) var vor: [Ort] = []
    var kannZurueck: Bool { !zurueck.isEmpty }
    var kannVor: Bool { !vor.isEmpty }
    mutating func besuche(verlasse ort: Ort) { zurueck.append(ort); vor.removeAll() }
    mutating func gehZurueck(von ort: Ort) -> Ort? { guard let z = zurueck.popLast() else { return nil }; vor.append(ort); return z }
    mutating func gehVor(von ort: Ort) -> Ort? { guard let v = vor.popLast() else { return nil }; zurueck.append(ort); return v }
}

@MainActor
final class DocumentWindowController: NSWindowController, NSWindowDelegate, NSMenuItemValidation {
    unowned let dok: MarkdownDocument
    let seite: SeitenAnsicht
    let gliederung = GliederungController()
    let inhalt: InhaltController
    let split = NSSplitViewController()
    private(set) var istQuelle = false
    private var verlauf = Verlauf()
    private var erstesRendern = true
    private var entprellt: DispatchWorkItem?
    private var mausMonitor: Any?
    private var beobachter: [NSObjectProtocol] = []
    private let speicher = FensterZustandSpeicher()
    private var treffer = (n: 0, i: 0)
    /// Text, den die Quelle beim letzten Wechsel bekam: unverändert zurück → Editor bleibt, wie er war (samt Rückgängig).
    private var quelleAusgangstext: String?
    /// Etappe 4: zuletzt an den Editor gegebene Markierungen samt den Ständen, aus denen sie berechnet wurden (für „Behalten“).
    var reviewStand: (hunks: [ReviewHunk], gesehen: String, basis: String)?
    var reviewUhr: DispatchWorkItem?
    /// rev der letzten Status-Meldung des Editors: Spiegel mit derselben rev zeigt den ganzen aktuellen Inhalt.
    private var statusRev = -2
    /// Absturz-Sicherung (Abschluss-Durchsicht): gedrosselt alle 2 s, solange ungesichert.
    private let wieder = Wiederherstellung()
    private var wiederUhr: DispatchWorkItem?
    /// Erst nach dem Angebot (oder ohne Eintrag) wird gesichert/gelöscht – sonst löschte der erste Spiegel den alten Stand.
    private var wiederBereit = false

    static let hintergrund = NSColor(name: nil) { a in
        a.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(srgbRed: 28/255, green: 28/255, blue: 30/255, alpha: 1) : .white
    }

    /// Von außen (matex://open) vorgemerkte Zeile je Datei: das Fenster baut sich schon beim Öffnen des Dokuments auf.
    static var vorgemerkteZeile: [String: Int] = [:]
    /// Startzeile dieses Fensters. Der Editor bekommt sie schon beim Laden; steht die Seite aus dem Vorrat aber schon bereit,
    /// lädt sie vor dem ersten Layout des Fensters und der Sprung verpufft. Darum nach dem ersten Rendern noch einmal,
    /// in der Quelle nach dem Füllen.
    private var startZeile: Int?

    /// Datei zeigen und, wenn genannt, an diese Zeile springen. Schon offen: dieses Fenster nach vorn.
    static func oeffne(_ datei: URL, zeile: Int?) {
        #if DEBUG
        if !ausserhalb { NSApp.activate(ignoringOtherApps: true) }   // Prüfläufe nehmen niemandem die Tastatur
        #else
        NSApp.activate(ignoringOtherApps: true)
        #endif
        if let offen = NSDocumentController.shared.document(for: datei) {
            offen.showWindows()
            if let zeile, let wc = offen.windowControllers.first as? DocumentWindowController { wc.springe(zuZeile: zeile) }
            return
        }
        let k = OeffnenURL.schluessel(datei)
        if let zeile { vorgemerkteZeile[k] = zeile }
        NSDocumentController.shared.openDocument(withContentsOf: datei, display: true) { dok, _, _ in
            // Vom neuen Fenster nicht verbraucht: die Datei ging gerade schon auf anderem Weg auf (ein Aufrufer öffnet erst die
            // Datei und schickt die Zeile hinterher) – dann jetzt springen.
            if let z = vorgemerkteZeile.removeValue(forKey: k), let wc = dok?.windowControllers.first as? DocumentWindowController {
                wc.springe(zuZeile: z)
            }
        }
    }

    /// Vor dem ersten Rendern nur vormerken (der Sprung verpuffte sonst, siehe `startZeile`), danach sofort springen.
    func springe(zuZeile zeile: Int) {
        if istQuelle {
            // Die Quelle füllt sich erst nach dem Abholen aus dem Editor; bis sie sichtbar ist, merkt sie die Zeile vor.
            if inhalt.quelle.scroll.isHidden { startZeile = zeile } else { inhalt.quelle.springe(zeile: zeile) }
        } else if erstesRendern { startZeile = zeile } else { seite.springe(zeile: zeile) }
    }

    init(dokument: MarkdownDocument) {
        dok = dokument
        Zeitmessung.marke("Fenster-Controller")
        seite = SeitenPool.shared.nehmen()
        inhalt = InhaltController(seite: seite)
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 900, height: 760),
                         styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                         backing: .buffered, defer: false)
        w.titlebarAppearsTransparent = true
        w.titlebarSeparatorStyle = .none
        w.backgroundColor = Self.hintergrund
        w.minSize = NSSize(width: 380, height: 300)
        w.tabbingMode = .automatic
        w.tabbingIdentifier = "MaTexDokument"
        w.isRestorable = false
        w.acceptsMouseMovedEvents = true
        w.alphaValue = 0   // erst sichtbar, wenn der Text steht
        super.init(window: w)
        w.delegate = self
        shouldCascadeWindows = false

        let seitenleiste = NSSplitViewItem(sidebarWithViewController: gliederung)
        seitenleiste.minimumThickness = 190
        seitenleiste.maximumThickness = 340
        seitenleiste.canCollapse = true
        let mitte = NSSplitViewItem(viewController: inhalt)
        split.addSplitViewItem(seitenleiste)
        split.addSplitViewItem(mitte)
        w.contentViewController = split
        verdrahten()
        rahmenSetzen()
        zoomAnwenden()
        inhalt.quelle.undo = dok.undoManager
        dok.onExtern = { [weak self] art in self?.textVonAussen(art) }
        dok.editorAbholen = { [weak self] zumSichern, weiter in
            guard let self else { return weiter(true) }
            self.abholen(zumSichern: zumSichern, weiter)
        }
        dok.onGesichert = { [weak self] text in self?.gesichert(text) }
        startZeile = dok.fileURL.flatMap { Self.vorgemerkteZeile.removeValue(forKey: OeffnenURL.schluessel($0)) }
        zeigeAktuellenText(neueDatei: true, zeile: startZeile)
        #if DEBUG
        PruefZwei.einrichten()
        #endif

        // Notbremse: ohne Rückmeldung nach 0,8 s trotzdem zeigen.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.enthuelle() }
    }
    required init?(coder: NSCoder) { fatalError() }

    override func showWindow(_ sender: Any?) {
        super.showWindow(sender)
        // Als neuer Reiter in einem schon sichtbaren Fenster: nicht das ganze Tab-Fenster ausblenden.
        if let g = window?.tabGroup, g.windows.count > 1 { enthuelle() }
    }

    /// „+“-Knopf in der macOS-Tableiste öffnet ein neues Dokument als Reiter.
    override func newWindowForTab(_ sender: Any?) {
        NSDocumentController.shared.newDocument(sender)
    }

    // MARK: Aufbau

    private func verdrahten() {
        seite.onGerendert = { [weak self] ms in self?.gerendert(ms) }
        seite.onGliederung = { [weak self] h in self?.gliederung.setze(h) }
        seite.onAktuell = { [weak self] id in self?.gliederung.setzeAktuell(id) }
        seite.onTreffer = { [weak self] n, i in self?.treffer = (n, i); self?.inhalt.suche.zeigeTreffer(n, i) }
        seite.onLink = { [weak self] a, m in self?.behandle(a, mods: m) }
        seite.onLinkZiel = { [weak self] h in self?.oeffneLinkZiel(h) }
        seite.onStatus = { [weak self] _, rev in self?.statusRev = rev; self?.bearbeitetAbgleichen() }
        seite.onSpiegel = { [weak self] md, _ in self?.spiegel(md) }
        seite.dokumentURL = { [weak self] in self?.dok.fileURL }
        seite.onPruefFehler = { [weak self] _ in self?.zeigeHinweis("Ein Block ließ sich nicht sicher schreiben – In Quelle prüfen (⌘E)") }
        seite.onReview = { [weak self] h, a in self?.reviewAktion(hunk: h, aktion: a) }
        seite.onAbsturz = { [weak self] in
            self?.zeigeHinweis("Ansicht neu geladen (letzter Stand)")
            self?.bearbeitetAbgleichen()
        }
        gliederung.onWahl = { [weak self] h in self?.seite.springe(zu: h.id) }
        inhalt.quelle.onAenderung = { [weak self] s in self?.quelleGeaendert(s) }
        // Getippte Schritte werden zusammengefasst: nach Rückgängig zählt der Vergleich mit der Platte, nicht der Zähler
        inhalt.quelle.nachUndo = { [weak self] in
            guard let self, self.istQuelle else { return }
            let anders = self.dok.text != self.dok.abgleich.basisText
            if anders, !self.dok.isDocumentEdited { self.dok.updateChangeCount(.changeDone) }
            else if !anders, self.dok.isDocumentEdited { self.dok.updateChangeCount(.changeCleared) }
        }
        inhalt.suche.onText = { [weak self] q in self?.seite.suche(q) }
        inhalt.suche.onSchritt = { [weak self] d in self?.seite.naechster(d) }
        inhalt.suche.onSchliessen = { [weak self] in self?.sucheSchliessen() }
        let nc = NotificationCenter.default
        beobachter.append(nc.addObserver(forName: .matexZoom, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.zoomAnwenden() } })
        beobachter.append(nc.addObserver(forName: .matexThema, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.themaAnwenden() } })
        mausMonitor = NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved]) { [weak self] e in
            if let self, e.window === self.window { self.inhalt.pille.mausBewegt(e) }
            return e
        }
        themaAnwenden()
    }

    private var dateiPfad: String? { dok.fileURL?.path }

    private func rahmenSetzen() {
        guard let w = window else { return }
        var seitenleiste = false
        if let p = dateiPfad, let z = speicher.laden(p) {
            seitenleiste = z.seitenleiste
            let schirme = NSScreen.screens.map { $0.frame }
            if let r = z.sichtbarerRahmen(bildschirme: schirme) { w.setFrame(r, display: false) } else { w.center() }
            if z.quelle { istQuelle = true }
        } else {
            let fremde = NSApp.windows.filter { $0 !== w && $0.isVisible && $0.windowController is DocumentWindowController }
            if let k = fremde.last {
                w.setFrame(NSRect(x: k.frame.minX + 26, y: k.frame.minY - 26, width: k.frame.width, height: k.frame.height), display: false)
            } else { w.center() }
        }
        split.splitViewItems[0].isCollapsed = !seitenleiste
        #if DEBUG
        if Self.ausserhalb { w.ignoresMouseEvents = true; w.setFrameOrigin(NSPoint(x: -20000, y: -20000)) }
        #endif
    }

    #if DEBUG
    static let ausserhalb = ProcessInfo.processInfo.environment["MATEX_AUSSERHALB"] == "1"
    #endif

    private func zustandSichern() {
        guard let w = window, let p = dateiPfad else { return }
        speicher.sichern(FensterZustand(rahmen: w.frame, seitenleiste: !split.splitViewItems[0].isCollapsed, quelle: istQuelle), fuer: p)
    }

    func windowDidEndLiveResize(_ n: Notification) { zustandSichern() }
    func windowDidMove(_ n: Notification) { zustandSichern() }
    func windowWillClose(_ n: Notification) {
        zustandSichern()
        wiederherstellungLoeschen()   // Schließen heißt gesichert oder bewusst verworfen
        if let m = mausMonitor { NSEvent.removeMonitor(m); mausMonitor = nil }
        beobachter.forEach { NotificationCenter.default.removeObserver($0) }
        beobachter = []
        seite.onGerendert = nil; seite.onLink = nil; seite.onStatus = nil; seite.onSpiegel = nil; seite.onLinkZiel = nil; seite.dokumentURL = nil
        dok.editorAbholen = nil; dok.onGesichert = nil
    }

    // MARK: Anzeigen

    private var basis: String { dok.fileURL.map { LinkRouter.basis(ordner: $0.deletingLastPathComponent()) } ?? "" }

    /// Nach dem ersten Sichern, Umbenennen oder Verschieben: Ordner für Bilder und relative Links nachziehen.
    func adresseGeaendert() { seite.setzeBasis(basis) }

    private func zeigeAktuellenText(neueDatei: Bool, zeile: Int? = nil, anker: String? = nil) {
        seite.zeige(text: dok.text, basis: basis, zeile: zeile, anker: anker, neueDatei: neueDatei)
        if neueDatei, istQuelle { setzeModus(quelle: true, sync: false) }
    }

    private func gerendert(_ ms: Double) {
        guard erstesRendern else { return }
        erstesRendern = false
        Zeitmessung.marke("gerendert")
        if let z = startZeile, !istQuelle {
            startZeile = nil
            seite.springe(stelle: Double(z)) { [weak self] in self?.enthuelle() }
        } else {
            // Quelle: die Zeile kam erst nach dem Füllen an
            if let z = startZeile, istQuelle, !inhalt.quelle.scroll.isHidden { startZeile = nil; inhalt.quelle.springe(zeile: z) }
            enthuelle()
            if !istQuelle, dok.fileURL == nil, dok.text.isEmpty {
                window?.makeFirstResponder(seite.web)
                seite.fokussiere()
            }
        }
        wiederherstellungAnbieten()
        Zeitmessung.melde(datei: dateiPfad ?? "", jsMs: ms, geoeffnet: dok.geoeffnetUm)
        // Prüfhilfe (nur Debug): MATEX_PDF=<Pfad> schreibt nach dem ersten Rendern das PDF ohne Dialog.
        #if DEBUG
        if let pfad = ProcessInfo.processInfo.environment["MATEX_PDF"] {
            Task { @MainActor [dok] in
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if let d = try? await PDFExporter.erzeuge(text: dok.text, ordner: dok.fileURL?.deletingLastPathComponent()) { try? d.write(to: URL(fileURLWithPath: pfad)); NSLog("MATEX-PDF geschrieben %d Byte", d.count) } else { NSLog("MATEX-PDF Fehler") }
            }
        }
        #endif
    }

    private func enthuelle() {
        #if DEBUG
        // Prüfhilfe: MATEX_AUSSERHALB=1 – Fenster bleibt unsichtbar, außerhalb des Bildschirms und klickdurchlässig
        // (Zeitmessung, während jemand am Mac arbeitet; zusammen mit MATEX_SICHTBAR=1 zeichnet WebKit trotzdem).
        if Self.ausserhalb { return }
        #endif
        guard let w = window, w.alphaValue < 1 else { return }
        w.alphaValue = 1
    }

    /// Text hat sich auf der Platte (oder durch Zurücksetzen) geändert. Etappe 4: minimal übernehmen statt neu laden –
    /// Cursor, Lesestelle und Rückgängig bleiben (Quelle verschiebt ihre Schritte, der Editor legt seine darüber).
    private func textVonAussen(_ art: MarkdownDocument.ExternArt) {
        guard window != nil else { return }
        if istQuelle {
            if case .banner = art { inhalt.quelle.setzeText(dok.text) } else { inhalt.quelle.patche(dok.text) }
            if case .vonAussen(let n, let alt) = art {
                editorImHintergrund(alt: alt, neu: dok.text)
                if n > 0 { zeigeHinweis(stellenHinweis(n)) }
            }
            return   // sonst bekommt der verdeckte Editor den Stand beim Zurückwechseln (setzeModus)
        }
        switch art {
        case .gelesen:
            seite.zeige(text: dok.text, basis: basis)
        case .vonAussen(let n, _):
            editorExtern(dok.text, lokalBearbeitet: false)
            if n > 0 { zeigeHinweis(stellenHinweis(n)) }
        case .banner:
            seite.extern(text: dok.text, basis: basis, lokalBearbeitet: false, historie: true) { [weak self] _ in self?.bearbeitetAbgleichen() }
        }
    }

    /// Quelle offen, externe Änderung kommt: nur die externe Änderung in den verdeckten Editor (ohne Verlauf), damit beim
    /// Zurückwechseln nur die eigenen Quell-Änderungen ein Rückgängig-Schritt werden. alt = Text vor der externen Änderung.
    func editorImHintergrund(alt: String, neu: String) {
        guard let e = seite.editorText, seite.geladenerText != nil, e != alt || neu != alt else { return }
        guard case .sauber(let t, _) = DreiWegeMerge.merge(basis: alt, lokal: e, extern: neu), t != e else { return }
        seite.extern(text: t, basis: basis, lokalBearbeitet: t != dok.abgleich.basisText)
    }

    func stellenHinweis(_ n: Int) -> String { "Von außen geändert: \(n == 1 ? "eine Stelle" : "\(n) Stellen") übernommen" }

    /// Externen Stand in den Editor (applyExternal) samt Markierungen. Kommt `stale` zurück (der Nutzer hat seit dem Abholen an
    /// einer ersetzten Stelle getippt), neu abholen und gegen den damals abgeholten Text mergen – höchstens dreimal.
    func editorExtern(_ text: String, lokalBearbeitet: Bool, versuch: Int = 0) {
        let rev = seite.letzterFlush?.rev
        let bezug = seite.letzterFlush?.md
        let hunks = reviewBerechnen(lokal: text)
        seite.extern(text: text, basis: basis, lokalBearbeitet: lokalBearbeitet, basisRev: rev, hunks: hunks.map(\.alsJS)) { [weak self] status in
            guard let self else { return }
            guard status == "stale", let bezug else { self.bearbeitetAbgleichen(); return }
            guard versuch < 3 else {
                // Der Nutzer tippt dauernd in die Stelle: nicht still verwerfen, sondern ohne Bezug übernehmen und ehrlich melden
                self.seite.extern(text: text, basis: self.basis, lokalBearbeitet: true, hunks: hunks.map(\.alsJS)) { [weak self] _ in self?.bearbeitetAbgleichen() }
                self.zeigeHinweis("Von außen geändert – deine letzten Anschläge wurden ersetzt")
                return
            }
            // fuerMerge: nur dieses Abholen bekommt den Stand ohne die offene Änderung (Merge-Seite); ⌘S, ⌘W und der
            // Plattenabgleich bekommen bis zum Anwenden externOffen und behalten den Merge im Dokument (Durchsicht R2)
            self.seite.abholen(fuerMerge: true) { [weak self] s in
                guard let self else { return }
                guard let s, !s.externOffen else {
                    // Keine Antwort oder Komposition läuft: gleich noch einmal (die Änderung darf nicht still verloren gehen)
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.editorExtern(text, lokalBearbeitet: true, versuch: versuch + 1) }
                    return
                }
                switch DreiWegeMerge.merge(basis: bezug, lokal: s.md, extern: text) {
                case .sauber(let t, _):
                    self.dok.text = t; self.dok.textGeneration += 1
                    self.editorExtern(t, lokalBearbeitet: true, versuch: versuch + 1)
                case .konflikt:
                    // Die Anschläge der letzten Millisekunden und die externe Änderung treffen denselben Satz: nur dort gilt die
                    // externe Fassung (die Platte hat sie schon als Basis), alles andere seit dem Abholen bleibt (basisRev s.rev).
                    let t = DreiWegeMerge.mergeVorrangExtern(basis: bezug, lokal: s.md, extern: text)
                    self.dok.text = t; self.dok.textGeneration += 1
                    self.editorExtern(t, lokalBearbeitet: true, versuch: versuch + 1)
                    self.zeigeHinweis("Von außen geändert – deine letzten Anschläge an derselben Stelle wurden ersetzt")
                }
            }
        }
    }

    private func quelleGeaendert(_ s: String) {
        // Der Editor ist verdeckt; er lädt den Text erst beim Zurückwechseln (setzeModus).
        dok.text = s
        wiederherstellungPlanen()
    }

    /// Editor-Stand holen wie `seite.abholen`; hat sich `dok.text` seither von außen geändert (Merge, Wechsel), neu holen.
    /// nil: kein verlässlicher Stand (dann gilt `dok.text`).
    private func holeAktuell(versuch: Int = 0, _ fertig: @escaping (EditorStand?) -> Void) {
        let gen = dok.textGeneration
        seite.abholen { [weak self] s in
            guard let self else { return }
            let alt = s.map { $0.ueberholt } == true || self.dok.textGeneration != gen
            if s != nil, alt, versuch < 5 { return self.holeAktuell(versuch: versuch + 1, fertig) }
            fertig(alt ? nil : s)
        }
    }

    // MARK: Editor ↔ Dokument (Etappe 2)

    /// Letzten Stand aus dem Editor holen (vor ⌘S, ⌘W, ⌘Q, Abgleich mit der Platte). `weiter(false)` nur, wenn
    /// `zumSichern` und der Schreib-Prüfer abgelehnt hat — dann wird nichts geschrieben.
    func abholen(zumSichern: Bool, versuch: Int = 0, _ weiter: @escaping (Bool) -> Void) {
        guard !istQuelle, seite.bereit, window != nil else { weiter(true); return }
        let gen = dok.textGeneration
        seite.abholen { [weak self] s in
            guard let self else { return weiter(true) }
            guard let s else { weiter(true); return }   // keine Antwort: der letzte Spiegel steht schon im Dokument
            // Externe Änderung noch zurückgestellt (Komposition) oder neu zu mergen: md fehlt sie – Dokument behält den Merge
            guard !s.externOffen else { weiter(true); return }
            // Seit dem Anfordern kam ein Merge oder eine andere Datei ins Dokument: md fehlt das, nicht setzen (sonst sicherte
            // ⌘S die Agenten-Änderung still weg). Neu abholen – der Editor hat den neuen Stand dann schon (Abschluss-Durchsicht).
            if s.ueberholt || self.dok.textGeneration != gen {
                if versuch < 5 { self.abholen(zumSichern: zumSichern, versuch: versuch + 1, weiter) } else { self.bearbeitetAbgleichen(); weiter(true) }
                return
            }
            if s.ok {
                if self.dok.text != s.md { self.dok.text = s.md }
                self.wiederherstellungPlanen()
                self.bearbeitetAbgleichen()
                weiter(true)
            } else {
                self.bearbeitetAbgleichen()
                if zumSichern { self.zeigeHinweis("Nicht gesichert: ein Block ließ sich nicht sicher schreiben – In Quelle prüfen (⌘E)") }
                weiter(!zumSichern)
            }
        }
    }

    /// „Bearbeitet“ im Editor-Modus: Editor hat Ungesichertes, oder sein Ausgangstext ist nicht der Stand auf der Platte
    /// (z. B. nach Bearbeiten in der Quelle oder einem Merge). In der Quelle zählt NSDocument selbst über den Undo-Stapel.
    func bearbeitetAbgleichen() {
        guard !istQuelle, let g = seite.geladenerText else { return }
        // Etappe 4: Inhalt nachweislich gleich der Platte (z. B. Rückgängig nach übernommener Quell-Änderung) = nicht bearbeitet
        let gleichPlatte = seite.editorText == dok.abgleich.basisText && seite.editorRev == statusRev
        let soll = !gleichPlatte && (seite.dirty || g != dok.abgleich.basisText)
        if soll, !dok.isDocumentEdited { dok.updateChangeCount(.changeDone) }
        else if !soll, dok.isDocumentEdited { dok.updateChangeCount(.changeCleared) }
    }

    /// Entprellter Spiegel aus dem Editor (Absturz-Sicherung): Dokument-Text nachziehen.
    private func spiegel(_ md: String) {
        guard !istQuelle else { return }
        if dok.text != md { dok.text = md }
        bearbeitetAbgleichen()
        wiederherstellungPlanen()
    }

    /// Gesichert: passt der geschriebene Text zum letzten Flush, zieht der Editor seine Baseline nach (Vertrag C1).
    /// Gesichert = gesehen: Markierungen externer Stellen verschwinden (Etappe 4).
    private func gesichert(_ text: String) {
        wiederherstellungLoeschen()
        if reviewStand != nil { reviewStand = nil; seite.setReview([]) }
        guard let f = seite.letzterFlush, f.ok, f.md == text else { bearbeitetAbgleichen(); return }
        seite.gesichert(rev: f.rev, text: text) { [weak self] _ in self?.bearbeitetAbgleichen() }
    }

    /// Link aus dem Editor (⌘-Klick, „Öffnen“): rohes Markdown-Ziel relativ zur Datei auflösen und wie einen Klick behandeln.
    private func oeffneLinkZiel(_ href: String) {
        let roh = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !roh.isEmpty else { return }
        var erlaubt = CharacterSet.urlFragmentAllowed; erlaubt.insert(charactersIn: "#%")
        let b = URL(string: basis.isEmpty ? "matex-doc:///" : basis)
        let url = URL(string: roh, relativeTo: b) ?? roh.addingPercentEncoding(withAllowedCharacters: erlaubt).flatMap { URL(string: $0, relativeTo: b) }
        guard let u = url?.absoluteURL else { NSSound.beep(); return }
        if basis.isEmpty, u.scheme == LinkRouter.dokumentSchema { NSSound.beep(); return }
        behandle(LinkRouter.route(u), mods: [])
    }

    // MARK: Format-Menü (Vertrag C6)

    @objc func formatieren(_ s: NSMenuItem) {
        guard let cmd = s.representedObject as? String else { NSSound.beep(); return }
        if istQuelle { if !inhalt.quelle.formatieren(cmd, ebene: s.tag) { NSSound.beep() }; return }
        seite.exec(cmd, cmd == "heading" ? s.tag : nil) { ok in if !ok { NSSound.beep() } }
    }

    @objc func einsetzenOhneFormat(_ s: Any?) {
        if istQuelle { inhalt.quelle.tv.pasteAsPlainText(s); return }
        guard let t = NSPasteboard.general.string(forType: .string), !t.isEmpty else { NSSound.beep(); return }
        seite.exec("pastePlain", t) { ok in if !ok { NSSound.beep() } }
    }

    // MARK: Modus Gerendert | Quelle

    /// Zählt Wechsel; ein Rückruf aus einem überholten Wechsel tut nichts (schnelles ⌘E hintereinander).
    private var wechselNr = 0

    /// Wechsel Gerendert ↔ Quelle an derselben Lesestelle (28.11.2026). Erst wird die Stelle in der sichtbaren Ansicht gelesen,
    /// die andere dorthin gebracht, und erst dann umgeschaltet — kein Sprung, keine Drift. Steht ein Wechsel noch aus und kommt
    /// der Gegenwechsel, bleibt einfach die sichtbare Ansicht stehen.
    func setzeModus(quelle neu: Bool, sync: Bool = true) {
        istQuelle = neu
        inhalt.pille.modus.selectedSegment = neu ? 1 : 0
        wechselNr += 1
        let nr = wechselNr
        let quelleSichtbar = !inhalt.quelle.scroll.isHidden
        if neu == quelleSichtbar {   // ausstehender Wechsel zurückgenommen — sichtbare Ansicht bleibt
            if !neu { bearbeitetAbgleichen() }
            return
        }
        if neu {
            sucheSchliessen()
            let zeigen = { [weak self] in
                guard let self, nr == self.wechselNr else { return }
                self.inhalt.quelle.scroll.isHidden = false
                self.seite.web.isHidden = true
                // Tastatur nur, wenn der Cursor sichtbar ist (gerade dort getippt); sonst blinkt nichts, bis jemand klickt.
                self.window?.makeFirstResponder(self.inhalt.quelle.cursorSichtbar ? self.inhalt.quelle.tv : self.inhalt.quelle.scroll)
                // Anschläge, die bis zum Umschalten noch im Editor landeten, in die Quelle nachreichen (Abschluss-Durchsicht);
                // seither in der Quelle Getipptes bleibt (Drei-Wege-Merge gegen den gefüllten Stand)
                let gefuellt = self.dok.text
                self.holeAktuell { [weak self] s in
                    guard let self, nr == self.wechselNr, self.istQuelle, let s, s.ok, s.md != gefuellt else { return }
                    guard case .sauber(let t, _) = DreiWegeMerge.merge(basis: gefuellt, lokal: self.dok.text, extern: s.md), t != self.dok.text else { return }
                    if self.quelleAusgangstext == gefuellt { self.quelleAusgangstext = s.md }
                    self.dok.text = t
                    self.inhalt.quelle.patche(t)
                }
            }
            // Erst den exakten Editor-Stand holen (flushMarkdown), dann die Quelle damit füllen. Lehnt der Schreib-Prüfer ab,
            // zeigt die Quelle trotzdem diesen Text (zum Prüfen), gesichert wird er so nicht.
            let fuellen = { [weak self] (s: EditorStand?) in
                guard let self, nr == self.wechselNr else { return }
                if let s {
                    if self.dok.text != s.md { self.dok.text = s.md }
                    if !s.ok { self.zeigeHinweis("Dieser Stand ließ sich nicht sicher schreiben – bitte hier in der Quelle prüfen") }
                }
                // Im Editor geändert: stellenweise übernehmen, die Rückgängig-Schritte der Quelle rücken mit (Etappe 4)
                self.quelleAusgangstext = self.dok.text
                self.inhalt.quelle.patche(self.dok.text)
                guard sync else {
                    if let z = self.startZeile { self.startZeile = nil; self.inhalt.quelle.springe(zeile: z) }
                    return zeigen()
                }
                self.seite.obersteStelle { [weak self] p in
                    guard let self, nr == self.wechselNr else { return }
                    self.inhalt.quelle.springe(stelle: p)
                    zeigen()
                }
            }
            // So lange holen, bis die rev steht: Anschläge, die während des Abholens noch im Editor ankamen, fehlten sonst in
            // der Quelle und gingen beim Zurückwechseln verloren (Abschluss-Durchsicht). Ein unveränderter Flush ist billig.
            func stabil(_ vorher: EditorStand?, _ n: Int) {
                holeAktuell { [weak self] s in
                    guard let self, nr == self.wechselNr else { return }
                    if let s, s.rev != vorher?.rev, n < 4 { stabil(s, n + 1) } else { fuellen(s ?? vorher) }
                }
            }
            if seite.bereit { stabil(nil, 0) } else { fuellen(nil) }
        } else {
            entprellt?.cancel()
            let p = inhalt.quelle.obersteStelle()
            // Nur neu laden, wenn in der Quelle etwas geändert wurde – sonst bleibt der Editor samt Rückgängig-Verlauf.
            if seite.geladenerText == nil {
                seite.zeige(text: dok.text, basis: basis)
            } else if dok.text != seite.editorText {
                // In der Quelle (oder dort von außen) geändert: als ein Rückgängig-Schritt des Editors übernehmen (Etappe 4) –
                // sein bisheriger Verlauf bleibt, ⌘Z nimmt die Quell-Änderung als Ganzes zurück.
                seite.extern(text: dok.text, basis: basis, lokalBearbeitet: dok.isDocumentEdited, historie: true,
                             hunks: reviewBerechnen(lokal: dok.text).map(\.alsJS)) { [weak self] _ in self?.bearbeitetAbgleichen() }
            }
            quelleAusgangstext = nil
            let zeigen = { [weak self] in
                guard let self, nr == self.wechselNr else { return }
                self.seite.web.isHidden = false
                self.inhalt.quelle.scroll.isHidden = true
                // Kam während des Wechsels noch Text in die Quelle, nachreichen (sonst überschriebe der nächste Spiegel ihn)
                if self.seite.geladenerText != nil, self.dok.text != self.seite.editorText {
                    self.seite.extern(text: self.dok.text, basis: self.basis, lokalBearbeitet: true, historie: true) { [weak self] _ in self?.bearbeitetAbgleichen() }
                }
                self.window?.makeFirstResponder(self.seite.web)
                self.bearbeitetAbgleichen()
            }
            guard sync else { return zeigen() }
            seite.springe(stelle: p) { zeigen() }
        }
    }

    // MARK: Links und Navigation

    private func behandle(_ a: LinkAktion, mods: NSEvent.ModifierFlags) {
        switch a {
        case .anker(let id): seite.springe(zu: id)
        case .markdown(let url, let anker):
            guard FileManager.default.fileExists(atPath: url.path) else { NSSound.beep(); return }
            if url.standardizedFileURL == dok.fileURL?.standardizedFileURL, let anker { seite.springe(zu: anker); return }
            if mods.contains(.command) { NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, _ in }; return }
            navigiere(zu: url, anker: anker)
        case .browser(let u): NSWorkspace.shared.open(u)
        case .datei(let u):
            guard FileManager.default.fileExists(atPath: u.path) else { NSSound.beep(); return }
            // Programme und Skripte nie starten, nur im Finder zeigen.
            if LinkRouter.startetProgramm(u) { NSWorkspace.shared.activateFileViewerSelecting([u]) } else { NSWorkspace.shared.open(u) }
        case .ignorieren: break
        }
    }

    private func aktuellerOrt(_ fertig: @escaping (Verlauf.Ort) -> Void) {
        guard let url = dok.fileURL else { return }
        if istQuelle { fertig(.init(url: url, zeile: inhalt.quelle.obersteZeile())) } else {
            seite.obersteZeile { fertig(.init(url: url, zeile: $0)) }
        }
    }

    /// Zeigt eine andere Markdown-Datei im selben Fenster.
    private func navigiere(zu url: URL, anker: String?, zeile: Int? = nil, protokollieren: Bool = true, zuvor: Verlauf.Ort? = nil) {
        // Schon in einem anderen Fenster offen: dorthin, statt dieselbe Datei ein zweites Mal zu laden (zwei Dokumente,
        // die sich beim Sichern gegenseitig überschrieben)
        if let anderes = NSDocumentController.shared.document(for: url), anderes !== dok {
            anderes.showWindows()
            if let anker, let wc = anderes.windowControllers.first as? DocumentWindowController { wc.seite.springe(zu: anker) }
            return
        }
        if dok.isDocumentEdited {
            // Ungespeicherte Änderungen: lieber ein zweites Fenster als stilles Speichern oder Verwerfen.
            NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, _ in }
            return
        }
        guard let (stand, data) = DateiStand.lies(url) else { NSSound.beep(); return }
        if protokollieren, zuvor == nil {
            aktuellerOrt { [weak self] ort in self?.verlauf.besuche(verlasse: ort); self?.navigiere(zu: url, anker: anker, zeile: zeile, protokollieren: false, zuvor: ort) }
            return
        }
        zustandSichern()
        dok.wechsle(zu: url, data: data, stand: stand)
        NSDocumentController.shared.noteNewRecentDocumentURL(url)
        if istQuelle { inhalt.quelle.setzeText(dok.text) }
        seite.zeige(text: dok.text, basis: basis, zeile: zeile, anker: anker, neueDatei: true)
        inhalt.suche.feld.stringValue = ""
        gliederung.setzeAktuell(nil)
    }

    @objc func zurueck(_ s: Any?) {
        aktuellerOrt { [weak self] ort in
            guard let self, let z = self.verlauf.gehZurueck(von: ort) else { return }
            self.navigiere(zu: z.url, anker: nil, zeile: z.zeile, protokollieren: false, zuvor: ort)
        }
    }
    @objc func vor(_ s: Any?) {
        aktuellerOrt { [weak self] ort in
            guard let self, let v = self.verlauf.gehVor(von: ort) else { return }
            self.navigiere(zu: v.url, anker: nil, zeile: v.zeile, protokollieren: false, zuvor: ort)
        }
    }

    // MARK: Aktionen (Menü und Pille über die Responder-Kette)

    @objc func gliederungUmschalten(_ s: Any?) { split.splitViewItems[0].animator().isCollapsed.toggle(); DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { [weak self] in self?.zustandSichern() } }
    @objc func quelleUmschalten(_ s: Any?) { setzeModus(quelle: !istQuelle) }
    @objc func modusGewaehlt(_ s: NSSegmentedControl) { setzeModus(quelle: s.selectedSegment == 1) }

    @objc func sucheZeigen(_ s: Any?) {
        if istQuelle {
            let item = NSMenuItem(); item.tag = Int(NSTextFinder.Action.showFindInterface.rawValue)
            inhalt.quelle.tv.performTextFinderAction(item)
            return
        }
        inhalt.suche.isHidden = false
        window?.makeFirstResponder(inhalt.suche.feld)
        inhalt.suche.feld.selectText(nil)
        if !inhalt.suche.feld.stringValue.isEmpty { seite.suche(inhalt.suche.feld.stringValue) }
    }
    @objc func sucheWeiter(_ s: Any?) { if istQuelle { findAktion(.nextMatch) } else { seite.naechster(1) } }
    @objc func sucheZurueck(_ s: Any?) { if istQuelle { findAktion(.previousMatch) } else { seite.naechster(-1) } }
    private func findAktion(_ a: NSTextFinder.Action) {
        let item = NSMenuItem(); item.tag = Int(a.rawValue)
        inhalt.quelle.tv.performTextFinderAction(item)
    }
    private func sucheSchliessen() {
        guard !inhalt.suche.isHidden else { return }
        inhalt.suche.isHidden = true
        seite.sucheEnde()
        window?.makeFirstResponder(istQuelle ? inhalt.quelle.tv : seite.web)
    }

    static var zoom: Double {
        get { let z = UserDefaults.standard.double(forKey: "zoom"); return z > 0 ? z : 1.0 }
        set { UserDefaults.standard.set(min(3.0, max(0.5, newValue)), forKey: "zoom"); NotificationCenter.default.post(name: .matexZoom, object: nil) }
    }
    @objc func zoomGroesser(_ s: Any?) { Self.zoom = (Self.zoom * 100 + 10).rounded() / 100 }
    @objc func zoomKleiner(_ s: Any?) { Self.zoom = (Self.zoom * 100 - 10).rounded() / 100 }
    @objc func zoomZurueck(_ s: Any?) { Self.zoom = 1.0 }
    private func zoomAnwenden() {
        seite.web.pageZoom = CGFloat(Self.zoom)
        inhalt.quelle.schrift = 13 * CGFloat(Self.zoom)
        inhalt.pille.zoomAnzeige.stringValue = "\(Int((Self.zoom * 100).rounded())) %"
    }

    private func themaAnwenden() {
        switch UserDefaults.standard.string(forKey: "darstellung") ?? "hell" {
        case "hell": seite.setTheme("light")
        case "dunkel": seite.setTheme("dark")
        default: seite.setTheme("auto")
        }
    }

    @objc func themaMenue(_ sender: NSView) {
        let m = NSMenu()
        let jetzt = UserDefaults.standard.string(forKey: "darstellung") ?? "hell"
        for (titel, wert) in [("Wie System", "auto"), ("Hell", "hell"), ("Dunkel", "dunkel")] {
            let i = NSMenuItem(title: titel, action: #selector(AppDelegate.setzeDarstellung(_:)), keyEquivalent: "")
            i.target = NSApp.delegate; i.representedObject = wert; i.state = jetzt == wert ? .on : .off
            m.addItem(i)
        }
        m.popUp(positioning: nil, at: NSPoint(x: 0, y: sender.bounds.height + 4), in: sender)
    }

    @objc func pdfExportieren(_ s: Any?) {
        guard let w = window else { return }
        // Erst den Editor-Stand holen, damit das PDF die letzten Anschläge enthält.
        abholen(zumSichern: false) { [weak self] _ in
            guard let self else { return }
            PDFExporter.exportiere(dok: self.dok, fenster: w)
        }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(zurueck(_:)): return verlauf.kannZurueck
        case #selector(vor(_:)): return verlauf.kannVor
        case #selector(gliederungUmschalten(_:)): item.state = split.splitViewItems[0].isCollapsed ? .off : .on; return true
        case #selector(quelleUmschalten(_:)): item.title = istQuelle ? "Gerendert anzeigen" : "Quelle anzeigen"; return true
        case #selector(pdfExportieren(_:)): return true
        case #selector(formatieren(_:)): return istQuelle || seite.bereit
        case #selector(einsetzenOhneFormat(_:)): return istQuelle || seite.bereit
        default: return true
        }
    }
}

#if DEBUG
/// Prüfhilfe Etappe 2 (nur Debug): verteilte Mitteilung `MaTex.pruef2`, Objekt = JSON `{pfad, befehl, …}`; wirkt nur auf das
/// Fenster mit genau diesem Pfad. Tasten und Klicks werden als echte NSEvents in dieses Fenster geschickt (kein Fokuswechsel,
/// nichts landet in anderen Apps). Befehle:
/// - `tasten {folge: [{text, pause?} | {taste, mods?, pause?}], pause?, echt?}` — `taste`: Buchstabe oder return, backspace, tab, escape, links, rechts, hoch, runter;
///   `mods`: cmd, shift, opt, ctrl; `echt: true` schickt ⌘-Tasten den AppKit-Weg (Ansicht → Menü) statt direkt an die Menüaktion
/// - `klick {selektor, mods?, dx?, dy?}` — Mausklick auf ein Element (Mitte bzw. dx/dy ab links oben)
/// - `js {code, ziel}` — JavaScript im Editor, Ergebnis als JSON nach `ziel`
/// - `zustand {ziel}` — Dokument-Text, bearbeitet, Modus, Editor-Status, Fenster-ID, WebContent-PID, Hinweis
/// - `modus {quelle}` — Ansicht ↔ Quelle wie ⌘E
/// - `quelleCursor {pos}` — Cursor in der Quelle (UTF-16-Offset) setzen, Quelle bekommt die Tastatur
@MainActor
enum PruefZwei {
    private static var eingerichtet = false

    static func einrichten() {
        guard !eingerichtet else { return }
        eingerichtet = true
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("MaTex.pruef2"), object: nil, queue: .main) { n in
            guard let s = n.object as? String, let d = s.data(using: .utf8),
                  let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let pfad = j["pfad"] as? String, let befehl = j["befehl"] as? String else { return }
            MainActor.assumeIsolated {
                let zielPfad = pfad.isEmpty ? nil : URL(fileURLWithPath: pfad).standardizedFileURL.path
                guard let wc = NSApp.windows.compactMap({ $0.windowController as? DocumentWindowController })
                    .first(where: { $0.dok.fileURL?.standardizedFileURL.path == zielPfad }) else { return }
                ausfuehren(wc, befehl, j)
            }
        }
    }

    private static let codes: [String: UInt16] = [
        "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
        "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
        "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
        "n": 45, "m": 46, ".": 47, " ": 49, "`": 50,
    ]

    private static func zeichen(_ taste: String) -> (String, UInt16) {
        switch taste {
        case "return": return ("\r", 36)
        case "backspace": return ("\u{7f}", 51)
        case "tab": return ("\t", 48)
        case "escape": return ("\u{1b}", 53)
        case "links": return (String(Character(UnicodeScalar(UInt32(NSLeftArrowFunctionKey))!)), 123)
        case "rechts": return (String(Character(UnicodeScalar(UInt32(NSRightArrowFunctionKey))!)), 124)
        case "runter": return (String(Character(UnicodeScalar(UInt32(NSDownArrowFunctionKey))!)), 125)
        case "hoch": return (String(Character(UnicodeScalar(UInt32(NSUpArrowFunctionKey))!)), 126)
        default: return (taste, codes[taste.lowercased()] ?? 0)
        }
    }

    private static func mods(_ a: Any?) -> NSEvent.ModifierFlags {
        var m: NSEvent.ModifierFlags = []
        for s in (a as? [String] ?? []) {
            switch s { case "cmd": m.insert(.command); case "shift": m.insert(.shift); case "opt": m.insert(.option); case "ctrl": m.insert(.control); default: break }
        }
        return m
    }

    /// Ein Tastendruck wie von AppKit verteilt: mit ⌘ erst Tastenäquivalente (Ansicht, dann Menü), sonst an das Fenster.
    private static func druecke(_ w: NSWindow, _ z: String, _ code: UInt16, _ m: NSEvent.ModifierFlags, echt: Bool = false) {
        let ohne = m.contains(.shift) ? z : z.lowercased()
        for typ in [NSEvent.EventType.keyDown, .keyUp] {
            guard let e = NSEvent.keyEvent(with: typ, location: .zero, modifierFlags: m, timestamp: ProcessInfo.processInfo.systemUptime,
                                           windowNumber: w.windowNumber, context: nil, characters: m.contains(.command) ? ohne : z,
                                           charactersIgnoringModifiers: ohne, isARepeat: false, keyCode: code) else { continue }
            if typ == .keyDown, m.contains(.command), echt {
                // Weg wie AppKit: erst die Ansichten (WKWebView reiht die Taste hinter die vorigen Anschläge ein und gibt sie
                // unbehandelt ans Menü zurück), dann das Hauptmenü. Braucht ein Schlüsselfenster (Befehl aktivieren).
                if !w.performKeyEquivalent(with: e) { _ = NSApp.mainMenu?.performKeyEquivalent(with: e) }
            } else if typ == .keyDown, m.contains(.command) {
                // Ohne aktive App gibt es kein Schlüsselfenster, AppKit fände kein Ziel: Menüeintrag wie AppKit suchen
                // (Kürzel + Modifikatoren) und an das erste Ziel der Responder-Kette dieses Fensters schicken.
                if let i = menueEintrag(NSApp.mainMenu, ohne, m), let a = i.action {
                    var kette: [NSResponder] = []
                    var r: NSResponder? = w.firstResponder
                    while let x = r { kette.append(x); r = x.nextResponder }
                    var ziele: [AnyObject] = kette
                    if let d = w.windowController?.document { ziele.append(d) }
                    if let d = NSApp.delegate { ziele.append(d) }
                    ziele.append(NSApp)
                    ziele.append(NSDocumentController.shared)
                    if let z = i.target ?? ziele.first(where: { $0.responds(to: a) }) {
                        if let v = z as? NSMenuItemValidation, !v.validateMenuItem(i) { NSSound.beep() }
                        else { NSApp.sendAction(a, to: z, from: i) }
                    }
                }
            } else { w.sendEvent(e) }
        }
    }

    private static func menueEintrag(_ m: NSMenu?, _ taste: String, _ mods: NSEvent.ModifierFlags) -> NSMenuItem? {
        guard let m else { return nil }
        let maske: NSEvent.ModifierFlags = [.command, .shift, .option, .control]
        for i in m.items {
            if let s = i.submenu, let t = menueEintrag(s, taste, mods) { return t }
            if !i.keyEquivalent.isEmpty, i.keyEquivalent.lowercased() == taste.lowercased(),
               i.keyEquivalentModifierMask.intersection(maske) == mods.intersection(maske) { return i }
        }
        return nil
    }

    private static func folge(_ w: NSWindow, _ schritte: [[String: Any]], pause: Double, echt: Bool, fertig: @escaping () -> Void) {
        var ereignisse: [(String, UInt16, NSEvent.ModifierFlags, Double)] = []
        for s in schritte {
            let p = (s["pause"] as? Double).map { $0 / 1000 } ?? pause   // Pause nach diesem Schritt (ms), sonst die allgemeine
            if let t = s["text"] as? String { for ch in t { let (z, c) = zeichen(String(ch)); ereignisse.append((z, c, ch.isUppercase ? [.shift] : [], pause)) }; if !ereignisse.isEmpty { ereignisse[ereignisse.count - 1].3 = p } }
            else if let t = s["taste"] as? String { let (z, c) = zeichen(t); ereignisse.append((z, c, mods(s["mods"]), p)) }
        }
        func schritt(_ i: Int) {
            guard i < ereignisse.count else { fertig(); return }
            let (z, c, m, p) = ereignisse[i]
            druecke(w, z, c, m, echt: echt)
            DispatchQueue.main.asyncAfter(deadline: .now() + p) { schritt(i + 1) }
        }
        schritt(0)
    }

    private static func schreibe(_ obj: Any, _ ziel: String?) {
        guard let ziel else { return }
        let o: Any = JSONSerialization.isValidJSONObject(["x": obj]) ? obj : String(describing: obj)
        if let d = try? JSONSerialization.data(withJSONObject: ["ergebnis": o], options: [.prettyPrinted, .fragmentsAllowed]) {
            try? d.write(to: URL(fileURLWithPath: ziel))
        }
    }

    private static func ausfuehren(_ wc: DocumentWindowController, _ befehl: String, _ j: [String: Any]) {
        guard let w = wc.window else { return }
        let ziel = j["ziel"] as? String
        switch befehl {
        case "tasten":
            if j["echt"] as? Bool == true, !w.isKeyWindow { schreibe("echt braucht ein Schlüsselfenster (Bildschirm gesperrt?)", ziel); return }
            folge(w, j["folge"] as? [[String: Any]] ?? [], pause: (j["pause"] as? Double ?? 30) / 1000, echt: j["echt"] as? Bool ?? false) { if let ziel { schreibe("fertig", ziel) } }
        case "klick":
            let sel = j["selektor"] as? String ?? ""
            let dx = j["dx"] as? Double, dy = j["dy"] as? Double
            let code = "const e=document.querySelector(\(String(data: try! JSONSerialization.data(withJSONObject: sel, options: .fragmentsAllowed), encoding: .utf8)!)); if(!e) return null; const r=e.getBoundingClientRect(); return [r.left+\(dx.map { String($0) } ?? "r.width/2"), r.top+\(dy.map { String($0) } ?? "r.height/2")]"
            wc.seite.pruefJS(code) { v in
                guard let a = v as? [NSNumber], a.count == 2 else { schreibe("kein Element", ziel); return }
                let z = wc.seite.web.pageZoom
                let x = CGFloat(a[0].doubleValue) * z, y = CGFloat(a[1].doubleValue) * z
                let web = wc.seite.web
                let p = web.convert(web.isFlipped ? NSPoint(x: x, y: y) : NSPoint(x: x, y: web.bounds.height - y), to: nil)
                let m = mods(j["mods"])
                for typ in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                    if let e = NSEvent.mouseEvent(with: typ, location: p, modifierFlags: m, timestamp: ProcessInfo.processInfo.systemUptime,
                                                  windowNumber: w.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: typ == .leftMouseDown ? 1 : 0) {
                        w.sendEvent(e)
                    }
                }
                schreibe("geklickt", ziel)
            }
        case "js":
            wc.seite.pruefJS(j["code"] as? String ?? "return null") { v in schreibe(v ?? NSNull(), ziel) }
        case "modus":
            wc.setzeModus(quelle: j["quelle"] as? Bool ?? !wc.istQuelle)
        case "blattAntwort":
            // Blatt (NSAlert) mit Knopf n beantworten (0 = erster); die Knöpfe sind keine Unteransichten des Blatts
            if let s = w.attachedSheet { w.endSheet(s, returnCode: NSApplication.ModalResponse(rawValue: NSApplication.ModalResponse.alertFirstButtonReturn.rawValue + (j["knopf"] as? Int ?? 0))) }
            schreibe(["blatt": w.attachedSheet != nil], ziel)
        case "aktion":
            // Menüaktion nur auf diesem Fenster (die alte MaTex.aktion trifft jede Debug-Instanz)
            let sel = Selector(j["selektor"] as? String ?? "")
            let i = NSMenuItem(title: "", action: sel, keyEquivalent: "")
            schreibe(["kann": wc.responds(to: sel), "gueltig": wc.validateMenuItem(i)], ziel)
            if wc.responds(to: sel), wc.validateMenuItem(i) { _ = wc.perform(sel, with: i) }
        case "quelleCursor":
            // Cursor in der Quelle setzen und ihr die Tastatur geben (Prüfläufe: Tippen in der Quelle)
            let tv = wc.inhalt.quelle.tv
            let n = (tv.string as NSString).length
            tv.setSelectedRange(NSRange(location: min(n, j["pos"] as? Int ?? 0), length: 0))
            w.makeFirstResponder(tv)
            schreibe(["ok": w.firstResponder === tv], ziel)
        case "seitenleiste":
            wc.split.splitViewItems[0].isCollapsed = !(j["an"] as? Bool ?? false)
        case "aktivieren":
            // Nur für Prüfläufe bei gesperrtem Bildschirm: Fenster zum Schlüsselfenster machen (Tastatur, Fokus im Editor).
            w.makeKey()
            if !w.isKeyWindow, j["app"] as? Bool == true { NSApp.activate(ignoringOtherApps: true); w.makeKeyAndOrderFront(nil) }
            w.makeFirstResponder(wc.seite.web)
            schreibe(["key": w.isKeyWindow, "aktiv": NSApp.isActive], ziel)
        case "bild":
            // Fensterbild ohne Bildschirm (Bildschirm gesperrt → screencapture liefert nichts): WebKit-Schnappschuss plus
            // die sichtbaren AppKit-Teile (Seitenleiste, Quelle, Pille, Hinweise) darüber.
            guard let ziel, let inhaltView = w.contentView else { return }
            let web = wc.seite.web
            let cfg = WKSnapshotConfiguration()
            cfg.afterScreenUpdates = false   // Bildschirm gesperrt: es käme nie ein Bildschirm-Update
            let malen = { (webBild: NSImage?) in
                let b = inhaltView.bounds
                guard let rep = inhaltView.bitmapImageRepForCachingDisplay(in: b) else { return }
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
                (w.backgroundColor ?? .white).setFill(); b.fill()
                func zeichne(_ v: NSView) {
                    guard !v.isHidden, v.window != nil, let r = v.bitmapImageRepForCachingDisplay(in: v.bounds) else { return }
                    v.cacheDisplay(in: v.bounds, to: r)
                    r.draw(in: v.convert(v.bounds, to: inhaltView))
                }
                if !wc.split.splitViewItems[0].isCollapsed { zeichne(wc.gliederung.view) }
                if let webBild, !web.isHidden { webBild.draw(in: web.convert(web.bounds, to: inhaltView)) }
                for v in wc.inhalt.view.subviews where v !== web { zeichne(v) }
                NSGraphicsContext.restoreGraphicsState()
                if let d = rep.representation(using: .png, properties: [:]) { try? d.write(to: URL(fileURLWithPath: ziel)) }
            }
            if web.isHidden { malen(nil) } else { web.takeSnapshot(with: cfg) { img, _ in malen(img) } }
        case "zustand":
            func texte(_ v: NSView) -> [String] {
                var t: [String] = []
                if let f = v as? NSTextField, !f.stringValue.isEmpty { t.append(f.stringValue) }
                return t + v.subviews.flatMap(texte)
            }
            let z: [String: Any] = [
                "text": wc.dok.text, "bearbeitet": wc.dok.isDocumentEdited, "quelle": wc.istQuelle,
                "quelleText": wc.inhalt.quelle.tv.string, "editorDirty": wc.seite.dirty, "editorBereit": wc.seite.bereit,
                "geladenGleichBasis": wc.seite.geladenerText == wc.dok.abgleich.basisText,
                "kannRueckgaengig": wc.seite.web.kannRueckgaengig, "kannWiederholen": wc.seite.web.kannWiederholen,
                "fensterID": w.windowNumber, "webPID": wc.seite.webProzess, "istKey": w.isKeyWindow,
                "ersterResponder": String(describing: type(of: w.firstResponder as Any)),
                "hinweis": wc.inhalt.view.subviews.first { $0.identifier == NSUserInterfaceItemIdentifier("abgleichHinweis") }.map { texte($0).joined(separator: " ") } ?? NSNull(),
                "blatt": w.attachedSheet.map { s in (s.contentView.map(texte) ?? []).joined(separator: " | ") } ?? NSNull(),
            ]
            if let ziel, let d = try? JSONSerialization.data(withJSONObject: z, options: [.prettyPrinted]) { try? d.write(to: URL(fileURLWithPath: ziel)) }
        default: break
        }
    }
}
#endif

/// Misst die Öffnungszeit: vom Öffnen des Dokuments und vom Prozessstart bis zum gerenderten Text.
enum Zeitmessung {
    private static var ersteMeldung = true

    static func prozessStart() -> CFAbsoluteTime {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&mib, 4, &info, &size, nil, 0) == 0 else { return CFAbsoluteTimeGetCurrent() }
        let t = info.kp_proc.p_un.__p_starttime
        return Double(t.tv_sec) + Double(t.tv_usec) / 1e6 - kCFAbsoluteTimeIntervalSince1970
    }

    /// Zwischenmarke (nur Debug, nur mit MATEX_ZEIT): ms seit Prozessstart, für die Aufteilung des ersten Fensters.
    static func marke(_ name: String) {
        #if DEBUG
        guard let pfad = ProcessInfo.processInfo.environment["MATEX_ZEIT"] else { return }
        let zeile = String(format: "MARKE %@ %.0f ms", name, (CFAbsoluteTimeGetCurrent() - prozessStart()) * 1000)
        if let h = FileHandle(forWritingAtPath: pfad) ?? { FileManager.default.createFile(atPath: pfad, contents: nil); return FileHandle(forWritingAtPath: pfad) }() {
            h.seekToEndOfFile(); h.write((zeile + "\n").data(using: .utf8)!); try? h.close()
        }
        #endif
    }

    static func melde(datei: String, jsMs: Double, geoeffnet: CFAbsoluteTime) {
        #if DEBUG
        let jetzt = CFAbsoluteTimeGetCurrent()
        let oeffnen = (jetzt - geoeffnet) * 1000
        let prozess = (jetzt - prozessStart()) * 1000
        let zeile = String(format: "MATEX-ZEIT %@ | Dokument->Text %.0f ms (JS %.1f ms)%@",
                           (datei as NSString).lastPathComponent, oeffnen, jsMs, ersteMeldung ? String(format: " | Prozessstart->Text %.0f ms", prozess) : "")
        ersteMeldung = false
        NSLog("%@", zeile)
        if let pfad = ProcessInfo.processInfo.environment["MATEX_ZEIT"] {
            if let h = FileHandle(forWritingAtPath: pfad) ?? { FileManager.default.createFile(atPath: pfad, contents: nil); return FileHandle(forWritingAtPath: pfad) }() {
                h.seekToEndOfFile(); h.write((zeile + "\n").data(using: .utf8)!); try? h.close()
            }
        }
        #endif
    }
}

// MARK: Absturz-Sicherung (Abschluss-Durchsicht)

extension DocumentWindowController {
    /// Ungesicherten Stand höchstens alle 2 s auf die Platte (Wiederherstellung); sauber → Eintrag löschen.
    func wiederherstellungPlanen() {
        guard wiederBereit, wiederUhr == nil else { return }
        let w = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.wiederUhr = nil
            guard let p = self.dok.fileURL?.path else { return }
            if self.dok.text == self.dok.abgleich.basisText { self.wieder.loesche(pfad: p); return }
            try? self.wieder.sichern(.init(pfad: p, basis: self.dok.abgleich.basisText, basisPruefsumme: self.dok.abgleich.stand?.pruefsumme,
                                           zeit: Date(), text: self.dok.text))
        }
        wiederUhr = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 2, execute: w)
    }

    func wiederherstellungLoeschen() {
        wiederUhr?.cancel(); wiederUhr = nil
        if wiederBereit, let p = dok.fileURL?.path { wieder.loesche(pfad: p) }
    }

    /// Nach dem ersten Zeichnen: liegt für diese Datei ein Stand aus einer abgestürzten Sitzung, anbieten.
    func wiederherstellungAnbieten() {
        guard let p = dok.fileURL?.path, let e = wieder.lies(pfad: p), let w = window else { wiederBereit = true; return }
        guard let (t, konflikt) = Wiederherstellung.wiederherzustellen(e, jetzt: dok.text) else { wieder.loesche(pfad: p); wiederBereit = true; return }
        let a = NSAlert()
        a.messageText = "Ungesicherten Stand wiederherstellen?"
        let f = DateFormatter(); f.locale = Locale(identifier: "de_DE"); f.dateFormat = "d. MMMM 'um' HH:mm"
        let zeit = f.string(from: e.zeit)
        a.informativeText = "MaTex wurde am \(zeit) beendet, ohne diese Änderungen zu sichern."
            + (konflikt ? " Die Datei wurde seither auch anderswo geändert; der wiederhergestellte Stand ersetzt diese Änderungen an denselben Stellen." : "")
            + " Nach dem Wiederherstellen ist der Text ungesichert, bis du ihn sicherst."
        a.addButton(withTitle: "Wiederherstellen")
        a.addButton(withTitle: "Verwerfen")
        a.beginSheetModal(for: w) { [weak self] antwort in
            guard let self else { return }
            self.wiederBereit = true
            guard antwort == .alertFirstButtonReturn else { self.wieder.loesche(pfad: p); return }
            self.dok.text = t; self.dok.textGeneration += 1
            if self.istQuelle {
                self.inhalt.quelle.setzeText(t)
                self.dok.updateChangeCount(.changeDone)
            } else {
                self.seite.extern(text: t, basis: self.basis, lokalBearbeitet: true, historie: true) { [weak self] _ in
                    guard let self else { return }
                    self.bearbeitetAbgleichen()
                    if !self.dok.isDocumentEdited { self.dok.updateChangeCount(.changeDone) }
                }
            }
        }
    }
}
