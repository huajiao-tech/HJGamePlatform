package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import java.net.URI
import java.util.Collections

internal object CatalogModels {
    const val MAX_ARCHIVE_BYTES = 64L * 1024 * 1024
    private val ID = Regex("[A-Za-z0-9_.-]{1,128}")
    private val CAPABILITY_ID = Regex("[a-z0-9][a-z0-9_.-]{0,127}")
    val HASH = Regex("[0-9a-f]{64}")
    val SEMVER = Regex("(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?")

    data class Catalog(val revision: Long, val runtimeApiVersion: Int, val games: Map<String, Game>, val channel: String? = null)
    data class Game(val gameId: String, val version: String, val status: String, val bundle: String, val scene: String,
                    val artifacts: Map<String, Artifact>)
    data class Artifact(val url: URI, val size: Long, val sha256: String, val engineBuildId: String)

    fun parseCatalog(payload: ByteArray): Catalog {
        val root = ContentJson.read(payload)
        root.exact(setOf("catalogRevision", "runtimeApiVersion", "games"), setOf("catalogChannel"))
        val channel = if ("catalogChannel" in root.names) root.string("catalogChannel").also {
            root.check(validChannel(it), "Invalid catalog channel")
        } else null
        val revision = root.integer("catalogRevision")
        val runtime = root.integer("runtimeApiVersion", maximum = Int.MAX_VALUE.toLong()).toInt()
        val games = linkedMapOf<String, Game>()
        for (item in root.objects("games")) {
            item.exact(setOf("gameId", "version", "status", "entryBundle", "entryScene", "artifacts"),
                setOf("displayName", "description", "requiredCapabilities"))
            for (optional in listOf("displayName", "description")) if (optional in item.names) item.string(optional)
            val id = identifier(item, "gameId")
            val version = item.string("version")
            item.check(version.matches(SEMVER), "Invalid game version")
            val status = item.string("status")
            item.check(status == "active" || status == "disabled", "Invalid game status")
            val bundle = identifier(item, "entryBundle")
            val scene = identifier(item, "entryScene")
            val platforms = item.obj("artifacts")
            platforms.exact(setOf("android"), setOf("ios", "harmony"))
            val artifacts = linkedMapOf<String, Artifact>()
            for (platform in platforms.names) {
                val entry = platforms.obj(platform)
                entry.exact(setOf("platform", "engineBuildId", "packageUrl", "archiveSize", "archiveSha256"))
                entry.check(entry.string("platform") == platform, "Artifact platform mismatch")
                val engine = entry.string("engineBuildId")
                entry.check(engine.isNotBlank() && engine.length <= 256, "Invalid engineBuildId")
                val url = try { URI(entry.string("packageUrl")) } catch (error: IllegalArgumentException) {
                    throw SdkError(SdkError.Code.CATALOG_FORMAT, "Invalid package URL", false, error)
                } catch (error: java.net.URISyntaxException) {
                    throw SdkError(SdkError.Code.CATALOG_FORMAT, "Invalid package URL", false, error)
                }
                entry.check(url.scheme == "https" && url.host != null && url.userInfo == null, "Package URL must be credential-free HTTPS")
                val size = entry.integer("archiveSize", maximum = MAX_ARCHIVE_BYTES)
                val hash = entry.string("archiveSha256")
                entry.check(hash.matches(HASH), "Invalid archive hash")
                artifacts[platform] = Artifact(url, size, hash, engine)
            }
            item.check(!games.containsKey(id), "Duplicate gameId")
            games[id] = Game(id, version, status, bundle, scene, Collections.unmodifiableMap(artifacts))
        }
        return Catalog(revision, runtime, Collections.unmodifiableMap(games), channel)
    }

    fun identifier(item: ContentJson.Fields, field: String): String = item.string(field).also {
        item.check(it.matches(ID) && it != "." && it != "..", "Invalid $field")
    }
    fun validChannel(value: String): Boolean = value != "legacy" && value.matches(Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,63}"))

}
