import Foundation

@main enum RoomInputTests {
    static func main() throws {
        let origin = "https://games.example.test"
        let direct = try RoomInput.parse("d-boot-abc")
        let invitation = try RoomInput.parse(origin + "/demo/?room_id=d-boot-abc&mg_id=20000001", origin: origin)
        precondition(direct == "d-boot-abc")
        precondition(invitation == "d-boot-abc")
        let explicitPort = try RoomInput.parse("https://GAMES.example.test:443/demo/?room_id=d-boot-abc", origin: origin)
        precondition(explicitPort == "d-boot-abc")
        let custom = "https://games.example.test:8443"
        let customInvitation = try RoomInput.parse(custom + "/demo/?room_id=d-boot-abc", origin: custom)
        precondition(customInvitation == "d-boot-abc")
        for value in ["https://other.test/demo/?room_id=d-boot-abc", custom + "/demo/?room_id=d-boot-abc",
                      origin + "/demo/?room_id=d-boot-abc&room_id=d-other",
                      origin + "/demo/?room_id=d-boot-abc&mg_id=20000002", "d-room/../x"] {
            do { _ = try RoomInput.parse(value, origin: origin); fatalError("Foreign/ambiguous invitation accepted") } catch InvitationError.invalid { }
        }
        print("PASS: iOS invitation origin, game and room scope")
    }
}
