package dev.gameplatform.billiards

import android.media.AudioAttributes
import android.media.SoundPool
import android.os.Handler
import android.os.Looper
import android.util.Log
import java.io.File
import java.util.concurrent.atomic.AtomicLong

/** Same bounded short-effect policy as mainline; assets now come from the pinned
 * verified package. Never requests audio focus, changes routing or queues past hits. */
internal object BilliardsAudio {
    @Volatile private var active: State? = null
    private class State(val root: File) {
        val main = Handler(Looper.getMainLooper())
        val epoch = AtomicLong()
        @Volatile var status = 0
        var pool: SoundPool? = null
        val sounds = IntArray(4)
        val streams = IntArray(8)
        val loaded = BooleanArray(4)
        var next = 0
        fun start() {
            if (active !== this) return
            try {
                val owner = SoundPool.Builder().setMaxStreams(8).setAudioAttributes(AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_GAME).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()).build()
                pool = owner
                owner.setOnLoadCompleteListener { callbackPool, id, result -> main.post {
                    if (active !== this || pool !== callbackPool || status < 0) return@post
                    if (result != 0) { status = -1; stop(); return@post }
                    for (index in sounds.indices) if (sounds[index] == id) loaded[index] = true
                    if (loaded.all { it }) status = 1
                } }
                for ((index, name) in listOf("cue", "ball", "rail", "pocket").withIndex()) {
                    val file = File(root, "sound/$name.wav")
                    check(file.canonicalFile == file.absoluteFile && file.isFile) { "Effect file is unavailable" }
                    sounds[index] = owner.load(file.path, 1)
                    check(sounds[index] != 0) { "SoundPool load refused" }
                }
                main.postDelayed({ if (active === this && status == 0) { status = -1; stop() } }, 10_000)
            } catch (_: Exception) {
                status = -1; pool?.release(); pool = null
                Log.w("HJGame.Billiards", "Short effects unavailable")
            }
        }
        fun stop() { for (index in streams.indices) { if (streams[index] != 0) pool?.stop(streams[index]); streams[index] = 0 } }
        fun close() {
            main.removeCallbacksAndMessages(null); stop(); status = -2
            pool?.setOnLoadCompleteListener(null); pool?.release(); pool = null
        }
    }
    /** Called only from the admitted JS VM. No caller-supplied file path is accepted. */
    @JvmStatic fun prepare() {
        if (active != null) return
        val root = nativeBundleRoot() ?: return
        val state = State(File(root)); active = state
        state.main.post { state.start() }
    }
    @JvmStatic fun soundAllowed(): Boolean = active != null && nativePermitted()
    @JvmStatic fun soundStatus(): Int = active?.status ?: 0
    @JvmStatic fun playSound(kind: Int, volume: Float) {
        val state = active ?: return
        if (!nativePermitted() || kind !in 1..4 || !volume.isFinite() || volume <= 0) return
        val epoch = state.epoch.get()
        state.main.post {
            if (active !== state || state.epoch.get() != epoch || !nativePermitted() || state.status != 1) return@post
            val pool = state.pool ?: return@post
            val slot = state.next; state.next = (slot + 1) % state.streams.size
            if (state.streams[slot] != 0) pool.stop(state.streams[slot])
            val gain = volume.coerceAtMost(.14f)
            val stream = pool.play(state.sounds[kind - 1], gain, gain, 1, 0, 1f); state.streams[slot] = stream
            state.main.postDelayed({ if (state.streams[slot] == stream) state.streams[slot] = 0 }, 300)
        }
    }
    @JvmStatic fun stopSounds() {
        val state = active ?: return
        state.epoch.incrementAndGet(); state.main.post { if (active === state) state.stop() }
    }
    @JvmStatic fun release() {
        val state = active ?: return
        active = null; state.epoch.incrementAndGet(); state.main.post { state.close() }
    }
    @JvmStatic private external fun nativeBundleRoot(): String?
    @JvmStatic private external fun nativePermitted(): Boolean
}
