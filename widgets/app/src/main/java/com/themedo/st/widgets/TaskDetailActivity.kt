package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.*
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.Executors

class TaskDetailActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var connection: Connection
    private lateinit var id: String
    private val endpoint get() = "/api/widgets/task?id=" + Uri.encode(id)
    private var task: JSONObject? = null
    private var projects = JSONArray()
    private var pending: JSONObject? = null
    private var busy = false
    private var status = ""
    private val editable get() = task != null && !busy && pending == null
    private lateinit var sheet: LinearLayout
    private val ink = 0xfff3f2f2.toInt()
    private val muted = 0xffc7c5c7.toInt()
    private val card = 0xff2b2b2d.toInt()
    private val accent = 0xff88c9ff.toInt()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        connection = Connection.current(this) ?: run { finish(); return }
        id = intent.getStringExtra("id")?.takeIf { it.isNotBlank() } ?: run { finish(); return }
        if (intent.data?.getQueryParameter("origin") != connection.api) { finish(); return }
        pending = state?.getString("pending")?.let(::JSONObject)
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window.setGravity(Gravity.BOTTOM)
        sheet = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = shape(0xff202022.toInt(), 22)
            setPadding(dp(9), dp(8), dp(9), dp(16))
        }
        setContentView(ScrollView(this).apply { isVerticalScrollBarEnabled = false; addView(sheet) })
        window.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT)
        if (pending == null) load() else { status = "Change unconfirmed"; render() }
    }

    private fun dp(value: Int) = (resources.displayMetrics.density * value + .5f).toInt()
    private fun shape(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color)
        cornerRadius = dp(radius).toFloat()
    }
    private fun label(text: String, size: Float, color: Int = ink) = TextView(this).apply {
        this.text = text
        textSize = size
        setTextColor(color)
        gravity = Gravity.CENTER_VERTICAL
    }
    private fun TextView.action(description: String, enabled: Boolean = editable, click: () -> Unit) {
        contentDescription = description
        isFocusable = true
        setOnClickListener { click() }
        isEnabled = enabled
    }
    private fun row(color: Int = Color.TRANSPARENT) = LinearLayout(this).apply {
        gravity = Gravity.CENTER_VERTICAL
        background = shape(color, 9)
    }
    private fun place(view: View, height: Int = -2, gap: Int = 0) {
        sheet.addView(view, LinearLayout.LayoutParams(-1, if (height < 0) height else dp(height)).apply { topMargin = dp(gap) })
    }

    private fun render() {
        sheet.removeAllViews()
        sheet.addView(View(this).apply { background = shape(0xff5d5c60.toInt(), 2) },
            LinearLayout.LayoutParams(dp(26), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL })
        val current = task
        val title = current?.value("title") ?: intent.getStringExtra("title").orEmpty()
        val projectId = current?.value("project_id").orEmpty()
        val project = (0 until projects.length()).map { projects.getJSONObject(it) }.find { it.value("id") == projectId }
        val projectName = if (projectId.isEmpty()) "Inbox" else project?.value("title") ?: "Project"
        val header = row()
        header.addView(label(if (current == null) "Task" else projectName + "  ›", 15f, muted).apply {
            setPadding(dp(9), 0, 0, 0)
            setCompoundDrawablesWithIntrinsicBounds(R.drawable.task_inbox, 0, 0, 0)
            compoundDrawablePadding = dp(8)
            compoundDrawableTintList = ColorStateList.valueOf(accent)
            maxLines = 2
            action("Change project, $projectName") { chooseProject() }
        }, LinearLayout.LayoutParams(0, -1, 1f))
        val menuButton = label("⋮", 23f, muted).apply { gravity = Gravity.CENTER }
        menuButton.action("Task options", !busy) {
            PopupMenu(this, menuButton).apply {
                menu.add("Open in S.T.").setOnMenuItemClickListener {
                    intent.getStringExtra("path")?.takeIf { Uri.parse(it).path == Kind.TASKS.page }?.let {
                        WebLinks.open(this@TaskDetailActivity, connection, it)
                        finish()
                    }
                    true
                }
                if (pending == null) menu.add("Refresh task").setOnMenuItemClickListener { load(); true }
            }.show()
        }
        header.addView(menuButton, dp(48), -1)
        place(header, 48, 3)
        val priority = TaskPriority.fromPlanner(current?.optInt("priority") ?: 0)
        val titleRow = row(card).apply { minimumHeight = dp(57) }
        val circle = label("○", 34f, priority.color).apply {
            gravity = Gravity.CENTER
            action("Complete $title") { complete() }
        }
        titleRow.addView(circle, dp(52), dp(54))
        titleRow.addView(label(title, 21f).apply {
            setPadding(0, dp(9), dp(10), dp(9))
            minHeight = dp(54)
            action("Edit task name, $title") { editText("title", "Task name") }
        }, LinearLayout.LayoutParams(0, -2, 1f))
        place(titleRow)
        val description = current?.value("body").orEmpty()
        if (description.isNotBlank()) place(label(description, 15f, muted).apply {
            maxLines = 4
            ellipsize = android.text.TextUtils.TruncateAt.END
            background = shape(card, 8)
            setPadding(dp(15), dp(10), dp(14), dp(10))
            action("Edit description, $description") { editText("body", "Description") }
        }, gap = 2)

        val zone = taskZone()
        val due = localDateValue(current?.value("due"), zone)
        val repeated = current?.let { repeatForPicker(it) != null } == true
        if (current != null) {
            val date = dateLabel(due, zone)
            val overdue = due != null && LocalDate.parse(due.take(10)) < LocalDate.now(zone)
            place(label(date + if (repeated) "  ↻" else "", 17f,
                if (overdue) 0xffff857b.toInt() else ink).apply {
                background = shape(card, 8)
                setPadding(dp(17), 0, dp(10), 0)
                setCompoundDrawablesWithIntrinsicBounds(R.drawable.task_calendar, 0, 0, 0)
                compoundDrawableTintList = ColorStateList.valueOf(if (overdue) 0xffff857b.toInt() else accent)
                compoundDrawablePadding = dp(12)
                action("Schedule task, " + date + if (repeated) ", recurring" else "") { schedule(false) }
            }, 50, 2)
            val chips = row(card).apply { setPadding(dp(9), dp(9), dp(9), dp(9)) }
            fun chip(text: String, description: String = text, color: Int = muted, action: () -> Unit) {
                val v = label(text, 14f, color).apply {
                    background = shape(0xff414144.toInt(), 9)
                    setPadding(dp(12), 0, dp(12), 0)
                    action(description, click = action)
                }
                chips.addView(v, LinearLayout.LayoutParams(-2, dp(40)).apply { marginEnd = dp(5) })
            }
            chip("Description") { editText("body", "Description") }
            chip("Priority · " + priority.name, "Change priority, " + priority.name, priority.color) { chooseTaskPriority(this, priority) {
                if (it != priority) change("priority", it.code)
            } }
            chip(current.value("deadline").ifEmpty { "Deadline" }, "Set deadline") { schedule(true) }
            chip(current.optJSONArray("labels")?.let { (0 until it.length()).joinToString(", ") { i -> it.getString(i) } }
                .orEmpty().ifEmpty { "Labels" }, "Edit labels") { editText("labels", "Labels") }
            chip(current.value("location").ifEmpty { "Location" }, "Edit location") { editText("location", "Location") }
            place(HorizontalScrollView(this).apply {
                isHorizontalScrollBarEnabled = false
                background = shape(card, 9)
                addView(chips)
            }, gap = 2)
        }
        if (status.isNotEmpty()) {
            val bar = row()
            bar.addView(label(status, 14f, muted).apply { setPadding(dp(10), dp(7), 0, dp(7)) },
                LinearLayout.LayoutParams(0, -2, 1f))
            if (!busy && (pending != null || task == null)) bar.addView(label("Retry", 15f, accent).apply {
                gravity = Gravity.CENTER
                action("Retry", true) { pending?.let(::send) ?: load() }
            }, dp(56), dp(44))
            place(bar, gap = 4)
        }
    }

    private fun editText(field: String, caption: String) {
        val current = task ?: return
        val tags = current.optJSONArray("labels") ?: JSONArray()
        val original = if (field == "labels") (0 until tags.length()).joinToString("\n") { tags.getString(it) } else current.value(field)
        val multiline = field == "body" || field == "labels"
        val editor = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or if (multiline) InputType.TYPE_TEXT_FLAG_MULTI_LINE else 0
            maxLines = if (multiline) 6 else 1
            if (field == "labels") hint = "One label per line"
            setText(original)
            setSelection(length())
        }
        val dialog = AlertDialog.Builder(this).setTitle(caption)
            .setView(FrameLayout(this).apply { setPadding(dp(18), 0, dp(18), 0); addView(editor) })
            .setNegativeButton("Cancel", null).setPositiveButton("Save", null).create()
        dialog.setOnShowListener {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener {
                val value = editor.text.toString()
                if (field == "title" && value.isBlank()) { editor.error = "Enter a task name"; return@setOnClickListener }
                val limit = when (field) { "title" -> 4000; "location" -> 2000; else -> 32000 }
                if (value.codePointCount(0, value.length) > limit) { editor.error = "Use up to $limit characters"; return@setOnClickListener }
                val next: Any = when (field) {
                    "title" -> value.trim()
                    "labels" -> {
                        val labels = value.lines().map(String::trim).filter(String::isNotEmpty).distinct()
                        if (labels.size > 50 || labels.any { it.codePointCount(0, it.length) > 100 }) {
                            editor.error = "Use up to 50 labels, each up to 100 characters"
                            return@setOnClickListener
                        }
                        JSONArray(labels)
                    }
                    else -> value
                }
                dialog.dismiss()
                if (value != original) change(field, next)
            }
        }
        dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
        editor.requestFocus()
        dialog.show()
    }

    private fun chooseProject() {
        val ids = listOf("") + (0 until projects.length()).map { projects.getJSONObject(it).getString("id") }
        val names = listOf("Inbox") + (0 until projects.length()).map { projects.getJSONObject(it).getString("title") }
        val selected = task?.value("project_id").orEmpty()
        AlertDialog.Builder(this).setTitle("Project").setSingleChoiceItems(names.toTypedArray(), ids.indexOf(selected)) { d, i ->
            d.dismiss()
            if (ids[i] != selected) change("project_id", ids[i].ifEmpty { null })
        }.show()
    }

    private fun taskZone() = runCatching { ZoneId.of(task?.value("zone")) }.getOrDefault(ZoneId.systemDefault())
    private fun schedule(deadline: Boolean) {
        val current = task ?: return
        val zone = taskZone()
        val due = localDateValue(current.value("due"), zone)
        val initial = if (deadline) current.value("deadline").ifEmpty { null } else due
        val rule = if (deadline) null else repeatForPicker(current)
        val anchor = due?.take(10)?.let(LocalDate::parse) ?: LocalDate.now(zone)
        TaskDateSheet(this, deadline, initial, rule, anchor, parse = { words, callback ->
            worker.execute {
                val result = runCatching { connection.request("/api/widgets/task-date",
                    JSONObject().put("title", words).put("zone", zone.id)).optJSONObject("schedule") }
                runOnUiThread { if (!isDestroyed && !isFinishing) callback(result) }
            }
        }, apply = { value, newRule ->
            val changes = JSONObject()
            if (localDateValue(value, zone) != initial) changes.put(if (deadline) "deadline" else "due", value ?: JSONObject.NULL)
            // An imported RRULE may contain restrictions the simple repeat picker cannot represent.
            // Send a replacement only when the user explicitly picked one or removed the date.
            if (!deadline && newRule !== rule) changes.put("recurrence", newRule ?: JSONObject.NULL)
            if (changes.length() > 0) save(changes)
        }, zone = zone).show()
    }

    private fun change(field: String, value: Any?) = save(JSONObject().put(field, value ?: JSONObject.NULL))
    private fun save(changes: JSONObject) {
        val current = task ?: return
        send(JSONObject().put("changes", changes).put("version", current.getString("version")).put("key", UUID.randomUUID().toString()))
    }
    private fun complete() {
        val version = task?.getString("version") ?: return
        send(JSONObject().put("id", id).put("version", version).put("key", Updates.completionKey(connection, id, version)))
    }

    private fun load(notice: String = "") {
        busy = true
        status = "Loading task…"
        render()
        worker.execute {
            val result = runCatching {
                check(Connection.current(this) == connection)
                connection.request(endpoint)
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                busy = false
                task = result.getOrNull()?.optJSONObject("task")?.takeIf { it.value("id") == id && it.value("version").isNotEmpty() }
                projects = result.getOrNull()?.optJSONArray("projects") ?: JSONArray()
                val missing = (result.exceptionOrNull() as? HttpFailure)?.status == 404
                status = when { task != null -> notice; missing -> "Task unavailable. Open it in S.T. from the menu."; else -> "Couldn’t load task. Check your connection." }
                if (missing) Updates.refresh(this, Kind.TASKS)
                render()
            }
        }
    }

    private fun send(payload: JSONObject) {
        if (busy) return
        pending = payload
        busy = true
        val completing = !payload.has("changes")
        status = if (completing) "Completing…" else "Saving…"
        render()
        worker.execute {
            val result = runCatching {
                check(Connection.current(this) == connection)
                val response = connection.request(if (completing) "/api/widgets/complete" else endpoint, payload)
                Updates.refresh(this, Kind.TASKS, afterWrite = true)
                if (completing) null else response.getJSONObject("task")
            }
            runOnUiThread {
                if (isDestroyed || isFinishing) return@runOnUiThread
                busy = false
                result.onSuccess {
                    pending = null
                    if (completing) finish() else if (task == null) load() else { task = it; status = ""; render() }
                }.onFailure {
                    val code = (it as? HttpFailure)?.status
                    if (code == 409 || code == 404) {
                        pending = null
                        Updates.refresh(this, Kind.TASKS)
                        load("Task changed. Review its latest details.")
                    } else {
                        if (code in listOf(400, 401, 403, 413, 422)) pending = null
                        status = if (pending == null) "Couldn’t save this change. Check the value and your connection." else "Change unconfirmed. Tap Retry to check."
                        render()
                    }
                }
            }
        }
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("pending", pending?.toString())
    }
    override fun onDestroy() { worker.shutdown(); super.onDestroy() }
}

// Keep floating dates intact. Timed tasks are edited in the planner's zone.
internal fun localDateValue(raw: String?, zone: ZoneId): String? {
    if (raw.isNullOrBlank()) return null
    if (raw.length == 10) return raw
    return widgetInstant(raw, zone)?.atZone(zone)?.format(DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm"))
}
private fun dateLabel(value: String?, zone: ZoneId): String {
    if (value == null) return "No date"
    val day = LocalDate.parse(value.take(10))
    val today = LocalDate.now(zone)
    val caption = when (day) {
        today -> "Today"
        today.minusDays(1) -> "Yesterday"
        today.plusDays(1) -> "Tomorrow"
        else -> day.format(DateTimeFormatter.ofPattern("EEE, d MMM"))
    }
    return if (value.length > 10) "$caption · ${value.substring(11, 16)}" else caption
}
internal fun repeatForPicker(task: JSONObject): JSONObject? {
    task.optJSONObject("recurrence")?.let { return it }
    val raw = task.value("recurrence_rule")
    if (raw.isBlank()) return null
    val frequency = Regex("(?i)FREQ=([A-Z]+)").find(raw)?.groupValues?.get(1)?.lowercase() ?: "custom"
    return JSONObject().put("frequency", frequency)
}
