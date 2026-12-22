import AppKit

// Etappe 1B: Anzeige des Abgleichs mit der Platte im Fenster — ruhiger Hinweis nach einem Merge, nicht blockierendes
// Konflikt-Banner (Extern übernehmen / Meine behalten / Unterschied ansehen) und das Unterschied-Fenster.

/// Banner oben im Inhalt: kein Dialog, Tippen geht weiter.
final class KonfliktBanner: NSVisualEffectView {
    static let kennung = NSUserInterfaceItemIdentifier("konfliktBanner")
    let zeile = NSTextField(labelWithString: "")

    init(ziel: AnyObject) {
        super.init(frame: .zero)
        identifier = Self.kennung
        material = .popover
        blendingMode = .withinWindow
        state = .active
        wantsLayer = true
        layer?.cornerRadius = 10
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.systemOrange.withAlphaComponent(0.55).cgColor
        let bild = NSImageView(image: NSImage(systemSymbolName: "exclamationmark.triangle.fill", accessibilityDescription: "Konflikt") ?? NSImage())
        bild.contentTintColor = .systemOrange
        zeile.font = .systemFont(ofSize: 12.5)
        zeile.lineBreakMode = .byTruncatingTail
        zeile.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        func knopf(_ titel: String, _ sel: Selector) -> NSButton {
            let b = NSButton(title: titel, target: ziel, action: sel)
            b.bezelStyle = .rounded; b.controlSize = .small; b.font = .systemFont(ofSize: 12)
            return b
        }
        let uebernehmen = knopf("Extern übernehmen", #selector(DocumentWindowController.konfliktExternUebernehmen(_:)))
        let behalten = knopf("Meine behalten", #selector(DocumentWindowController.konfliktMeineBehalten(_:)))
        let ansehen = knopf("Unterschied ansehen", #selector(DocumentWindowController.konfliktUnterschied(_:)))
        let stapel = NSStackView(views: [bild, zeile, ansehen, behalten, uebernehmen])
        stapel.orientation = .horizontal
        stapel.spacing = 8
        stapel.edgeInsets = NSEdgeInsets(top: 7, left: 12, bottom: 7, right: 10)
        stapel.setCustomSpacing(14, after: zeile)
        stapel.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stapel)
        NSLayoutConstraint.activate([
            stapel.leadingAnchor.constraint(equalTo: leadingAnchor), stapel.trailingAnchor.constraint(equalTo: trailingAnchor),
            stapel.topAnchor.constraint(equalTo: topAnchor), stapel.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        setAccessibilityRole(.group)
        setAccessibilityLabel("Konflikt mit externer Änderung")
    }
    required init?(coder: NSCoder) { fatalError() }

    func setze(anzahl n: Int) {
        zeile.stringValue = "Außen geändert – Konflikt mit deinen Änderungen\(n > 1 ? " (\(n) Stellen)" : "")"
        toolTip = "Die Datei wurde außerhalb von Matex geändert; \(n == 1 ? "eine Stelle überschneidet" : "\(n) Stellen überschneiden") sich mit deinen ungespeicherten Änderungen. Nichts wurde überschrieben."
    }
}

@MainActor
extension DocumentWindowController {
    private static var unterschiedFenster: [ObjectIdentifier: NSWindow] = [:]

    private var banner: KonfliktBanner? {
        inhalt.view.subviews.first { $0.identifier == KonfliktBanner.kennung } as? KonfliktBanner
    }

    /// Läuft gerade eine Eingabe mit Zwischenstand (Akzent-Popup, IME, Diktat)? Dann nicht patchen. Im Editor meldet JS die
    /// Komposition (Ergänzung C10), in der Quelle zählt die markierte Eingabe der NSTextView.
    var eingabeLaeuft: Bool { istQuelle ? inhalt.quelle.tv.hasMarkedText() : seite.eingabeLaeuft }

    private var linkBasis: String { LinkRouter.basis(ordner: (dok.fileURL ?? URL(fileURLWithPath: "/")).deletingLastPathComponent()) }

    /// Ungespeichert + konfliktfrei vereint: Quelltext stellenweise patchen (Cursor, Auswahl, Lesestelle und Rückgängig
    /// bleiben), im Editor minimal übernehmen (Etappe 4: applyExternal mit addToHistory: false), ruhiger Hinweis.
    func externGemergt(alt: String, neu: String, stellen: Int) {
        let q = inhalt.quelle
        if q.tv.string == alt || istQuelle { q.patche(neu) }
        if !istQuelle { editorExtern(neu, lokalBearbeitet: true) } else { editorImHintergrund(alt: alt, neu: neu) }
        if stellen > 0 { zeigeHinweis(stellenHinweis(stellen)) }
    }

    // MARK: Behalten / Zurücknehmen (Etappe 4)

    /// Markierungen für den lokalen Text `lokal` aus gesehen → Platte berechnen und merken.
    func reviewBerechnen(lokal: String) -> [ReviewHunk] {
        let g = dok.abgleich.gesehenText, b = dok.abgleich.basisText
        let h = ReviewHunks.berechne(gesehen: g, basis: b, lokal: lokal)
        reviewStand = h.isEmpty ? nil : (h, g, b)
        return h
    }

    /// Knopf im Editor: „Behalten“ zieht `gesehen` an dieser Stelle nach; „Zurücknehmen“ hat der Editor schon als normale
    /// Bearbeitung ausgeführt. Danach (gebündelt) mit dem abgeholten Stand neu markieren.
    func reviewAktion(hunk id: String, aktion: String) {
        if aktion == "behalten", let st = reviewStand, let h = st.hunks.first(where: { $0.id == id }),
           dok.abgleich.gesehenText == st.gesehen, dok.abgleich.basisText == st.basis {
            let neu = ReviewHunks.behalten(h, gesehen: st.gesehen, basis: st.basis)
            dok.gesehenNachziehen(neu)
            reviewStand = (st.hunks.filter { $0.id != id }, neu, st.basis)
        }
        reviewUhr?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self, !self.istQuelle else { return }
            self.abholen(zumSichern: false) { [weak self] _ in
                guard let self else { return }
                self.seite.setReview(self.reviewBerechnen(lokal: self.dok.text).map(\.alsJS))
            }
        }
        reviewUhr = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.12, execute: w)
    }

    func zeigeKonflikt(anzahl n: Int) {
        let b = banner ?? {
            let b = KonfliktBanner(ziel: self)
            b.translatesAutoresizingMaskIntoConstraints = false
            inhalt.view.addSubview(b)
            let g = inhalt.view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                b.centerXAnchor.constraint(equalTo: inhalt.view.centerXAnchor),
                b.topAnchor.constraint(equalTo: g.topAnchor, constant: 10),
                b.leadingAnchor.constraint(greaterThanOrEqualTo: inhalt.view.leadingAnchor, constant: 12),
                b.trailingAnchor.constraint(lessThanOrEqualTo: inhalt.view.trailingAnchor, constant: -12),
            ])
            return b
        }()
        b.setze(anzahl: n)
        b.isHidden = false
    }

    func konfliktAusblenden() {
        banner?.removeFromSuperview()
        if let w = Self.unterschiedFenster.removeValue(forKey: ObjectIdentifier(self)) { w.close() }
    }

    /// Sichern trotz offenem Konflikt versucht: Banner kurz aufleuchten lassen.
    func konfliktHervorheben() {
        guard let b = banner else { return }
        NSAnimationContext.runAnimationGroup({ c in c.duration = 0.12; b.animator().alphaValue = 0.35 }) {
            NSAnimationContext.runAnimationGroup { c in c.duration = 0.25; b.animator().alphaValue = 1 }
        }
    }

    @objc func konfliktExternUebernehmen(_ s: Any?) { dok.externUebernehmen() }
    @objc func konfliktMeineBehalten(_ s: Any?) { dok.meineBehalten() }

    /// Zeilen-Unterschied „meine Fassung“ ↔ „Datei auf der Platte“ in einem eigenen, nicht modalen Fenster.
    @objc func konfliktUnterschied(_ s: Any?) {
        guard let extern = dok.externerKonfliktText else { return }
        let schluessel = ObjectIdentifier(self)
        Self.unterschiedFenster[schluessel]?.close()
        let w = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 720, height: 520), styleMask: [.titled, .closable, .resizable, .utilityWindow],
                        backing: .buffered, defer: false)
        w.title = "Unterschied – \(dok.displayName ?? "")"
        w.isReleasedWhenClosed = false
        w.hidesOnDeactivate = false
        let scroll = NSTextView.scrollableTextView()
        let tv = scroll.documentView as! NSTextView
        tv.isEditable = false
        tv.textContainerInset = NSSize(width: 12, height: 10)
        tv.textStorage?.setAttributedString(Self.unterschiedText(meine: dok.text, extern: extern))
        w.contentView = scroll
        if let f = window?.frame { w.setFrameTopLeftPoint(NSPoint(x: f.midX - 360, y: f.maxY - 60)) } else { w.center() }
        Self.unterschiedFenster[schluessel] = w
        w.makeKeyAndOrderFront(nil)
    }

    /// Nur geänderte Zeilen mit je zwei Zeilen Umfeld; − = nur bei dir, + = nur auf der Platte.
    static func unterschiedText(meine: String, extern: String) -> NSAttributedString {
        let schrift = NSFont.monospacedSystemFont(ofSize: 12, weight: .regular)
        let aus = NSMutableAttributedString(string: "−  nur in deiner Fassung (ungespeichert)\n+  nur in der Datei auf der Platte\n\n",
                                            attributes: [.font: NSFont.systemFont(ofSize: 12, weight: .medium), .foregroundColor: NSColor.secondaryLabelColor])
        let zeilen = DreiWegeMerge.zeilenDiff(meine, extern)
        let geaendert = zeilen.indices.filter { zeilen[$0].0 != .gleich }
        var zeigen = Set<Int>()
        for i in geaendert { for j in max(0, i - 2)...min(zeilen.count - 1, i + 2) { zeigen.insert(j) } }
        var letzte = -1
        for i in zeigen.sorted() {
            if letzte >= 0, i > letzte + 1 { aus.append(NSAttributedString(string: "   …\n", attributes: [.font: schrift, .foregroundColor: NSColor.tertiaryLabelColor])) }
            letzte = i
            let (art, z) = zeilen[i]
            var t = z.trimmingCharacters(in: .newlines)
            let (zeichen, farbe, grund): (String, NSColor, NSColor?) = switch art {
            case .gleich: ("   ", .secondaryLabelColor, nil)
            case .nurA: ("−  ", .labelColor, NSColor.systemRed.withAlphaComponent(0.14))
            case .nurB: ("+  ", .labelColor, NSColor.systemGreen.withAlphaComponent(0.16))
            }
            t = zeichen + t + "\n"
            var attr: [NSAttributedString.Key: Any] = [.font: schrift, .foregroundColor: farbe]
            if let grund { attr[.backgroundColor] = grund }
            aus.append(NSAttributedString(string: t, attributes: attr))
        }
        if geaendert.isEmpty { aus.append(NSAttributedString(string: "Kein Unterschied.\n", attributes: [.font: schrift])) }
        return aus
    }

    /// Ruhiger Hinweis oben, verschwindet nach 2,5 s.
    func zeigeHinweis(_ text: String) {
        let kennung = NSUserInterfaceItemIdentifier("abgleichHinweis")
        inhalt.view.subviews.filter { $0.identifier == kennung }.forEach { $0.removeFromSuperview() }
        let h = NSVisualEffectView()
        h.identifier = kennung
        h.material = .popover; h.blendingMode = .withinWindow; h.state = .active
        h.wantsLayer = true; h.layer?.cornerRadius = 8
        let l = NSTextField(labelWithString: text)
        l.font = .systemFont(ofSize: 12); l.textColor = .secondaryLabelColor
        l.translatesAutoresizingMaskIntoConstraints = false
        h.addSubview(l)
        h.translatesAutoresizingMaskIntoConstraints = false
        inhalt.view.addSubview(h)
        let g = inhalt.view.safeAreaLayoutGuide
        // Unten: oben lägen Tabellenleiste, Suchleiste und Banner. Ist die Werkzeugpille gerade da, darüber.
        let abstand: CGFloat = inhalt.pille.isHidden ? 22 : 80
        NSLayoutConstraint.activate([
            l.leadingAnchor.constraint(equalTo: h.leadingAnchor, constant: 12), l.trailingAnchor.constraint(equalTo: h.trailingAnchor, constant: -12),
            l.topAnchor.constraint(equalTo: h.topAnchor, constant: 5), l.bottomAnchor.constraint(equalTo: h.bottomAnchor, constant: -5),
            h.centerXAnchor.constraint(equalTo: inhalt.view.centerXAnchor), h.bottomAnchor.constraint(equalTo: g.bottomAnchor, constant: -abstand),
        ])
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak h] in
            guard let h else { return }
            NSAnimationContext.runAnimationGroup({ c in c.duration = 0.4; h.animator().alphaValue = 0 }) { h.removeFromSuperview() }
        }
    }
}

#if DEBUG
/// Prüfhilfe (nur Debug) für den Live-Test von 1B: verteilte Mitteilung `MaTex.pruef1b`, Objekt = JSON
/// `{"pfad": "...", "befehl": "quelle|tippen|sichern|zustand|extern|meine|unterschied|rueckgaengig|wiederholen", "text"?, "pos"?, "ziel"?}`.
/// Wirkt nur auf das Fenster mit genau diesem Pfad (andere Prüfinstanzen bleiben unberührt).
enum PruefHilfe {
    private static var eingerichtet = false

    static func einrichten() {
        guard !eingerichtet else { return }
        eingerichtet = true
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("MaTex.pruef1b"), object: nil, queue: .main) { n in
            guard let s = n.object as? String, let d = s.data(using: .utf8),
                  let j = try? JSONSerialization.jsonObject(with: d) as? [String: Any],
                  let pfad = j["pfad"] as? String, let befehl = j["befehl"] as? String else { return }
            MainActor.assumeIsolated {
                guard let wc = NSApp.windows.compactMap({ $0.windowController as? DocumentWindowController })
                    .first(where: { $0.dok.fileURL?.standardizedFileURL.path == URL(fileURLWithPath: pfad).standardizedFileURL.path }) else { return }
                ausfuehren(wc, befehl, j)
            }
        }
    }

    @MainActor private static func ausfuehren(_ wc: DocumentWindowController, _ befehl: String, _ j: [String: Any]) {
        let tv = wc.inhalt.quelle.tv
        switch befehl {
        case "quelle": if !wc.istQuelle { wc.setzeModus(quelle: true, sync: false) }
        case "tippen":
            // wie echtes Tippen: über insertText (Rückgängig, textDidChange, Dokument wird „bearbeitet“)
            if let p = j["pos"] as? Int { tv.setSelectedRange(NSRange(location: min(p, (tv.string as NSString).length), length: 0)) }
            tv.insertText(j["text"] as? String ?? "", replacementRange: tv.selectedRange())
            wc.inhalt.quelle.gruppeSchliessen()
        case "sichern": wc.dok.save(nil)
        case "extern": wc.konfliktExternUebernehmen(nil)
        case "meine": wc.konfliktMeineBehalten(nil)
        case "unterschied": wc.konfliktUnterschied(nil)
        case "sichernDirekt":
            // wie nach „Trotzdem sichern“: an save(withDelegate:) vorbei direkt schreiben lassen
            if let url = wc.dok.fileURL {
                wc.dok.save(to: url, ofType: wc.dok.fileType ?? "net.daringfireball.markdown", for: .saveOperation) { e in
                    NSLog("MATEX-ABGLEICH sichernDirekt fehler=%@", e.map { "\($0)" } ?? "nil")
                }
            }
        case "datumVerstellen":
            // NSDocument-eigene Warnung erzwingen (Prüfung des Szenarios „Blatt offen, dann extern geändert“)
            wc.dok.fileModificationDate = .distantPast
        case "blattKnopf":
            let titel = j["titel"] as? String ?? ""
            func knoepfe(_ v: NSView) -> [NSButton] { (v as? NSButton).map { [$0] } ?? [] + v.subviews.flatMap(knoepfe) }
            if let s = wc.window?.attachedSheet, let cv = s.contentView {
                knoepfe(cv).first { $0.title == titel }?.performClick(nil)
            }
        case "rueckgaengig": wc.dok.undoManager?.undo()
        case "wiederholen": wc.dok.undoManager?.redo()
        case "zustand":
            guard let ziel = j["ziel"] as? String else { return }
            func texte(_ v: NSView) -> [String] {
                var t: [String] = []
                if let f = v as? NSTextField, !f.stringValue.isEmpty { t.append(f.stringValue) }
                if let b = v as? NSButton { t.append("[\(b.title)]") }
                return t + v.subviews.flatMap(texte)
            }
            let banner = wc.inhalt.view.subviews.first { $0.identifier == KonfliktBanner.kennung } as? KonfliktBanner
            let z: [String: Any] = [
                "editor": tv.string, "dokument": wc.dok.text, "bearbeitet": wc.dok.isDocumentEdited,
                "cursor": tv.selectedRange().location, "banner": banner?.zeile.stringValue ?? NSNull(),
                "quelle": wc.istQuelle, "kannRueckgaengig": wc.dok.undoManager?.canUndo ?? false, "undoName": wc.dok.undoManager?.undoActionName ?? "", "gruppe": wc.dok.undoManager?.groupingLevel ?? -1, "fensterID": wc.window?.windowNumber ?? 0,
                "hinweis": wc.inhalt.view.subviews.first { $0.identifier == NSUserInterfaceItemIdentifier("abgleichHinweis") }.map { texte($0).joined(separator: " ") } ?? NSNull(),
                "blatt": wc.window?.attachedSheet.map { s in (s.contentView.map(texte) ?? []).joined(separator: " | ") } ?? NSNull(),
            ]
            if let d = try? JSONSerialization.data(withJSONObject: z, options: [.prettyPrinted]) { try? d.write(to: URL(fileURLWithPath: ziel)) }
        default: break
        }
    }
}
#endif
