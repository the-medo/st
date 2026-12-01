package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.app.DatePickerDialog
import android.content.Intent
import android.content.ActivityNotFoundException
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognizerIntent
import android.text.*
import android.text.style.BackgroundColorSpan
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.*
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.Executors

class TaskActivity : Activity() {
    private val handler = Handler(Looper.getMainLooper())
    private val parser = Executors.newSingleThreadExecutor()
    private val writes = Executors.newSingleThreadExecutor()
    private lateinit var connection: Connection
    private lateinit var name: EditText
    private lateinit var notes: EditText
    private lateinit var dateChip: TextView
    private lateinit var projectChip: TextView
    private lateinit var deadlineChip: TextView
    private lateinit var submit: ImageButton
    private lateinit var feedback: TextView
    private val projects = mutableListOf<Pair<String?, String>>(null to "Inbox")
    private var projectsLoaded = false
    private var project: String? = null
    private var due: String? = LocalDate.now().toString()
    private var deadline: String? = null
    private var literal = false
    private var parsed: JSONObject? = null
    @Volatile private var pendingPayload: String? = null
    private lateinit var key: String
    private var sending = false
    private val zone get() = ZoneId.systemDefault().id
    private val highlight = BackgroundColorSpan(0xff315944.toInt())
    private var lookup: Runnable? = null
    @Volatile private var generation = 0

    private fun dp(value: Int) = (resources.displayMetrics.density * value + .5f).toInt()
    private fun shape(color: Int, radius: Int, border: Boolean = false) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
        if (border) setStroke(dp(1), 0xff434548.toInt())
    }
    private fun chip(label: String, description: String, action: () -> Unit) = TextView(this).apply {
        text = label
        textSize = 14f
        gravity = Gravity.CENTER
        setTextColor(Color.WHITE)
        setPadding(dp(9), 0, dp(9), 0)
        compoundDrawablePadding = dp(5)
        background = shape(0xff28292b.toInt(), 10, true)
        contentDescription = description
        setOnClickListener { if (!sending && pendingPayload == null) action() }
        isFocusable = true
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        connection = Connection.current(this) ?: run { finish(); return }
        if (intent.data?.getQueryParameter("origin")?.let { it != connection.api } == true) { finish(); return }
        key = state?.getString("key") ?: UUID.randomUUID().toString()
        if (state != null) {
            due = state.getString("due")
            deadline = state.getString("deadline")
            project = state.getString("project")
            literal = state.getBoolean("literal")
            pendingPayload = state.getString("pending")
        }
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window.setGravity(Gravity.BOTTOM)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
        val sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = shape(0xff202123.toInt(), 21)
            setPadding(dp(14), dp(8), dp(14), dp(14))
        }
        sheet.addView(View(this).apply { background = shape(0xff6a6b6d.toInt(), 2) },
            LinearLayout.LayoutParams(dp(32), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL })
        name = EditText(this).apply {
            setSingleLine()
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
            imeOptions = EditorInfo.IME_ACTION_DONE
            background = null
            setTextColor(Color.WHITE)
            textSize = 21f
            setPadding(dp(3), 0, dp(3), 0)
            hint = "Task name"
            setHintTextColor(0xffa3a4aa.toInt())
            filters = arrayOf(InputFilter.LengthFilter(4000))
            setText(state?.getString("name") ?: "")
            setSelection(length())
            setOnEditorActionListener { _, action, _ ->
                if (action == EditorInfo.IME_ACTION_DONE) { save(); true } else false
            }
        }
        sheet.addView(name, -1, dp(60))
        notes = EditText(this).apply {
            hint = "Description"
            setText(state?.getString("notes") ?: "")
            setTextColor(Color.WHITE)
            minLines = 1
            maxLines = 3
            visibility = if (state?.getBoolean("expanded") == true) View.VISIBLE else View.GONE
        }
        sheet.addView(notes)
        val controls = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        val scroller = HorizontalScrollView(this).apply { isHorizontalScrollBarEnabled = false }
        val chips = LinearLayout(this)
        fun addChip(view: View) = chips.addView(view, LinearLayout.LayoutParams(-2, dp(38)).apply { marginEnd = dp(5) })
        addChip(chip("＋", "Toggle description") {
            notes.visibility = if (notes.visibility == View.VISIBLE) View.GONE else View.VISIBLE
            if (notes.visibility == View.VISIBLE) notes.requestFocus()
        })
        projectChip = chip(state?.getString("projectName") ?: "Inbox", "Choose project") { chooseProject() }
        projectChip.setCompoundDrawablesWithIntrinsicBounds(R.drawable.task_inbox, 0, 0, 0)
        addChip(projectChip)
        dateChip = chip("", "Schedule task") { chooseSchedule() }
        dateChip.setTextColor(0xff83dca2.toInt())
        addChip(dateChip)
        deadlineChip = chip("", "Set deadline") { pickDate(deadline, true) }
        deadlineChip.setCompoundDrawablesWithIntrinsicBounds(R.drawable.task_deadline, 0, 0, 0)
        addChip(deadlineChip)
        scroller.addView(chips)
        controls.addView(scroller, LinearLayout.LayoutParams(0, -2, 1f))
        submit = ImageButton(this).apply {
            setPadding(dp(11), dp(11), dp(11), dp(11))
            background = shape(0xff527bff.toInt(), 12)
            setOnClickListener { if (name.text.isBlank()) dictate() else save() }
        }
        controls.addView(submit, dp(42), dp(42))
        sheet.addView(controls)
        feedback = TextView(this).apply { setTextColor(0xffffb49f.toInt()); visibility = View.GONE }
        sheet.addView(feedback)
        setContentView(sheet)
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
        name.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) { literal = false; changed() }
        })
        if (pendingPayload != null) {
            name.isEnabled = false; notes.isEnabled = false
            message("Save unconfirmed. Tap Add task to retry.")
        }
        changed()
        name.requestFocus()
    }

    private fun changed() {
        val version = ++generation
        lookup?.let(handler::removeCallbacks)
        name.text.removeSpan(highlight)
        parsed = null
        render()
        val draft = name.text.toString()
        if (literal || draft.isBlank()) return
        val job = Runnable {
            parser.execute {
                if (version != generation) return@execute
                val result = runCatching { preview(draft) }.getOrNull()
                runOnUiThread {
                    if (isDestroyed || isFinishing || version != generation) return@runOnUiThread
                    parsed = result
                    if (result != null) name.text.setSpan(highlight, result.getInt("start"), result.getInt("end"), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                    render()
                }
            }
        }
        lookup = job
        handler.postDelayed(job, 150)
    }
    private fun preview(title: String) = connection.request("/api/widgets/task-date",
        JSONObject().put("title", title).put("zone", zone)).optJSONObject("schedule")
    private fun label(iso: String?): String {
        if (iso == null) return "No date"
        val day = LocalDate.parse(iso.take(10))
        val date = when (day) {
            LocalDate.now() -> "Today"
            LocalDate.now().plusDays(1) -> "Tomorrow"
            else -> day.format(DateTimeFormatter.ofPattern("d MMM"))
        }
        return if ('T' in iso) "$date · ${iso.substring(11, 16)}" else date
    }
    private fun render() {
        val recurring = parsed?.optJSONObject("recurrence")
        dateChip.setCompoundDrawablesWithIntrinsicBounds(if (recurring == null) R.drawable.task_calendar else R.drawable.task_repeat, 0, 0, 0)
        val scheduled = label(parsed?.optString("due") ?: due)
        dateChip.text = recurring?.getString("frequency")?.replaceFirstChar(Char::uppercase) ?: scheduled
        dateChip.contentDescription = if (recurring == null) "Schedule task, $scheduled" else "${dateChip.text}, $scheduled"
        projectChip.contentDescription = "Choose project, ${projectChip.text}"
        deadlineChip.text = deadline?.let { label(it) } ?: "Deadline"
        val empty = name.text.isBlank()
        submit.setImageResource(if (empty) R.drawable.task_mic else R.drawable.task_send)
        submit.contentDescription = if (empty) "Dictate task" else "Add task"
    }
    private fun message(text: String) { feedback.text = text; feedback.visibility = View.VISIBLE }
    private fun loadProjects() {
        writes.execute {
            val result = runCatching { connection.request("/api/widgets/planner").getJSONArray("projects") }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                result.onSuccess { rows ->
                    projects.subList(1, projects.size).clear()
                    for (i in 0 until rows.length()) {
                        val item = rows.getJSONObject(i)
                        projects.add(item.getString("id") to item.getString("title"))
                    }
                    projectsLoaded = true
                    chooseProject()
                }.onFailure { message("Couldn’t load projects. Tap the project to retry.") }
            }
        }
    }
    private fun chooseProject() {
        if (!projectsLoaded) { loadProjects(); return }
        AlertDialog.Builder(this).setTitle("Project").setItems(projects.map { it.second }.toTypedArray()) { _, i ->
            project = projects[i].first; projectChip.text = projects[i].second; render()
        }.show()
    }

    private fun manual(value: String?) {
        // A manual schedule replaces the highlighted phrase.
        parsed?.let { name.setText(it.getString("title")); name.setSelection(name.length()) }
        literal = true; due = value; changed()
    }
    private fun chooseSchedule() {
        val items = mutableListOf("Today", "Tomorrow", "Pick a date…", "No date")
        if (parsed != null) items.add("Keep words in title")
        val heading = parsed?.let { it.optJSONObject("recurrence")?.optString("frequency")?.replaceFirstChar(Char::uppercase) ?: "Scheduled" }
        AlertDialog.Builder(this).setTitle(if (heading == null) "Schedule" else "$heading · ${label(parsed?.getString("due"))}").setItems(items.toTypedArray()) { _, i ->
            when (i) {
                0 -> manual(LocalDate.now().toString())
                1 -> manual(LocalDate.now().plusDays(1).toString())
                2 -> pickDate(parsed?.optString("due") ?: due, false)
                3 -> manual(null)
                4 -> { literal = true; changed() }
            }
        }.show()
    }
    private fun pickDate(current: String?, isDeadline: Boolean) {
        val initial = current?.let { LocalDate.parse(it.take(10)) } ?: LocalDate.now()
        val picker = DatePickerDialog(this, { _, y, m, d ->
            val value = LocalDate.of(y, m + 1, d).toString()
            if (isDeadline) { deadline = value; render() } else manual(value)
        }, initial.year, initial.monthValue - 1, initial.dayOfMonth)
        if (isDeadline && deadline != null) picker.setButton(-3, "Clear") { _, _ -> deadline = null; render() }
        picker.show()
    }

    @Suppress("DEPRECATION")
    private fun dictate() {
        try {
            startActivityForResult(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM), 1)
        } catch (_: ActivityNotFoundException) { message("Voice typing is unavailable on this phone.") }
    }
    @Deprecated("Uses the platform speech recognizer result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == 1 && resultCode == RESULT_OK) data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let {
            name.setText(it); name.setSelection(name.length())
        }
    }
    private fun save() {
        if (sending || name.text.isBlank()) return
        val draft = name.text.toString()
        val keep = literal
        val fields = JSONObject().put("zone", zone).put("project_id", project).put("body", notes.text.toString())
            .put("deadline", deadline).put("due", due)
        sending = true
        name.isEnabled = false; notes.isEnabled = false; submit.isEnabled = false
        feedback.visibility = View.GONE
        writes.execute {
            try {
                check(Connection.current(this) == connection)
                val payload = pendingPayload ?: run {
                    val match = if (keep) null else preview(draft)
                    val title = (match?.getString("title") ?: draft).trim()
                    require(title.isNotEmpty()) { "Add a task name or keep the date words in the title." }
                    fields.put("title", title).put("key", key)
                    if (match != null) fields.put("due", match.getString("due")).put("recurrence", match.optJSONObject("recurrence"))
                    fields.toString().also { pendingPayload = it }
                }
                connection.request("/api/widgets/tasks", JSONObject(payload))
                Updates.refresh(this, Kind.TASKS, afterWrite = true)
                runOnUiThread { finish() }
            } catch (e: Exception) {
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    // Retry an unconfirmed write verbatim, including its idempotency key.
                    if (e is HttpFailure && e.status in setOf(400, 401, 403, 422)) pendingPayload = null
                    val editable = pendingPayload == null
                    name.isEnabled = editable; notes.isEnabled = editable; submit.isEnabled = true
                    sending = false
                    message(if (e is IllegalArgumentException) e.message ?: "Check the task name."
                        else if (e is HttpFailure && e.status == 409) "Save unconfirmed. Check Tasks before adding this task again."
                        else if (editable) "Couldn’t save. Check the connection and try again."
                        else "Save unconfirmed. Tap Add task to retry.")
                }
            }
        }
    }
    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("name", name.text.toString()); out.putString("notes", notes.text.toString())
        out.putBoolean("expanded", notes.visibility == View.VISIBLE); out.putString("due", due)
        out.putString("deadline", deadline); out.putString("project", project)
        out.putString("projectName", projectChip.text.toString()); out.putBoolean("literal", literal)
        out.putString("key", key); out.putString("pending", pendingPayload)
    }
    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        parser.shutdownNow(); writes.shutdown()
        super.onDestroy()
    }
}
