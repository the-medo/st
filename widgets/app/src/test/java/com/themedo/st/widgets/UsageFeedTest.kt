package com.themedo.st.widgets

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class UsageFeedTest {
    private val choices = JSONObject("""{"providers":[
        {"id":"codex","usageKey":"codex:launch"},{"id":"claude","usageKey":"claude:launch"},{"id":"agy","usageKey":null}
    ]}""")
    private val report = JSONObject("""{"providers":[
        {"id":"codex","key":"codex:other","plan":"Wrong account","windows":[]},
        {"id":"codex","key":"codex:launch","plan":"Pro","windows":[{"kind":"week","used_percent":13.6}],
            "resets":{"available":2,"expires_at":"2027-01-01T12:30:00Z"},"credits":{"kind":"balance","balance":7}},
        {"id":"claude","key":"claude:launch","windows":[{"kind":"week","scope":"Sonnet","used_percent":100}],
            "credits":{"kind":"spend","used":15},"recorded":{"stale":true}},
        {"id":"antigravity","key":"antigravity:cliproxy:hub","windows":[]},
        {"id":"antigravity","key":"antigravity:local","windows":[
            {"kind":"week","scope":"Other models","used_percent":90},{"kind":"week","used_percent":25},
            {"kind":"session","scope":"Other models","used_percent":100},
            {"kind":"session","used_percent":0,"resets_at":"2027-01-02T03:00:00Z"}]}
    ]}""")

    @Test fun followsLaunchAccountsAndKeepsOnlyTheRequestedAllowances() {
        val (codex, claude, agy) = UsageRows.feed(choices, report).getJSONArray("rows").objects()
        assertFalse(codex.has("plan"))
        assertEquals(13.6, codex.getJSONArray("windows").getJSONObject(0).getDouble("used_percent"), 0.001)
        assertEquals(2, codex.getJSONObject("resets").getInt("available"))
        assertEquals("2027-01-01T12:30:00Z", codex.getJSONObject("resets").getString("expires_at"))
        assertEquals(7, codex.getJSONObject("credits").getInt("balance"))
        assertFalse(claude.has("credits"))
        assertEquals("Sonnet", claude.getJSONArray("windows").getJSONObject(0).getString("scope"))
        assertEquals("Older reading", claude.getString("note"))
        val windows = agy.getJSONArray("windows").objects()
        assertEquals(listOf("session", "week"), windows.map { it.getString("kind") })
        assertEquals("2027-01-02T03:00:00Z", windows.first().getString("resets_at"))
    }

    @Test fun missingOrAmbiguousLaunchAccountsNeverSubstituteAnotherAccount() {
        choices.getJSONArray("providers").getJSONObject(0).put("usageKey", "gone")
        choices.getJSONArray("providers").getJSONObject(1).remove("usageKey")
        report.getJSONArray("providers").put(JSONObject("""{"id":"antigravity","key":"antigravity:second","windows":[]}"""))
        val rows = UsageRows.feed(choices, report).getJSONArray("rows").objects()
        assertEquals(listOf("Codex", "Claude", "Antigravity"), rows.map { it.getString("provider") })
        assertTrue(rows.all { it.getJSONArray("windows").length() == 0 && it.getString("note") == "No usage reported" })
    }
}
