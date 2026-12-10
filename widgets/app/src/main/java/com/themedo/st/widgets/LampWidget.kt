package com.themedo.st.widgets

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.View
import android.widget.RemoteViews
import android.widget.Toast
import androidx.work.*
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal const val LAMP_PATH = "/api/device-dashboard"
internal val socketNames = listOf("Top bulb", "Middle bulb", "Bottom bulb")

internal fun lampBulbs(snapshot: JSONObject): List<JSONObject> {
    val order = snapshot.optJSONObject("floorLamp")?.optJSONArray("bulbs") ?: return emptyList()
    if (order.length() != 3 || (0..2).map { order.optString(it) }.toSet().size != 3) return emptyList()
    val lights = snapshot.getJSONArray("devices").objects().filter { it.value("kind") == "light" }.associateBy { it.value("id") }
    return (0..2).map { i ->
        val id = order.getString(i)
        lights[id] ?: JSONObject().put("id", id).put("available", false)
    }
}

internal fun JSONObject.lampControl(key: String) = optJSONArray("controls")?.objects()?.find { it.value("key") == key }
internal fun cachedLamp(c: Context) = JSONArray(preferences(c).getString("feed-LAMP", "[]")).objects()

class LampWidget : WidgetProvider(Kind.LAMP) {
    companion object {
        private const val TAP = "com.themedo.st.widgets.LAMP_TAP"
        private val heads = listOf(R.id.lamp_top, R.id.lamp_middle, R.id.lamp_bottom)
        private val beams = listOf(R.id.lamp_beam_top, R.id.lamp_beam_middle, R.id.lamp_beam_bottom)

        internal fun views(c: Context, id: Int, conn: Connection?, bulbs: List<JSONObject>): RemoteViews {
            val views = RemoteViews(c.packageName, R.layout.floor_lamp)
            fun tap(action: String, slot: Int = -1): PendingIntent {
                val activity = conn == null || action == "options"
                val target = when {
                    conn == null -> SetupActivity::class.java
                    activity -> LampActivity::class.java
                    else -> LampWidget::class.java
                }
                val intent = Intent(c, target).setAction(TAP).apply {
                    data = Uri.Builder().scheme("st-widget-lamp").authority(id.toString()).appendPath(action)
                        .appendPath(slot.toString()).appendQueryParameter("origin", conn?.api).build()
                    putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id)
                    putExtra("operation", action)
                    putExtra("slot", slot)
                    putExtra("device", bulbs.getOrNull(slot)?.value("id"))
                }
                val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                return if (activity) PendingIntent.getActivity(c, id, intent, flags)
                    else PendingIntent.getBroadcast(c, id, intent, flags)
            }
            views.setOnClickPendingIntent(R.id.lamp_stand, tap("allOn"))
            views.setOnClickPendingIntent(R.id.lamp_options, tap("options"))
            for (i in heads.indices) {
                val bulb = bulbs.getOrNull(i)
                val available = bulb?.optBoolean("available") == true
                val on = available && bulb?.value("status") == "on"
                val color = runCatching { Color.parseColor(bulb?.value("displayColor")) }.getOrDefault(0xffffdfaa.toInt())
                val level = bulb?.lampControl("brightness")?.optInt("value", 100) ?: 100
                views.setViewVisibility(beams[i], if (on) View.VISIBLE else View.GONE)
                views.setInt(beams[i], "setColorFilter", color)
                views.setInt(beams[i], "setImageAlpha", 70 + level.coerceIn(0,100) * 185 / 100)
                val state = when { !available -> "unavailable"; on -> "on"; else -> "off" }
                views.setContentDescription(heads[i], "${socketNames[i]}, $state")
                views.setOnClickPendingIntent(heads[i], tap("toggle", i))
            }
            return views
        }

        fun draw(c: Context, id: Int) {
            AppWidgetManager.getInstance(c).updateAppWidget(id, views(c, id, Connection.current(c), cachedLamp(c)))
        }
    }

    override fun onReceive(c: Context, intent: Intent) {
        if (intent.action != TAP) { super.onReceive(c, intent); return }
        val id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1)
        if (id !in Widgets.ids(c, Kind.LAMP) || Connection.current(c)?.api != intent.data?.getQueryParameter("origin")) return
        val op = intent.getStringExtra("operation") ?: return
        if (op == "toggle" || op == "allOn") LampWorker.enqueue(c, op, intent.getIntExtra("slot", -1), intent.getStringExtra("device"))
    }
}

/** Returns the state that would confirm the command, so a delayed WiZ report can be read again. */
internal fun lampChange(
    op: String, bulb: JSONObject, value: String?, send: (JSONObject, String, Any?) -> Unit,
): (JSONObject) -> Boolean {
    val key = if (op == "toggle") "power" else op
    require(bulb.lampControl(key) != null) { "This bulb control is unavailable." }
    val target: Any? = when (op) {
        "toggle" -> null
        "power" -> requireNotNull(value).toBooleanStrict()
        "brightness", "temperature" -> requireNotNull(value).toInt()
        "color" -> requireNotNull(value)
        else -> throw IllegalArgumentException("Unknown bulb control.")
    }
    send(bulb, op, target)
    return when (op) {
        "toggle" -> { next -> next.value("status") != bulb.value("status") }
        "power" -> { next -> (next.value("status") == "on") == target }
        "brightness" -> { next -> (next.value("status") == "off") == (target == 0) &&
            next.lampControl(op)?.optInt("value", -1) == target }
        "temperature" -> { next -> next.lampControl(op)?.optInt("value", -1) == target }
        else -> { next -> next.value("displayColor").equals(value, ignoreCase = true) }
    }
}

class LampWorker(c: Context, params: WorkerParameters) : Worker(c, params) {
    companion object {
        fun enqueue(c: Context, op: String = "refresh", slot: Int = -1, device: String? = null, value: String? = null): UUID {
            val data = workDataOf("origin" to Connection.current(c)?.api, "op" to op, "slot" to slot, "device" to device,
                "value" to value, "issued" to System.currentTimeMillis())
            val builder = OneTimeWorkRequest.Builder(LampWorker::class.java).setInputData(data)
            if (op != "refresh") builder.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            val request = builder.build()
            WorkManager.getInstance(c).enqueueUniqueWork("floor-lamp", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
            return request.id
        }
    }

    override fun doWork(): Result {
        val c = applicationContext
        val conn = Connection.current(c) ?: return Result.success()
        if (conn.api != inputData.getString("origin") || Widgets.ids(c, Kind.LAMP).isEmpty()) return Result.success()
        val op = inputData.getString("op") ?: return Result.failure()
        val slot = inputData.getInt("slot", -1)
        var problem: String? = null
        var attempted = false
        val expected = mutableMapOf<String, (JSONObject) -> Boolean>()
        fun fetch() = lampBulbs(conn.request(LAMP_PATH))
        fun store(bulbs: List<JSONObject>) = synchronized(PushNotifications) {
            if (Connection.current(c) == conn) preferences(c).edit().putString("feed-LAMP", JSONArray(bulbs).toString()).apply()
        }
        fun send(bulb: JSONObject, control: String, value: Any? = null) {
            check(Connection.current(c) == conn) { "S.T. connection changed" }
            attempted = true
            conn.request(LAMP_PATH, JSONObject().put("device", bulb.getString("id")).put("control", control).put("value", value))
        }
        try {
            preferences(c).edit().putLong("attempt-LAMP", System.currentTimeMillis()).apply()
            val bulbs = fetch()
            store(bulbs)
            require(bulbs.size == 3) { "Set up the floor lamp in the device dashboard." }
            if (op != "refresh") {
                require(runAttemptCount == 0 && System.currentTimeMillis() - inputData.getLong("issued", 0) in 0..60_000L) {
                    "Lamp action expired. Tap again."
                }
                if (op == "allOn") {
                    var failed = false
                    bulbs.forEach { bulb ->
                        if (!bulb.optBoolean("available")) failed = true
                        else if (bulb.value("status") != "on") {
                            runCatching { lampChange("power", bulb, "true", ::send) }
                                .onSuccess { expected[bulb.getString("id")] = it }.onFailure { failed = true }
                        }
                    }
                    if (failed) problem = "Some bulbs could not be turned on."
                } else {
                    val bulb = bulbs.getOrNull(slot)
                    require(bulb != null && bulb.optBoolean("available")) { "This bulb is unavailable." }
                    require(inputData.getString("device")?.let { it == bulb.value("id") } != false) { "Bulb positions changed. Choose the bulb again." }
                    expected[bulb.getString("id")] = lampChange(op, bulb, inputData.getString("value"), ::send)
                }
            }
        } catch (e: Exception) {
            problem = if (e is IllegalArgumentException) e.message ?: "Bulb unavailable." else "Could not reach the lamp. Check S.T. and try again."
        }
        if (attempted) {
            runCatching {
                var latest = fetch()
                for (delay in listOf(300L, 800L, 1200L)) {
                    if (expected.all { (id, matches) -> latest.find { it.value("id") == id }?.let(matches) == true }) break
                    Thread.sleep(delay)
                    latest = fetch()
                }
                store(latest)
            }.onFailure { problem = problem ?: "Command sent. Refresh to check the bulb." }
        }
        synchronized(PushNotifications) {
            if (Connection.current(c) != conn) return Result.success()
            preferences(c).edit().putString("error-LAMP", problem).apply()
        }
        Widgets.redraw(c, Kind.LAMP)
        if (problem != null && op in setOf("toggle", "allOn")) Handler(Looper.getMainLooper()).post {
            Toast.makeText(c, problem, Toast.LENGTH_SHORT).show()
        }
        return Result.success(workDataOf("error" to problem))
    }
}
