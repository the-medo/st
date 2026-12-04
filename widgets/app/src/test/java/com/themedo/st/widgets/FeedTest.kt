package com.themedo.st.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

class FeedTest {
    private val now = Instant.parse("2026-03-29T11:00:00Z")
    private val zone = ZoneId.of("Europe/Paris")

    @Test fun agendaKeepsOngoingEventsAndOpensTheExactOccurrence() {
        val records = JSONArray("""[
          {"kind":"event","title":"Yesterday","starts":"2026-03-28","ends":"2026-03-29"},
          {"kind":"event","title":"All day","starts":"2026-03-29T00:00:00Z","all_day":true,"web_uid":"shared/a & b"},
          {"kind":"event","title":"Review","starts":"2026-03-29T10:30:00Z","ends":"2026-03-29T11:30:00Z","web_uid":"series","web_calendar":"team"}
        ]""")
        val rows = Feed.planner(records, Kind.AGENDA, now, zone).getJSONArray("rows")
        assertEquals(2, rows.length())
        assertEquals("Today", rows.getJSONObject(0).getString("detail"))
        assertTrue(rows.getJSONObject(0).getString("path").contains("item=shared%2Fa%20%26%20b"))
        assertEquals("/planner/calendar?item=series&start=2026-03-29T10%3A30%3A00Z&calendar=team", rows.getJSONObject(1).getString("path"))
    }

    @Test fun agendaGroupsByPhoneDayAndKeepsCalendarColorsAndOccurrenceLinks() {
        val records = JSONArray("""[
          {"kind":"event","title":"Conference","starts":"2026-03-28","ends":"2026-03-30","calendar_color":"#AB679EFF"},
          {"kind":"event","title":"Review","starts":"2026-03-29T13:00:00Z","web_uid":"r"},
          {"kind":"event","title":"Late call","starts":"2026-03-29T22:30:00Z","web_uid":"c","calendar_color":"#83CECC"},
          {"kind":"event","title":"Day off","starts":"2026-03-30","web_uid":"o","calendar_color":"invalid"}
        ]""")
        val feed = Feed.planner(records, Kind.AGENDA, now, zone).getJSONArray("rows")
        val events = AgendaRows.events(feed, now, zone, Locale.UK)
        assertEquals(listOf("Conference", "15:00 · Review", "Day off", "00:30 · Late call"), events.map { it.caption })
        assertEquals(listOf(null, null, "Mon 30 Mar", null), events.map { it.heading })
        assertEquals(0xffab679e.toInt(), events[0].color)
        assertEquals(events[1].color, events[2].color)
        assertEquals(0xff83cecc.toInt(), events[3].color)
        assertTrue(events[3].path.contains("item=c&start=2026-03-29T22%3A30%3A00Z"))
        val tomorrow = AgendaRows.events(feed, Instant.parse("2026-03-29T22:10:00Z"), zone, Locale.UK)
        assertEquals(listOf("Day off", "00:30 · Late call"), tomorrow.map { it.caption })
        assertTrue(tomorrow.all { it.heading == null })
    }

    @Test fun upgradingOfflineStillShowsCachedEventDetails() {
        val rows = JSONArray("""[{"title":"Dentist","detail":"Tomorrow · 09:00","path":"/planner/calendar?item=d"}]""")
        val event = AgendaRows.events(rows, now, zone, Locale.UK).single()
        assertTrue(event.caption.contains("Dentist"))
        assertTrue(event.caption.contains("09:00"))
        assertEquals("/planner/calendar?item=d", event.path)
    }

    @Test fun taskTapCarriesTheVersionSeenOnTheHomeScreen() {
        val records = JSONArray("""[
          {"kind":"task","id":"a","version":"old","done":true},
          {"kind":"task","id":"b","version":"1","title":"Later"},
          {"kind":"task","id":"c","version":"etag-2","priority":4,"web_uid":"task/1","due":"2026-03-27"}
        ]""")
        val rows = Feed.planner(records, Kind.TASKS, now, zone).getJSONArray("rows")
        assertEquals(1, rows.length())
        val task = rows.getJSONObject(0)
        assertEquals(TaskPriority.P2, TaskPriority.fromPlanner(task.getInt("priority")))
        assertEquals("etag-2", task.getString("version"))
        assertEquals("2026-03-27", task.getString("due"))
        assertEquals("/planner/tasks?item=task%2F1", task.getString("path"))
    }

    @Test fun tasksKeepSevenHeadingsAndPreciselyTwoLaterWeeks() {
        val records = JSONArray()
        for (offset in listOf(21L, 20L, 7L, 6L, 1L, 0L, -1L, -60L)) {
            val due = now.atZone(zone).toLocalDate().plusDays(offset).toString()
            records.put(JSONObject().put("kind", "task").put("id", due).put("version", "v")
                .put("due", due).put("title", offset.toString()).put("recurring", offset == -1L))
        }
        val cache = Feed.planner(records, Kind.TASKS, now, zone).getJSONArray("rows")
        val rows = TaskRows.upcoming(cache, now, zone, Locale.UK)
        assertEquals(listOf("Overdue", "-60", "-1", "Sunday, 29 Mar • Today", "0", "Monday, 30 Mar • Tomorrow", "1",
            "Tuesday, 31 Mar", "Wednesday, 1 Apr", "Thursday, 2 Apr", "Friday, 3 Apr", "Saturday, 4 Apr", "6",
            "Other", "7", "20"), rows.map {
                when (it) {
                    is TaskRow.Heading -> it.title
                    is TaskRow.Item -> it.task.getString("title")
                    is TaskRow.Event -> it.event.caption
                }
            })
        val yesterday = rows[2] as TaskRow.Item
        assertTrue(yesterday.overdue && yesterday.task.getBoolean("recurring"))
        assertEquals("Yesterday", yesterday.detail)
        assertFalse((rows[7] as TaskRow.Heading).populated)
        assertEquals("18 Apr", (rows.last() as TaskRow.Item).detail)
        assertEquals(7, TaskRows.upcoming(JSONArray(), now, zone, Locale.UK).filterIsInstance<TaskRow.Heading>().size)
        assertTrue(TaskRows.upcoming(null, now, zone, Locale.UK).isEmpty())
    }

    @Test fun tasksRegroupTheCacheAcrossMidnightAndTimeZones() {
        val records = JSONArray("""[
            {"kind":"task","id":"timed","version":"v","due":"2026-03-29T23:15:00","zone":"Europe/London"},
            {"kind":"task","id":"date","version":"v","due":"2026-03-29","zone":"Pacific/Honolulu"}
        ]""")
        val cache = Feed.planner(records, Kind.TASKS, now, zone).getJSONArray("rows")
        val midnight = Instant.parse("2026-03-29T22:05:00Z")
        val paris = TaskRows.upcoming(cache, midnight, zone, Locale.UK)
        assertEquals("Overdue", (paris[0] as TaskRow.Heading).title)
        assertEquals("date", (paris[1] as TaskRow.Item).task.getString("id"))
        assertEquals("Monday, 30 Mar • Today", (paris[2] as TaskRow.Heading).title)
        assertEquals("00:15", (paris[3] as TaskRow.Item).detail)
        val london = TaskRows.upcoming(cache, midnight, ZoneId.of("Europe/London"), Locale.UK)
        assertEquals("Sunday, 29 Mar • Today", (london[0] as TaskRow.Heading).title)
        assertEquals("23:15", (london[2] as TaskRow.Item).detail)
    }

    @Test fun aLongOverdueListStillIncludesTheUpcomingWeek() {
        val records = JSONArray()
        for (i in 0..70) records.put(JSONObject().put("kind", "task").put("id", i.toString())
            .put("version", "v").put("due", if (i < 70) "2026-03-20" else "2026-03-30"))
        val cache = Feed.planner(records, Kind.TASKS, now, zone).getJSONArray("rows")
        val tasks = TaskRows.upcoming(cache, now, zone, Locale.UK).filterIsInstance<TaskRow.Item>()
        assertEquals(71, tasks.size)
        assertEquals("70", tasks.last().task.getString("id"))
    }

    @Test fun upgradingOfflinePreservesCachedTaskActionsUntilASuccessfulRefresh() {
        val old = JSONArray("""[{"id":"a","version":"seen","title":"Print","path":"/planner/tasks?item=a","detail":"Today · 10:00"}]""")
        val task = TaskRows.upcoming(old, now, zone, Locale.UK).single() as TaskRow.Item
        assertEquals("Today · 10:00", task.detail)
        assertEquals("seen", task.task.getString("version"))
        assertEquals("/planner/tasks?item=a", task.task.getString("path"))
    }

    @Test fun detailPickerKeepsFloatingDaysAndInterpretsTimedTasksInTheirOwnZone() {
        assertEquals("2026-03-30", localDateValue("2026-03-30", zone))
        assertEquals("2026-03-30T00:15", localDateValue("2026-03-29T22:15:00Z", zone))
        assertNull(localDateValue(null, zone))
        val legacy = JSONObject().put("frequency", "weekly").put("weekdays", JSONArray().put("TU"))
        assertSame(legacy, repeatForPicker(JSONObject().put("recurrence", legacy)))
        val imported = JSONObject().put("recurrence_rule", "FREQ=MONTHLY;BYMONTHDAY=1")
        assertEquals("monthly", repeatForPicker(imported)?.getString("frequency"))
        assertNull(repeatForPicker(JSONObject()))
    }

    @Test fun agentRowsKeepProjectAppearanceAndPrioritizeRequestsForInput() {
        val catalog = JSONObject("""{"projects":[{"id":"st","name":"S.T.","appearance":{"iconText":"ST","image":"project.png"}}],"chats":[
          {"id":"a","title":"First","project":"st","status":"working","updated":100,"paneId":"p:1"},
          {"id":"b","status":"working","activity":{"status":"blocked","unread":true},"updated":1},
          {"id":"c","activity":{"status":"done","unread":true},"updated":90},
          {"id":"d","archived":true,"status":"blocked"},{"id":"e","done":true,"status":"working"}]}""")
        val data = Feed.agents(catalog)
        assertFalse(data.has("summary"))
        val rows = data.getJSONArray("rows")
        assertEquals(3, rows.length())
        assertEquals(listOf("Needs input", "Working", "Unread"), (0 until rows.length()).map { rows.getJSONObject(it).getString("detail") })
        assertEquals("S.T.", rows.getJSONObject(1).getString("projectName"))
        assertEquals("project.png", rows.getJSONObject(1).getJSONObject("appearance").getString("image"))
        assertEquals("/agents?saved=b&open=1", rows.getJSONObject(0).getString("path"))
        assertEquals("/agents?saved=a&open=1", rows.getJSONObject(1).getString("path"))
        assertEquals("/agents?saved=c&open=1", rows.getJSONObject(2).getString("path"))
    }

    @Test fun setupRequiresAnHttpsOriginWithoutCredentialsOrPath() {
        assertEquals("https://st.example:18641", origin("https://st.example:18641/"))
        for (invalid in listOf("http://st.example", "https://user@st.example", "https://st.example/path", "https://st.example?q=1"))
            assertTrue(runCatching { origin(invalid) }.isFailure)
    }
}
