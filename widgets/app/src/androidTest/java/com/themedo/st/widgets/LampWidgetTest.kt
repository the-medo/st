package com.themedo.st.widgets

import android.app.NotificationManager
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class LampWidgetTest {
    @Test fun bothHeightsShowBrightBeamsEvenAtOnePercentAndCentreTheMenuUnderTheStand() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val c = instrumentation.targetContext
        val provider = AppWidgetManager.getInstance(c).installedProviders.single { it.provider == ComponentName(c,LampWidget::class.java) }
        assertEquals(1, provider.targetCellWidth)
        assertEquals(2, provider.targetCellHeight)
        assertEquals(android.appwidget.AppWidgetProviderInfo.RESIZE_VERTICAL, provider.resizeMode)
        instrumentation.runOnMainSync {
            val density = c.resources.displayMetrics.density
            val width = (86*density).toInt()
            for (heightDp in listOf(160, 248)) {
                val height = (heightDp*density).toInt()
                val bulbs = (0..2).map { JSONObject("""{"available":true,"id":"$it","status":"off","displayColor":"#000000","controls":[{"key":"brightness","value":1}]}""") }
                for (active in listOf(-1, 0, 1, 2)) {
                    bulbs.forEachIndexed { index, bulb -> bulb.put("status", if(index==active) "on" else "off") }
                    val tile = LampWidget.views(c, 5731, null, bulbs).apply(c, LinearLayout(c))
                    tile.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(height,View.MeasureSpec.EXACTLY))
                    tile.layout(0,0,width,height)
                    val stand = tile.findViewById<View>(R.id.lamp_stand)
                    val menu = tile.findViewById<TextView>(R.id.lamp_options)
                    assertTrue(menu.top >= stand.bottom)
                    assertEquals(width, menu.width)
                    assertEquals(Gravity.CENTER, menu.gravity)
                    val image = Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
                    tile.draw(Canvas(image))
                    listOf(64 to 53,24 to 98,66 to 141).forEachIndexed { i,(x,y) ->
                        val pixel = image.getPixel(x*width/96,y*stand.height/177)
                        if (i==active) assertTrue("Bright beam for shade $i at height $heightDp",Color.red(pixel)>155 && Color.green(pixel)>130)
                        else assertTrue("Off shade $i at height $heightDp",Color.red(pixel)<80)
                    }
                    if (active == 1 && InstrumentationRegistry.getArguments().getString("screenshots") == "true")
                        File(c.filesDir,"floor-lamp-$heightDp.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG,100,it) }
                    image.recycle()
                }
            }
        }
    }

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
            val manager = c.getSystemService(NotificationManager::class.java)
            val prefs = preferences(c)
            val existingWork = wm.getWorkInfosForUniqueWork("floor-lamp").get().map { it.id }.toSet()
            fun addedWork() = wm.getWorkInfosForUniqueWork("floor-lamp").get(2, TimeUnit.SECONDS).filter { it.id !in existingWork }
            prefs.edit().putString("push-installation", "fixture-phone").putBoolean("push-opted-in", false).commit()
            fun hint(installation: String, expires: Long) = RemoteMessage.Builder("fixture").setData(mapOf(
                "kind" to "lamp-refresh", "event" to "fixture-lamp-event", "installation" to installation, "expires" to expires.toString())).build()
            val activeNotifications = manager.activeNotifications.size
            val expiry = System.currentTimeMillis() + 1800_000
            PushNotifications.show(c, hint("previous-phone", expiry))
            PushNotifications.show(c, hint("fixture-phone", System.currentTimeMillis()-1000))
            assertNull(prefs.getString("lamp-refresh-event", null))
            PushNotifications.show(c, hint("fixture-phone", expiry))
            PushNotifications.show(c, hint("fixture-phone", expiry))
            assertEquals("fixture-lamp-event", prefs.getString("lamp-refresh-event", null))
            assertEquals(activeNotifications, manager.activeNotifications.size)
            val deadlineForHint = System.currentTimeMillis() + 4000
            while (addedWork().none { it.state.isFinished } && System.currentTimeMillis() < deadlineForHint) Thread.sleep(30)
            assertEquals(1, addedWork().size)
            lateinit var tile: View
            instrumentation.runOnMainSync {
                tile = LampWidget.views(c, id, conn, bulbs).apply(c, LinearLayout(c))
                assertEquals(View.VISIBLE, tile.findViewById<View>(R.id.lamp_beam_top).visibility)
                assertEquals(View.GONE, tile.findViewById<View>(R.id.lamp_beam_middle).visibility)
                assertEquals(View.GONE, tile.findViewById<View>(R.id.lamp_beam_bottom).visibility)
                assertTrue(tile.findViewById<View>(R.id.lamp_top).performClick())
            }
            val deadline = System.currentTimeMillis()+8000
            while (addedWork().size < 2 && System.currentTimeMillis() < deadline) Thread.sleep(50)
            assertEquals(2, addedWork().size)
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
