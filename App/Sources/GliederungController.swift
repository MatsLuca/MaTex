import AppKit

/// Seitenleiste: Gliederung aus den Überschriften; Klick springt, beim Scrollen folgt die Auswahl.
@MainActor
final class GliederungController: NSViewController, NSTableViewDataSource, NSTableViewDelegate {
    private let tabelle = NSTableView()
    private let scroll = NSScrollView()
    private(set) var eintraege: [Ueberschrift] = []
    var onWahl: ((Ueberschrift) -> Void)?
    private var aktuellID: String?

    override func loadView() {
        let spalte = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("h"))
        spalte.resizingMask = .autoresizingMask
        tabelle.addTableColumn(spalte)
        tabelle.headerView = nil
        tabelle.style = .sourceList
        tabelle.backgroundColor = .clear
        tabelle.rowHeight = 26
        tabelle.intercellSpacing = NSSize(width: 0, height: 1)
        tabelle.dataSource = self
        tabelle.delegate = self
        tabelle.target = self
        tabelle.action = #selector(geklickt)
        scroll.documentView = tabelle
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        view = scroll
        view.setFrameSize(NSSize(width: 240, height: 600))
    }

    func setze(_ h: [Ueberschrift]) {
        eintraege = h
        tabelle.reloadData()
        if let id = aktuellID { setzeAktuell(id) }
    }

    func setzeAktuell(_ id: String?) {
        aktuellID = id
        guard let id, let i = eintraege.firstIndex(where: { $0.id == id }) else { tabelle.deselectAll(nil); return }
        tabelle.selectRowIndexes([i], byExtendingSelection: false)
        tabelle.scrollRowToVisible(i)
    }

    @objc private func geklickt() {
        let r = tabelle.clickedRow
        if r >= 0, r < eintraege.count { onWahl?(eintraege[r]) }
    }

    func numberOfRows(in tableView: NSTableView) -> Int { eintraege.count }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        let h = eintraege[row]
        let id = NSUserInterfaceItemIdentifier("zelle")
        let zelle: NSTableCellView
        if let z = tableView.makeView(withIdentifier: id, owner: nil) as? NSTableCellView { zelle = z } else {
            zelle = NSTableCellView(); zelle.identifier = id
            let t = NSTextField(labelWithString: "")
            t.lineBreakMode = .byTruncatingTail
            t.translatesAutoresizingMaskIntoConstraints = false
            zelle.addSubview(t); zelle.textField = t
            let l = t.leadingAnchor.constraint(equalTo: zelle.leadingAnchor, constant: 4)
            l.identifier = "einzug"
            NSLayoutConstraint.activate([l, t.trailingAnchor.constraint(equalTo: zelle.trailingAnchor, constant: -4), t.centerYAnchor.constraint(equalTo: zelle.centerYAnchor)])
        }
        zelle.textField?.stringValue = h.text
        zelle.textField?.font = .systemFont(ofSize: h.level <= 1 ? 12.5 : 12, weight: h.level <= 1 ? .semibold : (h.level == 2 ? .medium : .regular))
        zelle.textField?.textColor = h.level >= 4 ? .secondaryLabelColor : .labelColor
        zelle.constraints.first(where: { $0.identifier == "einzug" })?.constant = 4 + CGFloat(max(0, h.level - 1)) * 11
        return zelle
    }
}
