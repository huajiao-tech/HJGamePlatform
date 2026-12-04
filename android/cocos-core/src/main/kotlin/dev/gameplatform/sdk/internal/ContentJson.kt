package dev.gameplatform.sdk.internal

import android.util.JsonReader
import android.util.JsonToken
import dev.gameplatform.sdk.SdkError
import java.io.StringReader
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction

/**
 * Use the platform JSON decoder, retaining number tokens and duplicate names before DTO mapping.
 * JSONObject's numeric coercion/last-key-wins behavior cannot implement the signed wire contract.
 */
internal object ContentJson {
    private data class NumberToken(val raw: String)
    private val number = Regex("-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:[eE][+-]?[0-9]+)?")

    fun utf8(bytes: ByteArray): String = Charsets.UTF_8.newDecoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
        .decode(ByteBuffer.wrap(bytes)).toString()

    fun read(bytes: ByteArray, code: SdkError.Code = SdkError.Code.CATALOG_FORMAT, maximumBytes: Int = 512 * 1024): Fields {
        try {
            require(bytes.isNotEmpty() && bytes.size <= maximumBytes)
            val text = utf8(bytes)
            // JsonReader permits a leading BOM for text files; our wire is strict UTF-8 JSON.
            require(!text.startsWith('\uFEFF'))
            validateLexemes(text)
            JsonReader(StringReader(text)).use { reader ->
                reader.isLenient = false
                val value = readValue(reader, 0)
                require(reader.peek() == JsonToken.END_DOCUMENT)
                return fields(value, code)
            }
        } catch (error: SdkError) {
            throw error
        } catch (error: Exception) {
            throw SdkError(code, "Invalid content JSON", false, error)
        }
    }

    // Even non-lenient Android JsonReader accepts TRUE/NULL and raw controls inside strings.
    // Validate only wire tokens here; structure/escapes are still decoded by the platform reader.
    private fun validateLexemes(text: String) {
        var offset = 0
        while (offset < text.length) {
            when (text[offset]) {
                ' ', '\t', '\n', '\r', '{', '}', '[', ']', ',', ':' -> offset++
                '"' -> {
                    offset++
                    var closed = false
                    while (offset < text.length) {
                        val character = text[offset++]
                        require(character >= ' ') { "Unescaped JSON control character" }
                        if (character == '"') { closed = true; break }
                        if (character == '\\') {
                            require(offset < text.length)
                            when (text[offset++]) {
                                '"', '\\', '/', 'b', 'f', 'n', 'r', 't' -> Unit
                                'u' -> {
                                    require(offset + 4 <= text.length)
                                    repeat(4) { require(text[offset++].let { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) }
                                }
                                else -> error("Invalid JSON escape")
                            }
                        }
                    }
                    require(closed) { "Unclosed JSON string" }
                }
                else -> {
                    val start = offset
                    while (offset < text.length && text[offset] !in " \t\n\r{}[],:\"") offset++
                    val token = text.substring(start, offset)
                    require(token == "true" || token == "false" || token == "null" || token.matches(number)) { "Invalid JSON literal" }
                }
            }
        }
    }

    private fun readValue(reader: JsonReader, depth: Int): Any? {
        require(depth <= 32) { "JSON nesting limit" }
        return when (reader.peek()) {
            JsonToken.BEGIN_OBJECT -> {
                val result = linkedMapOf<String, Any?>()
                reader.beginObject()
                while (reader.hasNext()) {
                    val name = reader.nextName()
                    validString(name)
                    require(!result.containsKey(name)) { "Duplicate JSON field" }
                    result[name] = readValue(reader, depth + 1)
                }
                reader.endObject()
                result
            }
            JsonToken.BEGIN_ARRAY -> {
                val result = arrayListOf<Any?>()
                reader.beginArray()
                while (reader.hasNext()) result.add(readValue(reader, depth + 1))
                reader.endArray()
                result
            }
            JsonToken.STRING -> reader.nextString().also(::validString)
            JsonToken.NUMBER -> NumberToken(reader.nextString())
            JsonToken.BOOLEAN -> reader.nextBoolean()
            JsonToken.NULL -> { reader.nextNull(); null }
            else -> error("Unexpected JSON token")
        }
    }

    private fun validString(value: String) {
        var index = 0
        while (index < value.length) {
            val character = value[index++]
            if (Character.isHighSurrogate(character)) {
                require(index < value.length && Character.isLowSurrogate(value[index++]))
            } else require(!Character.isLowSurrogate(character))
        }
    }

    @Suppress("UNCHECKED_CAST")
    private fun fields(value: Any?, code: SdkError.Code): Fields {
        if (value !is Map<*, *>) throw SdkError(code, "Expected JSON object")
        return Fields(value as Map<String, Any?>, code)
    }

    class Fields internal constructor(private val values: Map<String, Any?>, private val code: SdkError.Code) {
        val names: Set<String> get() = values.keys
        fun exact(required: Set<String>, optional: Set<String> = emptySet()) {
            check(names.containsAll(required) && (names - required - optional).isEmpty(), "Invalid JSON fields")
        }
        fun string(name: String): String = values[name] as? String ?: bad("Expected string: $name")
        fun integer(name: String, minimum: Long = 1, maximum: Long = Long.MAX_VALUE): Long {
            val raw = (values[name] as? NumberToken)?.raw ?: bad("Expected integer: $name")
            check(raw.matches(Regex("0|[1-9][0-9]*")), "Expected unsigned integer token: $name")
            val value = raw.toLongOrNull() ?: bad("Integer overflow: $name")
            check(value in minimum..maximum, "Integer out of range: $name")
            return value
        }
        fun obj(name: String): Fields = fields(values[name], code)
        fun objects(name: String): List<Fields> {
            val array = values[name] as? List<*> ?: bad("Expected array: $name")
            return array.map { fields(it, code) }
        }
        fun check(valid: Boolean, message: String) { if (!valid) bad(message) }
        fun bad(message: String): Nothing = throw SdkError(code, message)
    }
}
