package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.SdkError
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.IOException
import java.net.URI
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** A private client, never derived from a host singleton/interceptor/CookieHandler. */
internal class ContentHttp(private val client: OkHttpClient = isolatedClient()) {
    fun <T> read(uri: URI, accept: String, cancellation: CancellationSignal?, code: SdkError.Code, body: (Response) -> T): T {
        checkCancelled(cancellation)
        if (uri.scheme != "https" || uri.host == null || uri.userInfo != null) {
            throw SdkError(code, "Content URL must be credential-free HTTPS")
        }
        val request = Request.Builder().url(uri.toASCIIString()).header("Accept", accept)
            .header("Accept-Encoding", "identity").build()
        val call = client.newCall(request)
        // A legacy signal has no unregister API; detach the completed call so it is not retained.
        val pending = AtomicReference<Call?>(call)
        try {
            cancellation?.onCancel(Runnable { pending.get()?.cancel() })
            checkCancelled(cancellation)
            call.execute().use { response ->
                checkCancelled(cancellation)
                if (response.code != 200) throw SdkError(code, "Content HTTP ${response.code}", response.code in 500..599 || response.code == 408 || response.code == 429)
                if (response.header("Content-Encoding")?.let { !it.equals("identity", ignoreCase = true) } == true) {
                    throw SdkError(code, "Unexpected content encoding")
                }
                return body(response).also { checkCancelled(cancellation) }
            }
        } catch (error: IOException) {
            checkCancelled(cancellation)
            throw SdkError(code, "Content connection failed", true, error)
        } finally {
            pending.set(null)
        }
    }

    companion object {
        fun isolatedClient(): OkHttpClient = OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .cache(null)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(false)
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .callTimeout(0, TimeUnit.MILLISECONDS)
            .build()

        fun checkCancelled(signal: CancellationSignal?) {
            if (signal?.isCancelled() == true) throw SdkError(SdkError.Code.CANCELLED, "Content delivery cancelled")
        }
    }
}
