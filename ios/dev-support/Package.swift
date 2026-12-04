// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HJGameDevSupport",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "HJGameDevSupport", targets: ["HJGameDevSupport"])],
    dependencies: [.package(path: "../sdk/Core")],
    targets: [
        .target(name: "HJGameDevSupport", dependencies: [.product(name: "HJGameCore", package: "Core")], path: ".", exclude: ["Tests", "Host", "Package.swift"], sources: ["LocalGameDelivery.swift"]),
        .testTarget(name: "HJGameDevSupportTests", dependencies: ["HJGameDevSupport"], path: "Tests")
    ]
)
