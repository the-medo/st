package com.themedo.st.widgets

import android.appwidget.AppWidgetHost
import android.appwidget.AppWidgetHostView
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.os.Bundle
import android.os.SystemClock
import android.view.View
import android.widget.ProgressBar
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.work.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class RefreshStateTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val context = instrumentation.targetContext
    private val manager = WorkManager.getInstance(context)
    private val kinds = listOf(Kind.AGENDA, Kind.TASKS, Kind.UPCOMING, Kind.AGENTS, Kind.USAGE)
    private lateinit var host: AppWidgetHost
    private val views = mutableMapOf<Kind, AppWidgetHostView>()

    @Before fun setUp() {
        manager.cancelAllWork().result.get(10, TimeUnit.SECONDS)
        val prefs = preferences(context).edit().clear()
            .putString("api", "https://127.0.0.1:1").putString("web", "https://127.0.0.1:1")
        kinds.forEach {
            prefs.putLong("attempt-$it", System.currentTimeMillis())
                .putString("feed-$it", "{\"rows\":[],\"at\":1}")
                .putString("error-$it", "Offline · tap to retry")
        }
        prefs.commit()
        instrumentation.uiAutomation.adoptShellPermissionIdentity("android.permission.BIND_APPWIDGET")
        instrumentation.runOnMainSync {
            host = AppWidgetHost(context, 5354)
            host.startListening()
            val widgets = AppWidgetManager.getInstance(context)
            listOf(AgendaWidget::class.java, TasksWidget::class.java, UpcomingWidget::class.java, AgentsWidget::class.java, UsageWidget::class.java)
                .zip(kinds).forEach { (provider, kind) ->
                    val id = host.allocateAppWidgetId()
                    assertTrue(widgets.bindAppWidgetIdIfAllowed(id, ComponentName(context, provider), Bundle().apply {
                        putInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 240)
                    }))
                    views[kind] = host.createView(context, id, widgets.getAppWidgetInfo(id))
                    Widgets.draw(context, kind, id)
                }
        }
        await { kinds.all { !RefreshState.isRefreshing(it) && status(it).startsWith("Offline") } }
    }

    @After fun tearDown() {
        manager.cancelAllWork().result.get(10, TimeUnit.SECONDS)
        instrumentation.runOnMainSync {
            if (::host.isInitialized) { host.stopListening(); host.deleteHost() }
        }
        instrumentation.uiAutomation.dropShellPermissionIdentity()
        preferences(context).edit().clear().commit()
    }

    @Test fun queuedRefreshShowsSpinnerOnAllPlannerWidgetsAndRepeatedTapsKeepOneJob() {
        val queued = queue("planner")
        instrumentation.runOnMainSync {
            listOf(Kind.TASKS, Kind.UPCOMING, Kind.AGENDA).forEach { Updates.refresh(context, it) }
            assertTrue("Feedback is immediate, before WorkManager replies", RefreshState.isRefreshing(Kind.TASKS))
        }
        await { loading(Kind.TASKS) && loading(Kind.AGENDA) && loading(Kind.UPCOMING) }
        assertFalse(RefreshState.isRefreshing(Kind.AGENTS))
        assertEquals("Cached feed is retained", "{\"rows\":[],\"at\":1}", preferences(context).getString("feed-TASKS", null))
        val jobs = manager.getWorkInfosForUniqueWork("refresh-planner").get(10, TimeUnit.SECONDS)
        assertEquals(listOf(queued.id), jobs.filter { !it.state.isFinished }.map { it.id })

        // Reattach the same observers used on application startup to recover queued work.
        instrumentation.runOnMainSync { RefreshState.observe(context) }
        await { loading(Kind.TASKS) && loading(Kind.AGENDA) && loading(Kind.UPCOMING) }
        manager.cancelUniqueWork("refresh-planner").result.get(10, TimeUnit.SECONDS)
        await { idle(Kind.TASKS) && idle(Kind.AGENDA) && idle(Kind.UPCOMING) && status(Kind.TASKS).startsWith("Offline") }
    }

    @Test fun refreshAfterAnEditStaysBusyUntilTheWholeChainFinishes() {
        queue("agents")
        instrumentation.runOnMainSync { Updates.refresh(context, Kind.AGENTS, afterWrite = true) }
        await { loading(Kind.AGENTS) }
        await {
            manager.getWorkInfosForUniqueWork("refresh-agents").get(10, TimeUnit.SECONDS)
                .count { !it.state.isFinished } == 2
        }
        assertFalse(RefreshState.isRefreshing(Kind.TASKS))
        manager.cancelUniqueWork("refresh-agents").result.get(10, TimeUnit.SECONDS)
        await { idle(Kind.AGENTS) && status(Kind.AGENTS).startsWith("Offline") }
    }

    @Test fun failedRequestRestoresTheRetryControl() {
        instrumentation.runOnMainSync {
            Updates.refresh(context, Kind.AGENTS)
            assertTrue(RefreshState.isRefreshing(Kind.AGENTS))
        }
        await {
            manager.getWorkInfosForUniqueWork("refresh-agents").get(10, TimeUnit.SECONDS)
                .any { it.state.isFinished }
        }
        await { idle(Kind.AGENTS) && status(Kind.AGENTS).startsWith("Offline · tap to retry") }
    }

    @Test fun usageRefreshKeepsItsCacheAndRunsIndependently() {
        queue("usage")
        instrumentation.runOnMainSync { Updates.refresh(context, Kind.USAGE, manual = true) }
        await { loading(Kind.USAGE) }
        assertFalse(RefreshState.isRefreshing(Kind.AGENTS))
        assertFalse(RefreshState.isRefreshing(Kind.TASKS))
        manager.cancelUniqueWork("refresh-usage").result.get(10, TimeUnit.SECONDS)
        await { idle(Kind.USAGE) }
        instrumentation.runOnMainSync { Updates.refresh(context, Kind.USAGE, manual = true) }
        await { idle(Kind.USAGE) && status(Kind.USAGE).startsWith("Offline · tap to retry") }
        assertEquals("{\"rows\":[],\"at\":1}", preferences(context).getString("feed-USAGE", null))
    }

    @Test fun periodButtonSwitchesOfflineAndSurvivesWidgetRedraws() {
        val widget = views.getValue(Kind.USAGE)
        fun button() = widget.findViewById<TextView>(R.id.usage_period)
        instrumentation.runOnMainSync {
            assertEquals("Weekly", button().text.toString())
            assertTrue(button().performClick())
        }
        await { button().text.toString() == "Session" }
        instrumentation.runOnMainSync { Widgets.redraw(context, Kind.USAGE) }
        assertEquals(UsagePeriod.SESSION, UsageWidget.period(context, widget.appWidgetId))
        instrumentation.runOnMainSync { assertTrue(button().performClick()) }
        await { button().text.toString() == "Weekly" }
        assertTrue(status(Kind.USAGE).startsWith("Offline"))
    }

    private fun queue(group: String): OneTimeWorkRequest {
        val job = OneTimeWorkRequest.Builder(RefreshWorker::class.java)
            .setInputData(Data.Builder().putString("group", group).build())
            .setInitialDelay(1, TimeUnit.HOURS).build()
        manager.enqueueUniqueWork("refresh-$group", ExistingWorkPolicy.REPLACE, job).result.get(10, TimeUnit.SECONDS)
        return job
    }

    private fun status(kind: Kind) = views.getValue(kind).findViewById<TextView>(R.id.status)?.text?.toString().orEmpty()

    private fun loading(kind: Kind): Boolean {
        val view = views.getValue(kind)
        return RefreshState.isRefreshing(kind) && status(kind) == "Refreshing…" &&
            view.findViewById<ProgressBar>(R.id.refresh_progress)?.visibility == View.VISIBLE &&
            view.findViewById<View>(R.id.refresh_icon)?.visibility == View.GONE &&
            view.findViewById<View>(R.id.refresh)?.isEnabled == false
    }

    private fun idle(kind: Kind): Boolean {
        val view = views.getValue(kind)
        return !RefreshState.isRefreshing(kind) &&
            view.findViewById<ProgressBar>(R.id.refresh_progress)?.visibility == View.GONE &&
            view.findViewById<View>(R.id.refresh_icon)?.visibility == View.VISIBLE &&
            view.findViewById<View>(R.id.refresh)?.isEnabled == true
    }

    private fun await(condition: () -> Boolean) {
        val deadline = SystemClock.elapsedRealtime() + 15_000
        while (SystemClock.elapsedRealtime() < deadline) {
            var passed = false
            instrumentation.runOnMainSync { passed = condition() }
            if (passed) return
            SystemClock.sleep(50)
        }
        fail("Timed out waiting for widget refresh state")
    }
}
