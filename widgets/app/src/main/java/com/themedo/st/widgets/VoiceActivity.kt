package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.speech.tts.TextToSpeech
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors

/** The system speech activity owns the microphone and its visible listening/cancel UI. */
class VoiceActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private val handler = Handler(Looper.getMainLooper())
    private var dialog: AlertDialog? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var speech: String? = null
    private var generation = 0
    private var recognizing = false
    private lateinit var conn: Connection

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        conn = Connection.current(this) ?: run { finish(); return }
        tts = TextToSpeech(this) { result ->
            ttsReady = result == TextToSpeech.SUCCESS
            speakWhenReady()
        }
        recognizing = state?.getBoolean("recognizing") == true
        if (!recognizing) {
            val pending = preferences(this).getString("voice-request", null)
            if (pending == null) listen() else submit(JSONObject(pending))
        }
    }

    private fun listen() {
        recognizing = true
        try {
            startActivityForResult(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                .putExtra(RecognizerIntent.EXTRA_PROMPT, "Talk to S.T.")
                .putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true), 1)
        } catch (_: android.content.ActivityNotFoundException) {
            recognizing = false
            show("Speech recognition is unavailable. Enable a speech provider on this phone.")
        }
    }

    @Deprecated("System activity result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != 1) return
        recognizing = false
        val text = data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.trim()
        if (resultCode != RESULT_OK || text.isNullOrEmpty()) { finish(); return }
        val record = JSONObject().put("id", UUID.randomUUID().toString()).put("text", text)
        preferences(this).edit().putString("voice-request", record.toString()).commit()
        submit(record)
    }

    private fun task(action: () -> JSONObject, success: (JSONObject) -> Unit, failure: () -> Unit) {
        val turn = ++generation
        worker.execute {
            val result = runCatching { action() }
            runOnUiThread {
                if (turn == generation && !isDestroyed && !isFinishing && conn == Connection.current(this))
                    result.fold(success, { failure() })
            }
        }
    }

    private fun submit(record: JSONObject) {
        val job = record.value("job")
        if (job.isNotEmpty()) { poll(job, record); return }
        show("Sending “" + record.value("text") + "”…")
        task({ conn.voice("ask", record.getString("id"), record.getString("text")) }, { reply ->
            val id = reply.getString("id")
            record.put("job", id)
            preferences(this).edit().putString("voice-request", record.toString()).commit()
            poll(id, record)
        }, { retry(record) })
    }

    private fun poll(id: String, record: JSONObject) {
        show("S.T. is working on “" + record.value("text") + "”.", "Stop") { cancel(id, record) }
        var showingReceipt = false
        fun check() {
            task({ conn.voice("status", id) }, { reply ->
                val status = reply.value("status")
                if (status in setOf("queued", "running")) {
                    handler.postDelayed({ check() }, 2500)
                    return@task
                }
                val events = reply.getJSONArray("events")
                val newestFirst = (events.length()-1 downTo 0).map { events.getJSONObject(it) }
                val kind = if (status == "waiting") "question" else status
                val result = newestFirst.firstOrNull { it.value("kind") == kind }
                val proposal = newestFirst.firstOrNull { it.value("kind") in setOf("droid_proposal", "droid_proposal_closed") }
                val message = result?.value("text")?.ifEmpty { null } ?: status
                val payload = result?.optJSONObject("payload")
                if (status == "completed" && payload?.has("droid_job") == true && proposal == null) {
                    if (!showingReceipt) {
                        show(message, onClose = { clear(record) })
                        showingReceipt = true
                        if (!record.optBoolean("receiptSpoken")) {
                            record.put("receiptSpoken", true)
                            preferences(this).edit().putString("voice-request", record.toString()).commit()
                            say(payload.value("speech_text").ifEmpty { message })
                        }
                    }
                    handler.postDelayed({ check() }, 2500)
                    return@task
                }
                clear(record)
                if (proposal?.value("kind") == "droid_proposal") {
                    show(proposal.value("text"))
                    say(proposal.optJSONObject("payload")?.value("speech_text") ?: proposal.value("text"))
                } else {
                    val replay = payload?.optJSONObject("droid_replay")?.value("url")?.let(Uri::parse)
                    when {
                        replay?.scheme == "https" && !replay.host.isNullOrEmpty() && replay.userInfo == null ->
                            show(message, "Open replay") {
                                runCatching { startActivity(Intent(Intent.ACTION_VIEW, replay)) }
                                    .onFailure { show(message) }
                            }
                        status == "waiting" -> show(message, "Reply") { tts?.stop(); listen() }
                        else -> show(message)
                    }
                    if (!record.optBoolean("receiptSpoken")) say(payload?.value("speech_text")?.ifEmpty { null } ?: message.take(500))
                }
            }, { retry(record) })
        }
        check()
    }

    private fun retry(record: JSONObject) {
        show("Couldn’t reach S.T. Tap Retry to check this request.", "Retry") { submit(record) }
    }
    private fun cancel(id: String, record: JSONObject) {
        handler.removeCallbacksAndMessages(null)
        task({ conn.voice("cancel", id) }, { clear(record); show("Stopped.") }, { retry(record) })
    }
    private fun clear(record: JSONObject) {
        val prefs = preferences(this)
        if (prefs.getString("voice-request", null)?.let { JSONObject(it).value("id") } == record.value("id"))
            prefs.edit().remove("voice-request").commit()
    }
    private fun say(text: String) {
        speech = text
        speakWhenReady()
    }
    private fun speakWhenReady() {
        val text = speech ?: return
        if (ttsReady) { speech = null; tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "st-reply") }
    }
    private fun show(message: String, action: String? = null, onClose: () -> Unit = {}, click: () -> Unit = {}) {
        dialog?.dismiss()
        val builder = AlertDialog.Builder(this).setTitle("S.T.").setMessage(message)
            .setNegativeButton("Close") { _, _ -> onClose(); finish() }.setOnCancelListener { onClose(); finish() }
        if (action != null) builder.setPositiveButton(action) { _, _ -> click() }
        dialog = builder.show()
    }
    override fun onSaveInstanceState(out: Bundle) {
        out.putBoolean("recognizing", recognizing)
        super.onSaveInstanceState(out)
    }
    override fun onDestroy() {
        generation++
        dialog?.dismiss()
        handler.removeCallbacksAndMessages(null)
        tts?.shutdown()
        worker.shutdownNow()
        super.onDestroy()
    }
}
