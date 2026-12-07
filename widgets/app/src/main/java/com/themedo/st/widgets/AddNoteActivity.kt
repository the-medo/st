package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.os.Bundle
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.Gravity
import android.view.WindowManager
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.Executors

class AddNoteActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var draftId: String
    private lateinit var dialog: AlertDialog
    private lateinit var body: EditText

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        val connection = Connection.current(this)
        if (connection == null || connection.api != intent.data?.getQueryParameter("origin")) {
            finish()
            return
        }
        draftId = state?.getString("draftId") ?: UUID.randomUUID().toString()
        body = EditText(this).apply {
            hint = getString(R.string.note_hint)
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            gravity = Gravity.TOP or Gravity.START
            minLines = 3
            maxLines = 8
            setText(state?.getString("body"))
            setSelection(length())
        }
        val inset = (resources.displayMetrics.density * 20).toInt()
        val field = FrameLayout(this).apply {
            setPadding(inset, 0, inset, 0)
            addView(body)
        }
        dialog = AlertDialog.Builder(this).setTitle(R.string.add_note).setView(field)
            .setPositiveButton(R.string.save_note, null)
            .setNegativeButton(android.R.string.cancel) { _, _ -> finish() }
            .setOnCancelListener { finish() }.create()
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE or
            WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
        body.requestFocus()
        dialog.show()
        val save = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        val cancel = dialog.getButton(AlertDialog.BUTTON_NEGATIVE)
        save.isEnabled = !body.text.isNullOrBlank()
        body.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                save.isEnabled = !s.isNullOrBlank()
            }
            override fun afterTextChanged(s: Editable?) {}
        })
        save.setOnClickListener {
            if (Connection.current(this) != connection) { finish(); return@setOnClickListener }
            val text = body.text.toString()
            if (text.isBlank()) return@setOnClickListener
            val first = text.lineSequence().first { it.isNotBlank() }.trim()
            val titleLength = first.codePointCount(0, first.length).coerceAtMost(80)
            val title = first.take(first.offsetByCodePoints(0, titleLength))
            val key = UUID.nameUUIDFromBytes((draftId + text).toByteArray(Charsets.UTF_8))
            val payload = JSONObject().put("title", title).put("body", text).put("client_id", key.toString())
            body.isEnabled = false
            save.isEnabled = false
            cancel.isEnabled = false
            dialog.setCancelable(false)
            worker.execute {
                val result = runCatching { connection.request("/notes/api", payload).getLong("id") }
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    if (result.isSuccess) {
                        Toast.makeText(this, R.string.note_saved, Toast.LENGTH_SHORT).show()
                        dialog.dismiss()
                        finish()
                    } else {
                        body.isEnabled = true
                        save.isEnabled = true
                        cancel.isEnabled = true
                        dialog.setCancelable(true)
                        body.error = getString(R.string.note_save_failed)
                        body.requestFocus()
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        if (::body.isInitialized) {
            out.putString("draftId", draftId)
            out.putString("body", body.text.toString())
        }
    }

    override fun onDestroy() {
        if (::dialog.isInitialized) dialog.dismiss()
        worker.shutdownNow()
        super.onDestroy()
    }
}
