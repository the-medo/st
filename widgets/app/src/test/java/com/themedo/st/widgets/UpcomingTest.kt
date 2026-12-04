package com.themedo.st.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class UpcomingTest {
    private val now = Instant.parse("2026-03-29T11:00:00Z")
    private val zone = ZoneId.of("Europe/Paris")

    private fun rows(records: JSONArray, at: Instant = now, inZone: ZoneId = zone): List<TaskRow> =
        TaskRows.upcoming(Feed.planner(records, Kind.UPCOMING, now, zone).getJSONArray("rows"), at, inZone, Locale.UK)

    private fun label(row: TaskRow) = when (row) {
        is TaskRow.Heading -> row.title
        is TaskRow.Item -> row.task.getString("title")
        is TaskRow.Event -> row.event.caption
    }

    @Test fun mergesTasksAndEventsByTimeWithExistingDayHeadingsAndActions() {
        val result = rows(JSONArray("""[
            {"kind":"task","id":"later","version":"etag","title":"Submit","due":"2026-03-29T14:00:00Z","priority":1,"recurring":true,"web_uid":"task/1"},
            {"kind":"event","title":"Review","starts":"2026-03-29T13:00:00Z","ends":"2026-03-29T13:30:00Z","calendar_color":"#AB679EFF","web_uid":"series","web_calendar":"team"},
            {"kind":"task","id":"early","version":"v","title":"Prepare","due":"2026-03-29T12:00:00Z"},
            {"kind":"task","id":"old","version":"v","title":"Overdue task","due":"2026-03-28"},
            {"kind":"event","title":"Day off","starts":"2026-03-30","calendar_color":"#83CECC"},
            {"kind":"event","title":"Finished","starts":"2026-03-29T09:00:00Z","ends":"2026-03-29T10:00:00Z"},
            {"kind":"task","id":"done","version":"v","title":"Done","due":"2026-03-29","done":true},
            {"kind":"task","id":"unscheduled","version":"v","title":"No date"}
        ]"""))
        assertEquals(listOf("Overdue", "Overdue task", "Sunday, 29 Mar • Today", "Prepare", "15:00 · Review", "Submit",
            "Monday, 30 Mar • Tomorrow", "Day off", "Tuesday, 31 Mar", "Wednesday, 1 Apr", "Thursday, 2 Apr",
            "Friday, 3 Apr", "Saturday, 4 Apr"), result.map(::label))
        val event = (result[4] as TaskRow.Event).event
        assertNull(event.heading)
        assertEquals(0xffab679e.toInt(), event.color)
        assertEquals("/planner/calendar?item=series&start=2026-03-29T13%3A00%3A00Z&calendar=team", event.path)
        val task = result[5] as TaskRow.Item
        assertEquals("etag", task.task.getString("version"))
        assertEquals("/planner/tasks?item=task%2F1", task.task.getString("path"))
        assertEquals("16:00", task.detail)
        assertTrue(task.task.getBoolean("recurring"))
        assertEquals(TaskPriority.P1, TaskPriority.fromPlanner(task.task.getInt("priority")))
        assertTrue((result[6] as TaskRow.Heading).populated) // Events also brighten their day heading.
        assertFalse((result[8] as TaskRow.Heading).populated)
    }

    @Test fun ongoingEventsStayUnderTodayAndCachedEventsExpireAcrossMidnight() {
        val records = JSONArray("""[
            {"kind":"event","title":"Conference","starts":"2026-03-28","ends":"2026-03-31"},
            {"kind":"event","title":"Night shift","starts":"2026-03-28T22:00:00Z","ends":"2026-03-30T06:00:00Z"},
            {"kind":"event","title":"Sunday","starts":"2026-03-29","ends":"2026-03-30"},
            {"kind":"event","title":"Late call","starts":"2026-03-29T22:15:00Z","ends":"2026-03-29T23:15:00Z"},
            {"kind":"task","id":"t","version":"v","title":"Task","due":"2026-03-29"}
        ]""")
        val cache = Feed.planner(records, Kind.UPCOMING, now, zone).getJSONArray("rows")
        val tomorrow = TaskRows.upcoming(cache, Instant.parse("2026-03-29T22:10:00Z"), zone, Locale.UK)
        assertEquals(listOf("Overdue", "Task", "Monday, 30 Mar • Today", "Conference", "Ongoing · Night shift", "00:15 · Late call"),
            tomorrow.take(6).map(::label))
        val london = TaskRows.upcoming(cache, Instant.parse("2026-03-29T22:10:00Z"), ZoneId.of("Europe/London"), Locale.UK)
        assertEquals("Sunday, 29 Mar • Today", label(london.first()))
        assertTrue(london.any { label(it) == "Sunday" })
        assertTrue(london.any { label(it) == "23:15 · Late call" })
    }

    @Test fun laterEventsHaveDatesAndUseTheSameTwoWeekBoundaryAsTasks() {
        val records = JSONArray()
        for (offset in listOf(20L, 7L, 21L)) {
            val date = now.atZone(zone).toLocalDate().plusDays(offset).toString()
            records.put(JSONObject().put("kind", "event").put("title", "Event $offset").put("starts", date))
            records.put(JSONObject().put("kind", "task").put("id", date).put("version", "v").put("title", "Task $offset").put("due", date))
        }
        val result = rows(records)
        assertEquals(7, result.takeWhile { label(it) != "Other" }.size)
        assertEquals(listOf("Other", "Task 7", "5 Apr · Event 7", "Task 20", "18 Apr · Event 20"), result.drop(7).map(::label))
        assertTrue(result.filterIsInstance<TaskRow.Event>().all { it.event.heading == null })
    }

    @Test fun busyDaysDoNotTruncateLaterEventsOrTaskCompletionData() {
        val records = JSONArray()
        repeat(75) { records.put(JSONObject().put("kind", "event").put("title", "Event $it").put("starts", "2026-03-29")) }
        records.put(JSONObject().put("kind", "event").put("title", "Tomorrow").put("starts", "2026-03-30"))
        records.put(JSONObject().put("kind", "task").put("id", "last").put("version", "seen")
            .put("title", "Task").put("due", "2026-03-30"))
        val result = rows(records)
        assertEquals(76, result.filterIsInstance<TaskRow.Event>().size)
        assertEquals("Tomorrow", result.filterIsInstance<TaskRow.Event>().last().event.caption)
        assertEquals("seen", result.filterIsInstance<TaskRow.Item>().single().task.getString("version"))
    }
}
