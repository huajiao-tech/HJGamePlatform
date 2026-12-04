import Foundation

/// Bounded structural parser preserving integer tokens and duplicate property names.
/// Foundation decodes only string escapes, never signed object or numeric semantics.
enum JSONValue: Equatable {
    case object([String: JSONValue]), array([JSONValue]), string(String), number(String), bool(Bool), null
}

struct ContentFields {
    let values: [String: JSONValue]
    let code: HJGameErrorCode
    var names: Set<String> { Set(values.keys) }
    func check(_ condition: Bool, _ message: String) throws {
        if !condition { throw GameError(code, message) }
    }
    func exact(_ required: Set<String>, optional: Set<String> = []) throws {
        try check(required.isSubset(of: names) && names.isSubset(of: required.union(optional)), "Invalid JSON fields")
    }
    func string(_ name: String) throws -> String {
        guard case .string(let value) = values[name] else { throw GameError(code, "Expected string: \(name)") }
        return value
    }
    func integer(_ name: String, minimum: Int64 = 1, maximum: Int64 = .max) throws -> Int64 {
        guard case .number(let raw) = values[name], raw.range(of: "^(0|[1-9][0-9]*)$", options: .regularExpression) != nil,
              let number = Int64(raw), number >= minimum, number <= maximum else {
            throw GameError(code, "Invalid unsigned integer: \(name)")
        }
        return number
    }
    func object(_ name: String) throws -> ContentFields {
        guard case .object(let value) = values[name] else { throw GameError(code, "Expected object: \(name)") }
        return ContentFields(values: value, code: code)
    }
    func objects(_ name: String) throws -> [ContentFields] {
        guard case .array(let values) = values[name] else { throw GameError(code, "Expected array: \(name)") }
        return try values.map {
            guard case .object(let value) = $0 else { throw GameError(code, "Expected object array: \(name)") }
            return ContentFields(values: value, code: code)
        }
    }
}

enum ContentJSON {
    static func read(_ data: Data, code: HJGameErrorCode = .catalogFormat, maximum: Int = 512 * 1024) throws -> ContentFields {
        guard !data.isEmpty, data.count <= maximum, let text = String(data: data, encoding: .utf8), !text.hasPrefix("\u{FEFF}") else {
            throw GameError(code, "Invalid content UTF-8 JSON")
        }
        do {
            var parser = Parser(bytes: Array(data))
            let value = try parser.value(depth: 0)
            parser.whitespace()
            guard parser.position == parser.bytes.count, case .object(let fields) = value else { throw ParseError.invalid }
            return ContentFields(values: fields, code: code)
        } catch { throw GameError(code, "Invalid content JSON") }
    }
    private enum ParseError: Error { case invalid }
    private struct Parser {
        let bytes: [UInt8]
        var position = 0
        var current: UInt8? { position < bytes.count ? bytes[position] : nil }
        mutating func whitespace() { while let b = current, [9, 10, 13, 32].contains(b) { position += 1 } }
        mutating func take(_ byte: UInt8) throws {
            guard current == byte else { throw ParseError.invalid }; position += 1
        }
        mutating func value(depth: Int) throws -> JSONValue {
            guard depth <= 32 else { throw ParseError.invalid }
            whitespace()
            switch current {
            case 123:
                position += 1; whitespace()
                var fields: [String: JSONValue] = [:]
                if current != 125 {
                    while true {
                        let key = try string()
                        guard fields[key] == nil else { throw ParseError.invalid }
                        whitespace(); try take(58)
                        fields[key] = try value(depth: depth + 1)
                        whitespace()
                        if current != 44 { break }
                        position += 1; whitespace()
                    }
                }
                try take(125); return .object(fields)
            case 91:
                position += 1; whitespace()
                var items: [JSONValue] = []
                if current != 93 {
                    while true {
                        items.append(try value(depth: depth + 1)); whitespace()
                        if current != 44 { break }; position += 1
                    }
                }
                try take(93); return .array(items)
            case 34: return .string(try string())
            case 116: try literal("true"); return .bool(true)
            case 102: try literal("false"); return .bool(false)
            case 110: try literal("null"); return .null
            default:
                let begin = position
                while let b = current, ![9, 10, 13, 32, 44, 93, 125].contains(b) { position += 1 }
                let raw = String(decoding: bytes[begin..<position], as: UTF8.self)
                guard raw.range(of: "^-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?$", options: .regularExpression) != nil else { throw ParseError.invalid }
                return .number(raw)
            }
        }
        mutating func literal(_ value: String) throws { for b in value.utf8 { try take(b) } }
        mutating func string() throws -> String {
            let begin = position
            try take(34)
            while let b = current {
                position += 1
                guard b >= 32 else { throw ParseError.invalid }
                if b == 34 {
                    return try JSONDecoder().decode(String.self, from: Data(bytes[begin..<position]))
                }
                if b == 92 {
                    guard let escape = current, [34, 92, 47, 98, 102, 110, 114, 116, 117].contains(escape) else { throw ParseError.invalid }
                    position += 1
                    if escape == 117 {
                        for _ in 0..<4 {
                            guard let digit = current, (48...57).contains(digit) || (65...70).contains(digit) || (97...102).contains(digit) else { throw ParseError.invalid }
                            position += 1
                        }
                    }
                }
            }
            throw ParseError.invalid
        }
    }
}
