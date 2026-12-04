package com.themedo.st.widgets

import android.content.Context
import android.graphics.Color
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

internal data class AgendaEvent(val path: String, val caption: String, val date: String,
                               val heading: String?, val color: Int, val start: Instant?)

internal object AgendaRows {
    private val calendarHex = Regex("#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?")
    private val fallbackColor = 0xff89529a.toInt()

    fun events(items: JSONArray?, now: Instant, zone: ZoneId, locale: Locale): List<AgendaEvent> {
        if (items == null) return emptyList()
        val today = now.atZone(zone).toLocalDate()
        val dateFormat = DateTimeFormatter.ofPattern("EEE d MMM", locale)
        val timeFormat = DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale)
        var previousDay: LocalDate = today // Today's heading is in the toolbar.
        return buildList {
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val starts = item.value("starts")
                val start = widgetInstant(starts, zone)?.atZone(zone)
                val end = widgetInstant(item.value("ends"), zone)
                if (end != null && !end.isAfter(now)) continue
                val day = start?.toLocalDate()?.coerceAtLeast(today)
                val date = day?.format(dateFormat).orEmpty()
                val heading = date.takeIf { day != null && day != previousDay }
                if (day != null) previousDay = day
                val time = when {
                    // Older cached rows contain the formatted detail but no scheduling fields.
                    start == null -> item.value("detail")
                    starts.length == 10 -> ""
                    start.toLocalDate() < today -> "Ongoing"
                    else -> start.format(timeFormat)
                }
                val title = item.value("title")
                val caption = if (time.isEmpty()) title else "$time · $title"
                val raw = item.value("calendarColor")
                // CalDAV colors use RRGGBBAA, while Android colors use AARRGGBB.
                val color = if (calendarHex.matches(raw)) (0xff000000.toInt() or raw.substring(1, 7).toInt(16)) else fallbackColor
                add(AgendaEvent(item.value("path"), caption, date, heading, color, start?.toInstant()))
            }
        }
    }

    fun render(context: Context, event: AgendaEvent) = RemoteViews(context.packageName, R.layout.agenda_row).apply {
        setTextViewText(R.id.day_heading, event.heading)
        setViewVisibility(R.id.day_heading, if (event.heading == null) View.GONE else View.VISIBLE)
        setInt(R.id.event_fill, "setColorFilter", event.color)
        setTextViewText(R.id.item_title, event.caption)
        val ink = if (Color.luminance(event.color) > 0.179f) Color.BLACK else Color.WHITE
        setTextColor(R.id.item_title, ink)
        setContentDescription(R.id.open, listOf(event.date, event.caption).filter { it.isNotBlank() }.joinToString(", "))
    }
}
