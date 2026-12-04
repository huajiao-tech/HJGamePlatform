package dev.gameplatform.sdk.internal

import java.io.ByteArrayOutputStream
import java.net.URI
import java.security.MessageDigest
import java.util.zip.CRC32
import java.util.zip.Deflater

/** Deliberately allows malformed headers; do not use this builder in production publication. */
internal object PackageFixtures {
    data class Item(
        val name: String, val bytes: ByteArray = byteArrayOf(), val method: Int = 0,
        val flags: Int = 0x800, val mode: Int = if (name.endsWith('/')) 0x41ed else 0x81a4,
        val localName: String = name, val declaredSize: Long = bytes.size.toLong(),
        val crc: Long = CRC32().apply { update(bytes) }.value, val extra: ByteArray = byteArrayOf(),
        val localExtra: ByteArray = extra, val descriptorSignature: Boolean = true,
        val compressedOverride: ByteArray? = null,
    )

    val bundle: Map<String, ByteArray> = linkedMapOf("bundle/cc.config.json" to "{}".toByteArray(),
        "bundle/index.js" to "// test bundle".toByteArray(), "bundle/empty.txt" to byteArrayOf())

    fun sha(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
    fun manifest(files: Map<String, ByteArray> = bundle): String {
        val rows = files.map { (name, bytes) -> """{"path":${quote(name)},"size":${bytes.size},"sha256":"${sha(bytes)}"}""" }.joinToString(",")
        return """{"schemaVersion":3,"gameId":"billiards","version":"1.0.5","platform":"android","engineBuildId":"engine-1","runtimeApiVersion":1,"bundleName":"billiards","entryScene":"Table","requiredCapabilities":[{"id":"cocos.lifecycle","apiVersion":1}],"files":[$rows]}"""
    }
    private fun quote(value: String): String = "\"" + value.flatMap { c -> when (c) {
        '\\' -> "\\\\"; '"' -> "\\\""; else -> if (c < ' ') "\\u%04x".format(c.code) else c.toString()
    }.toList() }.joinToString("") + "\""

    fun packageBytes(files: Map<String, ByteArray> = bundle, manifest: String = manifest(files), method: Int = 8): ByteArray =
        zip(listOf(Item("manifest.json", manifest.toByteArray(), method)) + files.map { Item(it.key, it.value, method) })

    fun game(bytes: ByteArray) = CatalogModels.Game("billiards", "1.0.5", "active", "billiards", "Table",
        mapOf("android" to CatalogModels.Artifact(URI("https://cdn.example.test/game.zip"), bytes.size.toLong(), sha(bytes), "engine-1")))

    fun zip(items: List<Item>, comment: ByteArray = byteArrayOf()): ByteArray {
        val data = ByteArrayOutputStream()
        val central = ByteArrayOutputStream()
        for (item in items) {
            val offset = data.size()
            val name = item.name.toByteArray()
            val localName = item.localName.toByteArray()
            val compressed = item.compressedOverride ?: if (item.method == 8) deflate(item.bytes) else item.bytes
            val descriptor = item.flags and 8 != 0
            val version = if (item.method == 8) 20 else 10
            data.le(0x04034b50, 4); data.le(version, 2); data.le(item.flags, 2); data.le(item.method, 2)
            data.le(0, 4); data.le(if (descriptor) 0 else item.crc, 4)
            data.le(if (descriptor) 0 else compressed.size, 4); data.le(if (descriptor) 0 else item.declaredSize, 4)
            data.le(localName.size, 2); data.le(item.localExtra.size, 2)
            data.write(localName); data.write(item.localExtra); data.write(compressed)
            if (descriptor) {
                if (item.descriptorSignature) data.le(0x08074b50, 4)
                data.le(item.crc, 4); data.le(compressed.size, 4); data.le(item.declaredSize, 4)
            }
            central.le(0x02014b50, 4); central.le(0x314, 2); central.le(version, 2)
            central.le(item.flags, 2); central.le(item.method, 2); central.le(0, 4)
            central.le(item.crc, 4); central.le(compressed.size, 4); central.le(item.declaredSize, 4)
            central.le(name.size, 2); central.le(item.extra.size, 2); central.le(0, 2)
            central.le(0, 2); central.le(0, 2); central.le(item.mode.toLong() shl 16, 4); central.le(offset, 4)
            central.write(name); central.write(item.extra)
        }
        val offset = data.size()
        data.write(central.toByteArray())
        data.le(0x06054b50, 4); data.le(0, 2); data.le(0, 2); data.le(items.size, 2); data.le(items.size, 2)
        data.le(central.size(), 4); data.le(offset, 4); data.le(comment.size, 2); data.write(comment)
        return data.toByteArray()
    }

    fun deflate(bytes: ByteArray): ByteArray {
        val deflater = Deflater(6, true)
        try {
            deflater.setInput(bytes); deflater.finish()
            return ByteArrayOutputStream().use { output ->
                val buffer = ByteArray(8192)
                while (!deflater.finished()) { val count = deflater.deflate(buffer); output.write(buffer, 0, count) }
                output.toByteArray()
            }
        } finally { deflater.end() }
    }

    private fun ByteArrayOutputStream.le(number: Number, count: Int) = repeat(count) { write((number.toLong() ushr (8 * it)).toInt() and 255) }
    fun ByteArray.setLe(at: Int, value: Long, count: Int) = repeat(count) { this[at + it] = (value ushr (8 * it)).toByte() }
    fun ByteArray.centralOffset(): Int = indices.first { it + 4 <= size && this[it] == 0x50.toByte() && this[it + 1] == 0x4b.toByte() && this[it + 2] == 1.toByte() && this[it + 3] == 2.toByte() }
}
