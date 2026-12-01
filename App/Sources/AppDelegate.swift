import AppKit

@main
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuItemValidation {
    static func main() {
        Zeitmessung.marke("main")
        let app = NSApplication.shared
        let d = AppDelegate()
        app.delegate = d
        darstellungAnwenden()
        app.run()
    }

    func applicationWillFinishLaunching(_ n: Notification) {
        Zeitmessung.marke("willFinishLaunching")
        SeitenPool.shared.vorwaermen()
        #if DEBUG
        // Prüfhilfe (nur Debug): Menüaktionen per verteilter Mitteilung auslösen (ohne Tastendruck an die falsche App).
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("MaTex.aktion"), object: nil, queue: .main) { n in
            guard let name = n.object as? String else { return }
            MainActor.assumeIsolated {
                let wc = NSApp.windows.compactMap { $0.windowController as? DocumentWindowController }.last
                if let wc, wc.responds(to: Selector(name)) { _ = wc.perform(Selector(name), with: nil) }
            }
        }
        #endif
        Self.darstellungAnwenden()
        NSApp.mainMenu = MenueBauer.hauptmenue()
        // matex://open?path=…&line=… (andere Programme öffnen eine Datei an einer Zeile). Als Apple-Event-Handler, damit das
        // Öffnen von Dateien (Finder, Dock) beim Dokument-Controller bleibt.
        NSAppleEventManager.shared().setEventHandler(self, andSelector: #selector(oeffneURL(_:antwort:)),
                                                     forEventClass: AEEventClass(kInternetEventClass), andEventID: AEEventID(kAEGetURL))
    }

    /// Per URL gestartet: der Öffnen-Dialog für „ohne Datei gestartet“ bleibt weg.
    private var perURLGeoeffnet = false

    @MainActor @objc func oeffneURL(_ ereignis: NSAppleEventDescriptor, antwort: NSAppleEventDescriptor) {
        var ordner: ObjCBool = false
        guard let s = ereignis.paramDescriptor(forKeyword: keyDirectObject)?.stringValue, let u = URL(string: s),
              let ziel = OeffnenURL.lies(u),
              FileManager.default.fileExists(atPath: ziel.datei.path, isDirectory: &ordner), !ordner.boolValue else { NSSound.beep(); return }
        perURLGeoeffnet = true
        DocumentWindowController.oeffne(ziel.datei, zeile: ziel.zeile)
    }

    func applicationDidFinishLaunching(_ n: Notification) {
        // Ohne Datei gestartet (Dock, Doppelklick auf die App): Öffnen-Dialog statt leerem Fenster.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            if self?.perURLGeoeffnet != true, !NSApp.windows.contains(where: { $0.isVisible && $0.windowController is DocumentWindowController }),
               NSApp.modalWindow == nil, NSApp.windows.allSatisfy({ !($0 is NSSavePanel) }) {
                NSDocumentController.shared.openDocument(nil)
            }
        }
    }

    func applicationShouldOpenUntitledFile(_ s: NSApplication) -> Bool { false }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool {
        if !f { NSDocumentController.shared.openDocument(nil) }
        return false
    }

    static func darstellungAnwenden() {
        switch UserDefaults.standard.string(forKey: "darstellung") ?? "hell" {
        case "hell": NSApp.appearance = NSAppearance(named: .aqua)
        case "dunkel": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: NSApp.appearance = nil
        }
    }

    /// ⌘Q: erst alle Editoren abholen (flushMarkdown), damit „bearbeitet“ stimmt und die Sichern-Frage kommt; dann beenden.
    @MainActor @objc func beendenNachAbholen(_ s: Any?) {
        let fenster = NSApp.windows.compactMap { $0.windowController as? DocumentWindowController }
        var offen = fenster.count
        guard offen > 0 else { NSApp.terminate(s); return }
        for f in fenster {
            f.abholen(zumSichern: false) { _ in
                offen -= 1
                if offen == 0 { NSApp.terminate(s) }
            }
        }
    }

    @objc func setzeDarstellung(_ s: NSMenuItem) {
        guard let w = s.representedObject as? String else { return }
        UserDefaults.standard.set(w, forKey: "darstellung")
        Self.darstellungAnwenden()
        NotificationCenter.default.post(name: .matexThema, object: nil)
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(setzeDarstellung(_:)) {
            item.state = (UserDefaults.standard.string(forKey: "darstellung") ?? "hell") == (item.representedObject as? String) ? .on : .off
        }
        return true
    }
}

/// Hauptmenü in Code (kein Nib). Aktionen ohne Ziel laufen über die Responder-Kette zum Fenster.
enum MenueBauer {
    @MainActor
    static func hauptmenue() -> NSMenu {
        let haupt = NSMenu()
        func eintrag(_ m: NSMenu, _ titel: String, _ a: Selector?, _ taste: String = "", _ mods: NSEvent.ModifierFlags = [.command], ziel: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: titel, action: a, keyEquivalent: taste)
            if !taste.isEmpty { i.keyEquivalentModifierMask = mods }
            i.target = ziel
            m.addItem(i)
            return i
        }
        func menue(_ titel: String) -> NSMenu {
            let m = NSMenu(title: titel)
            let i = NSMenuItem(title: titel, action: nil, keyEquivalent: "")
            i.submenu = m
            haupt.addItem(i)
            return m
        }
        let app = menue("MaTex")
        _ = eintrag(app, "Über MaTex", #selector(NSApplication.orderFrontStandardAboutPanel(_:)))
        app.addItem(.separator())
        let dienste = NSMenuItem(title: "Dienste", action: nil, keyEquivalent: "")
        let dm = NSMenu(title: "Dienste"); dienste.submenu = dm; NSApp.servicesMenu = dm; app.addItem(dienste)
        app.addItem(.separator())
        _ = eintrag(app, "MaTex ausblenden", #selector(NSApplication.hide(_:)), "h")
        _ = eintrag(app, "Andere ausblenden", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
        _ = eintrag(app, "Alle einblenden", #selector(NSApplication.unhideAllApplications(_:)))
        app.addItem(.separator())
        // Etappe 2: vor dem Beenden jeden Editor abholen (letzte Anschläge), dann wie gewohnt terminate:
        _ = eintrag(app, "MaTex beenden", #selector(AppDelegate.beendenNachAbholen(_:)), "q", ziel: NSApp.delegate)

        let ablage = menue("Ablage")
        _ = eintrag(ablage, "Öffnen …", #selector(NSDocumentController.openDocument(_:)), "o")
        let zuletzt = NSMenuItem(title: "Zuletzt geöffnet", action: nil, keyEquivalent: "")
        let zm = NSMenu(title: "Zuletzt geöffnet")
        zm.identifier = NSUserInterfaceItemIdentifier("NSRecentDocumentsMenu")
        _ = eintrag(zm, "Liste löschen", #selector(NSDocumentController.clearRecentDocuments(_:)))
        zuletzt.submenu = zm
        ablage.addItem(zuletzt)
        ablage.addItem(.separator())
        _ = eintrag(ablage, "Schließen", #selector(NSWindow.performClose(_:)), "w")
        _ = eintrag(ablage, "Sichern", #selector(NSDocument.save(_:)), "s")
        _ = eintrag(ablage, "Sichern unter …", #selector(NSDocument.saveAs(_:)), "s", [.command, .shift])
        _ = eintrag(ablage, "Zurück zur gesicherten Fassung", #selector(NSDocument.revertToSaved(_:)))
        ablage.addItem(.separator())
        _ = eintrag(ablage, "Als PDF exportieren …", NSSelectorFromString("pdfExportieren:"), "e", [.command, .shift])

        let bearbeiten = menue("Bearbeiten")
        _ = eintrag(bearbeiten, "Widerrufen", Selector(("undo:")), "z")
        _ = eintrag(bearbeiten, "Wiederholen", Selector(("redo:")), "z", [.command, .shift])
        bearbeiten.addItem(.separator())
        _ = eintrag(bearbeiten, "Ausschneiden", #selector(NSText.cut(_:)), "x")
        _ = eintrag(bearbeiten, "Kopieren", #selector(NSText.copy(_:)), "c")
        _ = eintrag(bearbeiten, "Einsetzen", #selector(NSText.paste(_:)), "v")
        _ = eintrag(bearbeiten, "Einsetzen ohne Format", NSSelectorFromString("einsetzenOhneFormat:"), "v", [.command, .shift])
        _ = eintrag(bearbeiten, "Alles auswählen", #selector(NSText.selectAll(_:)), "a")
        bearbeiten.addItem(.separator())
        _ = eintrag(bearbeiten, "Suchen …", NSSelectorFromString("sucheZeigen:"), "f")
        _ = eintrag(bearbeiten, "Nächster Treffer", NSSelectorFromString("sucheWeiter:"), "g")
        _ = eintrag(bearbeiten, "Vorheriger Treffer", NSSelectorFromString("sucheZurueck:"), "g", [.command, .shift])

        formatMenue(menue("Format")) { m, t, a, taste, mods, ziel in eintrag(m, t, a, taste, mods, ziel: ziel) }

        let darst = menue("Darstellung")
        _ = eintrag(darst, "Gliederung", NSSelectorFromString("gliederungUmschalten:"), "1")
        _ = eintrag(darst, "Quelle anzeigen", NSSelectorFromString("quelleUmschalten:"), "e")
        darst.addItem(.separator())
        _ = eintrag(darst, "Größer", NSSelectorFromString("zoomGroesser:"), "+")
        let g2 = eintrag(darst, "Größer", NSSelectorFromString("zoomGroesser:"), "=")
        g2.isHidden = true; g2.allowsKeyEquivalentWhenHidden = true
        _ = eintrag(darst, "Kleiner", NSSelectorFromString("zoomKleiner:"), "-")
        _ = eintrag(darst, "Tatsächliche Größe", NSSelectorFromString("zoomZurueck:"), "0")
        darst.addItem(.separator())
        let theme = NSMenuItem(title: "Erscheinungsbild", action: nil, keyEquivalent: "")
        let tm = NSMenu(title: "Erscheinungsbild")
        for (t, w) in [("Wie System", "auto"), ("Hell", "hell"), ("Dunkel", "dunkel")] {
            let i = eintrag(tm, t, #selector(AppDelegate.setzeDarstellung(_:)), ziel: NSApp.delegate)
            i.representedObject = w
        }
        theme.submenu = tm
        darst.addItem(theme)
        darst.addItem(.separator())
        _ = eintrag(darst, "Zurück", NSSelectorFromString("zurueck:"), "[")
        _ = eintrag(darst, "Vor", NSSelectorFromString("vor:"), "]")
        darst.addItem(.separator())
        _ = eintrag(darst, "Vollbild", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control])

        let fenster = menue("Fenster")
        _ = eintrag(fenster, "Im Dock ablegen", #selector(NSWindow.performMiniaturize(_:)), "m")
        _ = eintrag(fenster, "Zoomen", #selector(NSWindow.performZoom(_:)))
        fenster.addItem(.separator())
        _ = eintrag(fenster, "Alle nach vorne bringen", #selector(NSApplication.arrangeInFront(_:)))
        NSApp.windowsMenu = fenster
        return haupt
    }

    /// Selektor aller Format-Einträge (Vertrag C6, App/Editor/VERTRAEGE.md): Befehl in representedObject, Überschrift-Ebene in tag.
    static let formatSelektor = NSSelectorFromString("formatieren:")

    /// Format-Menü nach Vertrag C6. Ohne Ziel: Solange kein Responder `formatieren:` kennt (Editor kommt in Etappe 2),
    /// sperrt AppKit die Einträge selbst; danach sperrt der Fenster-Controller sie außerhalb des Editors.
    @MainActor
    static func formatMenue(_ m: NSMenu, _ eintrag: (NSMenu, String, Selector?, String, NSEvent.ModifierFlags, AnyObject?) -> NSMenuItem) {
        func befehl(_ titel: String, _ cmd: String, _ taste: String = "", _ mods: NSEvent.ModifierFlags = [.command], tag: Int = 0) {
            let i = eintrag(m, titel, formatSelektor, taste, mods, nil)
            i.representedObject = cmd
            i.tag = tag
        }
        befehl("Fett", "bold", "b")
        befehl("Kursiv", "italic", "i")
        befehl("Durchgestrichen", "strike", "x", [.command, .shift])
        befehl("Code", "code", "c", [.command, .shift])
        befehl("Link …", "link", "k")
        m.addItem(.separator())
        befehl("Formel", "mathInline", "l")
        befehl("Formelblock", "mathBlock", "l", [.command, .shift])
        m.addItem(.separator())
        befehl("Text (Absatz)", "heading", "0", [.command, .option], tag: 0)
        for n in 1...6 { befehl("Überschrift \(n)", "heading", "\(n)", [.command, .option], tag: n) }
        m.addItem(.separator())
        befehl("Aufzählung", "bulletList", "u", [.command, .option])
        befehl("Nummerierte Liste", "orderedList", "o", [.command, .option])
        befehl("Aufgabenliste", "taskList", "x", [.command, .option])
        m.addItem(.separator())
        befehl("Zitat", "blockquote", "b", [.command, .option])
        befehl("Code-Block", "codeBlock", "c", [.command, .option])
        befehl("Tabelle", "table", "t", [.command, .option])
        befehl("Trennlinie", "horizontalRule")
    }
}
