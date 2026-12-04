package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.CancellationSignal
import dev.gameplatform.sdk.GamePackageTransport
import dev.gameplatform.sdk.SdkError
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.URI

internal class HttpGamePackageTransport(private val http: ContentHttp = ContentHttp()) : GamePackageTransport.Cancelable {
    override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress) =
        receive(uri, expectedBytes, target, progress, null)

    override fun download(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal) =
        receive(uri, expectedBytes, target, progress, cancellation)

    private fun receive(uri: URI, expectedBytes: Long, target: File, progress: GamePackageTransport.Progress, cancellation: CancellationSignal?) {
        require(expectedBytes in 1..CatalogModels.MAX_ARCHIVE_BYTES)
        http.read(uri, "application/zip", cancellation, SdkError.Code.NETWORK) { response ->
            val body = response.body ?: throw SdkError(SdkError.Code.NETWORK, "Package body is missing", true)
            val advertised = body.contentLength()
            if (advertised >= 0 && advertised != expectedBytes) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package length differs from catalog")
            // The PackageStore owns this unique staging path and its operation lease.
            val output = storage { FileOutputStream(target) }
            output.use {
                body.byteStream().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    var completed = 0L
                    while (true) {
                        ContentHttp.checkCancelled(cancellation)
                        val count = input.read(buffer)
                        if (count < 0) break
                        ContentHttp.checkCancelled(cancellation)
                        if (count > expectedBytes - completed) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package exceeds catalog size")
                        storage { output.write(buffer, 0, count) }
                        completed += count
                        progress.onBytes(completed, expectedBytes)
                        ContentHttp.checkCancelled(cancellation) // Includes reentrant destroy in a progress callback.
                    }
                    if (completed != expectedBytes) throw SdkError(SdkError.Code.PACKAGE_INTEGRITY, "Package is truncated")
                    ContentHttp.checkCancelled(cancellation)
                    storage { output.fd.sync() }
                }
            }
        }
    }

    private fun <T> storage(block: () -> T): T = try { block() } catch (error: IOException) {
        throw SdkError(SdkError.Code.STORAGE, "Cannot write package staging file", true, error)
    }
}
