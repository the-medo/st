package com.themedo.st.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.widget.RemoteViews
import androidx.work.*
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale
import java.util.UUID

abstract class WidgetProvider(private val kind: Kind) : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        ids.forEach { Widgets.draw(context, kind, it) }
        // WorkManager may enable or disable one of its receivers after a job.
        // Some launchers treat that package change as another widget update.
        val elapsed = System.currentTimeMillis() - preferences(context).getLong("attempt-$kind", 0)
        if (elapsed !in 0L..300000L) Updates.refresh(context, kind)
    }
    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, options: Bundle) {
        Widgets.draw(context, kind, id)
    }
}
class AgendaWidget : WidgetProvider(Kind.AGENDA)
class TasksWidget : WidgetProvider(Kind.TASKS)
class UpcomingWidget : WidgetProvider(Kind.UPCOMING)
class AgentsWidget : WidgetProvider(Kind.AGENTS)
class MobileWidget : WidgetProvider(Kind.MOBILE)
class AddNoteWidget : WidgetProvider(Kind.NOTE)
class MicWidget : WidgetProvider(Kind.MIC)

object Widgets {
    private val providers = mapOf(Kind.AGENDA to AgendaWidget::class.java, Kind.TASKS to TasksWidget::class.java,
        Kind.UPCOMING to UpcomingWidget::class.java, Kind.USAGE to UsageWidget::class.java,
        Kind.GALLERY to GalleryWidget::class.java, Kind.LAMP to LampWidget::class.java, Kind.NOTE to AddNoteWidget::class.java,
        Kind.AGENTS to AgentsWidget::class.java, Kind.MIC to MicWidget::class.java, Kind.MOBILE to MobileWidget::class.java)
    fun ids(context: Context, kind: Kind) = AppWidgetManager.getInstance(context)
        .getAppWidgetIds(ComponentName(context, providers.getValue(kind)))

    fun redraw(context: Context, kind: Kind) = ids(context, kind).forEach { draw(context, kind, it) }

    fun draw(c: Context, kind: Kind, id: Int) {
        if (kind == Kind.LAMP) return LampWidget.draw(c, id)
        if (kind == Kind.GALLERY) return GalleryWidget.draw(c, id)
        val prefs = preferences(c)
        val connected = Connection.current(c)
        val data = prefs.getString("feed-$kind", null)?.let { JSONObject(it) }
        val manager = AppWidgetManager.getInstance(c)
        val views = RemoteViews(c.packageName, when (kind) {
            Kind.MOBILE -> R.layout.mobile_mode
            Kind.NOTE -> R.layout.add_note
            Kind.MIC -> R.layout.mic
            Kind.AGENDA -> R.layout.agenda
            Kind.AGENTS -> R.layout.agents
            else -> R.layout.widget
        })
        fun tap(action: String, template: Boolean = false): PendingIntent {
            val activity = when {
                connected == null -> SetupActivity::class.java
                kind == Kind.MOBILE && !PushNotifications.ready(c) -> NotificationsActivity::class.java
                kind == Kind.NOTE -> AddNoteActivity::class.java
                kind == Kind.TASKS && action == "add" -> TaskActivity::class.java
                kind == Kind.UPCOMING && action == "add" -> UpcomingAddActivity::class.java
                action == "voice" -> VoiceActivity::class.java
                else -> TapActivity::class.java
            }
            val intent = Intent(c, activity).apply {
                this.action = action
                this.data = Uri.Builder().scheme("st-widget-tap").authority(kind.name).appendPath(id.toString())
                    .appendPath(action).appendQueryParameter("origin", connected?.api).build()
                putExtra("kind", kind.name)
            }
            return PendingIntent.getActivity(c, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or
                if (template) PendingIntent.FLAG_MUTABLE else PendingIntent.FLAG_IMMUTABLE)
        }
        if (kind == Kind.MOBILE) {
            val known = prefs.contains("mobile-revision")
            val enabled = prefs.getBoolean("mobile-enabled", false)
            val label = when {
                connected == null -> "Connect S.T. mobile mode"
                !PushNotifications.ready(c) -> "Set up phone notifications"
                !known -> "Mobile mode, tap to synchronize"
                enabled -> "Mobile mode on, tap to turn off"
                else -> "Mobile mode off, tap to turn on"
            }
            views.setContentDescription(R.id.mode_tile, label)
            views.setInt(R.id.mode_phone, "setColorFilter", if (enabled) 0xff70ec9c.toInt() else 0xffd0cdca.toInt())
            views.setInt(R.id.mode_tile, "setBackgroundResource", if (enabled) R.drawable.mode_on else R.drawable.surface)
            views.setOnClickPendingIntent(R.id.mode_tile, tap("mobile"))
            manager.updateAppWidget(id, views)
            return
        }
        if (kind == Kind.NOTE) {
            views.setOnClickPendingIntent(R.id.add_note, tap("add"))
            manager.updateAppWidget(id, views)
            return
        }
        if (kind == Kind.MIC) {
            views.setOnClickPendingIntent(R.id.mic, tap("voice"))
            manager.updateAppWidget(id, views)
            return
        }
        val items = data?.optJSONArray("rows")
        val now = Instant.now()
        val zone = ZoneId.systemDefault()
        val locale = Locale.getDefault()
        val agenda = if (kind == Kind.AGENDA) AgendaRows.events(items, now, zone, locale) else emptyList()
        val title = if (kind == Kind.AGENDA) now.atZone(zone).format(DateTimeFormatter.ofPattern("EEE d", locale)) else kind.title
        if (kind != Kind.AGENTS) {
            // Stack the actions below the planner title when the two cannot fit side by side.
            val minWidth = manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
            val narrow = minWidth in 1 until 160
            val actionsWidth = if (kind == Kind.USAGE) R.dimen.widget_refresh_width else R.dimen.widget_actions_width
            views.setViewLayoutMarginDimen(R.id.title_slot, RemoteViews.MARGIN_END, if (narrow) 0 else actionsWidth)
            views.setViewLayoutMarginDimen(R.id.header_actions, RemoteViews.MARGIN_TOP, if (narrow) R.dimen.widget_compact_title_height else 0)
            views.setViewLayoutHeightDimen(R.id.title_slot, if (narrow) R.dimen.widget_compact_title_height else R.dimen.widget_header_height)
            views.setTextViewText(R.id.open_page, title)
        }
        val (pageLabel, refreshLabel, addLabel) = when (kind) {
            Kind.USAGE -> Triple(R.string.open_usage, R.string.refresh_usage, null)
            Kind.AGENTS -> Triple(R.string.open_agents, R.string.refresh_agents, R.string.new_conversation)
            Kind.AGENDA -> Triple(R.string.open_calendar_date, R.string.refresh_calendar, R.string.add_event)
            Kind.UPCOMING -> Triple(R.string.open_upcoming, R.string.refresh_upcoming, R.string.add_upcoming)
            else -> Triple(R.string.open_tasks, R.string.refresh_tasks, R.string.add_task)
        }
        val refreshing = connected != null && RefreshState.isRefreshing(kind)
        views.setContentDescription(R.id.open_page, c.getString(pageLabel, title))
        views.setContentDescription(R.id.refresh, c.getString(if (refreshing) R.string.refreshing else refreshLabel))
        views.setViewVisibility(R.id.refresh_icon, if (refreshing) View.GONE else View.VISIBLE)
        views.setViewVisibility(R.id.refresh_progress, if (refreshing) View.VISIBLE else View.GONE)
        views.setBoolean(R.id.refresh, "setEnabled", !refreshing)
        if (addLabel == null) views.setViewVisibility(R.id.add, View.GONE)
        else {
            views.setContentDescription(R.id.add, c.getString(addLabel))
            views.setOnClickPendingIntent(R.id.add, tap("add"))
        }
        views.setOnClickPendingIntent(R.id.open_page, tap("page"))
        views.setOnClickPendingIntent(R.id.refresh, tap("refresh"))
        val problem = prefs.getString("error-$kind", null)
        val message = when {
            connected == null -> "Tap to connect to S.T."
            refreshing -> c.getString(R.string.refreshing)
            problem != null -> {
                val at = data?.optLong("at") ?: 0
                val date = if (at > 0) DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT)
                    .withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(at)) else ""
                listOf(problem, date).filter { it.isNotEmpty() }.joinToString(" · ")
            }
            data == null -> "Updating…"
            kind == Kind.AGENTS -> if (items == null || items.length() == 0) "No conversations" else ""
            kind == Kind.AGENDA -> if (agenda.isEmpty()) "No upcoming events" else ""
            else -> ""
        }
        views.setTextViewText(R.id.status, message)
        views.setTextColor(R.id.status, if (refreshing) 0xffffb69d.toInt() else 0xffdebdaf.toInt())
        views.setBoolean(R.id.status, "setEnabled", !refreshing)
        views.setViewVisibility(R.id.status, if (message.isBlank()) View.GONE else View.VISIBLE)
        views.setOnClickPendingIntent(R.id.status, tap("refresh"))
        views.setPendingIntentTemplate(R.id.list, tap("item", true))
        if (kind == Kind.TASKS || kind == Kind.UPCOMING) {
            val adapter = Intent(c, TaskListService::class.java).apply {
                this.data = Uri.parse("st-widget-tasks://list/$id/$kind")
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                putExtra("kind", kind.name)
            }
            views.setRemoteAdapter(R.id.list, adapter)
            manager.updateAppWidget(id, views)
            manager.notifyAppWidgetViewDataChanged(id, R.id.list)
            return
        }
        val collection = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
        val icons = if (kind == Kind.AGENTS) AgentRows.bitmaps(data?.optJSONObject("icons")) else emptyMap()
        fun addRow(index: Int, row: RemoteViews, path: String) {
            row.setOnClickFillInIntent(R.id.open, Intent().putExtra("path", path))
            collection.addItem(index.toLong(), row)
        }
        if (kind == Kind.AGENDA) {
            agenda.forEachIndexed { index, event -> addRow(index, AgendaRows.render(c, event), event.path) }
        } else if (kind == Kind.USAGE) {
            val usagePeriod = UsageWidget.period(c, id)
            views.setViewVisibility(R.id.usage_period, View.VISIBLE)
            views.setTextViewText(R.id.usage_period, usagePeriod.label)
            views.setContentDescription(R.id.usage_period, c.getString(R.string.switch_usage_period, usagePeriod.label, usagePeriod.other().label))
            views.setOnClickPendingIntent(R.id.usage_period, UsageWidget.switchIntent(c, id))
            items?.objects()?.forEachIndexed { index, item -> addRow(index, UsageRows.render(c, item, usagePeriod), UsageRows.page) }
        } else if (items != null) {
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val row = AgentRows.render(c, item, icons)
                addRow(i, row, item.getString("path"))
            }
        }
        views.setRemoteAdapter(R.id.list, collection.build())
        manager.updateAppWidget(id, views)
    }
}

object Updates {
    fun refresh(c: Context, kind: Kind, afterWrite: Boolean = false, manual: Boolean = false) {
        if (kind == Kind.NOTE || kind == Kind.MIC || Connection.current(c) == null) return
        if (kind == Kind.LAMP) {
            if (!preferences(c).getBoolean("lamp-registered", false)) PushWorker.enqueue(c)
            LampWorker.enqueue(c)
            return
        }
        if (kind == Kind.GALLERY) {
            Widgets.ids(c, kind).forEach { GalleryWidget.refresh(c, it, replace = afterWrite) }
            return
        }
        if (kind == Kind.MOBILE) {
            MobileModeWorker.enqueue(c)
            return
        }
        RefreshState.enqueue(c, kind, afterWrite, manual)
    }

    fun completionKey(conn: Connection, id: String, version: String) =
        UUID.nameUUIDFromBytes((conn.api + "\n" + id + "\n" + version).toByteArray()).toString()

    fun complete(c: Context, conn: Connection, id: String, version: String) {
        val name = completionKey(conn, id, version)
        val data = Data.Builder().putString("api", conn.api).putString("task", id)
            .putString("version", version).putString("key", name).build()
        WorkManager.getInstance(c).enqueueUniqueWork("complete-$name", ExistingWorkPolicy.KEEP,
            OneTimeWorkRequest.Builder(CompleteWorker::class.java).setInputData(data).build())
    }
}

class RefreshWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val c = applicationContext
        val connection = Connection.current(c) ?: return Result.success()
        val group = inputData.getString("group")
        val kinds = RefreshState.kinds(group)
        val attempt = preferences(c).edit()
        kinds.forEach { attempt.putLong("attempt-$it", System.currentTimeMillis()) }
        attempt.commit()
        try {
            val reply = when (group) {
                "usage" -> {
                    val options = connection.request("/agents/api/medo/providers")
                    val path = if (inputData.getBoolean("manual", false)) "/agents/api/usage?refresh=1" else "/agents/api/usage"
                    // Antigravity can spend 35 seconds waiting for its CLI quota fallback.
                    UsageRows.feed(options, connection.request(path, readTimeoutMs = 60_000))
                }
                "agents" -> connection.request("/agents/api/medo/catalog")
                "planner" -> connection.request("/api/widgets/planner")
                else -> return Result.failure()
            }
            val edit = preferences(c).edit()
            for (kind in kinds) {
                val feed = when (kind) {
                    Kind.USAGE -> reply
                    Kind.AGENTS -> Feed.agents(reply).also { feed ->
                        val previous = preferences(c).getString("feed-$kind", null)?.let { JSONObject(it).optJSONObject("icons") }
                        AgentRows.loadIcons(connection, feed, previous)
                    }
                    else -> Feed.planner(reply.getJSONArray("records"), kind)
                }
                edit.putString("feed-$kind", feed.put("at", System.currentTimeMillis()).toString()).remove("error-$kind")
            }
            if (Connection.current(c) == connection) {
                edit.commit()
                if (group == "agents") reply.optJSONObject("mobileMode")?.let { MobileModeWorker.remember(c, connection, it) }
            }
        } catch (e: Exception) {
            if (Connection.current(c) == connection) for (kind in kinds) preferences(c).edit()
                .putString("error-$kind", if (e is HttpFailure && e.status in 401..403) "Owner sign-in required" else "Offline · tap to retry").apply()
        }
        kinds.forEach { Widgets.redraw(c, it) }
        return Result.success()
    }
}

class CompleteWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val c = applicationContext
        val conn = Connection.current(c) ?: return Result.success()
        if (conn.api != inputData.getString("api")) return Result.success()
        try {
            conn.request("/api/widgets/complete", JSONObject().put("id", inputData.getString("task"))
                .put("version", inputData.getString("version")).put("key", inputData.getString("key")))
        } catch (e: Exception) {
            if (Connection.current(c) == conn) {
                for (kind in listOf(Kind.TASKS, Kind.UPCOMING)) {
                    preferences(c).edit().putString("error-$kind", "Completion unconfirmed · refresh").apply()
                    Widgets.redraw(c, kind)
                }
            }
            return Result.failure()
        }
        Updates.refresh(c, Kind.TASKS, afterWrite = true)
        return Result.success()
    }
}
