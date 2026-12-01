package com.themedo.st.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.ImageDecoder
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.StyleSpan
import android.util.Base64
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.nio.ByteBuffer
import kotlin.math.roundToInt

object AgentRows {
    private val iconName = Regex("[0-9a-f]{64}\\.(png|jpg|webp)")
    private const val maxImageBytes = 512 * 1024
    private const val thumbnailSize = 64

    // The catalog uses content-addressed filenames. Keep thumbnails for just the displayed rows
    // in the same preference as the feed, so a launcher redraw also works offline.
    fun loadIcons(connection: Connection, feed: JSONObject, previous: JSONObject?) {
        val icons = JSONObject()
        val rows = feed.getJSONArray("rows")
        val names = (0 until rows.length()).mapNotNull { rows.getJSONObject(it).optJSONObject("appearance")?.value("image") }
            .filter { iconName.matches(it) }.distinct()
        for (name in names) {
            val encoded = previous?.value(name)?.takeIf { it.isNotEmpty() } ?: try {
                thumbnail(connection, name)
            } catch (_: IOException) {
                null // The row still renders with its project text or folder symbol.
            }
            if (encoded != null) icons.put(name, encoded)
        }
        feed.put("icons", icons)
    }

    private fun thumbnail(connection: Connection, name: String): String? {
        val http = connection.open("/agents/api/medo/icon?name=" + name, "image/*")
        val bytes = try {
            if (http.responseCode != 200 || http.contentLength > maxImageBytes) return null
            http.inputStream.use { input ->
                val out = ByteArrayOutputStream()
                val buffer = ByteArray(8192)
                while (true) {
                    val count = input.read(buffer)
                    if (count < 0) break
                    if (out.size() + count > maxImageBytes) return null
                    out.write(buffer, 0, count)
                }
                out.toByteArray()
            }
        } finally { http.disconnect() }
        if (bytes.isEmpty()) return null
        val image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(ByteBuffer.wrap(bytes))) { decoder, info, _ ->
            val scale = thumbnailSize.toDouble() / maxOf(info.size.width, info.size.height)
            decoder.setTargetSize((info.size.width * scale).roundToInt().coerceAtLeast(1),
                (info.size.height * scale).roundToInt().coerceAtLeast(1))
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        }
        val output = ByteArrayOutputStream()
        image.compress(Bitmap.CompressFormat.PNG, 100, output)
        return Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP)
    }

    fun bitmaps(icons: JSONObject?): Map<String, Bitmap> {
        if (icons == null) return emptyMap()
        return buildMap {
            for (name in icons.keys()) {
                val bytes = Base64.decode(icons.getString(name), Base64.DEFAULT)
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.let { put(name, it) }
            }
        }
    }

    fun render(context: Context, item: JSONObject, images: Map<String, Bitmap>): RemoteViews {
        val row = RemoteViews(context.packageName, R.layout.agent_row)
        val state = item.value("detail")
        val title = SpannableString(item.value("title"))
        if (state == "Unread") title.setSpan(StyleSpan(Typeface.BOLD), 0, title.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        row.setTextViewText(R.id.item_title, title)
        row.setTextColor(R.id.item_title, when (state) {
            "Needs input" -> 0xFFFFAA67.toInt()
            "Working" -> 0xFF80B9FF.toInt()
            else -> Color.WHITE
        })
        val style = item.optJSONObject("appearance")
        val bitmap = images[style?.value("image")]
        val text = style?.value("iconText").orEmpty()
        val showText = bitmap == null && text.isNotBlank()
        row.setViewVisibility(R.id.project_text, if (showText) View.VISIBLE else View.GONE)
        row.setViewVisibility(R.id.project_image, if (showText) View.GONE else View.VISIBLE)
        if (bitmap != null) row.setImageViewBitmap(R.id.project_image, bitmap)
        else row.setImageViewResource(R.id.project_image, R.drawable.project_folder)
        if (showText) {
            row.setTextViewText(R.id.project_text, text)
            row.setTextColor(R.id.project_text, runCatching { Color.parseColor(style?.value("iconColor")) }.getOrDefault(Color.WHITE))
        }
        row.setContentDescription(R.id.open, listOf(item.value("projectName"), title.toString(), state)
            .filter { it.isNotBlank() }.joinToString(", "))
        return row
    }
}
