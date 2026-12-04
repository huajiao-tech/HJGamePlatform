package dev.gameplatform.sdk

import java.io.IOException
import java.net.URI

/** Fetch a bounded Envelope without attaching host credentials. Called on the delivery I/O scope. */
fun interface CatalogProvider {
    @Throws(IOException::class)
    fun load(uri: URI, maximumBytes: Int): ByteArray

    interface Cancelable : CatalogProvider {
        @Throws(IOException::class)
        fun load(uri: URI, maximumBytes: Int, cancellation: CancellationSignal): ByteArray
    }
}
