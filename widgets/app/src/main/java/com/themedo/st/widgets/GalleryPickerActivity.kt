package com.themedo.st.widgets

import android.app.Activity
import android.appwidget.AppWidgetManager
import android.graphics.Bitmap
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Bundle
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.*
import java.util.concurrent.Executors

class GalleryPickerActivity : Activity() {
    private data class Photo(val id: String, val name: String, val encoded: String?, val thumbnail: Bitmap?)
    private val reader = Executors.newSingleThreadExecutor()
    private val pages = arrayListOf("")
    private var next: String? = null
    private var widget = AppWidgetManager.INVALID_APPWIDGET_ID
    private lateinit var connection: Connection
    private lateinit var grid: LinearLayout
    private lateinit var status: TextView
    private lateinit var previous: Button
    private lateinit var more: Button
    private lateinit var retry: Button

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        widget = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val current = Connection.current(this)
        if (current == null || current.api != intent.data?.getQueryParameter("origin") || !GalleryWidget.present(this, widget)) {
            finish()
            return
        }
        connection = current
        state?.getStringArrayList("pages")?.takeIf { it.isNotEmpty() }?.let { pages.clear(); pages.addAll(it) }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(16), dp(12), dp(16), dp(12))
            setBackgroundColor(0xff211f20.toInt())
            setOnApplyWindowInsetsListener { view, insets ->
                val bars = insets.getInsets(android.view.WindowInsets.Type.systemBars() or android.view.WindowInsets.Type.displayCutout())
                view.setPadding(dp(16) + bars.left, dp(12) + bars.top, dp(16) + bars.right, dp(12) + bars.bottom)
                insets
            }
        }
        setContentView(root)
        val header = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }
        root.addView(header)
        header.addView(text("Faceplate album", 22).apply { setTypeface(typeface, Typeface.BOLD) },
            LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(button("Close") { finish() })
        val pin = GalleryWidget.pinned(this, widget)
        root.addView(button(if (pin == null) "Shuffle · show another photo" else "Switch to shuffle") { choose(null) })
        status = text("", 15).apply {
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            setPadding(0, dp(10), 0, dp(10))
        }
        root.addView(status)
        retry = button("Retry") { loadPage() }
        root.addView(retry)
        grid = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(ScrollView(this).apply { addView(grid) }, LinearLayout.LayoutParams(-1, 0, 1f))
        val nav = LinearLayout(this).apply { gravity = Gravity.CENTER }
        previous = button("Previous") { pages.removeAt(pages.lastIndex); loadPage() }
        more = button("Next") { next?.let { pages.add(it); loadPage() } }
        nav.addView(previous)
        nav.addView(more)
        root.addView(nav)
        loadPage()
    }

    private fun loadPage() {
        val cursor = pages.last()
        next = null
        grid.removeAllViews()
        previous.visibility = if (pages.size > 1) View.VISIBLE else View.GONE
        previous.isEnabled = false
        more.visibility = View.GONE
        retry.visibility = View.GONE
        status.text = "Loading photos…"
        reader.execute {
            val result = runCatching {
                val path = GALLERY_PATH + "/photos" + if (cursor.isEmpty()) "" else "?cursor=" + Uri.encode(cursor)
                val page = connection.request(path, readTimeoutMs = 35_000)
                val items = page.getJSONArray("items").objects().map {
                    val encoded = it.value("data").ifEmpty { null }
                    Photo(it.getString("id"), it.value("name").ifBlank { "Photo" }, encoded,
                        encoded?.let { bytes -> runCatching { galleryBitmap(bytes, 360) }.getOrNull() })
                }
                items to page.value("nextCursor").takeIf { it.isNotBlank() && it !in pages }
            }
            runOnUiThread {
                if (isFinishing || isDestroyed) return@runOnUiThread
                if (connection != Connection.current(this) || !GalleryWidget.present(this, widget)) {
                    finish()
                    return@runOnUiThread
                }
                previous.isEnabled = true
                result.onSuccess { (items, nextPage) ->
                    next = nextPage
                    more.visibility = if (next == null) View.GONE else View.VISIBLE
                    status.text = if (items.isEmpty() && next == null && pages.size == 1) "Add photos to the Faceplate album in Immich."
                                  else "Choose a photo to keep on this widget."
                    for (pair in items.chunked(2)) {
                        val row = LinearLayout(this).apply { isBaselineAligned = false }
                        grid.addView(row)
                        pair.forEach { row.addView(tile(it), column()) }
                        if (pair.size == 1) row.addView(View(this), column())
                    }
                    (grid.parent as ScrollView).scrollTo(0, 0)
                }.onFailure {
                    status.text = if (it is HttpFailure && it.status in 401..403) "Owner sign-in required."
                                  else "Couldn’t load the album. Check your S.T. connection."
                    retry.visibility = View.VISIBLE
                }
            }
        }
    }

    private fun tile(photo: Photo): View {
        val selected = GalleryWidget.pinned(this, widget) == photo.id
        val tile = FrameLayout(this).apply {
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(0xff3d3837.toInt())
            }
            clipToOutline = true
            isFocusable = true
            contentDescription = if (selected) "${photo.name}, pinned" else photo.name
            setOnClickListener { choose(photo) }
        }
        photo.thumbnail?.let {
            tile.addView(ImageView(this).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
                setImageBitmap(it)
            }, FrameLayout.LayoutParams(-1, -1))
        }
        tile.addView(text(if (selected) "✓  ${photo.name}" else photo.name, 12).apply {
            isSingleLine = true
            ellipsize = TextUtils.TruncateAt.END
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            setPadding(dp(8), dp(5), dp(8), dp(5))
            setBackgroundColor(0xaa151415.toInt())
        }, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM))
        return tile
    }

    private fun choose(photo: Photo?) {
        GalleryWidget.choose(this, widget, connection, photo?.id, photo?.encoded?.takeIf { photo.thumbnail != null })
        finish()
    }

    private fun column() = LinearLayout.LayoutParams(0, dp(126), 1f).apply { setMargins(dp(3), dp(3), dp(3), dp(3)) }
    private fun dp(value: Int) = (value * resources.displayMetrics.density + 0.5f).toInt()
    private fun text(label: String, size: Int) = TextView(this).apply {
        text = label; textSize = size.toFloat(); setTextColor(0xfffaf4eb.toInt())
    }
    private fun button(label: String, action: () -> Unit) = Button(this).apply {
        text = label; isAllCaps = false; setOnClickListener { action() }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        outState.putStringArrayList("pages", pages)
    }
    override fun onDestroy() { reader.shutdownNow(); super.onDestroy() }
}
