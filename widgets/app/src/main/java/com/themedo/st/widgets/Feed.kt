package com.themedo.st.widgets

import java.net.URLEncoder
import org.json.JSONArray
import org.json.JSONObject
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

enum class Kind(val title: String, val page: String) {
    AGENDA("Agenda", "/planner/calendar"), TASKS("Upcoming tasks", "/planner/tasks"),
    UPCOMING("Upcoming", "/planner/tasks"), GALLERY("Gallery", "/"), NOTE("Add note", "/notes"),
    LAMP("Floor lamp", "/device-dashboard"), AGENTS("Agents", "/agents"), USAGE("Usage left", "/agents"), MIC("Talk to S.T.", "/assistant"), MOBILE("Mobile mode", "/agents")
}

internal fun JSONObject.value(key: String) = if (isNull(key)) "" else optString(key)
internal fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }
private fun linked(page: String, vararg fields: Pair<String, String>): String {
    val query = fields.filter { it.second.isNotEmpty() }.joinToString("&") { (key, value) ->
        key + "=" + URLEncoder.encode(value, "UTF-8").replace("+", "%20")
    }
    return if (query.isEmpty()) page else "$page?$query"
}

fun widgetInstant(value: String, zone: ZoneId): Instant? {
    if (value.isBlank()) return null
    return runCatching { Instant.parse(value) }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(value).toInstant() }.getOrNull()
        ?: runCatching { LocalDate.parse(value).atStartOfDay(zone).toInstant() }.getOrNull()
        ?: runCatching { LocalDateTime.parse(value).atZone(zone).toInstant() }.getOrNull()
}

object Feed {
    fun planner(records: JSONArray, kind: Kind, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): JSONObject {
        val today = now.atZone(zone).toLocalDate()
        val rows = mutableListOf<Pair<Instant, JSONObject>>()
        for (r in records.objects()) {
            val task = r.value("kind") == "task"
            val included = when (kind) {
                Kind.TASKS -> task
                Kind.AGENDA -> r.value("kind") == "event"
                Kind.UPCOMING -> task || r.value("kind") == "event"
                else -> false
            }
            if (!included || r.optBoolean("done")) continue
            val date = r.value(if (task) "due" else "starts")
            val allDay = date.length == 10 || r.optBoolean("all_day")
            val sourceZone = runCatching { ZoneId.of(r.value("zone")) }.getOrDefault(zone)
            val start = if (allDay) widgetInstant(date.take(10), zone) else widgetInstant(date, sourceZone)
            val day = start?.atZone(zone)?.toLocalDate()
            if (start == null || day == null) continue
            val row = JSONObject()
            if (task) {
                row.put("due", if (allDay) day.toString() else start.toString())
                    .put("id", r.getString("id")).put("version", r.getString("version"))
                    .put("priority", r.optInt("priority")).put("recurring", r.optBoolean("recurring"))
            } else {
                val rawEnd = r.value("ends")
                val end = if (allDay) {
                    widgetInstant(rawEnd.take(10), zone) ?: day.plusDays(1).atStartOfDay(zone).toInstant()
                } else widgetInstant(rawEnd, sourceZone) ?: start
                if (!end.isAfter(now)) continue
                // Floating all-day dates must stay on the same calendar day when traveling.
                row.put("starts", if (allDay) day.toString() else start.toString())
                row.put("ends", if (allDay) end.atZone(zone).toLocalDate().toString() else end.toString())
                row.put("calendarColor", r.value("calendar_color"))
                val label = when (day) {
                    today -> "Today"
                    today.plusDays(1) -> "Tomorrow"
                    else -> day.format(DateTimeFormatter.ofPattern("EEE d MMM", Locale.getDefault()))
                }
                val time = if (allDay) "" else " · " + start.atZone(zone)
                    .format(DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT))
                row.put("detail", label + time)
            }
            val link = linked(if (task) Kind.TASKS.page else Kind.AGENDA.page,
                "item" to r.value("web_uid"), "start" to if (task) "" else date,
                "calendar" to r.value("web_calendar"))
            row.put("title", r.value("title")).put("path", link)
            rows.add(start to row)
        }
        // Upcoming sections sort in the phone's current time zone when drawn. Keep
        // the complete feed so busy days cannot crowd later days out of the list.
        val ordered = (if (kind == Kind.AGENDA) rows.sortedBy { it.first }.take(50) else rows).map { it.second }
        return JSONObject().put("rows", JSONArray(ordered))
    }

    fun agents(catalog: JSONObject): JSONObject {
        val chats = catalog.getJSONArray("chats").objects().filterNot { it.optBoolean("archived") || it.optBoolean("done") }
        val projects = (catalog.optJSONArray("projects") ?: JSONArray()).objects().associateBy { it.value("id") }
        val rows = chats.map { chat ->
            val activity = chat.optJSONObject("activity")
            val status = activity?.value("status")?.ifEmpty { null } ?: chat.value("status")
            val label = when {
                status == "blocked" -> "Needs input"
                status == "working" -> "Working"
                status in setOf("", "idle", "done") && activity?.optBoolean("unread") == true -> "Unread"
                else -> "Recent"
            }
            val path = linked("/agents", "saved" to chat.getString("id"), "open" to "1")
            val project = projects[chat.value("project")]
            val row = JSONObject().put("title", chat.value("title").ifBlank { "Untitled conversation" })
                .put("detail", label).put("path", path)
                .put("projectName", project?.value("name")).put("appearance", project?.optJSONObject("appearance"))
            Triple(status == "blocked", chat.optLong("updated"), row)
        }.sortedWith(compareByDescending<Triple<Boolean, Long, JSONObject>> { it.first }.thenByDescending { it.second })
        return JSONObject().put("rows", JSONArray(rows.take(40).map { it.third }))
    }
}
