// swift-tools-version: 5.9
import PackageDescription

// The parts of the plugin that need neither Flutter nor UIKit, tested on macOS: `swift test` here,
// after `dart tool/sync_native.dart`. Not published. The sources are links into ../ouo11y_flutter.
let package = Package(
    name: "ouo11y_flutter_unit_tests",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "OuoFlutterCore", linkerSettings: [.linkedLibrary("z")]),
        .testTarget(name: "OuoFlutterCoreTests", dependencies: ["OuoFlutterCore"]),
    ]
)
