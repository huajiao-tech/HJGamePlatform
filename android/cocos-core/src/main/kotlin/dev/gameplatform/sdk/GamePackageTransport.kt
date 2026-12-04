package dev.gameplatform.sdk

import java.io.File
import java.io.IOException
import java.net.URI

/** Write only to this operation's staging file, never to installed content. */
fun interface GamePackageTransport {
    fun interface Progress {
        fun onBytes(completed: Long, total: Long)
    }

    @Throws(IOException::class)
    fun download(uri: URI, expectedBytes: Long, target: File, progress: Progress)

    interface Cancelable : GamePackageTransport {
        @Throws(IOException::class)
        fun download(uri: URI, expectedBytes: Long, target: File, progress: Progress, cancellation: CancellationSignal)
    }
}
