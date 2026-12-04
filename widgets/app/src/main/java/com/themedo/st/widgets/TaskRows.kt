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
    data class Event(val event: AgendaEvent) : TaskRow
}

internal object TaskRows {
    private const val DAYS_SHOWN = 7L
    private const val LATER_DAYS = 14L
    private data class Scheduled(val row: TaskRow, val due: ZonedDateTime)

    fun upcoming(items: JSONArray?, now: Instant, zone: ZoneId, locale: Locale): List<TaskRow> {
        if (items == null) return emptyList()
        // Pre-upgrade caches only have formatted labels. Keep their original rows until a refresh supplies dates.
        if (items.length() > 0 && !items.getJSONObject(0).has("due") && !items.getJSONObject(0).has("starts")) {
            return (0 until items.length()).map {
                val task = items.getJSONObject(it)
                TaskRow.Item(task, task.value("detail"), false)
            }
        }
        val today = now.atZone(zone).toLocalDate()
        val overdue = today.minusDays(1)
        val later = today.plusDays(DAYS_SHOWN)
        val end = later.plusDays(LATER_DAYS)
        val heading = DateTimeFormatter.ofPattern("EEEE, d MMM", locale)
        val shortDate = DateTimeFormatter.ofPattern("d MMM", locale)
        val time = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
        val tasks = (0 until items.length()).mapNotNull { index ->
            val task = items.getJSONObject(index)
            val date = task.value("due")
            val due = widgetInstant(date, zone)?.atZone(zone) ?: return@mapNotNull null
            val day = due.toLocalDate()
            val label = when {
                day == overdue -> "Yesterday"
                day < today || day >= later -> due.format(shortDate)
                else -> ""
            }
            val details = listOf(label, if (date.length != 10) due.format(time) else "")
                .filter { it.isNotEmpty() }.joinToString(" · ")
            Scheduled(TaskRow.Item(task, details, day < today), due)
        }
        val eventItems = JSONArray((0 until items.length()).map { items.getJSONObject(it) }.filter { it.has("starts") })
        val events = AgendaRows.events(eventItems, now, zone, locale).mapNotNull { event ->
            val start = event.start?.atZone(zone) ?: return@mapNotNull null
            // An event spanning midnight belongs under Today, never under Overdue.
            val due = if (start.toLocalDate() < today) today.atStartOfDay(zone) else start
            val caption = if (due.toLocalDate() >= later) "${due.format(shortDate)} · ${event.caption}" else event.caption
            Scheduled(TaskRow.Event(event.copy(heading = null, caption = caption)), due)
        }
        val days = (tasks + events).filter { it.due.toLocalDate() < end }
            .sortedBy { it.due.toInstant() }.groupBy { it.due.toLocalDate().coerceIn(overdue, later) }

        return buildList {
            for (offset in -1L..DAYS_SHOWN) {
                val day = today.plusDays(offset)
                val entries = days[day].orEmpty()
                if ((day == overdue || day == later) && entries.isEmpty()) continue
                val label = when (day) {
                    overdue -> "Overdue"
                    later -> "Other"
                    today -> day.format(heading) + " • Today"
                    today.plusDays(1) -> day.format(heading) + " • Tomorrow"
                    else -> day.format(heading)
                }
                add(TaskRow.Heading(label, entries.isNotEmpty()))
                addAll(entries.map { it.row })
            }
        }
    }
}
