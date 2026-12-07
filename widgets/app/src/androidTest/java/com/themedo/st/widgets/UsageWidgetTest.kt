package com.themedo.st.widgets

import android.view.View
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class UsageWidgetTest {
    @Test fun metersRenderRemainingQuotasAndClearObsoleteReadingsOnReapply() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val row = JSONObject("""{"provider":"Codex","plan":"Pro","windows":[
            {"kind":"session","used_percent":12.5,"resets_at":"2099-12-17T17:10:00Z"},
            {"kind":"week","used_percent":100},{"kind":"week","scope":"Sonnet","used_percent":25}],
            "resets":{"available":2,"expires_at":"2099-12-25T10:00:00Z"}}""")
        instrumentation.runOnMainSync {
            val view = UsageRows.render(context, row, UsagePeriod.WEEKLY).apply(context, LinearLayout(context))
            val icon = view.findViewById<View>(R.id.usage_icon)
            assertEquals("Codex", icon.contentDescription)
            val planLabels = ArrayList<View>()
            view.findViewsWithText(planLabels, "Pro", View.FIND_VIEWS_WITH_TEXT)
            assertTrue("A cached plan name should not be displayed", planLabels.isEmpty())
            val meters = view.findViewById<LinearLayout>(R.id.usage_windows)
            assertEquals(2, meters.childCount)
            val weekly = meters.getChildAt(0)
            assertEquals(0, weekly.findViewById<ProgressBar>(R.id.usage_bar).progress)
            assertEquals("", weekly.findViewById<TextView>(R.id.usage_reset).text.toString())
            assertEquals("Sonnet", meters.getChildAt(1).findViewById<TextView>(R.id.usage_limit).text.toString())
            val extra = view.findViewById<TextView>(R.id.usage_extra)
            assertTrue(extra.text.startsWith("Limit resets · 2 left · Next expiry "))

            UsageRows.render(context, row, UsagePeriod.SESSION).reapply(context, view)
            assertEquals(1, meters.childCount)
            val session = meters.getChildAt(0)
            assertEquals(875, session.findViewById<ProgressBar>(R.id.usage_bar).progress)
            assertTrue(session.findViewById<TextView>(R.id.usage_reset).text.startsWith("Resets "))
            row.getJSONArray("windows").getJSONObject(0).put("resets_at", "2000-01-01T00:00:00Z")
            row.getJSONObject("resets").put("expires_at", "2000-01-01T00:00:00Z")
            UsageRows.render(context, row, UsagePeriod.SESSION).reapply(context, view)
            assertEquals(1, meters.childCount)
            val expired = meters.getChildAt(0)
            assertEquals("—", expired.findViewById<TextView>(R.id.usage_percent).text.toString())
            assertEquals("Awaiting update", expired.findViewById<TextView>(R.id.usage_reset).text.toString())
            assertEquals("Limit resets · Awaiting update", extra.text.toString())
            row.remove("resets")
            row.put("provider", "Claude")
            row.getJSONArray("windows").remove(0)
            UsageRows.render(context, row, UsagePeriod.SESSION).reapply(context, view)
            assertEquals(0, meters.childCount)
            assertEquals("No session limit reported", view.findViewById<TextView>(R.id.usage_note).text.toString())
            assertEquals(View.GONE, extra.visibility)
            assertEquals("Claude", icon.contentDescription)
        }
    }
}
