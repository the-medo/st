package com.themedo.st.widgets

import android.content.Context
import android.content.res.ColorStateList
import android.text.format.DateFormat
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.text.NumberFormat
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt

object UsageRows {
    val page = Kind.USAGE.page + "?compose=1"
    private enum class Provider(val cli: String, val title: String, val icon: Int) {
        CODEX("codex", "Codex", R.drawable.usage_codex),
        CLAUDE("claude", "Claude", R.drawable.usage_claude),
        ANTIGRAVITY("agy", "Antigravity", R.drawable.usage_antigravity)
    }
    private val labels = mapOf("session" to "Session", "week" to "Weekly", "day" to "Daily", "month" to "Monthly")

    fun feed(options: JSONObject, report: JSONObject): JSONObject {
        val choices = options.getJSONArray("providers").objects().associateBy { it.value("id") }
        val accounts = report.getJSONArray("providers").objects()
        val rows = JSONArray()
        for (provider in Provider.entries) {
            val cli = provider.cli
            val choice = choices[cli]
            val id = if (cli == "agy") "antigravity" else cli
            val candidates = accounts.filter { it.value("id") == id }
            val key = choice?.value("usageKey").orEmpty()
            // Match New conversation's launch account. Antigravity can identify a single local sign-in.
            val account = when {
                key.isNotEmpty() -> candidates.firstOrNull { it.value("key") == key }
                cli == "agy" && choice != null -> candidates.filterNot { it.value("key").startsWith("antigravity:cliproxy:") }.singleOrNull()
                else -> null
            }
            val windows = account?.getJSONArray("windows")?.objects().orEmpty().filter {
                val kind = it.value("kind")
                kind in labels && it.optDouble("used_percent") in 0.0..100.0 &&
                    !(cli == "agy" && (kind == "week" || kind == "session") && it.value("scope") == "Other models")
            }.sortedWith(compareBy({ it.value("scope") }, { if (it.value("kind") == "session") 0 else 1 }))
            val row = JSONObject().put("provider", provider.title).put("windows", JSONArray(windows))
                .put("resets", account?.optJSONObject("resets"))
                .put("checked_at", account?.value("checked_at"))
            if (cli != "claude") row.put("credits", account?.optJSONObject("credits"))
            val note = when {
                account == null -> "No usage reported"
                account.value("problem") == "expired" -> "Usage access needs refreshing"
                account.value("problem") == "rate_limited" -> "Provider rate limited"
                account.value("problem").isNotEmpty() -> "Provider unavailable"
                account.optJSONObject("recorded")?.optBoolean("stale") == true -> "Older reading"
                windows.isEmpty() && !row.has("resets") && !row.has("credits") -> "No limits reported"
                else -> ""
            }
            rows.put(row.put("note", note))
        }
        return JSONObject().put("rows", rows)
    }

    fun render(c: Context, item: JSONObject, period: UsagePeriod): RemoteViews {
        val locale = Locale.getDefault()
        val pattern = DateFormat.getBestDateTimePattern(locale, if (DateFormat.is24HourFormat(c)) "MMMdHm" else "MMMdhm")
        val dates = DateTimeFormatter.ofPattern(pattern, locale).withZone(ZoneId.systemDefault())
        fun date(value: String) = instant(value)?.let(dates::format)
        val view = RemoteViews(c.packageName, R.layout.usage_provider)
        val name = item.value("provider")
        val icon = Provider.entries.firstOrNull { it.title == name }?.icon ?: 0
        view.setImageViewResource(R.id.usage_icon, icon)
        view.setContentDescription(R.id.usage_icon, name)
        val windows = item.getJSONArray("windows").objects().filter { it.value("kind") == period.kind }
        val note = item.value("note").ifBlank {
            if (windows.isEmpty()) "No ${period.label.lowercase()} limit reported" else ""
        }
        val lastRead = date(item.value("checked_at"))?.let { " · Last read $it" }.orEmpty()
        view.setTextViewText(R.id.usage_note, note + lastRead)
        view.setViewVisibility(R.id.usage_note, if (note.isEmpty()) View.GONE else View.VISIBLE)
        val now = Instant.now()
        view.removeAllViews(R.id.usage_windows)
        for (window in windows) view.addView(R.id.usage_windows, meter(c, window, dates, now))
        val extra = buildList {
            item.optJSONObject("resets")?.let { resets ->
                val expiry = instant(resets.value("expires_at"))
                // Only the soonest expiry is reported. After it passes, the remaining count is unknown.
                if (expiry != null && !expiry.isAfter(now)) add("Limit resets · Awaiting update")
                else {
                    val whenDue = expiry?.let { " · Next expiry ${dates.format(it)}" }.orEmpty()
                    add("Limit resets · ${resets.getInt("available")} left$whenDue")
                }
            }
            item.optJSONObject("credits")?.takeIf { it.value("kind") == "balance" }?.let { credits ->
                val balance = when {
                    credits.optBoolean("unlimited") -> "Unlimited"
                    credits.isNull("balance") -> "Available"
                    else -> NumberFormat.getNumberInstance(locale).format(credits.getDouble("balance"))
                }
                add("Credits · $balance")
            }
        }
        view.setTextViewText(R.id.usage_extra, extra.joinToString("\n"))
        view.setViewVisibility(R.id.usage_extra, if (extra.isEmpty()) View.GONE else View.VISIBLE)
        return view
    }

    private fun instant(value: String): Instant? = runCatching { Instant.parse(value) }.getOrNull()

    private fun meter(c: Context, window: JSONObject, dates: DateTimeFormatter, now: Instant): RemoteViews {
        val label = listOf(labels.getValue(window.value("kind")), window.value("scope")).filter { it.isNotEmpty() }.joinToString(" · ")
        val left = (1000 - (window.getDouble("used_percent") * 10).roundToInt()) / 10.0
        val percent = NumberFormat.getPercentInstance().apply { maximumFractionDigits = 1 }.format(left / 100)
        val reset = instant(window.value("resets_at"))
        val elapsed = reset != null && !reset.isAfter(now)
        val time = when {
            elapsed -> "Awaiting update"
            reset != null -> "Resets ${dates.format(reset)}"
            else -> ""
        }
        val color = when {
            left <= 5 -> 0xfff39384.toInt()
            left <= 20 -> 0xffffc079.toInt()
            else -> 0xff8bd5b5.toInt()
        }
        return RemoteViews(c.packageName, R.layout.usage_meter).apply {
            val scope = window.value("scope")
            setTextViewText(R.id.usage_limit, scope)
            setViewVisibility(R.id.usage_limit, if (scope.isEmpty()) View.GONE else View.VISIBLE)
            setTextViewText(R.id.usage_percent, if (elapsed) "—" else percent)
            setProgressBar(R.id.usage_bar, 1000, (left * 10).roundToInt(), false)
            setColorStateList(R.id.usage_bar, "setProgressTintList", ColorStateList.valueOf(color))
            setViewVisibility(R.id.usage_bar, if (elapsed) View.INVISIBLE else View.VISIBLE)
            setTextViewText(R.id.usage_reset, time)
            setContentDescription(R.id.usage_meter, listOf(label, if (elapsed) "" else "$percent left", time)
                .filter { it.isNotEmpty() }.joinToString(", "))
        }
    }
}
