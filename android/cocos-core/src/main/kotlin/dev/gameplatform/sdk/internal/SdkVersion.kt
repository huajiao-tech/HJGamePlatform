package dev.gameplatform.sdk.internal

/** Canonical SDK capability version. Candidate distribution suffixes are excluded. */
internal object SdkVersion {
    private val pattern = Regex("(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})\\.(0|[1-9][0-9]{0,2})")
    fun valid(value: String): Boolean = pattern.matches(value)
    fun compare(actual: String, minimum: String): Int {
        require(valid(actual) && valid(minimum)) { "SDK version must have three numeric segments (0–999)" }
        val left = actual.split('.').map(String::toInt)
        val right = minimum.split('.').map(String::toInt)
        for (i in 0..2) if (left[i] != right[i]) return left[i].compareTo(right[i])
        return 0
    }
}
