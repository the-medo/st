package com.themedo.st.tv

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.audiofx.AcousticEchoCanceler
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Bundle
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import android.util.Log
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.lifecycleScope
import androidx.tv.material3.Text
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.UUID
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.coroutineContext
import kotlin.math.log10
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** S.T.'s speech service takes 16 kHz mono 16-bit PCM, the room microphone's format. */
const val VOICE_RATE = 16_000

/**
 * Assistant keys, for remotes that send them; each counts as a press (HomeKeeper in HomeRole.kt). This TV's
 * own remote doesn't: Google's remote service takes its Assistant button over Bluetooth, so holding Home
 * opens Talk to S.T. there.
 */
val voiceKeys = setOf(KeyEvent.KEYCODE_ASSIST, KeyEvent.KEYCODE_VOICE_ASSIST, KeyEvent.KEYCODE_SEARCH)

sealed interface VoicePhase {
    data object Starting : VoicePhase
    data object Listening : VoicePhase
    data object Transcribing : VoicePhase
    data class Working(val said: String) : VoicePhase
    data class Reply(val said: String, val text: String) : VoicePhase
    data class Question(val text: String) : VoicePhase
    /** Recorded, before S.T. is paired: what the microphone delivered, for checking it works. */
    data class Heard(val seconds: Float, val loudestDb: Int, val source: String) : VoicePhase
    data object NothingHeard : VoicePhase
    data class Failed(val message: String) : VoicePhase
}

/** Where a request stands, read from the bridge's `status` reply (stappd's jobs and events). */
sealed interface Outcome {
    data object Working : Outcome
    data class Done(val text: String, val speech: String) : Outcome
    data class Asks(val text: String, val speech: String) : Outcome
    data class Failed(val text: String, val speech: String = text) : Outcome
}

fun outcome(status: JsonObject): Outcome {
    val state = status["status"]?.jsonPrimitive?.content.orEmpty()
    val events = (status["events"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
    fun latest(kind: String) = events.lastOrNull { it["kind"]?.jsonPrimitive?.content == kind }
    fun JsonObject.text() = this["text"]?.jsonPrimitive?.content.orEmpty()
    fun JsonObject.speech() = ((this["payload"] as? JsonObject)?.get("speech_text") as? JsonPrimitive)?.content
        ?.takeIf { it.isNotBlank() } ?: text().take(500)
    return when (state) {
        "queued", "running" -> Outcome.Working
        "completed" -> latest("completed")?.let { Outcome.Done(it.text().ifBlank { "Done." }, it.speech()) }
            ?: Outcome.Done("Done.", "Done.")
        "waiting" -> latest("question")?.let { Outcome.Asks(it.text(), it.speech()) } ?: Outcome.Working
        else -> Outcome.Failed(latest(state)?.text()?.ifBlank { null } ?: latest("failed")?.text()?.ifBlank { null } ?: "S.T. stopped ($state).")
    }
}

/**
 * True for a transcript with letters outside the Latin script. The TV talks to S.T. in English, and the speech
 * service, which guesses the language itself, sometimes turns quiet or unclear speech into Cyrillic; such a
 * transcript is asked for again rather than sent. Latin letters with accents, as in "Rohlík", are fine.
 */
fun foreignScript(text: String): Boolean = text.any {
    it.isLetter() && Character.UnicodeScript.of(it.code) != Character.UnicodeScript.LATIN
}

/**
 * Decides when an utterance is over from 20 ms loudness readings: a pause after speech, nothing said at the
 * start, or the length limit. The background is the quietest reading of the last 3 s, so a running TV or
 * fan does not count as speech; it is capped, so talking from the first instant is not mistaken for it.
 * Speech means a quarter of a second of sound clearly above that; a knock or a click is too short to count
 * or to interrupt a pause. Tuned on the TV's own microphone heard from the sofa: speech at -44 to -50 dBFS
 * over a room at -55 to -61.
 */
class Endpointer(
    private val pauseMs: Int = 1_400,
    private val quietLimitMs: Int = 8_000,
    private val maxMs: Int = 30_000,
) {
    var heardSpeech = false
        private set
    private val recent = ArrayDeque<Float>()
    private var elapsed = 0
    private var silence = 0
    /** How long the current loud stretch has lasted. */
    private var run = 0
    /** Sustained speech so far: loud stretches beyond their first [RUN_MS]. */
    private var speech = 0

    /** True once recording should stop. [rms] is on the 16-bit sample scale. */
    fun offer(rms: Float, frameMs: Int): Boolean {
        elapsed += frameMs
        recent.addLast(rms)
        while (recent.size > BACKGROUND_MS / frameMs) recent.removeFirst()
        val background = minOf(recent.min(), BACKGROUND_CAP)
        run = if (rms > maxOf(background * ABOVE_BACKGROUND, SPEECH_FLOOR)) run + frameMs else 0
        if (run > RUN_MS) {
            speech += frameMs
            silence = 0
            if (speech >= MIN_SPEECH_MS) heardSpeech = true
        } else {
            silence += frameMs
        }
        return when {
            elapsed >= maxMs -> true
            heardSpeech -> silence >= pauseMs
            else -> elapsed >= quietLimitMs
        }
    }

    private companion object {
        /** About -55 dBFS: quieter than this is never speech, however still the room. */
        const val SPEECH_FLOOR = 55f
        /** About 9 dB over the room. */
        const val ABOVE_BACKGROUND = 2.8f
        /** About -30 dBFS: no background louder than this gets learnt as the room. */
        const val BACKGROUND_CAP = 1_000f
        /** Longer than anyone talks without a gap between words, so a voice never becomes the background. */
        const val BACKGROUND_MS = 3_000
        const val RUN_MS = 40
        const val MIN_SPEECH_MS = 200
    }
}

/**
 * Removes the steady offset some microphones deliver, below about 40 Hz. The TV's own starts far off zero
 * and drifts back over a second; unfiltered, that reads as someone talking loudly.
 */
class HighPass(private val r: Float = 0.985f) {
    private var lastIn = 0f
    private var lastOut = 0f
    private var primed = false

    /** Filters [count] samples of [frame] in place. */
    fun apply(frame: ShortArray, count: Int) {
        for (i in 0 until count) {
            val x = frame[i].toFloat()
            if (!primed) {
                lastIn = x
                primed = true
            }
            lastOut = x - lastIn + r * lastOut
            lastIn = x
            frame[i] = lastOut.roundToInt().coerceIn(Short.MIN_VALUE.toInt(), Short.MAX_VALUE.toInt()).toShort()
        }
    }
}

/** True while a microphone is still starting: every sample the same value. */
fun isFlat(frame: ShortArray, count: Int): Boolean = (1 until count).all { frame[it] == frame[0] }

fun rms(frame: ShortArray, count: Int): Float {
    if (count <= 0) return 0f
    var sum = 0.0
    for (i in 0 until count) sum += frame[i].toDouble() * frame[i]
    return sqrt(sum / count).toFloat()
}

/** Loudness in dBFS, -90 for silence. */
fun decibels(rms: Float): Float = if (rms <= 1f) -90f else 20f * log10(rms / Short.MAX_VALUE)

/** A 16 kHz mono 16-bit WAV file around raw PCM. */
fun wav(pcm: ByteArray): ByteArray = ByteBuffer.allocate(44 + pcm.size).order(ByteOrder.LITTLE_ENDIAN).apply {
    put("RIFF".toByteArray()); putInt(36 + pcm.size); put("WAVE".toByteArray())
    put("fmt ".toByteArray()); putInt(16); putShort(1); putShort(1)
    putInt(VOICE_RATE); putInt(VOICE_RATE * 2); putShort(2); putShort(16)
    put("data".toByteArray()); putInt(pcm.size); put(pcm)
}.array()

private class Recording(val pcm: ByteArray, val heardSpeech: Boolean, val loudestDb: Float, val source: String)

/** Half a second of audio: the room client's packet size, well inside the bridge's 32 000-byte limit. */
private const val PACKET_BYTES = VOICE_RATE

/** A piece of the recording for the speech service; the last one, sent only after speech, asks for the text. */
private class Packet(val pcm: ByteArray, val last: Boolean)

/**
 * Talk to S.T. from anywhere: holding Home opens this see-through screen over whatever is on. It records the
 * TV's own microphone, with other sound paused, and stops after a pause or OK; Back closes it. The audio streams to S.T.'s own speech service on the host while you talk,
 * the text goes to the agent as a request from the `tv` device, and the reply is shown and read out.
 * OK on a reply follows up in the same conversation, and answers a question S.T. asked.
 *
 * Before the TV is paired (Bridge.kt) it only records, keeping the result for checking:
 *   adb shell am start -n com.themedo.st.tv/.MainActivity --ez listen true
 *   adb pull /sdcard/Android/data/com.themedo.st.tv/files/last-dictation.wav
 * To test without speaking, push a 16 kHz mono WAV to that folder as replay.wav and add `--ez replay true`.
 */
class VoiceActivity : ComponentActivity() {
    private val phase = mutableStateOf<VoicePhase>(VoicePhase.Starting)
    private val level = mutableFloatStateOf(0f)
    private val stopRequested = AtomicBoolean(false)
    /** Someone has spoken in the current recording, so letting go of Home sends it. */
    private val spoke = AtomicBoolean(false)
    /** When the current listen began, for the timings in the log. */
    private var started = 0L
    private var conversation: Job? = null
    private var bridge: Bridge? = null
    /** The last request, so pressing the button again follows it up. */
    private var lastRequest: String? = null
    /** A request waiting for an answer to S.T.'s question. */
    private var question: String? = null
    /**
     * Plays `replay.wav` from the app's shared folder instead of the microphone, for testing (MainActivity).
     * Only for the press that asked for it: the next one uses the microphone again.
     */
    private var replayNext = false
    private var replay: File? = null
    private val audio by lazy { getSystemService(AudioManager::class.java) }
    private val assistantAudio by lazy {
        android.media.AudioAttributes.Builder()
            .setUsage(android.media.AudioAttributes.USAGE_ASSISTANT)
            .setContentType(android.media.AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
    }
    /** Films and music pause while S.T. listens and answers, and carry on once this screen closes. */
    private val focus by lazy {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT).setAudioAttributes(assistantAudio).build()
    }
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var unspoken: String? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        replayNext = intent.getBooleanExtra(MainActivity.EXTRA_REPLAY, false)
        showing = WeakReference(this)
        setContent { StTvTheme { VoiceOverlay(phase.value, level.floatValue) } }
        tts = TextToSpeech(this) { status ->
            ttsReady = status == TextToSpeech.SUCCESS
            tts?.setAudioAttributes(assistantAudio)
            tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String) = mark("Speaking")
                override fun onDone(utteranceId: String) {}
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String) {}
            })
            unspoken?.let(::say)
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) listen()
        else requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQUEST_MIC)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQUEST_MIC) return
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) listen()
        else phase.value = VoicePhase.Failed("S.T. needs the microphone to hear you. Allow it in the TV's app settings.")
    }

    /** The button again, or let go after holding it. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        replayNext = intent.getBooleanExtra(MainActivity.EXTRA_REPLAY, false)
        press()
    }

    /**
     * Home let go after holding it. Held through speaking, like a walkie-talkie, that sends what was said
     * at once instead of waiting for a pause. Let go before speaking, listening carries on as usual.
     */
    private fun release() {
        if (phase.value == VoicePhase.Listening && spoke.get()) {
            mark("Home let go")
            stopRequested.set(true)
        }
    }

    private fun mark(event: String) {
        Log.i(TAG, "$event at ${SystemClock.elapsedRealtime() - started} ms")
    }

    private fun press() {
        when (phase.value) {
            VoicePhase.Listening -> stopRequested.set(true)
            VoicePhase.Starting, VoicePhase.Transcribing, is VoicePhase.Working -> Unit
            else -> listen()
        }
    }

    /** Volume keys still reach the TV; everything else belongs to this screen. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.keyCode in passThrough) return super.dispatchKeyEvent(event)
        if (event.action != KeyEvent.ACTION_UP) return true
        when (event.keyCode) {
            in voiceKeys, KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> press()
            else -> finish()
        }
        return true
    }

    override fun onStop() {
        super.onStop()
        // Anything that covers this screen closes it; it never records in the background. A request already
        // sent carries on at S.T.
        conversation?.cancel()
        if (!isChangingConfigurations) finish()
    }

    override fun onDestroy() {
        if (showing?.get() === this) showing = null
        audio.abandonAudioFocusRequest(focus)
        tts?.shutdown()
        bridge?.let { open -> Thread { open.close() }.start() }
        super.onDestroy()
    }

    private fun listen() {
        stopRequested.set(false)
        spoke.set(false)
        started = SystemClock.elapsedRealtime()
        tts?.stop()
        audio.requestAudioFocus(focus)
        conversation?.cancel()
        phase.value = VoicePhase.Starting
        replay = if (replayNext) File(getExternalFilesDir(null), "replay.wav") else null
        replayNext = false
        val target = Session(this).bridge
        conversation = lifecycleScope.launch {
            try {
                if (target == null) recordOnly() else talk(target)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "Talk to S.T. failed", e)
                bridge?.close()
                bridge = null
                phase.value = VoicePhase.Failed(
                    if (e is BridgeError) "S.T. said: ${e.message}" else "Couldn't reach S.T. (${e.message ?: e.javaClass.simpleName})."
                )
                closeAfter(15_000)
            } finally {
                level.floatValue = 0f
            }
        }
    }

    /** Unpaired: record, keep the file, and report what the microphone delivered. */
    private suspend fun recordOnly() {
        val recording = withContext(Dispatchers.IO) { record { } }
        withContext(Dispatchers.IO) {
            runCatching { File(getExternalFilesDir(null), "last-dictation.wav").writeBytes(wav(recording.pcm)) }
        }
        phase.value = if (!recording.heardSpeech) VoicePhase.NothingHeard
        else VoicePhase.Heard(recording.pcm.size / 2f / VOICE_RATE, recording.loudestDb.toInt(), recording.source)
        delay(10_000)
        finish()
    }

    private suspend fun talk(target: BridgeTarget) = coroutineScope {
        val packets = Channel<Packet>(Channel.UNLIMITED)
        // Connecting and starting the speech service overlap the first words.
        val transcript = async(Dispatchers.IO) { dictate(target, packets) }
        val recording = try {
            withContext(Dispatchers.IO) { record { packets.trySend(it) } }
        } finally {
            packets.close()
        }
        if (!recording.heardSpeech) {
            transcript.cancel()
            phase.value = VoicePhase.NothingHeard
            closeAfter(8_000)
            return@coroutineScope
        }
        phase.value = VoicePhase.Transcribing
        val said = transcript.await().trim()
        mark("Transcript (${said.length} characters)")
        if (said.isEmpty() || foreignScript(said)) {
            if (said.isNotEmpty()) Log.i(TAG, "Not sent, not in the Latin script: $said")
            phase.value = VoicePhase.NothingHeard
            closeAfter(8_000)
            return@coroutineScope
        }
        phase.value = VoicePhase.Working(said)
        val open = connection(target)
        val job = question?.let { waiting ->
            withContext(Dispatchers.IO) { open.call(message("answer", "id" to waiting, "text" to said)) }
            waiting
        } ?: withContext(Dispatchers.IO) {
            val id = UUID.randomUUID().toString()
            val reply = lastRequest?.let { parent ->
                // A follow-up continues S.T.'s conversation; one that never got going starts afresh.
                runCatching { open.call(message("ask", "id" to id, "text" to said, "parent" to parent)) }.getOrNull()
            } ?: open.call(message("ask", "id" to id, "text" to said))
            reply.jsonObject["id"]?.jsonPrimitive?.content ?: id
        }
        question = null
        lastRequest = job
        mark("S.T. accepted the request")
        val deadline = System.currentTimeMillis() + 5 * 60_000
        while (true) {
            when (val now = outcome(withContext(Dispatchers.IO) { open.call(message("status", "id" to job)) }.jsonObject)) {
                Outcome.Working -> if (System.currentTimeMillis() > deadline) {
                    phase.value = VoicePhase.Reply(said, "S.T. is still on it and will finish without the TV.")
                    closeAfter(15_000)
                    return@coroutineScope
                }
                is Outcome.Done -> {
                    mark("S.T. replied")
                    phase.value = VoicePhase.Reply(said, now.text)
                    say(now.speech)
                    closeLater(now.text)
                    return@coroutineScope
                }
                is Outcome.Asks -> {
                    mark("S.T. asked")
                    question = job
                    phase.value = VoicePhase.Question(now.text)
                    say(now.speech)
                    // Unanswered, the question stays with S.T., answerable from another device.
                    closeAfter(60_000)
                    return@coroutineScope
                }
                is Outcome.Failed -> {
                    phase.value = VoicePhase.Failed(now.text)
                    say(now.speech)
                    closeAfter(15_000)
                    return@coroutineScope
                }
            }
            delay(POLL_MS)
        }
    }

    /** Streams the recording to the speech service as it arrives; returns the text, or "" when cancelled. */
    private fun dictate(target: BridgeTarget, packets: Channel<Packet>): String {
        val open = connection(target)
        val session = open.call(message("room_dictation", "action" to "start")).jsonObject["session"]?.jsonPrimitive?.content
            ?: throw BridgeError("The speech service gave no session")
        var seq = 0
        try {
            while (true) {
                val packet = runBlocking { packets.receiveCatching().getOrNull() } ?: break
                val reply = open.call(message(
                    "room_dictation", "action" to if (packet.last) "finish" else "audio", "session" to session,
                    "seq" to seq++, "pcm" to Base64.encodeToString(packet.pcm, Base64.NO_WRAP),
                ))
                if (packet.last) return reply.jsonObject["text"]?.jsonPrimitive?.content.orEmpty()
            }
        } catch (e: Exception) {
            runCatching { open.call(message("room_dictation", "action" to "cancel", "session" to session)) }
            throw e
        }
        runCatching { open.call(message("room_dictation", "action" to "cancel", "session" to session)) }
        return ""
    }

    @Synchronized
    private fun connection(target: BridgeTarget): Bridge = bridge ?: Bridge.open(applicationContext, target).also { bridge = it }

    private fun say(text: String) {
        val engine = tts
        if (engine == null || !ttsReady) {
            unspoken = text
            return
        }
        unspoken = null
        // Always English, also for replies that mention Czech names.
        engine.language = Locale.US
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "st-reply")
    }

    /** A reply stays long enough to read, then the screen gives way to what was on before. */
    private fun closeLater(text: String) = closeAfter((12_000L + text.length * 60L).coerceAtMost(45_000L))

    /** Closes this screen after [ms] unless something else has happened on it meanwhile. */
    private fun closeAfter(ms: Long) {
        val shown = phase.value
        lifecycleScope.launch {
            delay(ms)
            if (phase.value == shown) finish()
        }
    }

    /**
     * Records until the endpointer, a press or OK ends it. [onPacket] receives half-second pieces as they
     * fill, and a last piece only if someone spoke.
     */
    @SuppressLint("MissingPermission")
    private suspend fun record(onPacket: (Packet) -> Unit): Recording {
        val replayed = replay?.readBytes()?.let { ByteBuffer.wrap(it, 44, it.size - 44).slice().order(ByteOrder.LITTLE_ENDIAN).asShortBuffer() }
        val minimum = AudioRecord.getMinBufferSize(VOICE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val recorder = if (replayed != null) null else AudioRecord(
            MediaRecorder.AudioSource.VOICE_RECOGNITION, VOICE_RATE,
            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, VOICE_RATE),
        )
        check(recorder == null || recorder.state == AudioRecord.STATE_INITIALIZED) { "no microphone" }
        // Takes out what the TV itself is playing, where the TV offers it (it has an echo reference input).
        val echo = recorder?.takeIf { AcousticEchoCanceler.isAvailable() }
            ?.let { AcousticEchoCanceler.create(it.audioSessionId) }?.apply { enabled = true }
        val pcm = ByteArrayOutputStream()
        val frame = ShortArray(VOICE_RATE / 50)
        val bytes = ByteBuffer.allocate(frame.size * 2).order(ByteOrder.LITTLE_ENDIAN)
        val endpointer = Endpointer()
        var loudest = -90f
        var sent = 0
        recorder?.startRecording()
        try {
            val source = if (recorder == null) "replay.wav"
            else recorder.routedDevice?.let { "${it.productName} (${deviceType(it.type)})" } ?: "default input"
            val filter = HighPass()
            // The TV's microphone gives a flat line for its first ~0.7 s, then a jump that takes a moment to
            // settle; none of it is sound. Listening starts after it, and says so.
            var live = replayed != null
            var liveRun = 0
            var waited = 0
            var settling = if (replayed != null) 0 else SETTLE_MS
            if (replayed != null) phase.value = VoicePhase.Listening
            while (coroutineContext.isActive && !stopRequested.get()) {
                val count = if (replayed == null) recorder!!.read(frame, 0, frame.size)
                else minOf(frame.size, replayed.remaining()).also { replayed.get(frame, 0, it); delay(20) }
                if (count <= 0) break
                val frameMs = count * 1000 / VOICE_RATE
                if (!live) {
                    waited += frameMs
                    liveRun = if (isFlat(frame, count)) 0 else liveRun + 1
                    live = liveRun >= LIVE_FRAMES || waited >= LIVE_WAIT_MS
                    filter.apply(frame, count)
                    continue
                }
                filter.apply(frame, count)
                if (settling > 0) {
                    settling -= frameMs
                    if (settling <= 0) {
                        phase.value = VoicePhase.Listening
                        mark("Listening")
                    }
                    continue
                }
                val loudness = rms(frame, count)
                val db = decibels(loudness)
                loudest = maxOf(loudest, db)
                level.floatValue = ((db + 60f) / 50f).coerceIn(0f, 1f)
                bytes.clear()
                for (i in 0 until count) bytes.putShort(frame[i])
                pcm.write(bytes.array(), 0, count * 2)
                if (pcm.size() - sent >= PACKET_BYTES) {
                    onPacket(Packet(pcm.toByteArray().copyOfRange(sent, sent + PACKET_BYTES), last = false))
                    sent += PACKET_BYTES
                }
                val ended = endpointer.offer(loudness, frameMs)
                if (endpointer.heardSpeech) spoke.set(true)
                if (ended) break
            }
            val all = pcm.toByteArray()
            if (endpointer.heardSpeech) onPacket(Packet(all.copyOfRange(sent, all.size), last = true))
            mark("Recording ended")
            Log.i(TAG, "Recorded ${all.size / 2f / VOICE_RATE} s from $source, loudest $loudest dB, speech ${endpointer.heardSpeech}, echo cancelling ${echo?.enabled == true}")
            return Recording(all, endpointer.heardSpeech, loudest, source)
        } finally {
            echo?.release()
            recorder?.stop()
            recorder?.release()
        }
    }

    companion object {
        private const val TAG = "StVoice"
        private const val REQUEST_MIC = 7
        /** 100 ms of real signal means the microphone has started. */
        private const val LIVE_FRAMES = 5
        private const val LIVE_WAIT_MS = 2_000
        /** What the TV's microphone needs after starting before its level means anything. */
        private const val SETTLE_MS = 300
        /** How often a sent request is checked; a reply shows up to this late. One line each way over SSH. */
        private const val POLL_MS = 400L
        /** The screen on show, so letting go of Home reaches it (HomeKeeper). */
        @Volatile private var showing: WeakReference<VoiceActivity>? = null

        /** Home let go after holding it: see [release]. Nothing happens if no Talk to S.T. screen is showing. */
        fun homeReleased() {
            showing?.get()?.let { it.runOnUiThread(it::release) }
        }
        private val passThrough = setOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_VOLUME_DOWN, KeyEvent.KEYCODE_VOLUME_MUTE)

        fun intent(context: Context): Intent =
            Intent(context, VoiceActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
}

/** One bridge request: `op` plus its fields. */
fun message(op: String, vararg fields: Pair<String, Any>): JsonObject = buildJsonObject {
    put("op", op)
    for ((key, value) in fields) when (value) {
        is Number -> put(key, value)
        else -> put(key, value.toString())
    }
}

private fun deviceType(type: Int): String = when (type) {
    AudioDeviceInfo.TYPE_BUILTIN_MIC -> "built-in mic"
    AudioDeviceInfo.TYPE_BLUETOOTH_SCO -> "Bluetooth"
    AudioDeviceInfo.TYPE_REMOTE_SUBMIX -> "remote submix"
    AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "USB"
    AudioDeviceInfo.TYPE_HDMI -> "HDMI"
    else -> "type $type"
}

@Composable
private fun VoiceOverlay(phase: VoicePhase, level: Float) {
    val glow by animateFloatAsState(level, tween(90), label = "level")
    Box(
        Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Background.copy(alpha = 0.92f)))),
        contentAlignment = Alignment.BottomCenter,
    ) {
        Row(
            Modifier.padding(bottom = 54.dp).width(720.dp)
                .background(CardColor.copy(alpha = 0.96f), RoundedCornerShape(22.dp))
                .padding(horizontal = 28.dp, vertical = 22.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            Box(Modifier.size(76.dp), contentAlignment = Alignment.Center) {
                if (phase == VoicePhase.Listening) {
                    Canvas(Modifier.fillMaxSize()) {
                        val radius = size.minDimension / 2 * (0.62f + 0.38f * glow)
                        drawCircle(Accent.copy(alpha = 0.18f + 0.3f * glow), radius)
                    }
                }
                SeamMark(44.dp)
            }
            Column(Modifier.fillMaxWidth()) {
                val (title, detail) = when (phase) {
                    VoicePhase.Starting -> "S.T." to "Opening the microphone…"
                    VoicePhase.Listening -> "Listening…" to "Speak towards the TV, then pause, press OK, or let go of Home if you're holding it. Back closes."
                    VoicePhase.Transcribing -> "Got it" to "Turning that into words…"
                    is VoicePhase.Working -> "“${phase.said}”" to "S.T. is on it…"
                    is VoicePhase.Reply -> phase.text to "You said “${phase.said.trimEnd('.')}”. OK follows up, Back closes."
                    is VoicePhase.Question -> phase.text to "Press OK to answer."
                    is VoicePhase.Heard -> "Heard you" to
                        "%.1f s from %s, loudest %d dB. S.T. isn't paired with this TV yet, so it was kept for a check.".format(phase.seconds, phase.source, phase.loudestDb)
                    VoicePhase.NothingHeard -> "Didn't catch that" to "Press OK and say it again in English, towards the TV."
                    is VoicePhase.Failed -> "S.T. couldn't help" to phase.message
                }
                val long = title.length > 90
                Text(
                    title, fontSize = if (long) 17.sp else 22.sp, lineHeight = if (long) 23.sp else 28.sp,
                    fontWeight = if (long) FontWeight.Medium else FontWeight.Bold, maxLines = 9,
                )
                Text(detail, fontSize = 14.sp, color = Muted, modifier = Modifier.padding(top = 6.dp), maxLines = 3)
            }
        }
    }
}
