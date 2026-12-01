package com.themedo.st.widgets

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.work.*
import org.json.JSONObject

class MobileModeWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
    companion object {
        private const val path = "/agents/api/medo/mobile"

        fun enqueue(context: Context, tapped: Boolean = false) {
            val connection = Connection.current(context) ?: return
            val prefs = preferences(context)
            val data = Data.Builder().putString("api", connection.api).putBoolean("tap", tapped)
            if (tapped && prefs.contains("mobile-revision")) {
                data.putLong("revision", prefs.getLong("mobile-revision", -1))
                    .putBoolean("desired", !prefs.getBoolean("mobile-enabled", false))
            }
            val work = OneTimeWorkRequest.Builder(MobileModeWorker::class.java).setInputData(data.build())
            if (tapped) work.setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            WorkManager.getInstance(context).enqueueUniqueWork("mobile-mode-${if (tapped) "tap" else "read"}",
                ExistingWorkPolicy.KEEP, work.build())
        }

        @Synchronized fun remember(context: Context, connection: Connection, value: JSONObject) {
            if (Connection.current(context) != connection) return
            val prefs = preferences(context)
            val revision = value.getLong("revision")
            if (revision < prefs.getLong("mobile-revision", -1)) return
            prefs.edit().putLong("mobile-revision", revision).putBoolean("mobile-enabled", value.getBoolean("enabled")).apply()
            Widgets.redraw(context, Kind.MOBILE)
        }
    }

    override fun doWork(): Result {
        val c = applicationContext
        val connection = Connection.current(c) ?: return Result.success()
        if (inputData.getString("api") != connection.api) return Result.success()
        val tap = inputData.getBoolean("tap", false)
        val revision = inputData.getLong("revision", -1)
        preferences(c).edit().putLong("attempt-MOBILE", System.currentTimeMillis()).apply()
        try {
            // An uninitialized tile first learns its state. A later tap targets the state the user saw.
            val value = if (tap && revision >= 0) connection.request(path, JSONObject()
                .put("revision", revision).put("enabled", inputData.getBoolean("desired", false)))
            else connection.request(path)
            remember(c, connection, value)
            if (tap) message(when {
                !value.getBoolean("enabled") -> "Mobile mode off"
                !value.optBoolean("phoneRegistered", true) -> "Mobile mode on. Tap Enable phone notifications in S.T. Home."
                else -> "Mobile mode on"
            })
        } catch (e: Exception) {
            // A stale tap or a lost response must never toggle twice.
            if (tap) {
                val current = runCatching { connection.request(path) }.getOrNull()
                if (current != null) remember(c, connection, current)
                message(when {
                    current == null -> "Couldn’t reach S.T. Check Tailscale."
                    current.getBoolean("enabled") -> "Mobile mode is on"
                    else -> "Mobile mode is off"
                })
            }
            return Result.failure()
        }
        return Result.success()
    }

    private fun message(text: String) {
        Handler(Looper.getMainLooper()).post { Toast.makeText(applicationContext, text, Toast.LENGTH_SHORT).show() }
    }
}
