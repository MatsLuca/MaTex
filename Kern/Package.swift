// swift-tools-version:5.9
import PackageDescription

// MaTexKern: gemeinsamer Markdown-Kern (JS/CSS + Bibliotheken) für Matex und andere Apps. Keine externen Abhängigkeiten.
let package = Package(
    name: "MaTexKern",
    platforms: [.macOS(.v14)],
    products: [.library(name: "MaTexKern", targets: ["MaTexKern"])],
    targets: [
        .target(name: "MaTexKern", resources: [.copy("Resources")]),
        .testTarget(name: "MaTexKernTests", dependencies: ["MaTexKern"]),
    ]
)
