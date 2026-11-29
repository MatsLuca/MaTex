import AppKit

/// Glasgrund mit Schatten und runden Ecken für die Werkzeuge, die bei Bedarf erscheinen.
@MainActor
class SchwebeGlas: NSView {
    let glas = NSVisualEffectView()
    init(radius: CGFloat) {
        super.init(frame: .zero)
        wantsLayer = true
        shadow = NSShadow()
        layer?.shadowColor = NSColor.black.cgColor
        layer?.shadowOpacity = 0.22
        layer?.shadowRadius = 14
        layer?.shadowOffset = CGSize(width: 0, height: -5)
        glas.material = .popover
        glas.blendingMode = .withinWindow
        glas.state = .active
        glas.wantsLayer = true
        glas.layer?.cornerRadius = radius
        glas.layer?.masksToBounds = true
        glas.layer?.borderWidth = 0.5
        glas.layer?.borderColor = NSColor.separatorColor.cgColor
        glas.translatesAutoresizingMaskIntoConstraints = false
        addSubview(glas)
        NSLayoutConstraint.activate([
            glas.leadingAnchor.constraint(equalTo: leadingAnchor), glas.trailingAnchor.constraint(equalTo: trailingAnchor),
            glas.topAnchor.constraint(equalTo: topAnchor), glas.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }
    required init?(coder: NSCoder) { fatalError() }
    override func updateLayer() { glas.layer?.borderColor = NSColor.separatorColor.cgColor }
}

private func symbolknopf(_ name: String, _ tip: String, _ action: Selector) -> NSButton {
    let b = NSButton(image: NSImage(systemSymbolName: name, accessibilityDescription: tip) ?? NSImage(), target: nil, action: action)
    b.isBordered = false
    b.bezelStyle = .regularSquare
    b.contentTintColor = .labelColor
    b.toolTip = tip
    b.imageScaling = .scaleProportionallyDown
    b.translatesAutoresizingMaskIntoConstraints = false
    b.widthAnchor.constraint(equalToConstant: 30).isActive = true
    b.heightAnchor.constraint(equalToConstant: 30).isActive = true
    return b
}

private func trenner() -> NSView {
    let v = NSBox(); v.boxType = .separator
    v.translatesAutoresizingMaskIntoConstraints = false
    v.heightAnchor.constraint(equalToConstant: 18).isActive = true
    v.widthAnchor.constraint(equalToConstant: 1).isActive = true
    return v
}

/// Die Werkzeugpille unten: Gliederung, Suche, Zoom, Darstellung, Gerendert/Quelle, PDF. Erscheint nur, wenn die Maus
/// am unteren Rand des Inhalts steht (PillenZone), nicht bei jeder Mausbewegung.
@MainActor
final class WerkzeugPille: SchwebeGlas {
    let zoomAnzeige = NSTextField(labelWithString: "100 %")
    let modus = NSSegmentedControl(labels: ["Gerendert", "Quelle"], trackingMode: .selectOne, target: nil, action: nil)
    var mausDrauf = false
    private var ausblenden: DispatchWorkItem?

    init() {
        super.init(radius: 23)
        let gliederung = symbolknopf("sidebar.left", "Gliederung (⌘1)", NSSelectorFromString("gliederungUmschalten:"))
        let suche = symbolknopf("magnifyingglass", "Suchen (⌘F)", NSSelectorFromString("sucheZeigen:"))
        let kleiner = symbolknopf("minus", "Verkleinern (⌘−)", NSSelectorFromString("zoomKleiner:"))
        let groesser = symbolknopf("plus", "Vergrößern (⌘+)", NSSelectorFromString("zoomGroesser:"))
        let thema = symbolknopf("circle.lefthalf.filled", "Darstellung: Hell, Dunkel, Wie System", NSSelectorFromString("themaMenue:"))
        let pdf = symbolknopf("arrow.down.doc", "Als PDF exportieren (⇧⌘E)", NSSelectorFromString("pdfExportieren:"))
        zoomAnzeige.font = .monospacedDigitSystemFont(ofSize: 12, weight: .regular)
        zoomAnzeige.textColor = .secondaryLabelColor
        zoomAnzeige.alignment = .center
        zoomAnzeige.translatesAutoresizingMaskIntoConstraints = false
        zoomAnzeige.widthAnchor.constraint(equalToConstant: 46).isActive = true
        modus.segmentStyle = .rounded
        modus.selectedSegment = 0
        modus.action = NSSelectorFromString("modusGewaehlt:")
        modus.controlSize = .small
        modus.toolTip = "Gerendert oder Quelle (⌘E)"
        let stapel = NSStackView(views: [gliederung, suche, trenner(), kleiner, zoomAnzeige, groesser, trenner(), thema, modus, trenner(), pdf])
        stapel.orientation = .horizontal
        stapel.spacing = 4
        stapel.edgeInsets = NSEdgeInsets(top: 0, left: 10, bottom: 0, right: 10)
        stapel.translatesAutoresizingMaskIntoConstraints = false
        glas.addSubview(stapel)
        NSLayoutConstraint.activate([
            stapel.leadingAnchor.constraint(equalTo: glas.leadingAnchor), stapel.trailingAnchor.constraint(equalTo: glas.trailingAnchor),
            stapel.topAnchor.constraint(equalTo: glas.topAnchor), stapel.bottomAnchor.constraint(equalTo: glas.bottomAnchor),
            heightAnchor.constraint(equalToConstant: 46),
        ])
        alphaValue = 0
        isHidden = true
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }
    required init?(coder: NSCoder) { fatalError() }

    /// Mausbewegung im Fenster: zeigen nur im unteren Streifen, sonst nichts tun (läuft ohnehin aus).
    func mausBewegt(_ e: NSEvent) {
        guard let flaeche = superview else { return }
        let p = flaeche.convert(e.locationInWindow, from: nil)
        let unten = flaeche.isFlipped ? flaeche.bounds.height - p.y : p.y
        if mausDrauf || PillenZone.zeigen(x: p.x, abstandUnten: unten, breite: flaeche.bounds.width, hoeheGesamt: flaeche.bounds.height) { zeigen() }
    }

    override func mouseEntered(with event: NSEvent) { mausDrauf = true; ausblenden?.cancel() }
    override func mouseExited(with event: NSEvent) { mausDrauf = false; planeAusblenden() }

    func zeigen(dauer: TimeInterval = 2.4) {
        ausblenden?.cancel()
        if isHidden { isHidden = false }
        NSAnimationContext.runAnimationGroup { $0.duration = 0.18; animator().alphaValue = 1 }
        if dauer > 0 { planeAusblenden(dauer) }
    }

    private func planeAusblenden(_ dauer: TimeInterval = 1.6) {
        ausblenden?.cancel()
        let w = DispatchWorkItem { [weak self] in
            guard let self, !self.mausDrauf else { return }
            NSAnimationContext.runAnimationGroup({ $0.duration = 0.35; self.animator().alphaValue = 0 }, completionHandler: { if self.alphaValue == 0 { self.isHidden = true } })
        }
        ausblenden = w
        DispatchQueue.main.asyncAfter(deadline: .now() + dauer, execute: w)
    }
}

/// Suchleiste oben rechts (⌘F im gerenderten Text).
@MainActor
final class SuchLeiste: SchwebeGlas, NSSearchFieldDelegate {
    let feld = NSSearchField()
    let zaehler = NSTextField(labelWithString: "")
    var onText: ((String) -> Void)?
    var onSchritt: ((Int) -> Void)?
    var onSchliessen: (() -> Void)?

    init() {
        super.init(radius: 12)
        feld.placeholderString = "Suchen"
        feld.delegate = self
        feld.controlSize = .regular
        feld.translatesAutoresizingMaskIntoConstraints = false
        feld.widthAnchor.constraint(equalToConstant: 190).isActive = true
        zaehler.font = .monospacedDigitSystemFont(ofSize: 11.5, weight: .regular)
        zaehler.textColor = .secondaryLabelColor
        zaehler.alignment = .right
        zaehler.translatesAutoresizingMaskIntoConstraints = false
        zaehler.widthAnchor.constraint(equalToConstant: 62).isActive = true
        let hoch = NSButton(image: NSImage(systemSymbolName: "chevron.up", accessibilityDescription: "Vorheriger Treffer")!, target: self, action: #selector(zurueck))
        let runter = NSButton(image: NSImage(systemSymbolName: "chevron.down", accessibilityDescription: "Nächster Treffer")!, target: self, action: #selector(vor))
        let fertig = NSButton(title: "Fertig", target: self, action: #selector(schliessen))
        for b in [hoch, runter] { b.isBordered = false; b.bezelStyle = .regularSquare }
        fertig.isBordered = false; fertig.contentTintColor = .controlAccentColor
        let stapel = NSStackView(views: [feld, zaehler, hoch, runter, fertig])
        stapel.orientation = .horizontal; stapel.spacing = 6
        stapel.edgeInsets = NSEdgeInsets(top: 6, left: 8, bottom: 6, right: 10)
        stapel.translatesAutoresizingMaskIntoConstraints = false
        glas.addSubview(stapel)
        NSLayoutConstraint.activate([
            stapel.leadingAnchor.constraint(equalTo: glas.leadingAnchor), stapel.trailingAnchor.constraint(equalTo: glas.trailingAnchor),
            stapel.topAnchor.constraint(equalTo: glas.topAnchor), stapel.bottomAnchor.constraint(equalTo: glas.bottomAnchor),
        ])
        isHidden = true
    }
    required init?(coder: NSCoder) { fatalError() }

    @objc private func zurueck() { onSchritt?(-1) }
    @objc private func vor() { onSchritt?(1) }
    @objc private func schliessen() { onSchliessen?() }

    func controlTextDidChange(_ obj: Notification) { onText?(feld.stringValue) }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy sel: Selector) -> Bool {
        if sel == #selector(NSResponder.insertNewline(_:)) {
            onSchritt?(NSApp.currentEvent?.modifierFlags.contains(.shift) == true ? -1 : 1); return true
        }
        if sel == #selector(NSResponder.cancelOperation(_:)) { onSchliessen?(); return true }
        return false
    }

    func zeigeTreffer(_ n: Int, _ i: Int) {
        if feld.stringValue.isEmpty { zaehler.stringValue = "" } else { zaehler.stringValue = n == 0 ? "kein Treffer" : "\(i) von \(n)" }
    }
}
