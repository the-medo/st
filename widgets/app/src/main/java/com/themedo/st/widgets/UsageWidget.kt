package com.themedo.st.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent

enum class UsagePeriod(val kind: String, val label: String) {
    WEEKLY("week", "Weekly"), SESSION("session", "Session");

    fun other() = if (this == WEEKLY) SESSION else WEEKLY
}

class UsageWidget : WidgetProvider(Kind.USAGE) {
    companion object {
        private const val SWITCH_PERIOD = "com.themedo.st.widgets.SWITCH_USAGE_PERIOD"
        private fun sessionKey(id: Int) = "usage-session-$id"

        fun period(context: Context, id: Int) =
            if (preferences(context).getBoolean(sessionKey(id), false)) UsagePeriod.SESSION else UsagePeriod.WEEKLY

        fun switchIntent(context: Context, id: Int): PendingIntent {
            val intent = Intent(context, UsageWidget::class.java).setAction(SWITCH_PERIOD)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
            return PendingIntent.getBroadcast(context, id, intent, PendingIntent.FLAG_IMMUTABLE)
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != SWITCH_PERIOD) {
            super.onReceive(context, intent)
            return
        }
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        if (id !in Widgets.ids(context, Kind.USAGE)) return
        preferences(context).edit().putBoolean(sessionKey(id), period(context, id) == UsagePeriod.WEEKLY).apply()
        Widgets.draw(context, Kind.USAGE, id)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        val edit = preferences(context).edit()
        appWidgetIds.forEach { edit.remove(sessionKey(it)) }
        edit.apply()
    }
}
