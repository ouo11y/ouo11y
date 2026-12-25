// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "Swift6App",
    platforms: [.iOS(.v15), .macOS(.v13)],
    dependencies: [.package(path: "../..")],
    targets: [.target(name: "Swift6App", dependencies: [.product(name: "OuoSDK", package: "ios")], path: ".", exclude: ["Package.swift"], sources: ["App.swift"])],
    swiftLanguageModes: [.v6]
)
