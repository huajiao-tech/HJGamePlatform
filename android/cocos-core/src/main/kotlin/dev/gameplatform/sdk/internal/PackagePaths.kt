package dev.gameplatform.sdk.internal

import dev.gameplatform.sdk.SdkError
import java.text.Normalizer
import java.util.Locale

/** ZIP names are interpreted once, never URL-decoded or normalized into a different path. */
internal object PackagePaths {
    private val forbidden = setOf("so", "dex", "jar", "apk", "class", "wasm", "dylib", "framework")

    fun validate(name: String, directory: Boolean = false): String {
        check(name.isNotEmpty() && !name.startsWith('/') && '\\' !in name && ':' !in name && name.none { it <= '\u001f' || it == '\u007f' })
        check(name.endsWith('/') == directory)
        val path = if (directory) name.dropLast(1) else name
        val parts = path.split('/')
        check(parts.none { it.isEmpty() || it == "." || it == ".." })
        check((!directory && path == "manifest.json") || path.startsWith("bundle/") || (directory && path == "bundle"))
        check(parts.none { it.substringAfterLast('.', "").lowercase(Locale.ROOT) in forbidden })
        return path
    }

    // A pair must not alias on a case-insensitive / Unicode-normalizing target filesystem.
    fun collisionKey(path: String): String = Normalizer.normalize(path, Normalizer.Form.NFC).lowercase(Locale.ROOT)

    fun check(valid: Boolean, message: String = "Unsafe package path") {
        if (!valid) throw SdkError(SdkError.Code.PACKAGE_FORMAT, message)
    }
}
