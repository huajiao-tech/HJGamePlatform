// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "HJGameCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "HJGameCore", targets: ["HJGameCore"])],
    targets: [
        .target(name: "HJGameCore", plugins: [.plugin(name: "CatalogTrustPlugin")]),
        .executableTarget(name: "CatalogTrustGenerator", path: "Tools/CatalogTrustGenerator"),
        .plugin(name: "CatalogTrustPlugin", capability: .buildTool(), dependencies: ["CatalogTrustGenerator"]),
        .testTarget(name: "HJGameCoreTests", dependencies: ["HJGameCore"]),
    ]
)
