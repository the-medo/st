package com.themedo.st.widgets

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

internal sealed interface TaskRow {
    data class Heading(val title: String, val populated: Boolean) : TaskRow
    data class Item(val task: JSONObject, val detail: String, val overdue: Boolean) : TaskRow
}

internal object TaskRows {
    private const val DAYS_SHOWN = 7L
    private const val LATER_DAYS = 14L
    private data class Scheduled(val task: JSONObject, val due: ZonedDateTime, val timed: Boolean)

    fun upcoming(items: JSONArray?, now: Instant, zone: ZoneId, locale: Locale): List<TaskRow> {
        if (items == null) return emptyList()
        // Pre-upgrade caches only have formatted labels. Keep their original rows until a refresh supplies dates.
        if (items.length() > 0 && !items.getJSONObject(0).has("due")) {
            return (0 until items.length()).map {
                val task = items.getJSONObject(it)
                TaskRow.Item(task, task.value("detail"), false)
            }
        }
        val today = now.atZone(zone).toLocalDate()
        val overdue = today.minusDays(1)
        val later = today.plusDays(DAYS_SHOWN)
        val end = later.plusDays(LATER_DAYS)
        val days = (0 until items.length()).mapNotNull { index ->
            val task = items.getJSONObject(index)
            val date = task.value("due")
            val due = widgetInstant(date, zone)?.atZone(zone) ?: return@mapNotNull null
            if (due.toLocalDate() < end) Scheduled(task, due, date.length != 10) else null
        }.sortedBy { it.due.toInstant() }.groupBy { it.due.toLocalDate().coerceIn(overdue, later) }

        val heading = DateTimeFormatter.ofPattern("EEEE, d MMM", locale)
        val shortDate = DateTimeFormatter.ofPattern("d MMM", locale)
        val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
        return buildList {
            for (offset in -1L..DAYS_SHOWN) {
                val day = today.plusDays(offset)
                val tasks = days[day].orEmpty()
                if ((day == overdue || day == later) && tasks.isEmpty()) continue
                val label = when (day) {
                    overdue -> "Overdue"
                    later -> "Other"
                    today -> day.format(heading) + " • Today"
                    today.plusDays(1) -> day.format(heading) + " • Tomorrow"
                    else -> day.format(heading)
                }
                add(TaskRow.Heading(label, tasks.isNotEmpty()))
                for ((task, due, timed) in tasks) {
                    val date = when {
                        due.toLocalDate() == overdue -> "Yesterday"
                        day == overdue || day == later -> due.format(shortDate)
                        else -> ""
                    }
                    val details = listOf(date, if (timed) due.format(time) else "").filter { it.isNotEmpty() }.joinToString(" · ")
                    add(TaskRow.Item(task, details, day == overdue))
                }
            }
        }
    }
}
