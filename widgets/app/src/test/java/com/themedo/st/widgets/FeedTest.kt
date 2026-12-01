package com.themedo.st.widgets

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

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

    @Test fun taskTapCarriesTheVersionSeenOnTheHomeScreen() {
        val records = JSONArray("""[
          {"kind":"task","id":"a","version":"old","done":true},
          {"kind":"task","id":"b","version":"1","title":"Later"},
          {"kind":"task","id":"c","version":"etag-2","priority":4,"web_uid":"task/1","due":"2026-03-27"}
        ]""")
        val rows = Feed.planner(records, Kind.TASKS, now, zone).getJSONArray("rows")
        assertEquals(2, rows.length())
        assertEquals(TaskPriority.P2, TaskPriority.fromPlanner(rows.getJSONObject(0).getInt("priority")))
        assertEquals(TaskPriority.P4, TaskPriority.fromPlanner(rows.getJSONObject(1).getInt("priority")))
        assertEquals("etag-2", rows.getJSONObject(0).getString("version"))
        assertTrue(rows.getJSONObject(0).getString("detail").startsWith("Overdue"))
        assertEquals("/planner/tasks?item=task%2F1", rows.getJSONObject(0).getString("path"))
        assertEquals("No due date", rows.getJSONObject(1).getString("detail"))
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
        assertEquals("/agents?saved=b", rows.getJSONObject(0).getString("path"))
        assertEquals("/agents?pane=p%3A1&view=chat", rows.getJSONObject(1).getString("path"))
    }

    @Test fun setupRequiresAnHttpsOriginWithoutCredentialsOrPath() {
        assertEquals("https://st.example:18641", origin("https://st.example:18641/"))
        for (invalid in listOf("http://st.example", "https://user@st.example", "https://st.example/path", "https://st.example?q=1"))
            assertTrue(runCatching { origin(invalid) }.isFailure)
    }
}
