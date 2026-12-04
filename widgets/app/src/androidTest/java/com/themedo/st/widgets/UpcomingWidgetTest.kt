package com.themedo.st.widgets

import android.app.Activity
import android.app.Instrumentation
import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetHostView
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.LinearLayout
import android.widget.ListView
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.WorkManager
import org.json.JSONArray
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.time.LocalDate
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

@RunWith(AndroidJUnit4::class)
class UpcomingWidgetTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val work = WorkManager.getInstance(context)
    private lateinit var activity: Activity
    private lateinit var host: AppWidgetHost
    private lateinit var widget: AppWidgetHostView
    private val monitors = mutableListOf<Instrumentation.ActivityMonitor>()
    private val connection = Connection("https://127.0.0.1:1", "https://127.0.0.1:1")

    @Before fun setUp() {
        work.cancelAllWork().result.get(10, TimeUnit.SECONDS)
        val today = LocalDate.now()
        val records = JSONArray("""[
            {"kind":"task","id":"prints","version":"seen","title":"Pick up prints","due":"$today","priority":1,"web_uid":"prints"},
            {"kind":"event","title":"Studio day","starts":"$today","ends":"${today.plusDays(1)}","calendar_color":"#AB679E","web_uid":"studio","web_calendar":"personal"},
            {"kind":"event","title":"Team review","starts":"${today.plusDays(1)}T09:00:00","ends":"${today.plusDays(1)}T10:00:00","calendar_color":"#83CECC","web_uid":"review","web_calendar":"work"},
            {"kind":"task","id":"notes","version":"v","title":"Send meeting notes","due":"${today.plusDays(1)}T10:30:00","priority":5,"recurring":true,"web_uid":"notes"}
        ]""")
        val prefs = preferences(context).edit().clear().putString("api", connection.api).putString("web", connection.web)
        listOf(Kind.AGENDA, Kind.TASKS, Kind.UPCOMING).forEach { kind ->
            prefs.putLong("attempt-$kind", System.currentTimeMillis())
                .putString("feed-$kind", Feed.planner(records, kind).put("at", System.currentTimeMillis()).toString())
        }
        prefs.commit()
        activity = instrumentation.startActivitySync(Intent(context, NotificationsActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.BIND_APPWIDGET")
        instrumentation.runOnMainSync {
            activity.setTitle("Upcoming widget")
            activity.window.setLayout(-1, -1)
            val box = LinearLayout(activity).apply {
                gravity = Gravity.CENTER
                setBackgroundColor(0xff17191d.toInt())
            }
            activity.setContentView(box)
            host = AppWidgetHost(activity, 5356)
            host.startListening()
            val manager = AppWidgetManager.getInstance(context)
            val id = host.allocateAppWidgetId()
            assertTrue(manager.bindAppWidgetIdIfAllowed(id, ComponentName(context, UpcomingWidget::class.java), options(300)))
            widget = host.createView(activity, id, manager.getAppWidgetInfo(id))
            box.addView(widget, LinearLayout.LayoutParams(dp(300), dp(550)))
            Widgets.draw(context, Kind.UPCOMING, id)
        }
        await { visibleRow("Studio day") != null && widget.findViewById<TextView>(R.id.open_page)?.text == "Upcoming" }
    }

    @After fun tearDown() {
        monitors.forEach(instrumentation::removeMonitor)
        work.cancelAllWork().result.get(10, TimeUnit.SECONDS)
        instrumentation.runOnMainSync {
            if (::host.isInitialized) { host.stopListening(); host.deleteHost() }
            if (::activity.isInitialized) activity.finish()
        }
        instrumentation.uiAutomation.dropShellPermissionIdentity()
        preferences(context).edit().clear().commit()
    }

    @Test fun rowsOpenExistingEditorsAndCompletionUsesTheDisplayedVersion() {
        preview("upcoming-wide")
        val detail = intercept { it.component?.className == TaskDetailActivity::class.java.name }
        clickRow("Pick up prints", R.id.open)
        await { detail.get() != null }
        assertEquals("prints", detail.get().getStringExtra("id"))
        assertEquals("/planner/tasks?item=prints", detail.get().getStringExtra("path"))

        val event = intercept { it.action == Intent.ACTION_VIEW }
        clickRow("Studio day", R.id.open)
        await { event.get() != null }
        assertEquals("/planner/calendar", event.get().data?.path)
        assertEquals("studio", event.get().data?.getQueryParameter("item"))
        assertEquals("personal", event.get().data?.getQueryParameter("calendar"))

        clickRow("Pick up prints", R.id.check)
        val name = "complete-${Updates.completionKey(connection, "prints", "seen")}"
        await { work.getWorkInfosForUniqueWork(name).get(5, TimeUnit.SECONDS).isNotEmpty() }
        await { preferences(context).getString("error-UPCOMING", "").orEmpty().startsWith("Completion unconfirmed") }
        assertEquals(preferences(context).getString("error-TASKS", null), preferences(context).getString("error-UPCOMING", null))

        instrumentation.runOnMainSync {
            widget.layoutParams = widget.layoutParams.apply { width = dp(130) }
            AppWidgetManager.getInstance(context).updateAppWidgetOptions(widget.appWidgetId, options(130))
        }
        await {
            visibleRow("Pick up prints")?.findViewById<TextView>(R.id.item_title)?.width in 1 until dp(100) &&
                // RemoteViews rounds dimension margins and heights differently at fractional densities.
                widget.findViewById<View>(R.id.header_actions).top + 1 >= widget.findViewById<View>(R.id.title_slot).bottom
        }
        preview("upcoming-narrow")
    }

    @Test fun plusOffersTaskAndCalendarEventAndReusesTheirCreationFlows() {
        val task = intercept { it.component?.className == TaskActivity::class.java.name }
        openChooser()
        preview("upcoming-add")
        choose("Task")
        await { task.get() != null }
        assertEquals(connection.api, task.get().data?.getQueryParameter("origin"))

        val event = intercept { it.action == Intent.ACTION_VIEW }
        openChooser()
        choose("Calendar event")
        await { event.get() != null }
        assertEquals(connection.web + "/planner/calendar?new=1", event.get().dataString)
    }

    private fun openChooser() {
        instrumentation.runOnMainSync { widget.findViewById<View>(R.id.add).performClick() }
        await(onMain = false) { instrumentation.uiAutomation.rootInActiveWindow?.findAccessibilityNodeInfosByText("Calendar event")?.isNotEmpty() == true }
    }

    private fun choose(label: String) {
        val node = instrumentation.uiAutomation.rootInActiveWindow.findAccessibilityNodeInfosByText(label).first { it.text?.toString() == label }
        assertTrue(node.performAction(AccessibilityNodeInfo.ACTION_CLICK))
        instrumentation.waitForIdleSync()
    }

    private fun intercept(matches: (Intent) -> Boolean): AtomicReference<Intent> {
        val captured = AtomicReference<Intent>()
        val monitor = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): Instrumentation.ActivityResult? {
                if (!matches(intent)) return null
                captured.set(intent)
                return Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
            }
        }
        instrumentation.addMonitor(monitor)
        monitors.add(monitor)
        return captured
    }

    private fun visibleRow(title: String): View? {
        val list = widget.findViewById<ListView>(R.id.list) ?: return null
        return (0 until list.childCount).map { list.getChildAt(it) }
            .firstOrNull { it.findViewById<TextView>(R.id.item_title)?.text?.toString() == title }
    }

    private fun clickRow(title: String, target: Int) {
        // The launcher loads individual RemoteViews asynchronously after a redraw.
        await { visibleRow(title)?.findViewById<View>(target)?.performClick() == true }
    }

    private fun options(width: Int) = Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, width) }
    private fun dp(value: Int) = (value * context.resources.displayMetrics.density + .5f).toInt()

    private fun preview(name: String) {
        if (InstrumentationRegistry.getArguments().getString("screenshots") != "true") return
        instrumentation.waitForIdleSync()
        SystemClock.sleep(250) // Let the rendered frame catch up with the RemoteViews update.
        context.openFileOutput("$name.png", Context.MODE_PRIVATE).use {
            instrumentation.uiAutomation.takeScreenshot().compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
        }
    }

    private fun await(onMain: Boolean = true, condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        while (SystemClock.elapsedRealtime() < deadline) {
            var passed = false
            if (onMain) instrumentation.runOnMainSync { passed = condition() } else passed = condition()
            if (passed) return
            SystemClock.sleep(50)
        }
        fail("Timed out waiting for Upcoming widget")
    }
}
