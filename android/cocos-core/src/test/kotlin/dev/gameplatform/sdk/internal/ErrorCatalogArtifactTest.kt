package dev.gameplatform.sdk.internal

import java.io.File
import java.net.URLClassLoader
import java.util.zip.ZipFile
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class ErrorCatalogArtifactTest {
    @Test fun deliveredClassWorksWithoutAnyRuntimeCatalogFile() {
        val aar = File("build/outputs/aar/cocos-core-release.aar")
        assertTrue("assembleRelease must precede this artifact check", aar.isFile)
        val jar = File.createTempFile("gp-error-artifact-", ".jar")
        try {
            ZipFile(aar).use { zip -> zip.getInputStream(zip.getEntry("classes.jar")).use { input -> jar.outputStream().use { input.copyTo(it) } } }
            val name = "dev.gameplatform.sdk.internal.ErrorCatalogGenerated"
            val loader = object : URLClassLoader(arrayOf(jar.toURI().toURL()), javaClass.classLoader) {
                override fun loadClass(className: String, resolve: Boolean): Class<*> {
                    if (className != name) return super.loadClass(className, resolve)
                    return synchronized(this) { findLoadedClass(className) ?: findClass(className) }
                }
            }
            loader.use {
                val implementation = it.loadClass(name)
                assertNotSame(ErrorCatalogGenerated::class.java, implementation)
                val report = implementation.getMethod("report", String::class.java, String::class.java, Int::class.javaPrimitiveType, String::class.java, Boolean::class.javaObjectType)
                val known = report.invoke(null,"core","NETWORK",2104,"downloading",true) as JSONObject
                assertEquals("RESOURCE_NETWORK",known.getString("key"));assertEquals("游戏资源下载失败",known.getString("message"))
                assertEquals(ErrorCatalogGenerated.SHA256,known.getString("catalogSha256"));assertTrue(known.getBoolean("sourceRetryable"))
                // The test reads the development baseline; the isolated compiled SDK only receives scalar arguments.
                val baseline = JSONObject(File("../../contracts/game-platform-v2/error-catalog.json").readText()).getJSONArray("errors")
                for (i in 0 until baseline.length()) {
                    val entry = baseline.getJSONObject(i)
                    val bindings = entry.getJSONArray("bindings")
                    for (j in 0 until bindings.length()) {
                        val binding = bindings.getJSONObject(j)
                        if (binding.getString("platform") != "android") continue
                        val actual = report.invoke(null, binding.getString("source"), binding.getString("code"), binding.getInt("legacyCode"), "checking", null) as JSONObject
                        for (field in listOf("key", "category", "message")) assertEquals(entry.getString(field), actual.getString(field))
                        assertEquals(ErrorCatalogGenerated.SHA256, actual.getString("catalogSha256"))
                        assertFalse(actual.has("sourceRetryable"))
                    }
                }
                val unknown = report.invoke(null,"core","future",2104,"checking",null) as JSONObject
                assertEquals("UNKNOWN",unknown.getString("key"));assertFalse(unknown.has("sourceRetryable"))
            }
        } finally { jar.delete() }
    }
}
