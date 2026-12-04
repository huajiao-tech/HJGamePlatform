import Foundation

/// SDK capability versions exclude resource versions and Pod candidate suffixes.
enum SdkVersion {
    static func parts(_ value: String) -> [Int]? {
        let parts = value.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        var result: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.count <= 3, part.utf8.allSatisfy({ $0 >= 48 && $0 <= 57 }),
                  let number = Int(part), String(number) == part else { return nil }
            result.append(number)
        }
        return result
    }
    static func valid(_ value: String) -> Bool { parts(value) != nil }
    static func require(_ actual: String, minimum: String?) throws {
        guard let current = parts(actual) else { throw GameError(.incompatibleRuntime, "Invalid embedded SDK version") }
        guard let minimum = minimum else { return }
        guard let required = parts(minimum) else { throw GameError(.packageFormat, "Invalid minSdkVersion") }
        if current.lexicographicallyPrecedes(required) {
            throw GameError(.incompatibleRuntime, "SDK upgrade required: installed \(actual), required \(minimum)")
        }
    }
}
