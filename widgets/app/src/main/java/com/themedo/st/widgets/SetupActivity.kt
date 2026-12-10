package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.text.InputType
import android.widget.EditText
import java.util.concurrent.Executors

class SetupActivity : Activity() {
    private val worker = Executors.newSingleThreadExecutor()

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setResult(RESULT_CANCELED)
        val current = Connection.current(this)
        val incoming = intent.data?.takeIf { it.scheme == "stwidgets" && it.host == "connect" }?.getQueryParameter("api")
        val address = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            isSingleLine = true
            hint = "https://your-server.your-tailnet.ts.net"
            setText(incoming ?: current?.api.orEmpty())
        }
        val dialog = AlertDialog.Builder(this).setTitle("Connect S.T. widgets")
            .setMessage("Use the private Tailscale address of your S.T. console. You can also tap Connect Android widgets on the S.T. home page.")
            .setView(address).setPositiveButton("Connect", null).setNegativeButton("Cancel") { _, _ -> finish() }
            .setOnCancelListener { finish() }.show()
        val connect = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
        connect.setOnClickListener {
            val api = runCatching { origin(address.text.toString()) }.getOrElse {
                address.error = "Enter the full HTTPS address"; return@setOnClickListener
            }
            connect.isEnabled = false
            worker.execute {
                val result = runCatching {
                    val response = Connection(api, api).request("/api/widgets/connection")
                    require(origin(response.getString("api")) == api)
                    Connection(api, origin(response.getString("web"))).also { next ->
                        PushNotifications.changeConnection(this, next)
                    }
                }
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    result.onSuccess {
                        Kind.values().forEach { kind ->
                            Widgets.redraw(this, kind)
                            if (Widgets.ids(this, kind).isNotEmpty()) Updates.refresh(this, kind, afterWrite = true)
                        }
                        val key = AppWidgetManager.EXTRA_APPWIDGET_ID
                        val id = intent.getIntExtra(key, AppWidgetManager.INVALID_APPWIDGET_ID)
                        setResult(RESULT_OK, Intent().putExtra(key, id))
                        val configuringLamp = AppWidgetManager.getInstance(this).getAppWidgetInfo(id)?.provider?.className == LampWidget::class.java.name
                        if (!configuringLamp && !PushNotifications.ready(this)) startActivity(Intent(this, NotificationsActivity::class.java))
                        finish()
                    }.onFailure {
                        connect.isEnabled = true
                        address.error = "Check your Tailscale connection and S.T. address"
                    }
                }
            }
        }
    }
    override fun onDestroy() { worker.shutdownNow(); super.onDestroy() }
}
