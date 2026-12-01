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
class AgentsWidget : WidgetProvider(Kind.AGENTS)
class MobileWidget : WidgetProvider(Kind.MOBILE)
class MicWidget : WidgetProvider(Kind.MIC)

object Widgets {
    private val providers = mapOf(Kind.AGENDA to AgendaWidget::class.java, Kind.TASKS to TasksWidget::class.java,
        Kind.AGENTS to AgentsWidget::class.java, Kind.MIC to MicWidget::class.java, Kind.MOBILE to MobileWidget::class.java)
    fun ids(context: Context, kind: Kind) = AppWidgetManager.getInstance(context)
        .getAppWidgetIds(ComponentName(context, providers.getValue(kind)))

    fun redraw(context: Context, kind: Kind) = ids(context, kind).forEach { draw(context, kind, it) }

    fun draw(c: Context, kind: Kind, id: Int) {
        val prefs = preferences(c)
        val connected = Connection.current(c)
        val data = prefs.getString("feed-$kind", null)?.let { JSONObject(it) }
        val manager = AppWidgetManager.getInstance(c)
        val views = RemoteViews(c.packageName, when (kind) {
            Kind.MOBILE -> R.layout.mobile_mode
            Kind.MIC -> R.layout.mic
            Kind.AGENDA -> R.layout.agenda
            Kind.AGENTS -> R.layout.agents
            else -> R.layout.widget
        })
        fun tap(action: String, template: Boolean = false): PendingIntent {
            val activity = when {
                connected == null -> SetupActivity::class.java
                kind == Kind.TASKS && action == "add" -> TaskActivity::class.java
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
        // A single row leaves too little room for the label at the minimum resize width.
        val minWidth = manager.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH)
        val narrow = minWidth in 1 until 160
        views.setViewLayoutMarginDimen(R.id.title_slot, RemoteViews.MARGIN_END, if (narrow) 0 else R.dimen.widget_actions_width)
        views.setViewLayoutMarginDimen(R.id.header_actions, RemoteViews.MARGIN_TOP, if (narrow) R.dimen.widget_compact_title_height else 0)
        views.setViewLayoutHeightDimen(R.id.title_slot, if (narrow) R.dimen.widget_compact_title_height else R.dimen.widget_header_height)
        views.setTextViewText(R.id.title, title)
        views.setViewVisibility(R.id.header_logo, if (kind == Kind.AGENTS) View.VISIBLE else View.GONE)
        val (pageLabel, refreshLabel, addLabel) = when (kind) {
            Kind.AGENTS -> Triple(R.string.open_agents, R.string.refresh_agents, R.string.new_conversation)
            Kind.AGENDA -> Triple(R.string.open_calendar_date, R.string.refresh_calendar, R.string.add_event)
            else -> Triple(R.string.open_tasks, R.string.refresh_tasks, R.string.add_task)
        }
        views.setContentDescription(R.id.open_page, c.getString(pageLabel, title))
        views.setContentDescription(R.id.refresh, c.getString(refreshLabel))
        views.setContentDescription(R.id.add, c.getString(addLabel))
        views.setOnClickPendingIntent(R.id.open_page, tap("page"))
        views.setOnClickPendingIntent(R.id.refresh, tap("refresh"))
        views.setOnClickPendingIntent(R.id.add, tap("add"))
        val problem = prefs.getString("error-$kind", null)
        val message = when {
            connected == null -> "Tap to connect to S.T."
            problem != null -> {
                val at = data?.optLong("at") ?: 0
                val date = if (at > 0) DateTimeFormatter.ofLocalizedDateTime(FormatStyle.SHORT)
                    .withZone(ZoneId.systemDefault()).format(Instant.ofEpochMilli(at)) else ""
                listOf(problem, date).filter { it.isNotEmpty() }.joinToString(" · ")
            }
            data == null -> "Updating…"
            kind == Kind.AGENTS -> if (items == null || items.length() == 0) "No conversations" else ""
            kind == Kind.AGENDA -> if (agenda.isEmpty()) "No upcoming events" else ""
            items == null || items.length() == 0 -> "No upcoming tasks"
            else -> ""
        }
        views.setTextViewText(R.id.status, message)
        views.setViewVisibility(R.id.status, if (message.isBlank()) View.GONE else View.VISIBLE)
        views.setOnClickPendingIntent(R.id.status, tap("refresh"))
        val collection = RemoteViews.RemoteCollectionItems.Builder().setViewTypeCount(1)
        val icons = if (kind == Kind.AGENTS) AgentRows.bitmaps(data?.optJSONObject("icons")) else emptyMap()
        fun addRow(index: Int, row: RemoteViews, path: String) {
            row.setOnClickFillInIntent(R.id.open, Intent().putExtra("path", path))
            collection.addItem(index.toLong(), row)
        }
        if (kind == Kind.AGENDA) {
            agenda.forEachIndexed { index, event -> addRow(index, AgendaRows.render(c, event), event.path) }
        } else if (items != null) {
            for (i in 0 until items.length()) {
                val item = items.getJSONObject(i)
                val row = if (kind == Kind.AGENTS) AgentRows.render(c, item, icons) else {
                    RemoteViews(c.packageName, R.layout.row).apply {
                        setTextViewText(R.id.item_title, item.value("title"))
                        setTextViewText(R.id.detail, item.value("detail"))
                        val priority = TaskPriority.fromPlanner(item.optInt("priority"))
                        setTextColor(R.id.check, priority.color)
                        setContentDescription(R.id.check, "Complete ${item.value("title")}, ${priority.caption} priority")
                        setOnClickFillInIntent(R.id.check, Intent().putExtra("task", item.getString("id"))
                            .putExtra("version", item.getString("version")))
                    }
                }
                addRow(i, row, item.getString("path"))
            }
        }
        views.setPendingIntentTemplate(R.id.list, tap("item", true))
        views.setRemoteAdapter(R.id.list, collection.build())
        manager.updateAppWidget(id, views)
    }
}

object Updates {
    fun refresh(c: Context, kind: Kind, afterWrite: Boolean = false) {
        if (kind == Kind.MIC || Connection.current(c) == null) return
        if (kind == Kind.MOBILE) {
            MobileModeWorker.enqueue(c)
            return
        }
        val group = if (kind == Kind.AGENTS) "agents" else "planner"
        val job = OneTimeWorkRequest.Builder(RefreshWorker::class.java)
            .setInputData(Data.Builder().putString("group", group).build()).build()
        WorkManager.getInstance(c).enqueueUniqueWork("refresh-$group",
            if (afterWrite) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP, job)
    }

    fun complete(c: Context, conn: Connection, id: String, version: String) {
        val name = UUID.nameUUIDFromBytes((conn.api + "\n" + id + "\n" + version).toByteArray()).toString()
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
        val agents = inputData.getString("group") == "agents"
        val kinds = if (agents) listOf(Kind.AGENTS) else listOf(Kind.AGENDA, Kind.TASKS)
        val attempt = preferences(c).edit()
        kinds.forEach { attempt.putLong("attempt-$it", System.currentTimeMillis()) }
        attempt.commit()
        try {
            val reply = connection.request(if (agents) "/agents/api/medo/catalog" else "/api/widgets/planner")
            val edit = preferences(c).edit()
            for (kind in kinds) {
                val feed = if (agents) Feed.agents(reply) else Feed.planner(reply.getJSONArray("records"), kind)
                if (agents) {
                    val previous = preferences(c).getString("feed-$kind", null)?.let { JSONObject(it).optJSONObject("icons") }
                    AgentRows.loadIcons(connection, feed, previous)
                }
                edit.putString("feed-$kind", feed.put("at", System.currentTimeMillis()).toString()).remove("error-$kind")
            }
            if (Connection.current(c) == connection) {
                edit.commit()
                if (agents) reply.optJSONObject("mobileMode")?.let { MobileModeWorker.remember(c, connection, it) }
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
                preferences(c).edit().putString("error-TASKS", "Completion unconfirmed · refresh").apply()
                Widgets.redraw(c, Kind.TASKS)
            }
            return Result.failure()
        }
        Updates.refresh(c, Kind.TASKS, afterWrite = true)
        return Result.success()
    }
}
