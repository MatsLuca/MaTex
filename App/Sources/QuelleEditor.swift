import AppKit

/// Ein Rückgängig-Schritt der Quelle auf Textbasis (Etappe 4): an `von` stand `alt`, jetzt steht dort `neu`.
/// Externe Änderungen verschieben `von` (statt den Stapel zu löschen); überschneiden sie den Schritt, ist er `kaputt`.
final class QuelleSchritt {
    var von: Int
    var alt: String
    var neu: String
    var offen = true      // Tippen hängt sich noch an (wie NSTextViews Zusammenfassen)
    var kaputt = false
    init(von: Int, alt: String, neu: String) { self.von = von; self.alt = alt; self.neu = neu }
}

/// Quelle: einfacher, schneller Editor (NSTextView, Monospace) mit leichter Hervorhebung.
@MainActor
final class QuelleEditor: NSObject, NSTextViewDelegate {
    let scroll: NSScrollView
    let tv: NSTextView
    var onAenderung: ((String) -> Void)?
    /// Nach eigenem Rückgängig/Wiederholen (Etappe 4): das Fenster gleicht „bearbeitet“ mit der Platte ab.
    var nachUndo: (() -> Void)?
    var undo: UndoManager?
    private var hervorheben: DispatchWorkItem?
    /// Eigener Rückgängig-Verlauf (Etappe 4): Reihenfolge der Schritte im Undo-/Redo-Stapel, oben = zuletzt.
    /// `Schranke` = ganzer Text getauscht (Laden, „Extern übernehmen“): Schritte darunter werden nicht mehr verschoben.
    private final class Schranke {}
    private var rueck: [AnyObject] = []
    private var vor: [AnyObject] = []
    private var imUndo = false
    var schrift: CGFloat = 13 { didSet { formatiere() } }

    override init() {
        scroll = NSTextView.scrollableTextView()
        tv = scroll.documentView as! NSTextView
        super.init()
        tv.delegate = self
        // Rückgängig führt QuelleEditor selbst (QuelleSchritt), damit externe Änderungen die Schritte verschieben können
        tv.allowsUndo = false
        tv.isRichText = false
        tv.isAutomaticQuoteSubstitutionEnabled = false
        tv.isAutomaticDashSubstitutionEnabled = false
        tv.isAutomaticTextReplacementEnabled = false
        tv.isAutomaticSpellingCorrectionEnabled = false
        tv.isContinuousSpellCheckingEnabled = false
        tv.isAutomaticLinkDetectionEnabled = false
        tv.usesFindBar = true
        tv.isIncrementalSearchingEnabled = true
        tv.textContainerInset = NSSize(width: 28, height: 24)
        tv.drawsBackground = false
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.isHidden = true
    }

    /// Ganzen Text setzen (Laden, „Extern übernehmen“). Ältere Rückgängig-Schritte beziehen sich auf den Text davor.
    func setzeText(_ s: String) {
        guard tv.string != s else { return }
        let auswahl = tv.selectedRange()
        tv.string = s
        let n = (s as NSString).length
        tv.setSelectedRange(NSRange(location: min(auswahl.location, n), length: 0))
        schranke()
        formatiere()
    }

    /// Text von außen stellenweise ändern (Merge, Übernahme, Wechsel aus dem Editor): Cursor, Auswahl und Lesestelle
    /// bleiben, die Rückgängig-Schritte werden verschoben statt gelöscht (Etappe 4).
    func patche(_ neu: String) {
        let alt = tv.string
        guard alt != neu, let st = tv.textStorage, let lm = tv.layoutManager, let tc = tv.textContainer else { return }
        let aend = TextAenderung.zwischen(alt, neu)
        let auswahl = tv.selectedRanges.map { $0.rangeValue }
        let ursprung = tv.textContainerOrigin
        let y0 = scroll.contentView.bounds.origin.y
        var oben: (zeichen: Int, abstand: CGFloat)?
        if st.length > 0 {
            let g = lm.glyphIndex(for: NSPoint(x: 1, y: max(0, y0 - ursprung.y)), in: tc)
            let r = lm.lineFragmentRect(forGlyphAt: g, effectiveRange: nil)
            oben = (lm.characterIndexForGlyph(at: g), y0 - (r.minY + ursprung.y))
        }
        st.beginEditing()
        for a in aend.reversed() { st.replaceCharacters(in: NSRange(location: a.von, length: a.laenge), with: a.ersatz) }
        st.endEditing()
        guard tv.string == neu else { setzeText(neu); return }
        verschiebe(aend)
        tv.setSelectedRanges(auswahl.map { r in
            let s = TextAenderung.verschiebe(r.location, durch: aend), e = TextAenderung.verschiebe(NSMaxRange(r), durch: aend)
            return NSValue(range: NSRange(location: s, length: max(0, e - s)))
        }, affinity: .downstream, stillSelecting: false)
        formatiere()
        if let oben, st.length > 0 {
            let c = min(TextAenderung.verschiebe(oben.zeichen, durch: aend), st.length - 1)
            lm.ensureLayout(forCharacterRange: NSRange(location: 0, length: c + 1))
            let r = lm.lineFragmentRect(forGlyphAt: lm.glyphIndexForCharacter(at: c), effectiveRange: nil)
            let maxY = max(0, tv.frame.height - scroll.contentView.bounds.height)
            scroll.contentView.scroll(to: NSPoint(x: 0, y: min(max(0, r.minY + ursprung.y + oben.abstand), maxY)))
            scroll.reflectScrolledClipView(scroll.contentView)
        }
    }

    // MARK: Rückgängig auf Textbasis (Etappe 4)

    /// Laufende Tipp-Gruppe schließen (statt NSTextView.breakUndoCoalescing).
    func gruppeSchliessen() { (rueck.last as? QuelleSchritt)?.offen = false }

    /// Ganzer Text getauscht: Schritte darunter nicht mehr verschieben (sie passen wieder, sobald der Tausch zurückgenommen ist).
    func schranke() { gruppeSchliessen(); rueck.append(Schranke()) }

    /// Verlauf vergessen (anderes Dokument im Fenster).
    func undoLeeren() { rueck.removeAll(); vor.removeAll() }

    func textView(_ v: NSTextView, shouldChangeTextIn r: NSRange, replacementString s: String?) -> Bool {
        guard let s, !imUndo, let um = undo else { return true }
        let text = v.string as NSString
        guard NSMaxRange(r) <= text.length else { return true }
        let weg = text.substring(with: r)
        if weg == s { return true }
        if let t = rueck.last as? QuelleSchritt, t.offen, !t.kaputt {
            let ende = t.von + t.neu.utf16.count
            if r.location >= t.von, NSMaxRange(r) <= ende {
                // Tippen, Rückschritt oder IME innerhalb des laufenden Schritts
                t.neu = (t.neu as NSString).replacingCharacters(in: NSRange(location: r.location - t.von, length: r.length), with: s)
                return true
            }
            if s.isEmpty, NSMaxRange(r) == t.von { t.von = r.location; t.alt = weg + t.alt; return true }   // Rückschritt weiter nach links
            if s.isEmpty, r.location == ende, t.neu.isEmpty { t.alt += weg; return true }                   // Entf weiter nach rechts
        }
        gruppeSchliessen()
        let e = QuelleSchritt(von: r.location, alt: weg, neu: s)
        vor.removeAll()
        rueck.append(e)
        anmelden(e, rueckgaengig: true, um)
        return true
    }

    /// Cursor woanders hingesetzt: nächster Anschlag beginnt einen neuen Schritt.
    func textViewDidChangeSelection(_ n: Notification) {
        guard !imUndo, !tv.hasMarkedText(), let t = rueck.last as? QuelleSchritt, t.offen else { return }
        let r = tv.selectedRange()
        if r.length > 0 || r.location != t.von + t.neu.utf16.count { t.offen = false }
    }

    private func anmelden(_ e: QuelleSchritt, rueckgaengig: Bool, _ um: UndoManager) {
        um.registerUndo(withTarget: self) { q in MainActor.assumeIsolated { q.ausfuehren(e, rueckgaengig: rueckgaengig) } }
        um.setActionName("Tippen")
    }

    private func ausfuehren(_ e: QuelleSchritt, rueckgaengig: Bool) {
        guard let um = undo else { return }
        e.offen = false
        let (soll, ersatz) = rueckgaengig ? (e.neu, e.alt) : (e.alt, e.neu)
        let text = tv.string as NSString
        let bereich = NSRange(location: e.von, length: soll.utf16.count)
        // Nur ersetzen, was wirklich dasteht – sonst lieber nichts tun als fremden Text verändern
        guard !e.kaputt, NSMaxRange(bereich) <= text.length, text.substring(with: bereich) == soll else {
            e.kaputt = true; NSSound.beep(); return
        }
        imUndo = true
        if tv.shouldChangeText(in: bereich, replacementString: ersatz) {
            tv.textStorage?.replaceCharacters(in: bereich, with: ersatz)
            tv.didChangeText()
        }
        imUndo = false
        tv.setSelectedRange(NSRange(location: e.von + ersatz.utf16.count, length: 0))
        tv.scrollRangeToVisible(tv.selectedRange())
        if rueckgaengig { rueck.removeAll { $0 === e }; vor.append(e) } else { vor.removeAll { $0 === e }; rueck.append(e) }
        anmelden(e, rueckgaengig: !rueckgaengig, um)
        DispatchQueue.main.async { [weak self] in self?.nachUndo?() }
    }

    /// Externe Änderungen `aend` (Offsets im Text davor) über die Schritte legen: von oben nach unten, je Schritt die
    /// Änderung in dessen Koordinaten zurückrechnen. Überschneidet eine Änderung einen Schritt, ist er kaputt.
    func verschiebe(_ aend: [TextAenderung]) {
        func lauf(_ liste: [AnyObject], rueckgaengig: Bool) {
            var x = aend
            for obj in liste.reversed() {
                guard let e = obj as? QuelleSchritt else { break }
                e.offen = false
                // Im aktuellen Text steht bei Undo-Schritten `neu`, bei Redo-Schritten `alt`
                let jetzt = rueckgaengig ? e.neu : e.alt, vorher = rueckgaengig ? e.alt : e.neu
                let lj = jetzt.utf16.count
                let ende = e.von + lj
                var delta = 0
                var ueberschneidet = false
                for a in x {
                    let aEnde = a.von + a.laenge
                    if aEnde <= e.von && (a.laenge > 0 || a.von <= e.von) { delta += a.ersatz.utf16.count - a.laenge }
                    else if a.von >= ende && !(a.laenge == 0 && a.von == e.von) { continue }
                    else { ueberschneidet = true }
                }
                if ueberschneidet { e.kaputt = true }
                let alterAnfang = e.von
                e.von += delta
                // x in die Koordinaten vor diesem Schritt umrechnen (dahinter liegende Änderungen rücken um die Längendifferenz)
                let d = vorher.utf16.count - lj
                x = x.compactMap { a in
                    if a.von >= alterAnfang + lj { return TextAenderung(von: a.von + d, laenge: a.laenge, ersatz: a.ersatz) }
                    if a.von + a.laenge <= alterAnfang { return a }
                    return nil
                }
            }
        }
        lauf(rueck, rueckgaengig: true)
        lauf(vor, rueckgaengig: false)
    }

    func textDidChange(_ notification: Notification) {
        onAenderung?(tv.string)
        hervorheben?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.formatiere() }
        hervorheben = w
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15, execute: w)
    }

    func undoManager(for view: NSTextView) -> UndoManager? { undo }

    /// Format-Menü in der Quelle (QuellFormat): als normale Eingabe, also ein Rückgängig-Schritt. false = nicht möglich.
    @discardableResult
    func formatieren(_ cmd: String, ebene: Int) -> Bool {
        guard let a = QuellFormat.anwenden(cmd, ebene: ebene, text: tv.string, auswahl: tv.selectedRange()) else { return false }
        gruppeSchliessen()   // eigener Rückgängig-Schritt, nicht an vorheriges Tippen angehängt
        guard tv.shouldChangeText(in: a.bereich, replacementString: a.ersatz) else { return false }
        tv.replaceCharacters(in: a.bereich, with: a.ersatz)
        tv.didChangeText()
        gruppeSchliessen()
        tv.setSelectedRange(a.auswahl)
        tv.scrollRangeToVisible(a.auswahl)
        return true
    }

    func formatiere() {
        QuelleHervorhebung.anwenden(auf: tv.textStorage!, schrift: NSFont.monospacedSystemFont(ofSize: schrift, weight: .regular))
        tv.typingAttributes = [.font: NSFont.monospacedSystemFont(ofSize: schrift, weight: .regular), .foregroundColor: NSColor.labelColor]
    }

    /// Zeile (1-basiert) am oberen Rand des sichtbaren Bereichs.
    func obersteZeile() -> Int { Int(obersteStelle()) }

    /// Lesestelle am oberen Rand als Kommazahl: Zeile + Anteil innerhalb dieser (ggf. umbrochenen) Zeile.
    /// Gegenstück zu `springe(stelle:)` — beide rechnen über das Layout, nicht über Schätzungen (28.11.2026).
    func obersteStelle() -> Double {
        guard let lm = tv.layoutManager, let tc = tv.textContainer else { return 1 }
        let s = tv.string as NSString
        guard s.length > 0 else { return 1 }
        let y = scroll.contentView.bounds.origin.y - tv.textContainerOrigin.y
        lm.ensureLayout(forBoundingRect: NSRect(x: 0, y: max(0, y), width: tc.size.width, height: scroll.contentView.bounds.height), in: tc)
        let g = lm.glyphIndex(for: NSPoint(x: 1, y: max(0, y)), in: tc)
        let c = min(lm.characterIndexForGlyph(at: g), s.length - 1)
        let zeilenBereich = s.lineRange(for: NSRange(location: c, length: 0))
        var n = 1
        s.enumerateSubstrings(in: NSRange(location: 0, length: zeilenBereich.location), options: [.byLines, .substringNotRequired]) { _, _, _, _ in n += 1 }
        let rect = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: zeilenBereich, actualCharacterRange: nil), in: tc)
        let f = rect.height > 0 ? min(1, max(0, (y - rect.minY) / rect.height)) : 0
        return Double(n) + Double(f)
    }

    func springe(zeile: Int) { springe(stelle: Double(zeile)) }

    /// Scrollt so, dass die Lesestelle oben steht. Layout bis dorthin wird erst erzwungen — sonst landet man an geschätzten Orten.
    func springe(stelle p: Double) {
        guard let lm = tv.layoutManager, let tc = tv.textContainer else { return }
        let s = tv.string as NSString
        let zeile = max(1, Int(p.rounded(.down)))
        var loc = 0, n = 1
        while n < zeile, loc < s.length { loc = NSMaxRange(s.lineRange(for: NSRange(location: loc, length: 0))); n += 1 }
        loc = min(loc, s.length)
        let bereich = s.lineRange(for: NSRange(location: loc, length: 0))
        // Ganzes Layout: nur bis zur Zielzeile gelayoutet wäre die Textansicht noch zu kurz, und das Scrollen bliebe darüber hängen.
        lm.ensureLayout(for: tc)
        tv.sizeToFit()
        var rect = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: bereich, actualCharacterRange: nil), in: tc)
        if bereich.length == 0 { rect = lm.extraLineFragmentRect }
        let f = min(1, max(0, p - Double(zeile)))
        let ziel = rect.minY + CGFloat(f) * rect.height + tv.textContainerOrigin.y
        let maxY = max(0, tv.frame.height - scroll.contentView.bounds.height)
        scroll.contentView.scroll(to: NSPoint(x: 0, y: min(max(0, ziel), maxY)))
        scroll.reflectScrolledClipView(scroll.contentView)
    }

    /// Liegt der Schreibcursor im sichtbaren Bereich? Nur dann bekommt der Editor beim Wechsel die Tastatur —
    /// sonst blinkt nichts, bis jemand selbst hineinklickt (28.11.2026).
    var cursorSichtbar: Bool {
        guard let lm = tv.layoutManager, let tc = tv.textContainer else { return false }
        let s = tv.string as NSString
        guard s.length > 0 else { return true }
        let sicht = scroll.contentView.bounds.offsetBy(dx: -tv.textContainerOrigin.x, dy: -tv.textContainerOrigin.y)
        let loc = min(tv.selectedRange().location, s.length - 1)
        let r = lm.boundingRect(forGlyphRange: lm.glyphRange(forCharacterRange: NSRange(location: loc, length: 1), actualCharacterRange: nil), in: tc)
        return sicht.insetBy(dx: 0, dy: 4).intersects(r)
    }

}

/// Leichte Hervorhebung: Überschriften, Code, Mathe, Zitate, Fett.
enum QuelleHervorhebung {
    private static let regex: [(NSRegularExpression, String)] = {
        func r(_ p: String, _ o: NSRegularExpression.Options = []) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: o) }
        return [
            (r("^#{1,6}[ \\t].*$", .anchorsMatchLines), "kopf"),
            (r("^>.*$", .anchorsMatchLines), "zitat"),
            (r("\\*\\*[^*\\n]+\\*\\*"), "fett"),
            (r("\\$\\$[\\s\\S]+?\\$\\$|(?<![\\\\$])\\$(?![\\s$])[^$\\n]+?(?<![\\s\\\\])\\$(?!\\d)"), "mathe"),
            (r("`[^`\\n]+`"), "code"),
        ]
    }()

    static func anwenden(auf st: NSTextStorage, schrift: NSFont) {
        let s = st.string as NSString
        let ganz = NSRange(location: 0, length: s.length)
        let absatz = NSMutableParagraphStyle(); absatz.lineHeightMultiple = 1.3
        st.beginEditing()
        st.setAttributes([.font: schrift, .foregroundColor: NSColor.labelColor, .paragraphStyle: absatz], range: ganz)
        // Zäune zuerst: Zeilen zwischen ``` oder ~~~ sind Code und werden nicht weiter gefärbt.
        var zaeune: [NSRange] = []
        var offen: Int?
        var pos = 0
        while pos < s.length {
            let z = s.lineRange(for: NSRange(location: pos, length: 0))
            let t = s.substring(with: z).trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("```") || t.hasPrefix("~~~") {
                if let o = offen { zaeune.append(NSRange(location: o, length: NSMaxRange(z) - o)); offen = nil } else { offen = z.location }
            }
            pos = NSMaxRange(z)
        }
        if let o = offen { zaeune.append(NSRange(location: o, length: s.length - o)) }
        for z in zaeune { st.addAttribute(.foregroundColor, value: NSColor.systemBrown, range: z) }
        if s.length < 600_000 {
            for (re, art) in regex {
                re.enumerateMatches(in: st.string, options: [], range: ganz) { m, _, _ in
                    guard let r = m?.range, !zaeune.contains(where: { NSIntersectionRange($0, r).length > 0 }) else { return }
                    switch art {
                    case "kopf": st.addAttributes([.foregroundColor: NSColor.systemBlue, .font: NSFont.monospacedSystemFont(ofSize: schrift.pointSize, weight: .semibold)], range: r)
                    case "zitat": st.addAttribute(.foregroundColor, value: NSColor.secondaryLabelColor, range: r)
                    case "fett": st.addAttribute(.font, value: NSFont.monospacedSystemFont(ofSize: schrift.pointSize, weight: .bold), range: r)
                    case "mathe": st.addAttribute(.foregroundColor, value: NSColor.systemTeal, range: r)
                    default: st.addAttribute(.foregroundColor, value: NSColor.systemBrown, range: r)
                    }
                }
            }
        }
        st.endEditing()
    }
}