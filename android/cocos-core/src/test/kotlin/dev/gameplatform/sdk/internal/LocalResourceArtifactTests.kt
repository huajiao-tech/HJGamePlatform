package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.net.URI
import java.net.URLClassLoader
import java.util.zip.ZipFile

/** Explicit local artifacts only; these checks do not launch a Native game. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class LocalResourceArtifactTests {
    @get:Rule val temporary = TemporaryFolder()

    @Test fun actualCreatorPackagesPrepareAndReopenOnTheNewCoreAndParseOnThePublishedOldSDK() {
        checkPackages("HJGAME_LOCAL_RESOURCE_RECORDS")
    }

    @Test fun unchangedProductionPackagesPrepareAndReopenOnTheNewCoreAndParseOnThePublishedOldSDK() {
        checkPackages("HJGAME_PRODUCTION_RESOURCE_RECORDS")
    }

    private fun checkPackages(inputName: String) {
        val input = System.getenv(inputName)
        val sdk = System.getenv("HJGAME_LEGACY_ANDROID_AAR")
        assumeTrue("Supply the exact local resource and old SDK artifacts", input != null && sdk != null)
        val oldJar = temporary.newFile("old-sdk.jar")
        ZipFile(sdk!!).use { archive -> archive.getInputStream(archive.getEntry("classes.jar")).use { oldJar.writeBytes(it.readBytes()) } }
        val parent = javaClass.classLoader
        val loader = object : URLClassLoader(arrayOf(oldJar.toURI().toURL()), parent) {
            override fun loadClass(name: String, resolve: Boolean): Class<*> = synchronized(this) {
                val value = findLoadedClass(name) ?: (if (name.startsWith("dev.gameplatform.sdk.")) runCatching { findClass(name) }.getOrNull() else null)
                    ?: super.loadClass(name, false)
                if (resolve) resolveClass(value)
                value
            }
        }
        loader.use {
            val oldClass = loader.loadClass("dev.gameplatform.sdk.internal.GameManifest")
            assertNotSame(GameManifest::class.java, oldClass)
            val companion = oldClass.getField("Companion").get(null)
            val parse = companion.javaClass.getMethod("parse", ByteArray::class.java)
            val records = JSONObject(File(input!!).readText()).getJSONArray("records")
            var checked = 0
            for (index in 0 until records.length()) {
                val row = records.getJSONObject(index)
                if (row.getString("platform") != "android") continue
                val packageFile = File(row.getString("package"))
                val bytes = packageFile.readBytes()
                assertEquals(row.getString("archiveSha256"), PackageFixtures.sha(bytes))
                val old = ZipFile(packageFile).use { archive ->
                    parse.invoke(companion, archive.getInputStream(archive.getEntry("manifest.json")).use { it.readBytes() })
                }
                val gameID = row.getString("gameId")
                assertEquals(gameID, oldClass.getMethod("getGameId").invoke(old))
                var downloads = 0
                val config = SdkConfig.Builder().catalogProvider { _, _ -> error("No catalog is needed") }
                    .packageTransport { _, _, target, progress -> downloads++; target.writeBytes(bytes); progress.onBytes(bytes.size.toLong(), bytes.size.toLong()) }.build()
                val disk = ContentDisk(File(temporary.root.canonicalFile, gameID))
                val engine = DeliveryEngine(config, null, PackageStore(disk, null)) {}
                val request = GameRequest(gameID, "local-artifact").also { request ->
                    request.contentSource = ResolvedContent(URI("https://example.test/resource.zip"), bytes.size.toLong(), row.getString("archiveSha256"), "android")
                }
                val first = engine.prepare(request, OperationToken()) { _, _, _ -> }.installed
                assertEquals(row.getString("version"), first.manifest.version)
                assertNull(first.manifest.minSdkVersion)
                val directory = first.directory; first.close()
                val cached = engine.prepare(request, OperationToken()) { _, _, _ -> }.installed
                assertEquals(directory, cached.directory); cached.close()
                assertEquals(1, downloads); checked++
            }
            assertEquals("Both actual Android game ZIPs are required", 2, checked)
        }
    }
}
