package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.app.Dialog
import android.app.TimePickerDialog
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.text.format.DateFormat
import android.view.Gravity
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.*
import org.json.JSONObject
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.temporal.TemporalAdjusters
import java.util.Calendar

/** Edits a draft; Back and tapping the backdrop leave the composer untouched. */
internal class TaskDateSheet(
    private val host: Activity,
    private val deadline: Boolean,
    initial: String?,
    initialRepeat: JSONObject?,
    private val anchor: LocalDate,
    private val parse: (String, (Result<JSONObject?>) -> Unit) -> Unit,
    private val apply: (String?, JSONObject?) -> Unit,
    private val keepWords: (() -> Unit)? = null,
    private val zone: ZoneId = ZoneId.systemDefault(),
) {
    private val dialog = Dialog(host, android.R.style.Theme_Material_Dialog_NoActionBar)
    private val today = LocalDate.now(zone)
    private var day = initial?.take(10)?.let(LocalDate::parse)
    private var time = initial?.takeIf { 'T' in it }?.substring(11, 16)?.let(LocalTime::parse)
    private var repeat = initialRepeat
    private val title = if (deadline) "Deadline" else "Date"
    private val body = LinearLayout(host).apply { orientation = LinearLayout.VERTICAL }
    private val input = EditText(host)
    private val calendar = CalendarView(host)
    private val summary = TextView(host)
    private val save = Button(host)
    private var timeRow: TextView? = null
    private var repeatRow: TextView? = null
    private var selectedDate: Long = 0

    private fun dp(value: Int) = (value * host.resources.displayMetrics.density + .5f).toInt()
    private fun surface(color: Int, radius: Int) = GradientDrawable().apply {
        setColor(color); cornerRadius = dp(radius).toFloat()
    }
    private fun text(label: String, size: Float) = TextView(host).apply {
        text = label; textSize = size; setTextColor(Color.WHITE); gravity = Gravity.CENTER_VERTICAL
    }
    private fun row(label: String, detail: String = "", container: LinearLayout = body, click: () -> Unit): TextView {
        val button = LinearLayout(host).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(14), 0, dp(14), 0)
            background = surface(0xff2b2c2e.toInt(), 8)
            isFocusable = true
            setOnClickListener { click() }
        }
        button.addView(text(label, 15f), LinearLayout.LayoutParams(0, -1, 1f))
        val value = text(detail, 14f).apply { setTextColor(0xffc7c7cb.toInt()) }
        button.addView(value)
        container.addView(button, LinearLayout.LayoutParams(-1, dp(44)).apply { topMargin = dp(2) })
        return value
    }
    private fun shortDate(date: LocalDate) = date.format(DateTimeFormatter.ofPattern("EEE, d MMM"))
    private fun choose(value: LocalDate?) {
        day = value
        if (value == null) { time = null; repeat = null }
        input.text.clear()
        input.error = null
        render()
    }
    private fun render() {
        val activeDay = day
        val shown = activeDay ?: anchor
        val millis = shown.atTime(12, 0).atZone(zone).toInstant().toEpochMilli()
        if (millis != selectedDate) {
            selectedDate = millis
            calendar.setDate(millis, false, false)
        }
        summary.text = activeDay?.format(DateTimeFormatter.ofPattern("EEE, d MMM yyyy"))
            ?: if (deadline) "No deadline" else "No date"
        timeRow?.text = time?.format(DateTimeFormatter.ofPattern("HH:mm")) ?: ""
        repeatRow?.text = repeat?.optString("frequency")?.replaceFirstChar(Char::uppercase) ?: ""
    }

    fun show() {
        val panel = LinearLayout(host).apply {
            orientation = LinearLayout.VERTICAL
            background = surface(0xff202123.toInt(), 20)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            isFocusableInTouchMode = true
        }
        panel.addView(View(host).apply { background = surface(0xff555659.toInt(), 2) },
            LinearLayout.LayoutParams(dp(32), dp(4)).apply { gravity = Gravity.CENTER_HORIZONTAL })
        val caption = if (!deadline && zone != ZoneId.systemDefault()) "$title · ${zone.id}" else title
        panel.addView(text(caption, 21f), -1, dp(48))
        input.apply {
            hint = if (deadline) "Type a deadline" else "Type a date"
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_DONE
            setTextColor(Color.WHITE); setTextSize(16f)
            setPadding(dp(14), 0, dp(14), 0)
            background = surface(0xff393a3c.toInt(), 18)
            setOnEditorActionListener { _, action, _ ->
                if (action == EditorInfo.IME_ACTION_DONE) { confirm(); true } else false
            }
        }
        panel.addView(input, -1, dp(46))
        val scroll = ScrollView(host).apply { addView(body) }
        panel.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))
        body.setPadding(0, dp(8), 0, dp(6))
        fun suggestion(label: String, date: LocalDate) { row(label, shortDate(date)) { choose(date) } }
        if (deadline) {
            suggestion("3 days after date", anchor.plusDays(3))
            suggestion("1 week after date", anchor.plusWeeks(1))
            suggestion("1 month after date", anchor.plusMonths(1))
        } else {
            if (day != today) suggestion("Today", today)
            suggestion("Tomorrow", today.plusDays(1))
            if (today.dayOfWeek.value <= 3) suggestion("Later this week", today.plusDays(2))
            suggestion("This weekend", today.with(TemporalAdjusters.nextOrSame(DayOfWeek.SATURDAY)))
            suggestion("Next week", today.with(TemporalAdjusters.next(DayOfWeek.MONDAY)))
        }
        row(if (deadline) "No deadline" else "No date") { choose(null) }
        body.addView(summary.apply {
            gravity = Gravity.CENTER; setTextColor(0xffc7c7cb.toInt()); textSize = 14f
        }, -1, dp(36))
        calendar.firstDayOfWeek = Calendar.MONDAY
        render()
        calendar.setOnDateChangeListener { _, y, m, d ->
            val selected = LocalDate.of(y, m + 1, d)
            // Ignore selection callbacks from updating the displayed month in render().
            if (selected.atTime(12, 0).atZone(zone).toInstant().toEpochMilli() != selectedDate || day == null)
                choose(selected)
        }
        body.addView(calendar, -1, dp(340))
        if (!deadline) {
            timeRow = row("Time", container = panel) { resolveInput { chooseTime() } }
            repeatRow = row("Repeat", container = panel) { resolveInput { chooseRepeat() } }
            keepWords?.let { keep -> row("Keep date words in title") { dialog.dismiss(); keep() } }
        }
        save.apply {
            text = "Save"; isAllCaps = false; setTextColor(Color.WHITE)
            background = surface(0xff4769da.toInt(), 12)
            setOnClickListener { confirm() }
        }
        panel.addView(save, LinearLayout.LayoutParams(dp(80), dp(44)).apply {
            gravity = Gravity.END; topMargin = dp(8)
        })
        render()
        dialog.setContentView(panel)
        val window = dialog.window ?: return
        window.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window.setGravity(Gravity.BOTTOM)
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE or WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN)
        val metrics = host.windowManager.currentWindowMetrics
        val bars = metrics.windowInsets.getInsets(WindowInsets.Type.systemBars())
        window.setLayout(-1, minOf(dp(if (deadline) 678 else 798), metrics.bounds.height() - bars.top - bars.bottom - dp(8)))
        dialog.show()
    }

    private fun chooseTime() {
        val value = time ?: LocalTime.of(9, 0)
        val picker = TimePickerDialog(host, { _, h, m ->
            time = LocalTime.of(h, m); choose(day ?: today)
        }, value.hour, value.minute, DateFormat.is24HourFormat(host))
        if (time != null) picker.setButton(-3, "Remove time") { _, _ -> time = null; choose(day) }
        picker.show()
    }
    private fun chooseRepeat() {
        val choices = arrayOf("Does not repeat", "Daily", "Weekly", "Monthly", "Yearly")
        AlertDialog.Builder(host).setTitle("Repeat").setItems(choices) { _, i ->
            repeat = if (i == 0) null else JSONObject().put("frequency", choices[i].lowercase())
            choose(if (repeat == null) day else day ?: today)
        }.show()
    }

    private fun resolveInput(then: () -> Unit) {
        if (!save.isEnabled) return
        val typed = input.text.toString().trim()
        if (typed.isEmpty()) { then(); return }
        save.isEnabled = false
        parse(typed) { result ->
            if (!dialog.isShowing || host.isDestroyed) return@parse
            save.isEnabled = true
            if (typed != input.text.toString().trim()) return@parse
            if (result.isFailure) {
                input.error = "Couldn’t check that date. Reconnect or choose a calendar day."
                return@parse
            }
            val match = result.getOrNull()
            val iso = match?.getString("due")
            val rule = match?.optJSONObject("recurrence")
            if (iso == null || match.value("title").isNotEmpty() || (deadline && ('T' in iso || rule != null))) {
                input.error = if (deadline) "Enter a single calendar date, such as 23 Nov" else "Enter a date, such as tomorrow or every Tue"
                return@parse
            }
            if ('T' in iso) time = LocalTime.parse(iso.substring(11, 16))
            if (rule != null) repeat = rule
            choose(LocalDate.parse(iso.take(10)))
            then()
        }
    }

    private fun confirm() = resolveInput(::saveSelection)

    private fun saveSelection() {
        val date = day
        val clock = time
        if (date == null || clock == null) { finish(date?.toString(), repeat); return }
        val local = date.atTime(clock)
        val offset = zone.rules.getValidOffsets(local).firstOrNull()
        if (offset == null) { input.error = "That time falls in a daylight saving gap"; return }
        finish(local.atOffset(offset).format(DateTimeFormatter.ISO_OFFSET_DATE_TIME), repeat)
    }
    private fun finish(due: String?, recurrence: JSONObject?) {
        dialog.dismiss()
        apply(due, recurrence)
    }
}
