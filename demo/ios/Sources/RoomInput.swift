import Foundation

enum InvitationError: LocalizedError {
    case invalid
    var errorDescription: String? { "请填写完整房号或本 Demo 入口的邀请链接" }
}

enum RoomInput {
    static func parse(_ value: String, origin: String? = nil) throws -> String {
        let text = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.contains("://") {
            guard let origin, let service = URLComponents(string: origin), let host = service.host?.lowercased(),
                  let url = URLComponents(string: text), url.scheme?.lowercased() == "https",
                  url.host?.lowercased() == host, (url.port ?? 443) == (service.port ?? 443),
                  url.percentEncodedPath == "/demo/", url.user == nil, url.password == nil, url.fragment == nil else { throw InvitationError.invalid }
            let rooms = (url.queryItems ?? []).filter { $0.name == "room_id" }
            let games = (url.queryItems ?? []).filter { $0.name == "mg_id" }
            guard rooms.count == 1, let room = rooms.first?.value,
                  games.isEmpty || games.count == 1 && games.first?.value == "20000001" else { throw InvitationError.invalid }
            return try parse(room, origin: origin)
        }
        guard text.range(of: "^d-[A-Za-z0-9_-]{1,125}$", options: .regularExpression) != nil else { throw InvitationError.invalid }
        return text
    }
}
