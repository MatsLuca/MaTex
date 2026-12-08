import AppKit

/// Ein Markdown-Dokument. Hält den Text, beobachtet die Datei auf der Platte und gleicht Änderungen von außen ab:
/// sauber → übernehmen, ungespeichert → Drei-Wege-Merge, Konflikt → Banner (Etappe 1B, `DokumentAbgleich`).
final class MarkdownDocument: NSDocument {
    var text = ""
    /// Steigt bei jeder Änderung von `text`, die nicht aus dem Editor kommt (Merge, Übernehmen, Banner, Wechsel). Ein
    /// Abholen, das davor angefordert wurde, darf `text` nicht mehr setzen (Abschluss-Durchsicht).
    var textGeneration = 0
    /// Woher ein Text von außen kommt (Etappe 4: das Fenster bringt ihn je nachdem minimal oder als Rückgängig-Schritt ein).
    enum ExternArt { case gelesen, vonAussen(stellen: Int, alt: String), banner }
    /// Wird gerufen, wenn der Text von außen ersetzt wurde (Platte, Zurücksetzen, „Extern übernehmen“), nicht beim Tippen.
    var onExtern: ((ExternArt) -> Void)?
    let geoeffnetUm = CFAbsoluteTimeGetCurrent()
    /// Basis, gesehen, Stand, BOM und offener Konflikt.
    private(set) var abgleich = DokumentAbgleich()
    private var beobachter: DateiBeobachter?
    private var aktiv = false
    /// Etappe 2: holt den letzten Stand aus dem Editor (`flushMarkdown`) vor Abgleich, Sichern und Schließen, damit kein
    /// Anschlag fehlt. `zumSichern`: `weiter(false)` heißt dann „nicht schreiben“ (Schreib-Prüfer hat abgelehnt).
    var editorAbholen: ((_ zumSichern: Bool, _ weiter: @escaping (Bool) -> Void) -> Void)?
    /// Nach gelungenem Schreiben an die eigene Adresse: der geschriebene Text (für `EditorApp.saved`).
    var onGesichert: ((String) -> Void)?
    private var abgeholt = false

    override class var autosavesInPlace: Bool { false }
    override class func canConcurrentlyReadDocuments(ofType typeName: String) -> Bool { false }

    static func dekodiere(_ data: Data) -> String { DokumentAbgleich.dekodiere(data).text }

    private var fenster: DocumentWindowController? { windowControllers.first as? DocumentWindowController }

    /// Neue Adresse (erstes Sichern, Umbenennen, Verschieben, Sichern unter): Beobachter und Bild-Basis nachziehen.
    override var fileURL: URL? {
        didSet {
            guard aktiv, fileURL != oldValue else { return }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.aktiv else { return }
                self.beobachten()
                self.aufFenster { $0.adresseGeaendert() }
            }
        }
    }

    override func read(from data: Data, ofType typeName: String) throws {
        let neu = abgleich.geladen(data, aenderung: fileModificationDate ?? Date())
        aufFenster { $0.konfliktAusblenden() }
        guard neu != text else { return }
        text = neu; textGeneration += 1
        onExtern?(.gelesen)
    }

    override func data(ofType typeName: String) throws -> Data {
        // Verlustbehaftet gelesen oder nicht in der Dateikodierung darstellbar: nicht schreiben, Grund zeigen
        if let grund = abgleich.schreibSperre(text) {
            throw NSError(domain: NSCocoaErrorDomain, code: NSFileWriteInapplicableStringEncodingError,
                          userInfo: [NSLocalizedDescriptionKey: "MaTex sichert diese Datei nicht.", NSLocalizedRecoverySuggestionErrorKey: grund])
        }
        let d = abgleich.kodiere(text)
        abgleich.vormerken(text: text, data: d)   // Basis erst nach gelungenem Schreiben (save(to:))
        return d
    }

    override func save(to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType, completionHandler: @escaping (Error?) -> Void) {
        super.save(to: url, ofType: typeName, for: saveOperation) { [weak self] fehler in
            if let self {
                // Nur Schreiben an die eigene Adresse macht den Stand zur Basis; „Kopie sichern“ und Autosave anderswo nicht.
                let eigene: [NSDocument.SaveOperationType] = [.saveOperation, .saveAsOperation, .autosaveInPlaceOperation]
                let ok = fehler == nil && eigene.contains(saveOperation)
                self.abgleich.schreibenBeendet(erfolg: ok, aenderung: self.fileModificationDate ?? Date())
                if fehler != nil { self.log("Sichern fehlgeschlagen, Basis bleibt") }
                if ok { self.onGesichert?(self.abgleich.basisText) }
            }
            completionHandler(fehler)
        }
    }

    /// Letzte Sperre direkt vor dem Schreiben: Zwischen `save(withDelegate:…)` und hier kann ein Blatt offen gewesen sein
    /// („Trotzdem sichern?“), in dem eine externe Änderung kam. Deshalb hier erneut prüfen; offener Konflikt → nicht schreiben.
    override func writeSafely(to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType) throws {
        let eigene: [NSDocument.SaveOperationType] = [.saveOperation, .saveAsOperation, .autosaveInPlaceOperation]
        if eigene.contains(saveOperation), let f = fileURL, f.standardizedFileURL.path == url.standardizedFileURL.path {
            try sperreVorDemSchreiben(url)
        }
        try super.writeSafely(to: url, ofType: typeName, for: saveOperation)
    }

    /// Platte prüfen (mergt ggf. noch); ist danach ein Konflikt offen, mit „abgebrochen“ werfen (kein Fehlerdialog).
    func sperreVorDemSchreiben(_ url: URL) throws {
        let (e, erlaubt) = abgleich.vorSichern(platte: DateiStand.lies(url), lokal: text)
        anwenden(e, vorSichern: true)
        guard erlaubt else {
            NSSound.beep()
            aufFenster { $0.konfliktHervorheben() }
            log("Schreiben gesperrt: Konflikt offen")
            throw NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)
        }
    }

    /// Pre-Save-Schutz: vor jedem Sichern (⌘S, Sichern beim Schließen/Beenden) die Platte synchron prüfen.
    /// Geändert → erst mergen; offener Konflikt → nicht schreiben, Banner zeigen.
    override func save(withDelegate delegate: Any?, didSave didSaveSelector: Selector?, contextInfo: UnsafeMutableRawPointer?) {
        if let hol = editorAbholen, !abgeholt {
            hol(true) { [weak self] weiter in
                guard let self else { return }
                guard weiter else { NSSound.beep(); Self.melde(delegate, didSaveSelector, self, false, contextInfo); return }
                self.abgeholt = true
                self.save(withDelegate: delegate, didSave: didSaveSelector, contextInfo: contextInfo)
                self.abgeholt = false
            }
            return
        }
        if let url = fileURL {
            let (e, erlaubt) = abgleich.vorSichern(platte: DateiStand.lies(url), lokal: text)
            anwenden(e, vorSichern: true)
            guard erlaubt else {
                NSSound.beep()
                aufFenster { $0.konfliktHervorheben() }
                Self.melde(delegate, didSaveSelector, self, false, contextInfo)
                return
            }
        }
        super.save(withDelegate: delegate, didSave: didSaveSelector, contextInfo: contextInfo)
    }

    /// „Sichern unter …“ geht nicht über save(withDelegate:): auch hier zuerst den Editor-Stand holen.
    override func saveAs(_ sender: Any?) {
        guard let hol = editorAbholen else { return super.saveAs(sender) }
        hol(true) { [weak self] weiter in
            guard let self else { return }
            if weiter { self.sichernUnterOhneAbholen(sender) } else { NSSound.beep() }
        }
    }
    private func sichernUnterOhneAbholen(_ sender: Any?) { abgeholt = true; super.saveAs(sender); abgeholt = false }

    /// Schließen (⌘W, Beenden): erst den Editor-Stand holen, damit „bearbeitet“ stimmt und nichts Ungesichertes still verschwindet.
    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?, contextInfo: UnsafeMutableRawPointer?) {
        if let hol = editorAbholen, !abgeholt {
            hol(false) { [weak self] _ in
                guard let self else { return }
                self.abgeholt = true
                self.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
                self.abgeholt = false
            }
            return
        }
        super.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
    }

    /// Ruft den NSDocument-Delegate-Selektor `document:didSave:contextInfo:`.
    private static func melde(_ delegate: Any?, _ sel: Selector?, _ dok: NSDocument, _ ok: Bool, _ ctx: UnsafeMutableRawPointer?) {
        guard let d = delegate as? NSObject, let sel, d.responds(to: sel) else { return }
        typealias F = @convention(c) (NSObject, Selector, NSDocument, Bool, UnsafeMutableRawPointer?) -> Void
        unsafeBitCast(d.method(for: sel), to: F.self)(d, sel, dok, ok, ctx)
    }

    override func makeWindowControllers() {
        aktiv = true
        addWindowController(DocumentWindowController(dokument: self))
        beobachten()
        #if DEBUG
        PruefHilfe.einrichten()
        #endif
    }

    override func close() {
        aktiv = false
        beobachter?.stop(); beobachter = nil
        super.close()
    }

    // MARK: Platte beobachten

    func beobachten() {
        beobachter?.stop(); beobachter = nil
        guard let url = fileURL else { return }
        // Entprellung: 60 ms bei sauberem, 250 ms bei ungespeichertem Dokument (bündelt schnelle Agenten-Edits).
        beobachter = DateiBeobachter(url: url, verzoegerung: { [weak self] in self?.isDocumentEdited == true ? 0.25 : 0.06 }) { [weak self] in self?.plattePruefen() }
    }

    func plattePruefen() {
        guard let url = fileURL else { return }
        // Während einer Texteingabe mit Zwischenstand (Akzent, IME, Diktat) weder abholen noch patchen: kurz später erneut.
        // Durchsicht R1: auch vor dem Abholen und unabhängig von „bearbeitet“ – sonst änderte ein zweiter Agenten-Schreibvorgang
        // das Dokument unter der laufenden Komposition.
        if fenster.map({ f in MainActor.assumeIsolated { f.eingabeLaeuft } }) == true {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.plattePruefen() }
            return
        }
        // Editor zuerst abholen: der Abgleich soll mit dem echten lokalen Stand rechnen (Etappe 2).
        if let hol = editorAbholen, !abgeholt {
            hol(false) { [weak self] _ in
                guard let self else { return }
                self.abgeholt = true
                self.plattePruefen()
                self.abgeholt = false
            }
            return
        }
        // Auch ohne Änderungsmarke zählt ein Text, der von der Basis abweicht, als lokal geändert (nie still verwerfen).
        let e = abgleich.plattePruefen(platte: DateiStand.lies(url), lokal: text, bearbeitet: isDocumentEdited || text != abgleich.basisText)
        anwenden(e, vorSichern: false)
    }

    private func aufFenster(_ f: @MainActor (DocumentWindowController) -> Void) {
        guard let w = fenster else { return }
        MainActor.assumeIsolated { f(w) }
    }

    private func anwenden(_ e: DokumentAbgleich.Ergebnis, vorSichern: Bool) {
        switch e {
        case .nichts:
            break
        case .nachgezogen(let d):
            fileModificationDate = d
        case .uebernehmen(let t, let d):
            fileModificationDate = d
            if isDocumentEdited { updateChangeCount(.changeCleared) }
            if t != text {
                // Etappe 4: Rückgängig bleibt – die Quelle verschiebt ihre Schritte, der Editor legt seine über die Änderung
                let stellen = TextAenderung.zwischen(text, t).count
                let alt = text
                aufFenster { $0.inhalt.quelle.gruppeSchliessen() }
                text = t; textGeneration += 1
                onExtern?(.vonAussen(stellen: stellen, alt: alt))
            }
            log("übernommen (sauber)")
        case .gemergt(let t, let stellen, let d):
            fileModificationDate = d
            let alt = text
            aufFenster { $0.inhalt.quelle.gruppeSchliessen() }   // laufende Tipp-Gruppe schließen, bevor gepatcht wird
            text = t; textGeneration += 1
            // Etappe 4: Quelle verschiebt ihre Rückgängig-Schritte, der Editor übernimmt minimal (addToHistory: false)
            aufFenster { $0.externGemergt(alt: alt, neu: t, stellen: stellen) }
            if t == abgleich.basisText { updateChangeCount(.changeCleared) } else if !isDocumentEdited { updateChangeCount(.changeDone) }
            log("gemergt, \(stellen) Stellen\(vorSichern ? " (vor dem Sichern)" : ""), bearbeitet=\(isDocumentEdited)")
        case .konflikt(let n):
            aufFenster { $0.zeigeKonflikt(anzahl: n) }
            log("Konflikt, \(n) Stellen")
        case .konfliktErledigt:
            if let d = abgleich.stand?.aenderung { fileModificationDate = d }
        }
        if abgleich.konflikt == nil { aufFenster { $0.konfliktAusblenden() } }
    }

    // MARK: Banner-Entscheidungen

    /// „Extern übernehmen“ als ein rückgängig machbarer Schritt: ⌘Z holt die eigene Fassung zurück (dann wieder „bearbeitet“);
    /// die älteren Tipp-Schritte passen danach wieder, weil der Text exakt derselbe ist.
    func externUebernehmen() {
        let mein = text
        guard let (t, d) = abgleich.externUebernehmen() else { return }
        fileModificationDate = d
        // Etappe 4: im Editor ist „Extern übernehmen“ ein Schritt seines eigenen Verlaufs (⌘Z holt die eigene Fassung zurück)
        if let f = fenster, MainActor.assumeIsolated({ !f.istQuelle }) {
            text = t; textGeneration += 1
            onExtern?(.banner)
            updateChangeCount(.changeCleared)
            aufFenster { $0.konfliktAusblenden() }
            log("Konflikt: extern übernommen (Editor)")
            return
        }
        aufFenster { $0.inhalt.quelle.gruppeSchliessen() }
        text = t; textGeneration += 1
        onExtern?(.banner)
        aufFenster { $0.inhalt.quelle.setzeText(t) }   // Quelltext muss zum Undo-Stapel passen, auch in der Ansicht
        // Eigene oberste Undo-Gruppe, synchron geschlossen: NSDocument zählt sie sofort als Änderung, danach gilt das
        // Dokument als gesichert (Platte = Text). Rückgängig macht es dann wieder „bearbeitet“, Wiederholen wieder sauber.
        if let um = undoManager {
            let oben = um.groupingLevel == 0
            let proEreignis = um.groupsByEvent
            if oben { um.groupsByEvent = false }
            um.beginUndoGrouping()
            um.registerUndo(withTarget: self) { dok in dok.textTauschen(mein, zurueck: t) }
            um.setActionName("Extern übernehmen")
            um.endUndoGrouping()
            if oben { um.groupsByEvent = proEreignis }
            if !oben {
                // Mitten in einer offenen Gruppe: erst nach deren Schließen als gesichert markieren.
                var b: NSObjectProtocol?
                b = NotificationCenter.default.addObserver(forName: .NSUndoManagerDidCloseUndoGroup, object: um, queue: .main) { [weak self] _ in
                    if let b { NotificationCenter.default.removeObserver(b) }
                    DispatchQueue.main.async { if let self, self.text == self.abgleich.basisText { self.updateChangeCount(.changeCleared) } }
                }
            }
        }
        updateChangeCount(.changeCleared)
        aufFenster { $0.konfliktAusblenden() }
        log("Konflikt: extern übernommen")
    }

    /// Rückgängig/Wiederholen von „Extern übernehmen“: Text tauschen und den Gegenschritt anmelden.
    private func textTauschen(_ neu: String, zurueck alt: String) {
        aufFenster { $0.inhalt.quelle.gruppeSchliessen() }
        undoManager?.registerUndo(withTarget: self) { dok in dok.textTauschen(alt, zurueck: neu) }
        undoManager?.setActionName("Extern übernehmen")
        text = neu; textGeneration += 1
        onExtern?(.banner)
        aufFenster { $0.inhalt.quelle.setzeText(neu) }
    }

    /// Undo-Stapel leeren, vorher eine laufende Tipp-Gruppe des Quelltexts schließen.
    private func undoVerwerfen() {
        aufFenster { $0.inhalt.quelle.undoLeeren() }
        undoManager?.removeAllActions()
    }

    /// Etappe 4, „Behalten“: Der Nutzer hat diese externe Stelle gesehen.
    func gesehenNachziehen(_ t: String) { abgleich.gesehenNachziehen(t) }

    func meineBehalten() {
        guard let d = abgleich.meineBehalten() else { return }
        fileModificationDate = d   // sonst fragte NSDocument beim Sichern „von anderem Programm geändert“
        aufFenster { $0.konfliktAusblenden() }
        log("Konflikt: meine behalten")
    }

    var externerKonfliktText: String? { abgleich.konflikt?.externText }

    /// Dieses Fenster zeigt jetzt eine andere Datei (Link zwischen Markdown-Dateien).
    func wechsle(zu url: URL, data: Data, stand neu: DateiStand) {
        fileURL = url
        fileModificationDate = neu.aenderung
        undoVerwerfen()
        text = abgleich.geladen(data, aenderung: neu.aenderung); textGeneration += 1
        aufFenster { $0.konfliktAusblenden() }
        beobachten()
        windowControllers.forEach { $0.synchronizeWindowTitleWithDocumentName() }
    }

    private func log(_ s: String) {
        #if DEBUG
        NSLog("MATEX-ABGLEICH %@ | %@", (fileURL?.lastPathComponent ?? "?"), s)
        #endif
    }
}

/// Beobachtet eine Datei: DispatchSource auf der Datei (fängt Schreiben) plus ein ruhiger Takt, der auch atomisches
/// Ersetzen (neuer Inode, Datei kurz weg) und Ereignisse verpasste Fälle auffängt.
final class DateiBeobachter {
    private let url: URL
    private let aktion: () -> Void
    private let verzoegerung: () -> TimeInterval
    private var quelle: DispatchSourceFileSystemObject?
    private var takt: DispatchSourceTimer?
    private var letzterStempel: (Int, Date)?
    private var entprellen: DispatchWorkItem?

    init(url: URL, verzoegerung: @escaping () -> TimeInterval = { 0.06 }, aktion: @escaping () -> Void) {
        self.url = url; self.aktion = aktion; self.verzoegerung = verzoegerung
        oeffneQuelle()
        let t = DispatchSource.makeTimerSource(queue: .main)
        t.schedule(deadline: .now() + 1, repeating: 1.0)
        t.setEventHandler { [weak self] in self?.takten() }
        t.resume()
        takt = t
    }

    func stop() {
        quelle?.cancel(); quelle = nil
        takt?.cancel(); takt = nil
        entprellen?.cancel()
    }

    private func oeffneQuelle() {
        quelle?.cancel(); quelle = nil
        let fd = open(url.path, O_EVTONLY)
        guard fd >= 0 else { return }   // Datei gerade weg: der Takt versucht es erneut
        let q = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .extend, .delete, .rename, .attrib, .link], queue: .main)
        q.setEventHandler { [weak self, weak q] in
            guard let self, let q else { return }
            if !q.data.intersection([.delete, .rename, .link]).isEmpty {
                // Ersetzt: Quelle neu an die neue Datei hängen.
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in self?.oeffneQuelle() }
            }
            self.ausloesen()
        }
        q.setCancelHandler { close(fd) }
        q.resume()
        quelle = q
    }

    private func ausloesen() {
        entprellen?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.aktion() }
        entprellen = w
        DispatchQueue.main.asyncAfter(deadline: .now() + verzoegerung(), execute: w)
    }

    private func takten() {
        if quelle == nil { oeffneQuelle() }
        var u = url; u.removeAllCachedResourceValues()   // sonst liefert NSURL zwischengespeicherte Werte
        let v = try? u.resourceValues(forKeys: [.fileSizeKey, .contentModificationDateKey])
        let st = (v?.fileSize ?? -1, v?.contentModificationDate ?? .distantPast)
        if let l = letzterStempel, l == st { return }
        letzterStempel = st
        ausloesen()
    }
}
