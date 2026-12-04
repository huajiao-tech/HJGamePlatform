package dev.gameplatform.demo

import java.net.URI
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class RoomInputTest {
    private val origin = URI("https://games.example.test")

    @Test fun trustedInvitationRetainsTheBackendRoom() {
        assertEquals("d-boot-abc", RoomInput.parse("d-boot-abc"))
        assertEquals("d-boot-abc", RoomInput.parse("$origin/demo/?room_id=d-boot-abc&mg_id=20000001", origin))
        assertEquals(RoomInput.Invitation("d-boot-abc", "20000002"), RoomInput.invitation("$origin/demo/?room_id=d-boot-abc&mg_id=20000002", origin))
        assertEquals(RoomInput.Invitation("d-boot-abc", "20000003"), RoomInput.invitation("$origin/demo/?room_id=d-boot-abc&mg_id=20000003", origin))
        assertEquals("d-boot-abc", RoomInput.parse("https://GAMES.example.test:443/demo/?room_id=d-boot-abc", origin))
    }
    @Test fun foreignOrAmbiguousInvitationsCannotSelectScope() {
        listOf(
            "https://other.test/demo/?room_id=d-boot-abc",
            "https://games.example.test:8443/demo/?room_id=d-boot-abc",
            "$origin/demo/?room_id=d-boot-abc&room_id=d-other",
            "$origin/demo/?room_id=d-boot-abc&mg_id=20000002&mg_id=20000003",
            "$origin/demo/?room_id=d-boot-abc&mg_id=-1",
            "d-room/../x",
        ).forEach { value ->
            assertThrows(IllegalArgumentException::class.java) { RoomInput.parse(value, origin) }
        }
    }

    @Test fun configuredServiceCanUseAnExplicitTlsPort() {
        val custom = URI("https://games.example.test:8443")
        assertEquals("d-boot-abc", RoomInput.parse("$custom/demo/?room_id=d-boot-abc", custom))
        assertThrows(IllegalArgumentException::class.java) { RoomInput.parse("$custom/demo/?room_id=d-boot-abc") }
    }
}
