import PackagePlugin
import Foundation

@main struct CatalogTrustPlugin: BuildToolPlugin {
    func createBuildCommands(context: PluginContext, target: Target) throws -> [Command] {
        let root = URL(fileURLWithPath: context.package.directory.string).appendingPathComponent("../../..").standardizedFileURL
        let input = root.appendingPathComponent("content/internal/catalogidentity/catalog-signing.json")
        let marker = root.appendingPathComponent(".git")
        var git = marker
        if (try marker.resourceValues(forKeys: [.isDirectoryKey])).isDirectory != true {
            let pointer = try String(contentsOf: marker).trimmingCharacters(in: .whitespacesAndNewlines)
            guard pointer.hasPrefix("gitdir: ") else { throw CocoaError(.fileReadCorruptFile) }
            git = URL(fileURLWithPath: String(pointer.dropFirst(8)), relativeTo: root).standardizedFileURL
        }
        var inputs = [input, root.appendingPathComponent("VERSION"), git.appendingPathComponent("HEAD")]
        let head = try String(contentsOf: git.appendingPathComponent("HEAD")).trimmingCharacters(in: .whitespacesAndNewlines)
        if head.hasPrefix("ref: ") {
            let shared = git.appendingPathComponent("commondir")
            let common = FileManager.default.fileExists(atPath: shared.path)
                ? URL(fileURLWithPath: try String(contentsOf: shared).trimmingCharacters(in: .whitespacesAndNewlines), relativeTo: git).standardizedFileURL : git
            for file in [common.appendingPathComponent(String(head.dropFirst(5))), common.appendingPathComponent("packed-refs")] where FileManager.default.fileExists(atPath: file.path) { inputs.append(file) }
        }
        let output = context.pluginWorkDirectory.appending("EmbeddedCatalogTrust.generated.swift")
        return [.buildCommand(displayName: "Embed fixed catalog public key and SDK release identity", executable: try context.tool(named: "CatalogTrustGenerator").path,
                              arguments: [input.path, output.string], inputFiles: inputs.map { Path($0.path) }, outputFiles: [output])]
    }
}
