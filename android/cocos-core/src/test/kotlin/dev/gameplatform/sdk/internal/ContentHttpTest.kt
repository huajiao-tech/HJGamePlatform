package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkError
import okhttp3.Authenticator
import okhttp3.CookieJar
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import okhttp3.tls.HandshakeCertificates
import okhttp3.tls.HeldCertificate
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.net.CookieHandler
import java.net.CookieManager
import java.net.URI
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

class ContentHttpTest {
    @get:Rule val directory = TemporaryFolder()
    private lateinit var server: MockWebServer
    private lateinit var http: ContentHttp
    private val progress = GamePackageTransport.Progress { _, _ -> }
    private class Signal : CancellationSignal {
        private val cancelled = AtomicBoolean(false)
        private val actions = CopyOnWriteArrayList<Runnable>()
        override fun isCancelled() = cancelled.get()
        override fun onCancel(action: Runnable) { actions.add(action); if (cancelled.get() && actions.remove(action)) action.run() }
        fun cancel() {
            if (!cancelled.compareAndSet(false, true)) return
            for (action in actions) if (actions.remove(action)) action.run()
        }
    }

    @Before fun prepareHttpsServer() {
        val certificate = HeldCertificate.Builder().addSubjectAlternativeName("localhost").build()
        val serverKeys = HandshakeCertificates.Builder().heldCertificate(certificate).build()
        val clientKeys = HandshakeCertificates.Builder().addTrustedCertificate(certificate.certificate).build()
        server = MockWebServer()
        server.useHttps(serverKeys.sslSocketFactory(), false)
        server.start()
        http = ContentHttp(ContentHttp.isolatedClient().newBuilder().sslSocketFactory(clientKeys.sslSocketFactory(), clientKeys.trustManager).build())
    }
    @After fun shutdown() { server.shutdown() }
    private fun uri(): URI = server.url("/catalog").toUri()
    private fun file() = File(directory.root, "archive.zip")
    private fun error(code: SdkError.Code, block: () -> Unit): SdkError = assertThrows(SdkError::class.java, block).also { assertEquals(code, it.code) }

    @Test fun clientHasIndependentCredentialAndTimeoutPolicy() {
        val client = ContentHttp.isolatedClient()
        assertSame(CookieJar.NO_COOKIES, client.cookieJar)
        assertSame(Authenticator.NONE, client.authenticator)
        assertSame(Authenticator.NONE, client.proxyAuthenticator)
        assertFalse(client.followRedirects); assertFalse(client.followSslRedirects)
        assertFalse(client.retryOnConnectionFailure); assertNull(client.cache)
        assertEquals(10000, client.connectTimeoutMillis); assertEquals(30000, client.readTimeoutMillis)
        assertEquals(0, client.callTimeoutMillis)
        assertTrue(client.interceptors.isEmpty()); assertTrue(client.networkInterceptors.isEmpty())
    }

    @Test fun catalogNeverReadsGlobalCookiesOrStoresSetCookieAndReturnsRawBytes() {
        val original = CookieHandler.getDefault()
        var cookieReads = 0
        val host = object : CookieManager() {
            override fun get(uri: URI, requestHeaders: MutableMap<String, MutableList<String>>?): MutableMap<String, MutableList<String>> {
                cookieReads++; return mutableMapOf("Cookie" to mutableListOf("secret=host-cookie"))
            }
        }
        try {
            CookieHandler.setDefault(host)
            val payload = "{\"test\":true}\n"
            repeat(2) { server.enqueue(MockResponse().setBody(payload).setHeader("Set-Cookie", "session=do-not-retain")) }
            val provider = HttpCatalogProvider(http)
            assertArrayEquals(payload.toByteArray(), provider.load(uri(), 512))
            assertArrayEquals(payload.toByteArray(), provider.load(uri(), 512, Signal()))
            repeat(2) {
                val request = server.takeRequest(2, TimeUnit.SECONDS)!!
                assertNull(request.getHeader("Cookie")); assertNull(request.getHeader("Authorization")); assertNull(request.getHeader("Proxy-Authorization"))
                assertEquals("application/json", request.getHeader("Accept")); assertEquals("identity", request.getHeader("Accept-Encoding"))
            }
            assertEquals(0, cookieReads); assertTrue(host.cookieStore.cookies.isEmpty())
        } finally { CookieHandler.setDefault(original) }
    }

    @Test fun rejectsRedirectAndNeverMakesTheSecondRequest() {
        server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", server.url("/other")))
        val rejected = error(SdkError.Code.CATALOG_NETWORK) { HttpCatalogProvider(http).load(uri(), 512) }
        assertFalse(rejected.isRetryable); assertEquals(1, server.requestCount)
    }

    @Test fun unavailableCatalogIsRetryableButDoesNotReturnAnUnsignedBody() {
        server.enqueue(MockResponse().setResponseCode(503).setBody("not-a-catalog"))
        assertTrue(error(SdkError.Code.CATALOG_NETWORK) { HttpCatalogProvider(http).load(uri(), 512) }.isRetryable)
    }

    @Test fun enforcesBoundedCatalogForKnownAndChunkedBodiesAndRejectsEmptyOrEncodedBodies() {
        for (response in listOf(MockResponse().setBody("12345"), MockResponse().setChunkedBody("12345", 2), MockResponse().setBody(""))) {
            server.enqueue(response)
            error(SdkError.Code.CATALOG_FORMAT) { HttpCatalogProvider(http).load(uri(), 4) }
        }
        server.enqueue(MockResponse().setBody("123").setHeader("Content-Encoding", "gzip"))
        error(SdkError.Code.CATALOG_NETWORK) { HttpCatalogProvider(http).load(uri(), 512) }
    }

    @Test fun downloadsExactPackageAndReportsProgressWithoutHostIdentity() {
        server.enqueue(MockResponse().setBody("archive-content"))
        val updates = mutableListOf<Pair<Long, Long>>()
        HttpGamePackageTransport(http).download(uri(), 15, file(), { bytes, total -> updates.add(bytes to total) }, Signal())
        assertEquals("archive-content", file().readText())
        assertEquals(15L to 15L, updates.last())
        val request = server.takeRequest()!!
        assertEquals("application/zip", request.getHeader("Accept")); assertNull(request.getHeader("Cookie"))
    }

    @Test fun rejectsWrongAdvertisedOversizedAndTruncatedPackages() {
        for (response in listOf(MockResponse().setBody("abc"), MockResponse().setChunkedBody("12345", 2), MockResponse().setChunkedBody("12", 2))) {
            server.enqueue(response)
            error(SdkError.Code.PACKAGE_INTEGRITY) { HttpGamePackageTransport(http).download(uri(), 4, file(), progress) }
            assertTrue(!file().exists() || file().length() <= 4)
        }
    }

    @Test fun cancellationBeforeRequestCreatesNoNetworkOrFileSideEffect() {
        val signal = Signal().also { it.cancel() }
        error(SdkError.Code.CANCELLED) { HttpCatalogProvider(http).load(uri(), 512, signal) }
        error(SdkError.Code.CANCELLED) { HttpGamePackageTransport(http).download(uri(), 1, file(), progress, signal) }
        assertFalse(file().exists()); assertEquals(0, server.requestCount)
    }

    @Test fun cancellationAbortsBlockedReadInsteadOfWaitingForThirtySecondTimeout() {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val signal = Signal()
        val executor = Executors.newSingleThreadExecutor()
        try {
            val result = executor.submit<SdkError> { error(SdkError.Code.CANCELLED) { HttpCatalogProvider(http).load(uri(), 512, signal) } }
            assertNotNull(server.takeRequest(3, TimeUnit.SECONDS))
            signal.cancel()
            assertEquals(SdkError.Code.CANCELLED, result.get(3, TimeUnit.SECONDS).code)
        } finally { signal.cancel(); executor.shutdownNow(); assertTrue(executor.awaitTermination(3, TimeUnit.SECONDS)) }
    }

    @Test fun cancellationFromProgressStopsBeforeSuccessAndDoesNotAffectLaterDownloads() {
        server.enqueue(MockResponse().setBody("abcd"))
        val signal = Signal()
        var calls = 0
        error(SdkError.Code.CANCELLED) { HttpGamePackageTransport(http).download(uri(), 4, file(), { _, _ -> calls++; signal.cancel() }, signal) }
        assertEquals(1, calls)
        server.enqueue(MockResponse().setBody("efgh"))
        HttpGamePackageTransport(http).download(uri(), 4, file(), progress)
        assertEquals("efgh", file().readText())
    }

    @Test fun rejectsNonHttpsCredentialsAndDiskFailureWithStableCodes() {
        for (uri in listOf(URI("http://localhost/catalog"), URI("https://user:password@localhost/catalog"), URI("https:///catalog"))) {
            error(SdkError.Code.CATALOG_NETWORK) { HttpCatalogProvider(http).load(uri, 512) }
        }
        assertEquals(0, server.requestCount)
        server.enqueue(MockResponse().setBody("abcd"))
        error(SdkError.Code.STORAGE) { HttpGamePackageTransport(http).download(uri(), 4, directory.root, progress) }
    }
}
