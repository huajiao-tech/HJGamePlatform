package dev.gameplatform.development

import android.util.Base64
import android.util.JsonReader
import android.util.JsonToken
import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkConfig
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.StringReader
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.KeyFactory
import java.security.MessageDigest
import java.security.Signature
import java.security.spec.X509EncodedKeySpec

/** Debug source component. Call read() on an I/O dispatcher, then configure on main. */
class LocalGameDelivery(initial: Snapshot, private val remote: GamePackageTransport) {
    class Snapshot internal constructor(
        val workspaceId: String, val channel: String, val engineBuildId: String,
        val keyId: String, val publicKeyBase64: String, val revision: Long, val buildId: String,
        internal val catalog: ByteArray, internal val packages: Map<String, File>
    )

    @Volatile private var selected = initial

    fun pin(next: Snapshot) {
        require(next.workspaceId == selected.workspaceId && next.channel == selected.channel &&
            next.publicKeyBase64 == selected.publicKeyBase64 && next.engineBuildId == selected.engineBuildId) {
            "Switching a developer workspace requires restarting this Debug app"
        }
        require(next.revision >= selected.revision) { "Local developer revision cannot decrease" }
        selected = next
    }

    fun configure(builder: SdkConfig.Builder): SdkConfig.Builder {
        val embedded = builder.build().trustedCatalogKeys
        require(embedded.size == 1 && embedded[selected.keyId]?.encoded?.let {
            Base64.encodeToString(it, Base64.NO_WRAP) == selected.publicKeyBase64
        } == true) { "Local delivery must use the SDK embedded catalog signing identity" }
        val catalogProvider = object : CatalogProvider.Cancelable {
            override fun load(uri: URI, maximumBytes: Int): ByteArray = bytes(maximumBytes, null)
            override fun load(uri: URI, maximumBytes: Int, cancellation: CancellationSignal): ByteArray = bytes(maximumBytes, cancellation)
            private fun bytes(maximum: Int, cancellation: CancellationSignal?): ByteArray {
                cancelled(cancellation)
                val value = selected.catalog.clone()
                require(value.size <= maximum) { "Oversized local catalog" }
                cancelled(cancellation)
                return value
            }
        }
        val transport = object : GamePackageTransport.Cancelable {
            override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress) = copy(uri, expectedBytes, target, progress, null)
            override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal) = copy(uri, expectedBytes, target, progress, cancellation)
            private fun copy(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal?) {
                val snapshot = selected
                val source = snapshot.packages[uri.toASCIIString()]
                if (source == null) {
                    require(uri.host?.endsWith(".hjgame.invalid") != true) { "Unknown local package; no network fallback" }
                    if (cancellation != null && remote is GamePackageTransport.Cancelable) remote.download(uri, expectedBytes, target, progress, cancellation)
                    else { cancelled(cancellation); remote.download(uri, expectedBytes, target, progress); cancelled(cancellation) }
                    return
                }
                require(source.length() == expectedBytes && expectedBytes in 1..MAX_PACKAGE) { "Local package length changed" }
                source.inputStream().use { input ->
                    target.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var written = 0L
                        while (true) {
                            cancelled(cancellation)
                            val count = input.read(buffer)
                            if (count < 0) break
                            require(written + count <= expectedBytes) { "Local package exceeds declared size" }
                            output.write(buffer, 0, count); written += count
                            progress.onBytes(written, expectedBytes); cancelled(cancellation)
                        }
                        require(written == expectedBytes) { "Truncated local package" }
                    }
                }
            }
        }
        return builder.catalogProvider(catalogProvider).packageTransport(transport)
    }

    companion object {
        private const val MAX_PACKAGE = 64L * 1024 * 1024
        private val hex32 = Regex("[a-f0-9]{32}")
        private val hex64 = Regex("[a-f0-9]{64}")

        private fun cancelled(signal: CancellationSignal?) {
            if (signal?.isCancelled() == true) throw IOException("Local developer transfer cancelled")
        }

        /** Device-scoped debug configuration. Absence is normal; corruption never falls back. */
        fun read(rootDirectory: File): Snapshot? {
            val root = rootDirectory.canonicalFile
            val current = File(root, "current.json")
            if (!current.exists()) return null
            val profile = json(readBounded(root, "current.json", 64 * 1024))
            if (profile.opt("mode") == "hjgame-disabled") {
                exact(profile, setOf("schemaVersion", "mode")); require(profile.opt("schemaVersion") == 1L)
                return null // Explicitly disabled; no shared trusted records are removed.
            }
            exact(profile, setOf("schemaVersion", "mode", "workspaceId", "catalogChannel", "runtimeSourceCommit", "engineBuildId", "platform",
                "keyId", "publicKeyBase64", "revision", "gameId", "buildId", "catalogPath", "catalogSha256", "packages"))
            require(profile.getLong("schemaVersion") == 1L && profile.getString("mode") == "hjgame-local" && profile.getString("platform") == "android")
            val workspace = profile.getString("workspaceId").also { require(hex32.matches(it)) }
            val runtime = profile.getString("runtimeSourceCommit").also { require(it.matches(Regex("[a-f0-9]{40}"))) }
            val channel = profile.getString("catalogChannel").also { require(it == "dev-${runtime.take(12)}-$workspace") }
            val keyId = profile.getString("keyId").also { require(it.matches(Regex("[A-Za-z0-9_.-]{1,64}"))) }
            val build = profile.getString("buildId").also { require(hex64.matches(it)) }
            val prefix = "snapshots/$build/"
            val catalogPath = profile.getString("catalogPath").also { require(it == prefix + "catalog.json") }
            val catalog = readBounded(root, catalogPath, 512 * 1024)
            require(hash(catalog) == profile.getString("catalogSha256")) { "Local catalog hash mismatch" }
            val envelope = json(catalog)
            exact(envelope, setOf("schemaVersion", "algorithm", "keyId", "payloadBase64", "signatureBase64"))
            require(envelope.getLong("schemaVersion") == 1L && envelope.getString("algorithm") == "ECDSA_P256_SHA256" && envelope.getString("keyId") == keyId)
            val publicKey = profile.getString("publicKeyBase64")
            val der = decode(publicKey)
            require(der.size == 91 && der.take(27).toByteArray().contentEquals(hex("3059301306072a8648ce3d020106082a8648ce3d03010703420004")))
            val payload = decode(envelope.getString("payloadBase64"))
            val verifier = Signature.getInstance("SHA256withECDSA")
            verifier.initVerify(KeyFactory.getInstance("EC").generatePublic(X509EncodedKeySpec(der)))
            verifier.update(payload)
            require(verifier.verify(decode(envelope.getString("signatureBase64")))) { "Local catalog signature mismatch" }
            val fields = json(payload)
            val revision = profile.getLong("revision").also { require(it in 1..9007199254740991L) }
            require(fields.getString("catalogChannel") == channel && fields.getLong("catalogRevision") == revision && fields.getLong("runtimeApiVersion") == 1L)
            val gameId = profile.getString("gameId")
            val games = fields.getJSONArray("games")
            val matches = (0 until games.length()).map { games.getJSONObject(it) }.filter { it.getString("gameId") == gameId }
            require(matches.size == 1 && matches.single().getString("status") == "active")
            val artifact = matches.single().getJSONObject("artifacts").getJSONObject("android")
            val engine = profile.getString("engineBuildId").also { require(it == artifact.getString("engineBuildId")) }
            val locations = profile.getJSONObject("packages")
            require(locations.length() == 1) { "Only the selected game's platform package may be overridden" }
            val uri = artifact.getString("packageUrl")
            val expectedHash = artifact.getString("archiveSha256").also { require(hex64.matches(it)) }
            require(URI(uri).scheme == "https" && URI(uri).host == "$workspace.hjgame.invalid" &&
                URI(uri).rawPath == "/$build/$expectedHash.zip" && !URI(uri).isOpaque && URI(uri).userInfo == null && URI(uri).query == null && URI(uri).fragment == null)
            val relative = locations.getString(uri).also { require(it == prefix + "$expectedHash.zip") }
            val file = safeFile(root, relative)
            require(file.length() == artifact.getLong("archiveSize") && file.length() in 1..MAX_PACKAGE && hash(file) == expectedHash) { "Local package integrity failure" }
            return Snapshot(workspace, channel, engine, keyId, publicKey, revision, build, catalog, mapOf(uri to file))
        }

        private fun safeFile(root: File, relative: String): File {
            require(relative.isNotEmpty() && !relative.startsWith('/') && '\\' !in relative && ':' !in relative &&
                relative.split('/').none { it.isEmpty() || it == "." || it == ".." })
            val file = File(root, relative)
            require(file.canonicalFile == file.absoluteFile && file.isFile && file.canonicalPath.startsWith(root.path + File.separator)) { "Unsafe local developer path" }
            return file
        }
        private fun readBounded(root: File, relative: String, maximum: Int): ByteArray {
            val file = safeFile(root, relative)
            require(file.length() in 1..maximum.toLong()) { "Oversized local developer metadata" }
            return file.inputStream().use { input ->
                val output = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer, 0, minOf(buffer.size, maximum + 1 - output.size()))
                    if (count < 0) break
                    output.write(buffer, 0, count)
                    require(output.size() <= maximum) { "Oversized local developer metadata" }
                }
                output.toByteArray()
            }
        }
        private fun decode(value: String): ByteArray = Base64.decode(value, Base64.DEFAULT).also {
            require(Base64.encodeToString(it, Base64.NO_WRAP) == value) { "Non-canonical Base64" }
        }
        private fun hex(value: String): ByteArray = value.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
        private fun hash(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        private fun hash(file: File): String {
            val digest = MessageDigest.getInstance("SHA-256")
            file.inputStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) { val count = input.read(buffer); if (count < 0) break; digest.update(buffer, 0, count) }
            }
            return digest.digest().joinToString("") { "%02x".format(it) }
        }
        private fun exact(value: JSONObject, names: Set<String>) { require(value.keys().asSequence().toSet() == names) { "Unexpected developer metadata fields" } }

        /** JsonReader rejects duplicates and coercions before JSONObject is used for access. */
        private fun json(raw: ByteArray): JSONObject {
            val text = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(raw)).toString()
            JsonReader(StringReader(text)).use { reader ->
                reader.isLenient = false
                val value = readValue(reader)
                require(value is JSONObject && reader.peek() == JsonToken.END_DOCUMENT)
                return value
            }
        }
        private fun readValue(reader: JsonReader, depth: Int = 0): Any {
            require(depth <= 32) { "Developer JSON nesting limit exceeded" }
            return when (reader.peek()) {
            JsonToken.BEGIN_OBJECT -> {
                val result = JSONObject(); val names = hashSetOf<String>(); reader.beginObject()
                while (reader.hasNext()) { val name = reader.nextName(); require(names.add(name)) { "Duplicate JSON field" }; result.put(name, readValue(reader, depth + 1)) }
                reader.endObject(); result
            }
            JsonToken.BEGIN_ARRAY -> { val result = JSONArray(); reader.beginArray(); while (reader.hasNext()) result.put(readValue(reader, depth + 1)); reader.endArray(); result }
            JsonToken.STRING -> reader.nextString()
            JsonToken.NUMBER -> reader.nextString().also { require(it.matches(Regex("-?(0|[1-9][0-9]*)"))) }.toLong()
            JsonToken.BOOLEAN -> reader.nextBoolean()
            JsonToken.NULL -> { reader.nextNull(); JSONObject.NULL }
            else -> throw IllegalArgumentException("Invalid developer JSON")
        }
        }
    }
}
