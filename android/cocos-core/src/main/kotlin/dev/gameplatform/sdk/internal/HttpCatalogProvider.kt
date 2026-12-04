package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.CatalogProvider
import dev.gameplatform.sdk.SdkError
import java.io.ByteArrayOutputStream
import java.net.URI

internal class HttpCatalogProvider(private val http: ContentHttp = ContentHttp()) : CatalogProvider.Cancelable {
    override fun load(uri: URI, maximumBytes: Int): ByteArray = read(uri, maximumBytes, null)
    override fun load(uri: URI, maximumBytes: Int, cancellation: CancellationSignal): ByteArray = read(uri, maximumBytes, cancellation)

    private fun read(uri: URI, maximumBytes: Int, cancellation: CancellationSignal?): ByteArray {
        require(maximumBytes in 1..CatalogVerifier.MAX_CATALOG_BYTES)
        return http.read(uri, "application/json", cancellation, SdkError.Code.CATALOG_NETWORK) { response ->
            val body = response.body ?: throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog body is missing")
            val length = body.contentLength()
            if (length > maximumBytes) throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog exceeds size limit")
            val output = ByteArrayOutputStream()
            body.byteStream().use { input ->
                val buffer = ByteArray(8192)
                while (true) {
                    ContentHttp.checkCancelled(cancellation)
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (count > maximumBytes - output.size()) throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog exceeds size limit")
                    output.write(buffer, 0, count)
                }
            }
            if (output.size() == 0 || (length >= 0 && length != output.size().toLong())) {
                throw SdkError(SdkError.Code.CATALOG_FORMAT, "Catalog size is invalid")
            }
            output.toByteArray()
        }
    }
}
