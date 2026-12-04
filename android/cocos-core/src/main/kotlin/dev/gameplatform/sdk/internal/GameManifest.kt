package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import java.util.Collections

internal data class GameManifest(
    val gameId: String,
    val version: String,
    val platform: String?,
    val engineBuildId: String,
    val runtimeApiVersion: Int,
    val bundle: String,
    val scene: String,
    val files: Map<String, FileSpec>,
    val minSdkVersion: String? = null,
    val schemaVersion: Int = 3,
) {
    data class FileSpec(val path: String, val size: Long, val sha256: String)

    fun requireIdentity(game: CatalogModels.Game, artifact: CatalogModels.Artifact, runtimeApi: Int, expectedPlatform: String, direct: Boolean = false) {
        requireSDK(dev.gameplatform.sdk.core.BuildConfig.SDK_VERSION)
        if (direct) {
            if (gameId != game.gameId || (platform != null && platform != expectedPlatform)) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package identity differs from authorized resource")
            return
        }
        if (gameId != game.gameId || version != game.version || (platform != null && platform != expectedPlatform) ||
            bundle != game.bundle || scene != game.scene) {
            throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package identity differs from signed catalog")
        }
    }

    fun requireSDK(actual: String) {
        check(SdkVersion.valid(actual)) { "Invalid embedded SDK version" }
        val minimum = minSdkVersion ?: return
        if (SdkVersion.compare(actual, minimum) < 0) throw SdkError(SdkError.Code.INCOMPATIBLE_RUNTIME,
            "SDK upgrade required: installed $actual, required $minimum")
    }

    companion object {
        const val MAX_FILE_BYTES = 16L * 1024 * 1024
        const val MAX_EXPANDED_BYTES = 64L * 1024 * 1024
        const val MAX_ENTRIES = 1024

        fun parse(bytes: ByteArray): GameManifest {
            val root = ContentJson.read(bytes, SdkError.Code.PACKAGE_FORMAT, MAX_FILE_BYTES.toInt())
            val schema = root.integer("schemaVersion", 3, 4).toInt()
            val common = setOf("schemaVersion", "gameId", "version", "runtimeApiVersion", "bundleName", "entryScene", "files")
            root.exact(if (schema == 3) common + setOf("platform", "engineBuildId") else common,
                if (schema == 3) setOf("requiredCapabilities", "minSdkVersion") else setOf("platform", "minSdkVersion"))
            val minimum = if ("minSdkVersion" in root.names) root.string("minSdkVersion").also {
                root.check(SdkVersion.valid(it), "Invalid minSdkVersion")
            } else null
            val game = CatalogModels.identifier(root, "gameId")
            val version = root.string("version")
            root.check(version.matches(CatalogModels.SEMVER), "Invalid package version")
            val platform = if ("platform" in root.names) root.string("platform").also {
                root.check(it in setOf("android", "ios", "harmony"), "Invalid package platform")
            } else null
            val engine = if (schema == 3) root.string("engineBuildId").also {
                root.check(it.isNotBlank() && it.length <= 256, "Invalid engineBuildId")
            } else ""
            val runtime = root.integer("runtimeApiVersion", maximum = Int.MAX_VALUE.toLong()).toInt()
            val bundle = CatalogModels.identifier(root, "bundleName")
            val scene = CatalogModels.identifier(root, "entryScene")
            val declared = root.objects("files")
            root.check(declared.isNotEmpty() && declared.size < MAX_ENTRIES, "Invalid package entry count")
            val files = linkedMapOf<String, FileSpec>()
            val names = hashSetOf<String>()
            var total = bytes.size.toLong()
            for (entry in declared) {
                entry.exact(setOf("path", "size", "sha256"))
                val path = PackagePaths.validate(entry.string("path"))
                entry.check(path.startsWith("bundle/"), "Manifest cannot declare itself")
                entry.check(names.add(PackagePaths.collisionKey(path)), "Duplicate package path")
                val size = entry.integer("size", 0, MAX_FILE_BYTES)
                val hash = entry.string("sha256")
                entry.check(hash.matches(CatalogModels.HASH), "Invalid package file hash")
                total += size
                entry.check(total <= MAX_EXPANDED_BYTES, "Expanded package exceeds size limit")
                files[path] = FileSpec(path, size, hash)
            }
            // These are the Cocos native Bundle entry points, not game-specific requirements.
            root.check(files.keys.containsAll(listOf("bundle/cc.config.json", "bundle/index.js")), "Cocos Bundle entry points are missing")
            for (path in names) {
                var parent = path.substringBeforeLast('/', "")
                while (parent.isNotEmpty()) {
                    root.check(parent !in names, "Package file shadows a directory")
                    parent = parent.substringBeforeLast('/', "")
                }
            }
            return GameManifest(game, version, platform, engine, runtime, bundle, scene, Collections.unmodifiableMap(files), minimum, schema)
        }
    }
}
