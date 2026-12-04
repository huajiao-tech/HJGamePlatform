package dev.gameplatform.gomoku

import android.media.AudioAttributes
import android.media.SoundPool
import org.json.JSONObject
import java.io.File

/** Session-scoped short effects. Never owns networking, host audio focus or routing. */
object GomokuBridge {
    private var epoch = 0L
    private var root: File? = null
    private var pool: SoundPool? = null
    private val sounds = linkedMapOf<Int, Int>()
    private val loaded = hashSetOf<Int>()
    private val streams = hashSetOf<Int>()
    private var active = false
    @JvmStatic @Synchronized fun bind(bundleRoot: String) {
        release()
        root = File(bundleRoot).canonicalFile
        active = true
    }
    @JvmStatic @Synchronized fun invoke(method: String, json: String): String {
        val value = JSONObject(json)
        if (method == "release") { release(); return "null" }
        if (!active) return "null"
        when (method) {
            "prepare" -> {
                stop(); pool?.release(); loaded.clear(); sounds.clear()
                val generation = epoch
                val soundPool = SoundPool.Builder().setMaxStreams(6).setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build()
                pool = soundPool
                soundPool.setOnLoadCompleteListener { owner, sample, status -> synchronized(GomokuBridge) { if (active && generation == epoch && owner === pool && status == 0) loaded.add(sample) } }
                for (i in 1..10) { val file = File(root, "sound/SFX%03d.wav".format(i)); if (file.isFile) sounds[i] = soundPool.load(file.path, 1) }
            }
            "sound" -> {
                val sample = sounds[value.optInt("sound")]
                if (sample != null && sample in loaded && nativePermitted()) pool?.play(sample, .6f, .6f, 1, 0, 1f)?.let {
                    // SoundPool has at most six voices; do not retain every historic stream ID.
                    if (streams.size >= 32) streams.remove(streams.first())
                    streams.add(it)
                }
            }
            "stop" -> stop()

        }
        return "null"
    }
    private fun stop() { streams.forEach { pool?.stop(it) }; streams.clear() }
    private fun release() { epoch++; active = false; stop(); pool?.release(); pool = null; root = null; loaded.clear(); sounds.clear() }
    @JvmStatic private external fun nativePermitted(): Boolean
}
