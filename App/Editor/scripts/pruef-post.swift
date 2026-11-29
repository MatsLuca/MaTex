// Schickt eine Prüfhilfe-Mitteilung an Debug-Matex (MaTex.pruef2, Objekt = JSON). Nur für Prüfläufe.
// Argument: JSON selbst oder @datei (große Texte: die Kommandozeile ist auf etwa 1 MB begrenzt).
import Foundation
var s = CommandLine.arguments[1]
if s.hasPrefix("@"), let t = try? String(contentsOfFile: String(s.dropFirst()), encoding: .utf8) { s = t }
DistributedNotificationCenter.default().postNotificationName(Notification.Name("MaTex.pruef2"), object: s, userInfo: nil, deliverImmediately: true)
RunLoop.main.run(until: Date().addingTimeInterval(0.05))
