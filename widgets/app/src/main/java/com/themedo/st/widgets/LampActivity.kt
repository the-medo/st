package com.themedo.st.widgets

import android.app.Activity
import android.app.AlertDialog
import android.appwidget.AppWidgetManager
import android.graphics.Color
import android.os.Bundle
import android.view.View
import android.widget.*
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import androidx.work.WorkInfo
import androidx.work.WorkManager
import org.json.JSONObject
import java.util.UUID

class LampActivity : Activity() {
    private var selected: String? = null
    private var pending: UUID? = null
    private var progress: LiveData<WorkInfo?>? = null
    private val finished = object : Observer<WorkInfo?> {
        override fun onChanged(info: WorkInfo?) {
            if (info?.state?.isFinished != true) return
            progress?.removeObserver(this)
            pending = null
            render()
        }
    }
    private fun dp(value: Int) = (resources.displayMetrics.density * value + .5f).toInt()
    private fun paired() = Connection.current(this)?.api == intent.data?.getQueryParameter("origin") &&
        intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, -1) in Widgets.ids(this, Kind.LAMP)

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        if (!paired()) { finish(); return }
        selected = state?.getString("selected")
        val previous = state?.getString("work")
        watch(if (previous == null) LampWorker.enqueue(this) else UUID.fromString(previous))
    }

    override fun onSaveInstanceState(out: Bundle) {
        super.onSaveInstanceState(out)
        out.putString("selected", selected)
        out.putString("work", pending?.toString())
    }

    private fun watch(id: UUID) {
        progress?.removeObserver(finished)
        pending = id
        render()
        progress = WorkManager.getInstance(this).getWorkInfoByIdLiveData(id)
        progress?.observeForever(finished)
    }

    private fun send(key: String, value: String) {
        if (pending != null || !paired()) return
        val slot = cachedLamp(this).indexOfFirst { it.value("id") == selected }
        if (slot >= 0) watch(LampWorker.enqueue(this, key, slot, selected, value))
    }

    private fun column() = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(20), dp(12), dp(20), dp(12))
        minimumWidth = dp(265)
    }

    private fun render() {
        if (!paired()) { finish(); return }
        val bulbs = cachedLamp(this)
        val index = bulbs.indexOfFirst { it.value("id") == selected }
        val bulb = bulbs.getOrNull(index)
        val controls = column()
        fun title(text: String) = controls.addView(TextView(this).apply { this.text = text; textSize = 21f })
        fun button(label: String, enabled: Boolean = true, action: () -> Unit) = controls.addView(Button(this).apply {
            text = label; isAllCaps = false; isEnabled = enabled; setOnClickListener { action() }
        })
        title(if (bulb == null) "Choose a bulb" else socketNames[index])
        if (bulb == null) {
            selected = null
            bulbs.forEachIndexed { i, item ->
                val state = if (item.optBoolean("available")) item.value("status") else "unavailable"
                button("${socketNames[i]} · $state") { selected = item.value("id"); render() }
            }
        } else {
            val enabled = pending == null && bulb.optBoolean("available")
            if (bulb.lampControl("power") != null) {
                val on = bulb.value("status") == "on"
                button(if (on) "Turn off" else "Turn on", enabled) { send("power", (!on).toString()) }
            }
            bulb.lampControl("brightness")?.let { control ->
                val label = TextView(this).apply {
                    text = if (control.isNull("value")) "Brightness · unknown" else "Brightness · ${control.getInt("value")}%"
                }
                controls.addView(label)
                controls.addView(SeekBar(this).apply {
                    contentDescription = "Brightness"; max = 100; progress = control.optInt("value", 0); isEnabled = enabled
                    var dragging = false
                    setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                        override fun onProgressChanged(view: SeekBar, level: Int, user: Boolean) {
                            if (user) {
                                label.text = "Brightness · $level%"
                                if (!dragging) send("brightness", level.toString())
                            }
                        }
                        override fun onStartTrackingTouch(view: SeekBar) { dragging = true }
                        override fun onStopTrackingTouch(view: SeekBar) { dragging = false; send("brightness", view.progress.toString()) }
                    })
                }, LinearLayout.LayoutParams(-1, dp(46)))
            }
            if (bulb.lampControl("color") != null) button("Colour…", enabled) { chooseColour(bulb) }
            bulb.lampControl("temperature")?.let { temp ->
                val kelvin = 2700.coerceIn(temp.getInt("min"), temp.getInt("max"))
                button("Warm white · $kelvin K", enabled) { send("temperature", kelvin.toString()) }
            }
            button("Other bulbs") { selected = null; render() }
        }
        val error = preferences(this).getString("error-LAMP", null)
        if (pending != null || error != null) {
            controls.addView(TextView(this).apply { text = if (pending != null) "Updating…" else error })
            if (pending == null) button("Retry") { watch(LampWorker.enqueue(this)) }
        }
        button("Close") { finish() }
        setContentView(ScrollView(this).apply { addView(controls) })
    }

    private fun chooseColour(bulb: JSONObject) {
        val color = runCatching { Color.parseColor(bulb.value("displayColor")) }.getOrDefault(Color.WHITE)
        val rgb = intArrayOf(Color.red(color), Color.green(color), Color.blue(color))
        val fields = column()
        val sample = View(this)
        fun update() = sample.setBackgroundColor(Color.rgb(rgb[0], rgb[1], rgb[2]))
        update()
        fields.addView(sample, LinearLayout.LayoutParams(-1, dp(30)))
        listOf("Red", "Green", "Blue").forEachIndexed { i, channel ->
            fields.addView(TextView(this).apply { text = channel })
            fields.addView(SeekBar(this).apply {
                contentDescription = channel; max = 255; progress = rgb[i]
                setOnSeekBarChangeListener(object : SeekBar.OnSeekBarChangeListener {
                    override fun onProgressChanged(view: SeekBar, level: Int, user: Boolean) { rgb[i] = level; update() }
                    override fun onStartTrackingTouch(view: SeekBar) {}
                    override fun onStopTrackingTouch(view: SeekBar) {}
                })
            })
        }
        AlertDialog.Builder(this).setTitle("Bulb colour").setView(fields).setNegativeButton("Cancel", null)
            .setPositiveButton("Apply") { _, _ -> send("color", "#%02x%02x%02x".format(rgb[0], rgb[1], rgb[2])) }.show()
    }

    override fun onDestroy() { progress?.removeObserver(finished); super.onDestroy() }
}
