package com.themedo.st.widgets

import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.view.View
import android.widget.LinearLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class LampWidgetTest {
    @Test fun shadesToggleIndependentlyAndOnlyTheBaseMenuOpensSettings() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val c = instrumentation.targetContext
        val host = AppWidgetHost(c, 5731)
        val wm = WorkManager.getInstance(c)
        val conn = Connection("https://127.0.0.1:1", "https://127.0.0.1:1")
        val snapshot = JSONObject("""{"floorLamp":{"bulbs":["b","a","c"]},"devices":[
            {"id":"a","kind":"light","available":true,"status":"off"},
            {"id":"b","kind":"light","available":true,"status":"on","displayColor":"#ffaa33"}]}""")
        val bulbs = lampBulbs(snapshot)
        assertEquals(listOf("b","a","c"), bulbs.map { it.value("id") })
        assertFalse(bulbs[2].optBoolean("available"))
        instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.BIND_APPWIDGET")
        val monitor = instrumentation.addMonitor(LampActivity::class.java.name, null, false)
        try {
            preferences(c).edit().clear().putString("api", conn.api).putString("web", conn.web)
                .putString("feed-LAMP", org.json.JSONArray(bulbs).toString())
                .putLong("attempt-LAMP", System.currentTimeMillis()).commit()
            val id = host.allocateAppWidgetId()
            assertTrue(AppWidgetManager.getInstance(c).bindAppWidgetIdIfAllowed(id, ComponentName(c,LampWidget::class.java)))
            lateinit var tile: View
            instrumentation.runOnMainSync {
                tile = LampWidget.views(c, id, conn, bulbs).apply(c, LinearLayout(c))
                assertEquals(View.VISIBLE, tile.findViewById<View>(R.id.lamp_beam_top).visibility)
                assertEquals(View.GONE, tile.findViewById<View>(R.id.lamp_beam_middle).visibility)
                assertEquals(View.GONE, tile.findViewById<View>(R.id.lamp_beam_bottom).visibility)
                assertTrue(tile.findViewById<View>(R.id.lamp_top).performClick())
            }
            val deadline = System.currentTimeMillis()+8000
            while(wm.getWorkInfosForUniqueWork("floor-lamp").get(2, TimeUnit.SECONDS).isEmpty() && System.currentTimeMillis()<deadline) Thread.sleep(50)
            assertTrue(wm.getWorkInfosForUniqueWork("floor-lamp").get().isNotEmpty())
            assertEquals(0, monitor.hits)
            instrumentation.runOnMainSync { tile.findViewById<View>(R.id.lamp_options).performClick() }
            val activity = instrumentation.waitForMonitorWithTimeout(monitor, 5000)
            assertNotNull(activity)
            instrumentation.runOnMainSync {
                val choices = arrayListOf<View>()
                activity.window.decorView.findViewsWithText(choices, "Middle bulb", View.FIND_VIEWS_WITH_TEXT)
                assertTrue(choices.single().performClick())
                val detail = arrayListOf<View>()
                activity.window.decorView.findViewsWithText(detail, "Middle bulb", View.FIND_VIEWS_WITH_TEXT)
                assertEquals(1, detail.size)
                activity.finish()
            }
        } finally {
            instrumentation.removeMonitor(monitor)
            host.deleteHost()
            wm.cancelUniqueWork("floor-lamp").result.get(3, TimeUnit.SECONDS)
            preferences(c).edit().clear().commit()
            instrumentation.uiAutomation.dropShellPermissionIdentity()
        }
    }
}
