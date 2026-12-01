package com.themedo.st.widgets

import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

// Load task rows on demand so a long overdue list cannot crowd the next weeks out of the widget update.
class TaskListService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory = TaskList(applicationContext,
        intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID))

    private class TaskList(private val context: Context, private val widgetId: Int) : RemoteViewsFactory {
        private var rows = emptyList<TaskRow>()
        private var compact = false

        override fun onCreate() = Unit
        override fun onDestroy() { rows = emptyList() }
        override fun onDataSetChanged() {
            val cached = preferences(context).getString("feed-TASKS", null)
            val items = cached?.let { JSONObject(it).optJSONArray("rows") }
            rows = TaskRows.upcoming(items, Instant.now(), ZoneId.systemDefault(), Locale.getDefault())
            compact = AppWidgetManager.getInstance(context).getAppWidgetOptions(widgetId)
                .getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH) in 1 until 220
        }
        override fun getCount() = rows.size
        override fun getViewTypeCount() = 2
        override fun hasStableIds() = false
        override fun getItemId(position: Int) = position.toLong()
        override fun getLoadingView(): RemoteViews? = null

        override fun getViewAt(position: Int): RemoteViews? = when (val row = rows.getOrNull(position)) {
            is TaskRow.Heading -> RemoteViews(context.packageName, R.layout.task_heading).apply {
                setTextViewText(R.id.day_heading, row.title)
                setTextColor(R.id.day_heading, if (row.populated) 0xfff5f2ef.toInt() else 0xffa4a0a1.toInt())
            }
            is TaskRow.Item -> RemoteViews(context.packageName, R.layout.row).apply {
                val task = row.task
                val title = task.value("title")
                val recurring = task.optBoolean("recurring")
                val caption = listOf(row.detail, if (recurring) "↻" else "").filter { it.isNotEmpty() }.joinToString(" ")
                val detail = if (compact) R.id.compact_detail else R.id.detail
                setViewVisibility(R.id.detail, View.GONE)
                setViewVisibility(R.id.compact_detail, View.GONE)
                if (caption.isNotEmpty()) {
                    setViewVisibility(detail, View.VISIBLE)
                    setTextViewText(detail, caption)
                    setTextColor(detail, if (row.overdue) 0xffff796f.toInt() else 0xffc7c1bd.toInt())
                }
                setTextViewText(R.id.item_title, title)
                setContentDescription(R.id.open, listOf(title, row.detail, if (recurring) "Recurring" else "")
                    .filter { it.isNotEmpty() }.joinToString(", "))
                setOnClickFillInIntent(R.id.open, Intent().putExtra("openTask", task.getString("id"))
                    .putExtra("path", task.getString("path")).putExtra("title", title))
                val priority = TaskPriority.fromPlanner(task.optInt("priority"))
                setTextColor(R.id.check, priority.color)
                setContentDescription(R.id.check, "Complete $title, ${priority.caption} priority")
                setOnClickFillInIntent(R.id.check, Intent().putExtra("task", task.getString("id"))
                    .putExtra("version", task.getString("version")))
            }
            null -> null
        }
    }
}
