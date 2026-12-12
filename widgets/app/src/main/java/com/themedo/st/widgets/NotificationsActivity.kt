package com.themedo.st.widgets

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.util.concurrent.Executors

class NotificationsActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var status: TextView
    private lateinit var enable: Button
    private lateinit var test: Button
    private var busy = false

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        title = "S.T. phone notifications"
        PushNotifications.channel(this)
        val layout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val padding = (24 * resources.displayMetrics.density).toInt()
            setPadding(padding, padding, padding, padding)
        }
        layout.addView(TextView(this).apply {
            text = "Get a notification when an agent finishes or needs your input, even with S.T. closed. Mobile mode controls these alerts."
        })
        status = TextView(this).apply { setPadding(0, 24, 0, 16) }
        layout.addView(status)
        enable = Button(this).apply { setOnClickListener { enableNotifications() } }
        test = Button(this).apply {
            text = "Send test notification"
            setOnClickListener { perform { connection ->
                // Refresh a rotated or expired token before testing this exact phone.
                PushNotifications.connect(this@NotificationsActivity, connection)
                connection.request("${PushNotifications.PATH}/test", PushNotifications.registration(this@NotificationsActivity)!!)
                "Test sent. Check your notification tray."
            } }
        }
        layout.addView(Button(this).apply {
            text = "Open Books"
            setOnClickListener { startActivity(Intent(this@NotificationsActivity, BooksActivity::class.java)) }
        })
        layout.addView(enable)
        layout.addView(test)
        layout.addView(Button(this).apply {
            text = "Android notification settings"
            setOnClickListener { settings() }
        })
        layout.addView(Button(this).apply {
            text = "Connect S.T. widgets"
            setOnClickListener { startActivity(Intent(this@NotificationsActivity, SetupActivity::class.java)) }
        })
        setContentView(layout)
    }

    override fun onResume() { super.onResume(); if (!busy) update() }

    private fun update(message: String? = null) {
        val connected = Connection.current(this) != null
        val ready = PushNotifications.ready(this)
        status.text = message ?: when {
            !connected -> "Connect to S.T. first."
            !PushNotifications.allowed(this) -> "Allow notifications for S.T. Widgets on this phone."
            ready -> "This phone is registered. Send a test to check delivery."
            else -> preferences(this).getString("push-error", null) ?: "Enable notifications on this phone."
        }
        enable.text = if (ready) "Enable mobile mode" else "Enable phone notifications"
        enable.isEnabled = !busy && connected
        test.isEnabled = !busy && ready && connected
    }

    private fun settings() {
        startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
    }

    private fun enableNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            if (preferences(this).getBoolean("push-permission-asked", false) && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) settings()
            else {
                preferences(this).edit().putBoolean("push-permission-asked", true).apply()
                requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
            }
            return
        }
        if (!PushNotifications.allowed(this)) { settings(); return }
        preferences(this).edit().putBoolean("push-opted-in", true).apply()
        perform { connection ->
            PushNotifications.connect(this, connection)
            val path = "/agents/api/medo/mobile"
            var mode = connection.request(path)
            if (!mode.getBoolean("enabled")) mode = connection.request(path, JSONObject()
                .put("revision", mode.getLong("revision")).put("enabled", true))
            MobileModeWorker.remember(this, connection, mode)
            "Phone registered and mobile mode on. Send a test to check delivery."
        }
    }

    override fun onRequestPermissionsResult(code: Int, permissions: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, permissions, results)
        if (code == 1 && results.firstOrNull() == PackageManager.PERMISSION_GRANTED) enableNotifications()
        else update("Notifications are off. You can allow them in Android notification settings.")
    }

    private fun perform(action: (Connection) -> String) {
        val connection = Connection.current(this) ?: return
        busy = true
        update("Connecting…")
        worker.execute {
            val result = runCatching { action(connection) }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                busy = false
                update(result.getOrElse { error -> when (error) {
                    is HttpFailure -> when (error.status) {
                        401, 403 -> "Owner access required. Check Tailscale."
                        404, 503 -> "Android push is not available on this S.T. server yet."
                        502 -> "Google did not accept the test notification. Try reconnecting."
                        else -> "S.T. returned HTTP ${error.status}. Try again."
                    }
                    is IllegalStateException -> error.message ?: "Could not register this phone."
                    else -> "Could not connect notifications. Check Tailscale, internet and Google Play services."
                } })
            }
        }
    }

    override fun onDestroy() { worker.shutdown(); super.onDestroy() }
}
