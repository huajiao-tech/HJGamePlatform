package dev.gameplatform.sdk.internal

import android.content.pm.ApplicationInfo
import dev.gameplatform.sdk.*
import org.json.JSONObject
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.Assert.*
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.nio.file.StandardCopyOption.REPLACE_EXISTING

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], manifest = Config.NONE)
class PlatformLocalDeliveryTest {
    @get:Rule val temporary = TemporaryFolder()
    private val signer = CatalogTestSigner(embedded = true)
    private lateinit var root: File
    private var remoteCalls = 0
    private var remoteBytes = byteArrayOf()
    private fun configuration() = SdkConfig.Builder().packageTransport { _, _, target, progress ->
        remoteCalls++; target.writeBytes(remoteBytes); progress.onBytes(remoteBytes.size.toLong(), remoteBytes.size.toLong())
    }.build()

    @Before fun enable() {
        val app = RuntimeEnvironment.getApplication()
        app.applicationInfo.flags = app.applicationInfo.flags or ApplicationInfo.FLAG_DEBUGGABLE
        root = File(app.filesDir.canonicalFile, "hjgame-runtime")
        if (root.exists()) root.deleteRecursively()
        PlatformLocalDelivery.enable(app)
        mode("usb")
    }
    @After fun reset() { PlatformLocalDelivery.resetForTest(); if (root.exists()) root.deleteRecursively() }
    private fun zip(game: String = "billiards", version: String = "1.0.5", minimum: String? = null): ByteArray {
        val manifest = JSONObject(PackageFixtures.manifest()).put("gameId", game).put("bundleName", game).put("version", version)
        if (minimum != null) { manifest.put("schemaVersion", 4).put("minSdkVersion", minimum); manifest.remove("platform"); manifest.remove("engineBuildId"); manifest.remove("requiredCapabilities") }
        return PackageFixtures.packageBytes(manifest = manifest.toString())
    }
    private fun mode(value: String) { File(root, "usb").mkdirs(); File(root, "usb/mode.json").writeText("{\"mode\":\"$value\"}") }
    private fun directory(game: String) = File(root, "usb/games/$game")
    private fun stage(game: String, bytes: ByteArray, revision: Int = 1, version: String = "1.0.5", signing: CatalogTestSigner = signer) {
        val folder = directory(game); File(folder, "incoming").mkdirs()
        val sha = PackageFixtures.sha(bytes)
        File(folder, "incoming/$revision-$sha.zip").writeBytes(bytes)
        val payload = JSONObject().put("schemaVersion", 2).put("mode", "hjgame-usb").put("workspaceId", "a".repeat(32))
            .put("revision", revision).put("gameId", game).put("version", version).put("platform", "android")
            .put("archiveSize", bytes.size).put("archiveSha256", sha).toString().toByteArray()
        File(folder, "pending.json").writeBytes(signing.signed(payload))
    }
    private fun prepare(game: String, token: OperationToken = OperationToken()): DeliveryEngine.Prepared {
        val config = configuration()
        val disk = ContentDisk(File(temporary.root.canonicalFile, "cache"))
        val engine = DeliveryEngine(config, null, PackageStore(disk, null), {})
        val network = remoteBytes.takeIf { it.isNotEmpty() } ?: zip(game)
        val request = GameRequest(game, "usb-test").also { it.contentSource = ResolvedContent(URI("https://example.test/$game.zip"), network.size.toLong(), PackageFixtures.sha(network), "android") }
        return engine.prepare(request, token) { _, _, _ -> }
    }
    @Test fun multipleGamesSurviveSwitchingAndCacheReopen() {
        val a = zip(); val b = zip("gomoku", minimum = "0.4.1")
        stage("billiards", a); stage("gomoku", b)
        prepare("billiards").also { assertEquals("usb", it.source); it.installed.close() }
        prepare("gomoku").also { assertEquals("gomoku", it.installed.manifest.gameId); it.installed.close() }
        prepare("billiards").also { assertTrue(it.cacheHit); assertEquals("usb", it.source); it.installed.close() }
        assertArrayEquals(a, File(directory("billiards"), "game.zip").readBytes())
        assertArrayEquals(b, File(directory("gomoku"), "game.zip").readBytes())
        assertEquals(0, remoteCalls)
        assertFalse(File(directory("gomoku"), "pending.json").exists())
    }
    @Test fun updatingBPreservesAnInstalledALease() {
        stage("billiards", zip()); val a = prepare("billiards")
        stage("gomoku", zip("gomoku")); prepare("gomoku").installed.close()
        val newer = zip("gomoku", "1.0.6", "0.4.1")
        stage("gomoku", newer, 2, "1.0.6")
        prepare("gomoku").also { assertEquals("1.0.6", it.installed.manifest.version); it.installed.close() }
        assertEquals("1.0.5", a.installed.manifest.version); assertTrue(a.installed.content.isDirectory)
        a.installed.close()
    }
    @Test fun missingPackageUsesNetworkAndLaterPushDoesNotRequireProcessRestart() {
        remoteBytes = zip()
        prepare("billiards").also { assertEquals("network", it.source); assertTrue(it.usbMiss); it.installed.close() }
        stage("billiards", remoteBytes)
        prepare("billiards").also { assertEquals("usb", it.source); assertFalse(it.cacheHit); it.installed.close() }
        assertEquals(1, remoteCalls)
    }
    @Test fun corruptedPendingNeverUsesNetworkOrReplacesAcceptedZip() {
        val original = zip(); stage("billiards", original); prepare("billiards").installed.close()
        val newer = zip(version = "1.0.6"); stage("billiards", newer, 2, "1.0.6")
        File(directory("billiards"), "incoming/2-${PackageFixtures.sha(newer)}.zip").writeBytes(ByteArray(newer.size))
        assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) { prepare("billiards") }.code)
        assertArrayEquals(original, File(directory("billiards"), "game.zip").readBytes()); assertEquals(0, remoteCalls)
    }
    @Test fun missingModeDefaultsToNetworkAndIgnoresBrokenReceipt() {
        stage("billiards", zip(), signing = CatalogTestSigner())
        File(root, "usb/mode.json").delete(); remoteBytes = zip()
        prepare("billiards").also { assertEquals("network", it.source); assertFalse(it.usbMiss); it.installed.close() }
        assertEquals(1, remoteCalls)
    }
    @Test fun explicitNetworkIgnoresBrokenLocalPackage() {
        stage("billiards", zip(), signing = CatalogTestSigner()); mode("network"); remoteBytes = zip()
        prepare("billiards").also { assertEquals("network", it.source); assertFalse(it.usbMiss); it.installed.close() }
    }
    @Test fun invalidModeFailsBeforeNetworkOrPackageAdmission() {
        File(root, "usb/mode.json").writeText("{\"mode\":true}")
        assertThrows(SdkError::class.java) { prepare("billiards") }; assertEquals(0, remoteCalls)
    }
    @Test fun modeIsFixedForAnExistingDeliveryEngine() {
        remoteBytes = zip(); mode("network")
        val config = configuration()
        val engine = DeliveryEngine(config, null, PackageStore(ContentDisk(File(temporary.root.canonicalFile, "fixed-mode-cache")), null), {})
        val request = GameRequest("billiards", "fixed-mode").also { it.contentSource = ResolvedContent(URI("https://example.test/billiards.zip"), remoteBytes.size.toLong(), PackageFixtures.sha(remoteBytes), "android") }
        engine.prepare(request, OperationToken()) { _, _, _ -> }.installed.close()
        stage("billiards", remoteBytes); mode("usb")
        engine.prepare(request, OperationToken()) { _, _, _ -> }.also { assertEquals("network", it.source); assertTrue(it.cacheHit); it.installed.close() }
        prepare("billiards").also { assertEquals("usb", it.source); it.installed.close() }
        assertEquals(1, remoteCalls)
    }
    @Test fun cleanupClosesModeWhileBusyThenDeletesOnlyUsbAndLegacyInputs() {
        val app = RuntimeEnvironment.getApplication()
        stage("billiards", zip()); val installed = prepare("billiards")
        val networkMarker = File(root, "hjgame/network-marker").apply { parentFile!!.mkdirs(); writeText("keep") }
        val legacy = File(app.filesDir.canonicalFile, "hjgame-dev/games/legacy").apply { mkdirs() }
        val previousUsb = File(app.filesDir.canonicalFile, "hjgame-dev/usb/old-cache").apply { mkdirs() }
        assertEquals("busy", PlatformLocalDelivery.clear(app, true).status)
        assertFalse(PlatformLocalDelivery.usbMode()); assertTrue(installed.installed.content.isDirectory)
        installed.installed.close()
        assertEquals("cleared", PlatformLocalDelivery.clear(app, false).status)
        assertFalse(File(root, "usb").exists()); assertFalse(legacy.exists()); assertTrue(networkMarker.isFile)
        assertFalse(previousUsb.exists())
        assertEquals("cleared", PlatformLocalDelivery.clear(app, false).status)
        assertFalse(File(root, "usb").exists())
    }
    @Test @Config(sdk = [24]) fun absentUsbCleanupDoesNotInitializeCoreOrCreateDirectories() {
        root.deleteRecursively()
        var result: LocalDevelopmentCleanupResult? = null
        HJGameSdk.clearLocalDevelopmentCache(RuntimeEnvironment.getApplication()) { result = it }
        assertEquals("cleared", result?.status); assertFalse(root.exists())
    }
    @Test fun insufficientMinimumCannotCommitPendingOrExecuteIt() {
        val original = zip(); stage("billiards", original); prepare("billiards").installed.close()
        stage("billiards", zip(version = "1.0.6", minimum = "0.4.2"), 2, "1.0.6")
        assertEquals(SdkError.Code.INCOMPATIBLE_RUNTIME, assertThrows(SdkError::class.java) { prepare("billiards") }.code)
        assertArrayEquals(original, File(directory("billiards"), "game.zip").readBytes())
        assertTrue(File(directory("billiards"), "pending.json").exists()); assertEquals(0, remoteCalls)
    }
    @Test fun crashAfterZipRenameFinishesTheMatchingReceipt() {
        val bytes = zip(minimum = "0.4.1"); stage("billiards", bytes)
        val folder = directory("billiards")
        Files.move(File(folder, "incoming/1-${PackageFixtures.sha(bytes)}.zip").toPath(), File(folder, "game.zip").toPath(), REPLACE_EXISTING)
        prepare("billiards").installed.close()
        assertTrue(File(folder, "current.json").isFile); assertFalse(File(folder, "pending.json").exists())
        assertArrayEquals(bytes, File(folder, "game.zip").readBytes())
    }
    @Test fun signatureFailureAndRollbackDoNotFallBack() {
        stage("billiards", zip(), signing = CatalogTestSigner())
        assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) { prepare("billiards") }.code)
        stage("billiards", zip(), 2); prepare("billiards").installed.close()
        stage("billiards", zip(version = "1.0.6"), 1, "1.0.6")
        assertEquals(SdkError.Code.PACKAGE_INTEGRITY, assertThrows(SdkError::class.java) { prepare("billiards") }.code)
        assertEquals(0, remoteCalls)
    }
    @Test fun optInIsAHostFlagAndDisabledModeNeverReadsLocalFiles() {
        val app = RuntimeEnvironment.getApplication()
        app.applicationInfo.flags = app.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE.inv()
        assertThrows(IllegalArgumentException::class.java) { PlatformLocalDelivery.enable(app) }
        stage("billiards", zip(), signing = CatalogTestSigner())
        PlatformLocalDelivery.resetForTest(); remoteBytes = zip()
        prepare("billiards").also { assertEquals("network", it.source); assertFalse(it.usbMiss); it.installed.close() }
        assertEquals(1, remoteCalls)
    }
    @Test fun cancellationLeavesTheAcceptedPackageAndOtherGameUntouched() {
        val a = zip(); stage("billiards", a); prepare("billiards").installed.close()
        stage("gomoku", zip("gomoku"))
        val token = OperationToken(); token.cancel()
        assertEquals(SdkError.Code.CANCELLED, assertThrows(SdkError::class.java) { prepare("gomoku", token) }.code)
        assertArrayEquals(a, File(directory("billiards"), "game.zip").readBytes())
        assertFalse(File(directory("gomoku"), "current.json").exists())
    }
}
