// swift-tools-version: 5.9
import Foundation
import PackageDescription

// Newer Flutter versions generate the FlutterFramework package beside the plugins and ask for this
// dependency; in 3.35 it does not exist and Flutter is found on the framework search path.
let flutterFramework = URL(fileURLWithPath: Context.packageDirectory).deletingLastPathComponent().appendingPathComponent("FlutterFramework/Package.swift")
let hasFlutterFramework = FileManager.default.fileExists(atPath: flutterFramework.path)

let package = Package(
    name: "ouo11y_flutter",
    platforms: [.iOS("15.0")],
    products: [
        .library(name: "ouo11y-flutter", targets: ["ouo11y_flutter"]),
    ],
    dependencies: hasFlutterFramework ? [.package(name: "FlutterFramework", path: "../FlutterFramework")] : [],
    targets: [
        // Vendor/ and ouo11y_flutter_native are written by tool/sync_native.dart.
        .target(
            name: "ouo11y_flutter",
            dependencies: ["ouo11y_flutter_native"] + (hasFlutterFramework ? [.product(name: "FlutterFramework", package: "FlutterFramework")] : []),
            resources: [.process("PrivacyInfo.xcprivacy")],
            linkerSettings: [.linkedLibrary("z")]
        ),
        .target(name: "ouo11y_flutter_native"),
    ],
    swiftLanguageVersions: [.v5]
)
