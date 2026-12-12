package com.themedo.st.widgets

import android.app.AlertDialog
import android.content.*
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.IBinder
import android.view.*
import android.widget.*
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.content.ContextCompat
import java.util.concurrent.Executors

/**
 * Native companion to S.T.'s Books page. The service owns playback even when this activity is gone.
 */
class BooksActivity : ComponentActivity() {
    private val worker = Executors.newFixedThreadPool(3)
    private var service: BookService? = null
    private var store: BookStore? = null
    private lateinit var screen: LinearLayout
    private var books = emptyList<AudioBook>()
    private var selection = 0
    private var showPlayer = false
    private var launching = false
    private var offline = false
    private var libraryReady = false
    private var lastId: String? = null
    private var updateControls: (() -> Unit)? = null
    private var question: AlertDialog? = null
    private var load = 0
    private val light = Color.rgb(244, 247, 252)
    private val muted = Color.rgb(175, 190, 209)
    private val mint = Color.rgb(145, 229, 199)
    private val blue = Color.rgb(195, 225, 255)
    private val ink = Color.rgb(13, 17, 23)
    private val warm = Color.rgb(255, 205, 158)

    private val binding =
        object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName, binder: IBinder) {
                val s = (binder as BookService.Local).service
                service = s
                s.onChange = { changed() }
                if (intent.action == OPEN_BOOK && s.book != null) showPlayer = true
                changed()
                render()
            }

            override fun onServiceDisconnected(name: ComponentName) {
                service = null
                showPlayer = false
                render()
            }
        }
    private val downloads =
        object : BroadcastReceiver() {
            override fun onReceive(c: Context, intent: Intent) {
                toast(intent.getStringExtra("message").orEmpty())
                refresh()
            }
        }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        onBackPressedDispatcher.addCallback(this, collapse)
        screen = column()
        screen.setOnApplyWindowInsetsListener { v, insets ->
            val i =
                insets.getInsets(
                    WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()
                )
            v.setPadding(i.left, i.top, i.right, i.bottom)
            insets
        }
        setContentView(screen)
        showPlayer = state?.getBoolean("player") == true
        selection = state?.getInt("selection") ?: 0
        ContextCompat.registerReceiver(
            this,
            downloads,
            IntentFilter(BookDownload.DOWNLOADED),
            ContextCompat.RECEIVER_NOT_EXPORTED,
        )
    }

    override fun onStart() {
        super.onStart()
        bindService(Intent(this, BookService::class.java), binding, BIND_AUTO_CREATE)
        refresh()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        showPlayer = service?.book != null
        if (store?.connection != Connection.current(this)) {
            service?.stopPlayer()
            refresh()
        } else render()
        changed()
    }

    override fun onSaveInstanceState(state: Bundle) {
        state.putBoolean("player", showPlayer)
        state.putInt("selection", selection)
        super.onSaveInstanceState(state)
    }

    override fun onStop() {
        service?.onChange = null
        unbindService(binding)
        service = null
        super.onStop()
    }

    override fun onDestroy() {
        worker.shutdownNow()
        unregisterReceiver(downloads)
        super.onDestroy()
    }

    private val collapse =
        object : OnBackPressedCallback(false) {
            override fun handleOnBackPressed() {
                showPlayer = false
                render()
            }
        }

    private fun refresh() {
        val token = ++load
        val connection = Connection.current(this)
        if (store?.connection != connection) books = emptyList()
        val repo = connection?.let { BookStore(this, it) }
        store = repo
        render()
        if (repo == null) return
        worker.execute {
            val result = runCatching { repo.library(true) }
            val list = result.getOrElse { repo.library(false) }
            val first = list.firstOrNull { !it.place.finished } ?: list.firstOrNull()
            if (result.isSuccess && first != null && repo.detail(first.id) == null) {
                runCatching { repo.prime(first.id) }
            }
            runOnUiThread {
                if (token == load && !isDestroyed) {
                    libraryReady = true
                    offline = result.isFailure
                    books = list
                    render()
                }
            }
        }
    }

    private fun changed() {
        val s = service ?: return
        if (isDestroyed || isFinishing) return
        val d = s.decision
        if (d != null && question == null && !s.checking) {
            launching = false
            val remote = d.remote
            val prompt =
                AlertDialog.Builder(this)
                    .setTitle(
                        if (remote == null) "Couldn’t check your place" else "Two saved positions"
                    )
                    .setMessage(
                        if (remote == null)
                            "Audiobookshelf is unreachable. Another device may have a newer position.\n\nOn this phone · ${stamp(d.local)}"
                        else
                            "Audiobookshelf · ${stamp(remote.place.seconds)}\nOn this phone · ${stamp(d.local)}\n\nWhere should playback start?"
                    )
                    .setPositiveButton(if (remote == null) "Retry" else "Audiobookshelf") { _, _ ->
                        start(d.id, remote?.place?.seconds)
                    }
                    .setNeutralButton(if (remote == null) "Play offline" else "This phone") { _, _
                        ->
                        if (remote == null) {
                            launching = true
                            s.chooseOffline()
                        } else start(d.id, d.local)
                    }
                    .setNegativeButton("Cancel") { _, _ -> s.cancelDecision() }
                    .setOnCancelListener { s.cancelDecision() }
                    .create()
            question = prompt
            prompt.setOnDismissListener { question = null }
            prompt.show()
        }
        if (launching && !s.checking && d == null) {
            launching = false
            if (s.book != null && s.playing) showPlayer = true
            else if (s.message.isNotBlank()) toast(s.message)
            render()
        } else if (lastId != s.book?.id) render()
        updateControls?.invoke()
    }

    private fun start(id: String, at: Double? = null) {
        val s = service ?: return
        if (s.checking) return
        launching = true
        s.command(PLAY_BOOK, id, at)
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()

    private fun dp(n: Int) = (n * resources.displayMetrics.density + .5f).toInt()

    private fun column() = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }

    private fun row() = LinearLayout(this).apply { gravity = Gravity.CENTER_VERTICAL }

    private fun View.pad(x: Int, y: Int = x) = setPadding(dp(x), dp(y), dp(x), dp(y))

    private fun box(radius: Int, vararg colors: Int) =
        GradientDrawable(GradientDrawable.Orientation.TL_BR, colors).apply {
            cornerRadius = dp(radius).toFloat()
        }

    private fun width(n: Int) = LinearLayout.LayoutParams(dp(n), -2)

    private fun grow() = LinearLayout.LayoutParams(0, -2, 1f)

    private fun fill() = LinearLayout.LayoutParams(-1, 0, 1f)

    private fun LinearLayout.gap(height: Int) = addView(Space(this@BooksActivity), 1, dp(height))

    private fun text(label: String, size: Int = 15, color: Int = light, bold: Boolean = false) =
        TextView(this).apply {
            text = label
            textSize = size.toFloat()
            setTextColor(color)
            if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            includeFontPadding = false
        }

    private fun button(label: String, color: Int = blue, fn: () -> Unit) =
        text(label, 15, color, true).apply {
            gravity = Gravity.CENTER
            minHeight = dp(44)
            pad(8, 5)
            setOnClickListener { fn() }
        }

    private fun action(label: String, fn: () -> Unit) =
        button(label, ink, fn).apply {
            background = box(25, blue, Color.rgb(164, 205, 251))
            minHeight = dp(48)
        }

    private fun artwork(b: AudioBook, edge: Int, cached: Bitmap? = null): ImageView {
        val image =
            ImageView(this).apply {
                layoutParams = LinearLayout.LayoutParams(dp(edge), dp(edge))
                background = box(10, Color.rgb(31, 43, 60), Color.rgb(29, 35, 50))
                clipToOutline = true
                scaleType = ImageView.ScaleType.CENTER_CROP
                contentDescription = b.title
            }
        val repo = store ?: return image
        if (cached != null) image.setImageBitmap(cached)
        else
            worker.execute {
                val bitmap = repo.cover(b.id, !offline, if (edge < 100) 3 else 1)
                runOnUiThread { if (!isDestroyed && bitmap != null) image.setImageBitmap(bitmap) }
            }
        return image
    }

    private fun bar(seconds: Double, b: AudioBook) =
        ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            progressTintList = android.content.res.ColorStateList.valueOf(blue)
            max = 1000
            progress = (1000 * seconds / b.duration).toInt()
        }

    private fun render() {
        if (isDestroyed || isFinishing) return
        screen.removeAllViews()
        screen.setBackgroundColor(ink)
        updateControls = null
        val s = service
        val current = s?.book
        if (current == null && s != null && !s.checking) showPlayer = false
        collapse.isEnabled = showPlayer && current != null
        lastId = current?.id
        if (showPlayer && s != null && current != null) {
            player(s, current)
            return
        }
        val head =
            row().apply {
                pad(18, 9)
                addView(
                    ImageView(context).also { it.setImageResource(R.drawable.seam) },
                    dp(32),
                    dp(32),
                )
                addView(text(" Books", 30, light, true), grow())
                addView(button("Refresh") { refresh() })
            }
        screen.addView(head)
        val repo = store
        if (repo == null) {
            screen.addView(
                action("Connect to S.T.") { startActivity(Intent(this, SetupActivity::class.java)) }
            )
            return
        }
        val tabs = row().apply { pad(10, 0) }
        listOf("Listen now", "Library", "Downloads").forEachIndexed { index, label ->
            tabs.addView(
                button(label, if (index == selection) blue else muted) {
                        selection = index
                        render()
                    }
                    .apply {
                        if (index == selection)
                            background = box(14, 0xff192a41.toInt(), 0xff152337.toInt())
                    },
                grow(),
            )
        }
        screen.addView(tabs)
        val body = column().apply { pad(18, 16) }
        screen.addView(ScrollView(this).apply { addView(body) }, fill())
        if (offline)
            body.addView(text("Offline · Showing saved titles", 14, warm).apply { pad(0, 8) })
        if (books.isEmpty())
            body.addView(
                text(
                    if (offline) "Connect to S.T. and tap Refresh."
                    else if (libraryReady) "No audiobooks found." else "Opening your library…",
                    15,
                    muted,
                )
            )
        val featured = current ?: books.firstOrNull { !it.place.finished } ?: books.firstOrNull()
        if (selection == 0 && featured != null) {
            val b = featured
            val card =
                column().apply {
                    background = box(20, 0xff314966.toInt(), 0xff141e30.toInt())
                    pad(17)
                }
            val info = row()
            info.addView(artwork(b, 103, s?.cover))
            val labels = column().apply { setPadding(dp(15), 0, 0, 0) }
            val status = text("", 12, mint)
            labels.addView(status)
            labels.gap(7)
            labels.addView(text(b.title, 20, light, true).apply { maxLines = 3 })
            labels.gap(4)
            labels.addView(text(b.author, 14, muted))
            val detail = repo.detail(b.id)
            val newest = books.firstOrNull { it.id == b.id }?.place
            val chapter = text("", 13)
            labels.gap(7)
            labels.addView(chapter)
            info.addView(labels, grow())
            info.setOnClickListener { details(b) }
            card.addView(info)
            card.gap(12)
            val progress = bar(0.0, b)
            card.addView(progress, -1, dp(9))
            val stats = text("", 13, muted)
            card.addView(stats.apply { pad(0, 7) })
            val play =
                action("") {
                    if (s?.playing == true) {
                        showPlayer = true
                        render()
                    } else start(b.id)
                }
            card.addView(play, -1, dp(47))
            updateControls = {
                val newer =
                    current != null &&
                        !s.playing &&
                        !offline &&
                        newest != null &&
                        newest.updated > (detail?.place?.updated ?: current.place.updated) &&
                        repo.pending(b.id) == null
                val seconds =
                    when {
                        newer -> newest!!.seconds
                        current != null -> s.position
                        else -> repo.pending(b.id)?.seconds ?: b.place.seconds
                    }
                status.text =
                    when {
                        s?.checking == true -> "Checking your place…"
                        newer -> "✓  Saved on Audiobookshelf"
                        current != null -> s.message
                        repo.pending(b.id) != null -> "Sync pending"
                        offline -> "On this phone"
                        b.place.updated > 0 -> "✓  Saved on Audiobookshelf"
                        else -> "Ready to listen"
                    }
                chapter.text =
                    detail?.chapter(seconds) ?: if (repo.downloaded(b)) "Downloaded" else b.narrator
                progress.progress = (seconds / b.duration * 1000).toInt()
                val left = (b.duration - seconds).toLong().coerceAtLeast(0)
                stats.text =
                    "${kotlin.math.round(seconds*100/b.duration).toInt()}% complete   ·   ${left/3600}h ${left/60%60}m left"
                play.text =
                    when {
                        s?.checking == true -> "Checking…"
                        s?.playing == true -> "Now playing   ›"
                        seconds > 0 && !b.place.finished -> "▶   Resume at ${stamp(seconds)}"
                        else -> "▶   Play"
                    }
            }
            updateControls?.invoke()
            body.addView(card)
            val progressBooks =
                books.filter { it.id != b.id && it.place.seconds > 0 && !it.place.finished }
            if (progressBooks.isNotEmpty()) shelf(body, "In progress", progressBooks)
            val distinct = books.distinctBy { it.title to it.author }
            shelf(body, "On your shelf", distinct.filter { it.id != b.id && it !in progressBooks })
            if (books.size > 3)
                shelf(
                    body,
                    "Recently added",
                    distinct.sortedByDescending { it.data.optLong("added") }.take(5),
                )
        } else {
            val entries = if (selection == 2) books.filter { repo.downloaded(it) } else books
            if (selection == 2 && entries.isEmpty())
                body.addView(text("Open a book and tap Download to listen offline.", 15, muted))
            for (b in entries) {
                val line =
                    row().apply {
                        pad(0, 9)
                        setOnClickListener { details(b) }
                    }
                line.addView(artwork(b, 68))
                line.addView(
                    column().apply {
                        pad(14, 0)
                        addView(text(b.title, 16, light, true))
                        gap(5)
                        addView(
                            text(
                                b.author + if (repo.downloaded(b)) "   ·   Downloaded" else "",
                                13,
                                muted,
                            )
                        )
                    },
                    grow(),
                )
                body.addView(line)
            }
        }
        if (current != null) {
            val mini =
                row().apply {
                    setBackgroundColor(0xff192432.toInt())
                    pad(15, 9)
                }
            mini.addView(artwork(current, 44, s.cover))
            mini.addView(
                text(current.title, 15, light, true).apply {
                    pad(12, 0)
                    maxLines = 2
                },
                grow(),
            )
            mini.setOnClickListener {
                showPlayer = true
                render()
            }
            val toggle = button("") { if (s.playing) s.pause() else start(current.id) }
            mini.addView(toggle)
            screen.addView(mini)
            val previous = updateControls
            updateControls = {
                previous?.invoke()
                toggle.text = if (s.playing) "Pause" else "Play"
            }
            updateControls?.invoke()
        }
    }

    private fun shelf(body: LinearLayout, label: String, list: List<AudioBook>) {
        if (list.isEmpty()) return
        body.gap(22)
        body.addView(text(label, 21, light, true))
        body.gap(13)
        val line = row().apply { gravity = Gravity.TOP }
        for (b in list) {
            val tile = column().apply { setOnClickListener { details(b) } }
            tile.addView(artwork(b, 140))
            tile.gap(9)
            tile.addView(text(b.title, 14, light, true).apply { maxLines = 2 })
            tile.gap(3)
            tile.addView(text(b.author, 12, muted))
            line.addView(tile, width(140).apply { marginEnd = dp(14) })
        }
        body.addView(
            HorizontalScrollView(this).apply {
                isHorizontalScrollBarEnabled = false
                addView(line)
            }
        )
    }

    private fun details(b: AudioBook) {
        val repo = store ?: return
        val body = column().apply { pad(22, 16) }
        val dialog =
            AlertDialog.Builder(this).setView(ScrollView(this).apply { addView(body) }).create()
        body.addView(
            artwork(b, 168).apply {
                (layoutParams as LinearLayout.LayoutParams).gravity = Gravity.CENTER_HORIZONTAL
            }
        )
        body.gap(16)
        body.addView(text(b.title, 22, light, true))
        body.gap(6)
        body.addView(
            text(
                listOf(b.author, b.narrator).filter { it.isNotBlank() }.joinToString(" · "),
                15,
                muted,
            )
        )
        body.gap(14)
        body.addView(
            action("▶   Play") {
                dialog.dismiss()
                start(b.id)
            }
        )
        if (service?.book?.id == b.id) {
            body.addView(
                button("Close player") {
                    service?.stopPlayer()
                    dialog.dismiss()
                    showPlayer = false
                    render()
                }
            )
        }
        if (repo.downloaded(b)) {
            body.addView(
                button("Remove download", warm) {
                    if (service?.book?.id == b.id) {
                        toast("Close this book before removing its download.")
                        return@button
                    }
                    AlertDialog.Builder(this)
                        .setTitle("Remove download?")
                        .setMessage(
                            "Your listening position and the original on the NAS will stay saved."
                        )
                        .setNegativeButton("Cancel", null)
                        .setPositiveButton("Remove") { _, _ ->
                            repo.remove(b)
                            dialog.dismiss()
                            render()
                        }
                        .show()
                }
            )
        } else
            body.addView(
                button("Download") {
                    startForegroundService(
                        Intent(this, BookDownload::class.java).putExtra("id", b.id)
                    )
                    toast("Downloading ${b.title}")
                    dialog.dismiss()
                }
            )
        dialog.show()
    }

    private fun player(s: BookService, b: AudioBook) {
        val body =
            column().apply {
                gravity = Gravity.CENTER_HORIZONTAL
                pad(24, 12)
            }
        val picture = s.cover
        val tone =
            picture?.let {
                val color = Bitmap.createScaledBitmap(it, 1, 1, true).getPixel(0, 0)
                Color.rgb(
                    Color.red(color) / 2 + 16,
                    Color.green(color) / 2 + 16,
                    Color.blue(color) / 2 + 22,
                )
            } ?: 0xff3e4b64.toInt()
        screen.background =
            GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(tone, 0xff1a1b27.toInt(), ink),
            )
        screen.addView(
            ScrollView(this).apply {
                addView(body)
                isFillViewport = true
            },
            fill(),
        )
        val top = row()
        top.addView(
            button("⌄", light) {
                    showPlayer = false
                    render()
                }
                .apply {
                    textSize = 28f
                    contentDescription = "Back to Books"
                },
            width(48),
        )
        top.addView(
            text("NOW PLAYING", 12, light, true).apply {
                gravity = Gravity.CENTER
                letterSpacing = .15f
            },
            grow(),
        )
        top.addView(button("•••", light) { details(b) }, width(48))
        body.addView(top)
        body.gap(12)
        val dm = resources.displayMetrics
        val size =
            minOf(
                330,
                (dm.widthPixels / dm.density * .75).toInt(),
                (dm.heightPixels / dm.density * .36).toInt(),
            )
        body.addView(artwork(b, size, picture))
        body.gap(22)
        body.addView(
            text(b.title, 25, light, true).apply {
                gravity = Gravity.CENTER
                maxLines = 3
            }
        )
        body.gap(6)
        body.addView(text(b.author, 16, muted).apply { gravity = Gravity.CENTER })
        body.gap(10)
        val status = text("", 13, mint).apply { gravity = Gravity.CENTER }
        body.addView(status)
        body.gap(11)
        val label = text("", 16, light, true)
        val chapter = row()
        chapter.addView(label, grow())
        chapter.addView(
            button("＋", light) { s.bookmark() }
                .apply {
                    contentDescription = "Add bookmark"
                    textSize = 24f
                },
            width(48),
        )
        body.addView(chapter)
        val scrub =
            SeekBar(this).apply {
                progressTintList = android.content.res.ColorStateList.valueOf(warm)
                thumbTintList = android.content.res.ColorStateList.valueOf(warm)
                contentDescription = "Chapter position"
                pad(9, 0)
            }
        body.addView(scrub, -1, dp(28))
        val time = row()
        val left = text("", 13, muted)
        val right = text("", 13, muted)
        time.addView(left, grow())
        time.addView(right)
        body.addView(time)
        var dragging = false
        var offset = 0.0
        scrub.setOnSeekBarChangeListener(
            object : SeekBar.OnSeekBarChangeListener {
                override fun onStartTrackingTouch(bar: SeekBar) {
                    dragging = true
                }

                override fun onStopTrackingTouch(bar: SeekBar) {
                    dragging = false
                    s.seek(offset + bar.progress)
                }

                override fun onProgressChanged(bar: SeekBar, value: Int, fromUser: Boolean) {
                    if (fromUser) left.text = stamp(value.toDouble())
                }
            }
        )
        body.gap(16)
        val controls = row()
        controls.addView(
            button("❘◀", light) {
                    s.seek(b.chapters.lastOrNull { it.start < s.position - 3 }?.start ?: 0.0)
                }
                .apply { contentDescription = "Previous chapter" },
            grow(),
        )
        fun skipIcon(icon: Int, description: String, by: Int) =
            ImageButton(this).apply {
                setBackgroundColor(Color.TRANSPARENT)
                setImageResource(icon)
                contentDescription = description
                minimumHeight = dp(52)
                setOnClickListener { s.seek(s.position + by) }
            }
        controls.addView(skipIcon(R.drawable.book_back, "Back 10 seconds", -10), grow())
        val toggle =
            button("", ink) { if (s.playing) s.pause() else start(b.id) }
                .apply {
                    textSize = 24f
                    background = box(40, warm, 0xffffba85.toInt())
                }
        controls.addView(toggle, dp(72), dp(72))
        controls.addView(skipIcon(R.drawable.book_forward, "Forward 10 seconds", 10), grow())
        controls.addView(
            button("▶❘", light) {
                    b.chapters.firstOrNull { it.start > s.position + .5 }?.let { s.seek(it.start) }
                }
                .apply { contentDescription = "Next chapter" },
            grow(),
        )
        body.addView(controls)
        body.gap(20)
        val tools = row()
        fun tool(label: String, fn: () -> Unit) =
            button(label, muted, fn).apply {
                textSize = 13f
                pad(0, 8)
                tools.addView(this, grow())
            }
        tool("Chapters") { chapters(b.chapters, s) }
        val rate =
            tool("") {
                val speeds = listOf(.75f, 1f, 1.1f, 1.25f, 1.5f, 1.75f, 2f, 2.5f, 3f)
                AlertDialog.Builder(this)
                    .setTitle("Playback speed")
                    .setItems(speeds.map { "$it×" }.toTypedArray()) { _, n -> s.speed(speeds[n]) }
                    .show()
            }
        val timer =
            tool("Sleep") {
                val mins = listOf(0, 10, 15, 20, 30, 45, 60)
                AlertDialog.Builder(this)
                    .setTitle("Sleep timer")
                    .setItems(mins.map { if (it == 0) "Off" else "$it min" }.toTypedArray()) { _, n
                        ->
                        s.sleep(mins[n])
                    }
                    .show()
            }
        tool("Bookmarks") { chapters(b.bookmarks, s, true) }
        body.addView(tools)
        body.gap(8)
        val whole = text("", 12, muted).apply { gravity = Gravity.CENTER }
        body.addView(whole)
        updateControls = {
            val pos = s.position
            val c = b.chapters.lastOrNull { it.start <= pos }
            label.text = c?.title ?: "Book position"
            status.text = s.message
            status.setTextColor(if ("Synced" in s.message) mint else warm)
            toggle.text = if (s.playing) "Ⅱ" else "▶"
            toggle.contentDescription = if (s.playing) "Pause" else "Play"
            timer.text = if (s.sleepLeft > 0) "${s.sleepLeft} min" else "Sleep"
            rate.text = "${s.speed}×"
            if (!dragging) {
                val end = b.chapters.firstOrNull { it.start > pos }?.start ?: b.duration
                offset = c?.start ?: 0.0
                scrub.max = (end - offset).toInt().coerceAtLeast(1)
                scrub.progress = (pos - offset).toInt()
                left.text = stamp(pos - offset)
                right.text = "−" + stamp(end - pos)
                whole.text = stamp(pos) + "  /  " + stamp(b.duration)
            }
        }
        updateControls?.invoke()
    }

    private fun chapters(list: List<Chapter>, s: BookService, marks: Boolean = false) {
        if (list.isEmpty()) {
            toast(if (marks) "No bookmarks yet" else "No chapters")
            return
        }
        val current = if (marks) -1 else list.indexOfLast { it.start <= s.position }
        AlertDialog.Builder(this)
            .setTitle(if (marks) "Bookmarks" else "Chapters")
            .setSingleChoiceItems(
                list.map { it.title + "   ·   " + stamp(it.start) }.toTypedArray(),
                current,
            ) { d, i ->
                d.dismiss()
                s.seek(list[i].start)
            }
            .show()
    }
}
