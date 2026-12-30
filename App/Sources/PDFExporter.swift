import AppKit
import NaturalLanguage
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
        let gemessen = try await web.callAsyncJavaScript(Self.tabellenJS + Self.formelnJS + Self.messJS, arguments: ["seite": Double(Seitenumbruch.inhaltHoehe), "silben": Self.silben(text)], in: nil, contentWorld: .page)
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

    /// Lange Wörter des Textes mit weichen Trennstrichen nach Silben (Sprache des Textes), Stücke um zehn Zeichen.
    /// Nur Wörter, für die das System Silben kennt; den Rest trennt tabellenJS nach Länge.
    static func silben(_ text: String) -> [String: String] {
        guard let sprache = NLLanguageRecognizer.dominantLanguage(for: text)?.rawValue else { return [:] }
        let ort = Locale(identifier: sprache) as CFLocale
        guard CFStringIsHyphenationAvailableForLocale(ort) else { return [:] }
        var aus: [String: String] = [:]
        for treffer in text.matches(of: #/[\p{L}\p{M}]{13,}/#) where aus[String(treffer.output)] == nil {
            let wort = String(treffer.output), ns = wort as NSString
            var teile: [String] = [], ab = 0
            while ns.length - ab > 12 {
                let bis = CFStringGetHyphenationLocationBeforeIndex(ns, ab + 11, CFRange(location: 0, length: ns.length), 0, ort, nil)
                guard bis != kCFNotFound, bis > ab + 2 else { break }
                teile.append(ns.substring(with: NSRange(location: ab, length: bis - ab)))
                ab = bis
            }
            if ns.length - ab <= 12 { aus[wort] = (teile + [ns.substring(from: ab)]).joined(separator: "\u{AD}") }
        }
        return aus
    }

    /// Papier scrollt nicht: Was am Bildschirm seitlich weiterginge, fehlte im PDF. Tabellen, die passen, bleiben unberührt.
    /// Sonst der Reihe nach, bis alles auf die Seite passt: etwas kleinere Schrift, Umbruch in langen Wörtern, Aufteilen in
    /// Tabellen untereinander (jede mit der ersten Spalte), zuletzt Verkleinern im Ganzen (etwa ein breites Bild in der Zelle).
    private static let tabellenJS = #"""
    const passt = t => t.scrollWidth <= t.clientWidth + 1;
    const groesse = (t, g) => { t.classList.add('eng'); t.style.setProperty('--eng', g); };
    const passtBei = (t, stufen) => stufen.some(g => { groesse(t, g); return passt(t); });
    // Umbruchstellen in langen Wörtern: Trennstrich nur in reinen Wörtern (nach Silben, sonst nach Länge), in Adressen und Code ohne.
    const zeichen = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const trenne = (wort, code) => {
      const z = [...zeichen.segment(wort)].map(s => s.segment);
      if (z.length <= 12) return [wort];
      const rein = !code && /^([("„]*)([\p{L}\p{M}]+)([.,;:!?)"“]*)$/u.exec(wort);
      if (rein && silben[rein[2]]) return [rein[1] + silben[rein[2]] + rein[3]];
      const strich = !!rein;
      const teile = [];
      let teil = '', n = 0;
      z.forEach((c, i) => {
        teil += c; n++;
        if (z.length - i - 1 >= 4 && (n >= 10 || (n >= 4 && /[\/_.\-&=?]/.test(c)))) {
          teile.push(strich ? teil + '\xAD' : teil);
          if (!strich) teile.push(null);
          teil = ''; n = 0;
        }
      });
      teile.push(teil);
      return teile;
    };
    const umbrechbar = t => {
      const lauf = document.createTreeWalker(t, NodeFilter.SHOW_TEXT);
      const texte = [];
      while (lauf.nextNode()) if (!lauf.currentNode.parentElement.closest('.katex')) texte.push(lauf.currentNode);
      for (const n of texte) {
        if (!/\S{13}/.test(n.data)) continue;
        const code = !!n.parentElement.closest('code, kbd, samp');
        const neu = document.createDocumentFragment();
        for (const wort of n.data.split(/(\s+)/)) for (const teil of trenne(wort, code)) neu.append(teil ?? document.createElement('wbr'));
        n.replaceWith(neu);
      }
    };
    // Spalten 2…n auf k Tabellen verteilt, die erste Spalte steht in jeder.
    const gruppen = (n, k) => Array.from({ length: k }, (_, i) => [1 + Math.floor(i * (n - 1) / k), 1 + Math.floor((i + 1) * (n - 1) / k)]);
    const teile = (t, bereiche) => bereiche.map(([von, bis]) => {
      const teil = t.cloneNode(true);
      for (const r of teil.rows) [...r.cells].forEach((c, s) => { if (s && (s < von || s >= bis)) c.remove(); });
      return teil;
    });
    const einpassen = t => {
      if (passt(t) || passtBei(t, [.94, .88, .82])) return;
      umbrechbar(t);
      if (passtBei(t, [1, .94, .88, .82, .76, .7])) return;
      groesse(t, .82);
      // Die Tabelle läuft über, jede Spalte hat also ihre Mindestbreite: daraus die kleinste Zahl von Teilen, die passt.
      const kopf = [...t.rows].reduce((a, r) => r.cells.length > a.cells.length ? r : a);
      const breiten = [...kopf.cells].map(c => c.getBoundingClientRect().width), n = breiten.length;
      const summe = (von, bis) => breiten.slice(von, bis).reduce((a, b) => a + b, breiten[0]);
      let k = 2;
      while (k < n - 1 && !gruppen(n, k).every(([von, bis]) => summe(von, bis) <= t.clientWidth)) k++;
      const stuecke = n > 2 ? teile(t, gruppen(n, k)) : [t];
      if (n > 2) t.replaceWith(...stuecke);
      stuecke.slice(1).forEach(s => s.classList.add('teil'));
      for (const s of stuecke) for (let i = 0, z = 1; i < 6 && !passt(s); i++) s.style.zoom = z *= Math.min(.95, s.clientWidth / s.scrollWidth);
    };

    """#

    /// Freistehende Formeln, die breiter als ihr Platz sind; was passt, bleibt unberührt. Der Reihe nach: neben der Nummer mittig
    /// setzen statt in sie hinein, bis auf 70 % verkleinern, nach Rechen- und Vergleichszeichen umbrechen (Nummer an der letzten
    /// Zeile), zuletzt so weit verkleinern, wie das breiteste unteilbare Stück es braucht (etwa eine Matrix).
    private static let formelnJS = #"""
    const formelEinpassen = d => {
      const h = d.querySelector(':scope > .katex > .katex-html');
      if (!h || d.closest('table')) return;
      const tag = h.querySelector(':scope > .tag'), stuecke = [...h.querySelectorAll(':scope > .base')];
      const platz = h.getBoundingClientRect().width;
      if (!stuecke.length || !platz) return;
      const breite = () => {
        const r = stuecke.map(b => b.getBoundingClientRect());
        return Math.max(...r.map(x => x.right)) - Math.min(...r.map(x => x.left));
      };
      const em = parseFloat(getComputedStyle(h).fontSize);
      const nummer = tag ? tag.getBoundingClientRect().width + .5 * em : 0;
      if (breite() + 2 * nummer <= platz + .5) return;
      if (tag) { h.style.boxSizing = 'border-box'; h.style.paddingRight = nummer / em + 'em'; }
      let g = 1;
      const setze = neu => { g = neu; d.style.fontSize = g + 'em'; };
      const anteil = () => platz / (breite() + nummer * g);
      const noetig = anteil();
      if (noetig >= 1) return;
      if (noetig >= .7) setze(noetig * .995);
      else { d.classList.add('umbruch'); setze(.85); }
      const passend = () => { for (let i = 0; i < 8 && anteil() < .999; i++) setze(g * Math.min(.99, anteil())); };
      passend();
      // Bringt der Umbruch kaum Größe (ein Stück ist fast so breit wie die ganze Formel), bleibt sie besser in einer Zeile.
      if (noetig < .7 && noetig > .8 * g) { d.classList.remove('umbruch'); setze(noetig * .995); passend(); }
      if (!tag || !d.classList.contains('umbruch')) return;
      // Die Stütze der Nummer ist so hoch wie die ganze Formel; auf der letzten Zeile gilt deren Höhe, sonst säße die Nummer zu tief.
      const stuetze = b => b.querySelector(':scope > .strut'), unten = stuecke.at(-1).getBoundingClientRect();
      const ueber = s => parseFloat(s.style.height) + (parseFloat(s.style.verticalAlign) || 0);
      const letzte = stuecke.filter(b => b.getBoundingClientRect().bottom > unten.top + 1).map(stuetze).filter(Boolean);
      const eigene = stuetze(tag);
      if (!eigene || !letzte.length) return;
      const hoechste = letzte.reduce((a, s) => ueber(s) > ueber(a) ? s : a);
      eigene.style.height = hoechste.style.height;
      eigene.style.verticalAlign = hoechste.style.verticalAlign;
    };

    """#

    /// Wartet auf Schriften und Bilder, liefert Höhe und mögliche Schnittstellen (nur Oberkanten teilbarer Blöcke).
    /// Eine Überschrift bleibt bei ihrem Folgeblock: der Block nach einer Überschrift ist kein Kandidat.
    private static let messJS = """
    await document.fonts.ready;
    await Promise.all([...document.images].map(i => i.complete ? 0 : new Promise(r => { i.onload = i.onerror = r; })));
    const root = document.querySelector('main');
    root.querySelectorAll('table').forEach(einpassen);
    root.querySelectorAll('.katex-display').forEach(formelEinpassen);
    const top = el => el.getBoundingClientRect().top + scrollY;
    const k = new Set([0]);
    let vorher = null;
    for (const b of root.children) {
      const nachUeberschrift = vorher && /^H[1-6]$/.test(vorher.firstElementChild ? vorher.firstElementChild.tagName : vorher.tagName);
      if (!nachUeberschrift) k.add(top(b));
      // Lange Listen dürfen zwischen Einträgen geteilt werden.
      const l = b.querySelector(':scope > ul, :scope > ol');
      if (l && b.getBoundingClientRect().height > 300) for (const li of l.children) k.add(top(li));
      // Tabellen über eine Seite hinaus: zwischen Zeilen teilen statt mitten durch die Schrift; der Kopf bleibt bei der ersten Zeile.
      for (const t of b.querySelectorAll('table')) {
        if (t.classList.contains('teil')) k.add(top(t));
        if (t.getBoundingClientRect().height > seite) [...t.rows].slice(2).forEach(r => k.add(top(r)));
      }
      vorher = b;
    }
    // Höhe nur aus dem Inhalt: scrollHeight von html/body ist mindestens so hoch wie die WebView (1000) und erzeugte leere Seiten.
    const h = Math.ceil(Math.max(root.getBoundingClientRect().bottom + scrollY, top(root) + root.scrollHeight));
    k.add(h);
    return { h, k: [...k].filter(v => v >= 0 && v <= h).sort((a, b) => a - b) };
    """
}
