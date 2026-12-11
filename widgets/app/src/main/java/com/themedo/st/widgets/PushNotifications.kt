package com.themedo.st.widgets

import android.app.Application
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.work.*
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import org.json.JSONObject
import java.util.UUID
import java.util.concurrent.TimeUnit

class WidgetApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        RefreshState.observe(this)
        PushNotifications.channel(this)
        // FCM starts this Application before delivering to the service on a cold process.
        preferences(this).getString("push-config", null)?.let { saved ->
            runCatching { PushNotifications.initialize(this, JSONObject(saved)) }
        }
    }
}

object PushNotifications {
    const val PATH = "/agents/api/medo/mobile/native"
    const val CHANNEL = "agent-completions"

    fun channel(c: Context) {
        c.getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Agent replies", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Finished conversations and requests for your input"
            })
    }

    fun allowed(c: Context): Boolean {
        val manager = c.getSystemService(NotificationManager::class.java)
        return manager.areNotificationsEnabled() && manager.getNotificationChannel(CHANNEL)?.importance != NotificationManager.IMPORTANCE_NONE
    }

    fun ready(c: Context) = allowed(c) && preferences(c).getBoolean("push-registered", false)

    @Synchronized fun initialize(c: Context, config: JSONObject): FirebaseMessaging {
        val options = FirebaseOptions.Builder().setProjectId(config.getString("projectId"))
            .setApplicationId(config.getString("applicationId")).setGcmSenderId(config.getString("senderId"))
            .setApiKey(config.getString("apiKey")).build()
        val existing = FirebaseApp.getApps(c).find { it.name == FirebaseApp.DEFAULT_APP_NAME }
        val changed = existing != null && existing.options != options
        if (changed) existing!!.delete()
        if (existing == null || changed) FirebaseApp.initializeApp(c, options)
        return FirebaseMessaging.getInstance()
    }

    @Synchronized fun installation(c: Context): String {
        val prefs = preferences(c)
        return prefs.getString("push-installation", null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString("push-installation", it).commit()
        }
    }

    fun registration(c: Context): JSONObject? {
        val prefs = preferences(c)
        val token = prefs.getString("push-token", null) ?: return null
        val project = prefs.getString("push-config", null)?.let { JSONObject(it).getString("projectId") } ?: return null
        return JSONObject().put("id", installation(c)).put("token", token).put("projectId", project)
    }

    // Called on a worker thread. Updating the same installation replaces a rotated FCM token.
    @Synchronized fun connect(c: Context, connection: Connection) {
        check(Connection.current(c) == connection) { "S.T. connection changed. Try again." }
        check(allowed(c)) { "Allow S.T. Widgets notifications in Android settings." }
        subscribe(c, connection, alerts = true, lamp = Widgets.ids(c, Kind.LAMP).isNotEmpty())
    }

    @Synchronized fun renew(c: Context, connection: Connection) {
        if (Connection.current(c) != connection) return
        val alerts = preferences(c).getBoolean("push-opted-in", false) && allowed(c)
        val lamp = Widgets.ids(c, Kind.LAMP).isNotEmpty()
        if (alerts || lamp) subscribe(c, connection, alerts, lamp)
        else unsubscribe(c, connection)
    }

    private fun unsubscribe(c: Context, connection: Connection) {
        registration(c)?.let { connection.request("$PATH/unsubscribe", it) }
        preferences(c).edit().remove("push-token").remove("lamp-registered").putBoolean("push-registered", false).apply()
        WorkManager.getInstance(c).cancelUniqueWork("native-push-renew")
    }

    private fun subscribe(c: Context, connection: Connection, alerts: Boolean, lamp: Boolean) {
        val response = connection.request("$PATH/config")
        check(response.optBoolean("configured")) { "Android push is not configured on S.T." }
        val silent = lamp && response.optBoolean("lampUpdates")
        // Older servers treat every registration as an opt-in to conversation alerts.
        if (!alerts && !silent) return unsubscribe(c, connection)
        val config = response.getJSONObject("config")
        val messaging = initialize(c, config)
        preferences(c).edit().putString("push-config", config.toString()).commit()
        val token = Tasks.await(messaging.token, 30, TimeUnit.SECONDS)
        check(Connection.current(c) == connection) { "S.T. connection changed. Try again." }
        val value = JSONObject().put("id", installation(c)).put("token", token).put("projectId", config.getString("projectId"))
            .put("alerts", alerts).put("lamp", silent)
        connection.request("$PATH/subscribe", value)
        check(Connection.current(c) == connection) { "S.T. connection changed. Try again." }
        preferences(c).edit().putString("push-token", token).putBoolean("push-registered", alerts).putBoolean("lamp-registered", silent)
            .remove("push-error").commit()
        messaging.isAutoInitEnabled = true
        PushWorker.schedule(c)
        Widgets.redraw(c, Kind.MOBILE)
    }

    @Synchronized fun changeConnection(c: Context, next: Connection) {
        val previous = Connection.current(c)
        if (previous == next) return
        if (previous != null) registration(c)?.let { value -> runCatching { previous.request("$PATH/unsubscribe", value) } }
        // A new installation ID also rejects queued alerts if the old server was offline.
        preferences(c).edit().clear().putString("api", next.api).putString("web", next.web).commit()
        c.getSystemService(NotificationManager::class.java).cancelAll()
    }

    fun show(c: Context, remote: RemoteMessage) {
        if (remote.data["kind"] == "lamp-refresh") {
            val prefs = preferences(c)
            val conn = Connection.current(c) ?: return
            val event = PushMessage.lampRefresh(remote.data, prefs.getString("push-installation", null)) ?: return
            if (Widgets.ids(c, Kind.LAMP).isEmpty() || prefs.getString("lamp-refresh-event", null) == event) return
            LampWorker.enqueue(c, origin = conn.api)
            prefs.edit().putString("lamp-refresh-event", event).apply()
            return
        }
        if (!allowed(c)) { PushWorker.enqueue(c); return }
        val prefs = preferences(c)
        if (!prefs.getBoolean("push-opted-in", false)) return
        val message = PushMessage.parse(remote.data, prefs.getString("push-installation", null)) ?: return
        val connection = Connection.current(c) ?: return
        val seen = prefs.getString("push-seen", "").orEmpty().split(",")
        if (message.event in seen) return
        val intent = Intent(c, TapActivity::class.java).setAction("item").apply {
            data = Uri.Builder().scheme("st-widget-push").authority("agents").appendPath(message.tag)
                .appendQueryParameter("origin", connection.api).build()
            putExtra("kind", Kind.AGENTS.name)
            putExtra("path", message.path)
        }
        val pending = PendingIntent.getActivity(c, 0, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val notification = Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.notification_icon)
            .setContentTitle(message.title).setContentText(message.body).setContentIntent(pending)
            .setAutoCancel(true).setCategory(Notification.CATEGORY_MESSAGE).setVisibility(Notification.VISIBILITY_PRIVATE).build()
        c.getSystemService(NotificationManager::class.java).notify(message.tag, 1, notification)
        prefs.edit().putString("push-seen", (seen.takeLast(63) + message.event).joinToString(",")).apply()
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) { PushWorker.enqueue(this) }
    override fun onRegistered(token: String) { PushWorker.enqueue(this) }
    override fun onMessageReceived(message: RemoteMessage) { PushNotifications.show(this, message) }
}

class PushWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    companion object {
        private fun constraints() = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
        fun enqueue(c: Context) {
            if (Connection.current(c) == null) return
            WorkManager.getInstance(c).enqueueUniqueWork("native-push-register", ExistingWorkPolicy.APPEND_OR_REPLACE,
                OneTimeWorkRequest.Builder(PushWorker::class.java).setConstraints(constraints()).build())
        }
        fun schedule(c: Context) {
            WorkManager.getInstance(c).enqueueUniquePeriodicWork("native-push-renew", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequest.Builder(PushWorker::class.java, 12, TimeUnit.HOURS).setConstraints(constraints()).build())
        }
    }
    override fun doWork(): Result {
        val c = applicationContext
        val connection = Connection.current(c) ?: return Result.success()
        return try {
            PushNotifications.renew(c, connection)
            Result.success()
        } catch (_: Exception) {
            if (Connection.current(c) == connection) preferences(c).edit()
                .putString("push-error", "Could not renew registration. Check Tailscale, then enable notifications again.").apply()
            Result.retry()
        }
    }
}
