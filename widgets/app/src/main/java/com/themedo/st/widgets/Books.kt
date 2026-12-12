package com.themedo.st.widgets

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.work.*
import java.io.File
import java.io.IOException
import java.util.Locale
import java.util.concurrent.TimeUnit
import org.json.JSONArray
import org.json.JSONObject

internal const val BOOKS = "/api/books/"

internal fun stamp(seconds: Double): String {
    val n = seconds.toLong().coerceAtLeast(0)
    return "%02d:%02d:%02d".format(Locale.ROOT, n / 3600, n / 60 % 60, n % 60)
}

internal fun objects(a: JSONArray?) = List(a?.length() ?: 0) { a!!.getJSONObject(it) }

internal data class Place(val seconds: Double, val updated: Long, val finished: Boolean) {
    constructor(
        p: JSONObject
    ) : this(p.getDouble("seconds"), p.getLong("updated"), p.getBoolean("finished"))

    fun json() =
        JSONObject().put("seconds", seconds).put("updated", updated).put("finished", finished)
}

internal data class Part(val file: String, val start: Double, val duration: Double)

internal data class Chapter(val title: String, val start: Double)

internal data class PendingPlace(
    val expected: Place,
    val seconds: Double,
    val finished: Boolean,
    val duration: Double,
) {
    constructor(
        p: JSONObject
    ) : this(
        Place(p.getJSONObject("expected")),
        p.getDouble("seconds"),
        p.getBoolean("finished"),
        p.getDouble("duration"),
    )

    fun json() =
        JSONObject()
            .put("expected", expected.json())
            .put("seconds", seconds)
            .put("finished", finished)
            .put("duration", duration)

    fun matches(p: Place) = p.seconds == seconds && p.finished == finished

    fun conflict(p: Place) = expected != p && !matches(p)
}

private val identifier = Regex("[a-zA-Z0-9_-]{1,100}")

internal class AudioBook(val data: JSONObject) {
    val id = data.getString("id").also { require(identifier.matches(it)) }
    val title = data.getString("title").removeSuffix(" (Unabridged)")
    val author = data.optString("author")
    val narrator = data.optString("narrator")
    val duration = data.getDouble("duration").also { require(it > 0) }
    val place
        get() = Place(data.getJSONObject("place"))

    val tracks =
        objects(data.optJSONArray("tracks")).map {
            Part(
                it.getString("file").also { file -> require(identifier.matches(file)) },
                it.getDouble("start"),
                it.getDouble("duration"),
            )
        }
    val chapters =
        objects(data.optJSONArray("chapters")).map {
            val label = it.getString("title")
            Chapter(
                if (label.toIntOrNull() != null) "Chapter $label" else label,
                it.getDouble("start"),
            )
        }
    val bookmarks
        get() =
            objects(data.optJSONArray("bookmarks")).map {
                Chapter(it.getString("title"), it.getDouble("time"))
            }

    fun chapter(time: Double) = chapters.lastOrNull { it.start <= time }?.title ?: author

    fun track(time: Double) = tracks.indexOfLast { it.start <= time }.coerceAtLeast(0)

    fun withPlace(p: Place): AudioBook =
        AudioBook(JSONObject(data.toString()).put("place", p.json()))
}

/** All media, pending saves and covers belong to the paired server. */
internal class BookStore(context: Context, val connection: Connection) {
    private val app = context.applicationContext
    private val key =
        java.security.MessageDigest.getInstance("SHA-256")
            .digest(connection.api.toByteArray())
            .joinToString("") { "%02x".format(it) }
    private val dir = File(app.filesDir, "books/$key")
    private val prefs = app.getSharedPreferences("books-$key", Context.MODE_PRIVATE)
    var last: String?
        get() = prefs.getString("last", null)
        set(value) {
            prefs.edit().putString("last", value).apply()
        }

    fun current() = Connection.current(app) == connection

    private fun cached(id: String) = prefs.getString(id, null)?.let { JSONObject(it) }

    fun updateMarks(book: AudioBook) =
        synchronized(lock) { remember(book.withPlace(detail(book.id)?.place ?: book.place)) }

    fun detail(id: String) = cached("detail-$id")?.let(::AudioBook)

    fun remember(book: AudioBook) =
        prefs.edit().putString("detail-${book.id}", book.data.toString()).apply()

    fun pending(id: String) = cached("pending-$id")?.let(::PendingPlace)

    fun position(book: AudioBook) =
        pending(book.id)?.seconds ?: detail(book.id)?.place?.seconds ?: book.place.seconds

    fun library(refresh: Boolean): List<AudioBook> {
        val json =
            if (refresh)
                connection.request(BOOKS + "library").also {
                    prefs.edit().putString("library", it.toString()).apply()
                }
            else cached("library") ?: return emptyList()
        return objects(json.getJSONArray("books"))
            .map { item ->
                val book = AudioBook(item)
                val local = detail(book.id)
                if (local != null && local.place.updated > book.place.updated) local else book
            }
            .sortedByDescending { it.place.updated }
    }

    // Populate chapter names and the initial widget without starting playback.
    fun prime(id: String) {
        val first = fetch(id)
        synchronized(lock) {
            if (detail(id) == null) remember(first)
            if (last == null) last = id
        }
        if (current()) {
            cover(id)
            BooksWidget.update(app)
        }
    }

    fun fetch(id: String): AudioBook {
        require(identifier.matches(id))
        return AudioBook(connection.request(BOOKS + id, readTimeoutMs = 10000)).also {
            require(it.id == id && it.tracks.isNotEmpty())
        }
    }

    fun cover(id: String, online: Boolean = true, sample: Int = 1): Bitmap? {
        require(identifier.matches(id))
        val file = File(dir, "$id.jpg")
        if (online && !file.exists()) runCatching { download(BOOKS + id + "/cover", file) }
        return BitmapFactory.decodeFile(
            file.path,
            BitmapFactory.Options().apply { inSampleSize = sample },
        )
    }

    private fun download(path: String, target: File) {
        target.parentFile!!.mkdirs()
        val tmp = File.createTempFile("part-", ".tmp", target.parentFile)
        val http = connection.open(path, "*/*")
        try {
            http.setRequestProperty("Accept-Encoding", "identity")
            if (http.responseCode != 200) throw HttpFailure(http.responseCode)
            val size = http.contentLengthLong
            val bytes =
                http.inputStream.use { input ->
                    tmp.outputStream().use { output ->
                        val buffer = ByteArray(64 * 1024)
                        var total = 0L
                        while (true) {
                            if (Thread.currentThread().isInterrupted) throw InterruptedException()
                            val n = input.read(buffer)
                            if (n < 0) break
                            output.write(buffer, 0, n)
                            total += n
                        }
                        total
                    }
                }
            if (bytes <= 0 || size >= 0 && bytes != size || !tmp.renameTo(target))
                throw IOException("Incomplete download")
        } finally {
            http.disconnect()
            tmp.delete()
        }
    }

    fun file(id: String, part: Part) = File(dir, "$id/${part.file}.audio")

    fun downloaded(book: AudioBook): Boolean {
        val parts = book.tracks.ifEmpty { detail(book.id)?.tracks ?: return false }
        return parts.isNotEmpty() && parts.all { file(book.id, it).length() > 0 }
    }

    fun remove(book: AudioBook) = File(dir, book.id).deleteRecursively()

    fun downloadBook(id: String) {
        val book = fetch(id)
        // Downloading a file must not replace the version being played by this device.
        synchronized(lock) { remember(book.withPlace(detail(id)?.place ?: book.place)) }
        cover(id)
        for (part in book.tracks) {
            check(current())
            val f = file(id, part)
            if (!f.exists()) download(BOOKS + id + "/audio/" + part.file, f)
        }
    }

    // One writer per book. Preserve the version we were listening from until a save is
    // acknowledged.
    fun stage(book: AudioBook, seconds: Double, finished: Boolean = false) =
        synchronized(lock) {
            val expected = pending(book.id)?.expected ?: detail(book.id)?.place ?: book.place
            prefs
                .edit()
                .putString(
                    "pending-${book.id}",
                    PendingPlace(
                            expected,
                            seconds.coerceIn(0.0, book.duration),
                            finished,
                            book.duration,
                        )
                        .json()
                        .toString(),
                )
                .apply()
        }

    fun choose(remote: AudioBook, start: Double) =
        synchronized(lock) {
            remember(remote)
            val edit = prefs.edit()
            val key = "pending-${remote.id}"
            if (start == remote.place.seconds || remote.place.finished && start == 0.0)
                edit.remove(key)
            else
                edit.putString(
                    key,
                    PendingPlace(remote.place, start, false, remote.duration).json().toString(),
                )
            edit.apply()
        }

    fun upload(id: String) =
        synchronized(uploadLock) {
            if (!current()) return@synchronized
            val save = pending(id) ?: return@synchronized
            val result =
                Place(
                    connection.request(BOOKS + id + "/progress", save.json(), readTimeoutMs = 12000)
                )
            synchronized(lock) {
                val latest = pending(id)
                if (latest?.expected == save.expected) {
                    detail(id)?.let { remember(it.withPlace(result)) }
                    if (latest == save) prefs.edit().remove("pending-$id").apply()
                    else
                        prefs
                            .edit()
                            .putString(
                                "pending-$id",
                                latest.copy(expected = result).json().toString(),
                            )
                            .apply()
                }
            }
        }

    fun retry(id: String) {
        val work =
            OneTimeWorkRequestBuilder<BookSync>()
                .setInputData(workDataOf("id" to id, "origin" to connection.api))
                .setConstraints(
                    Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
                )
                .setInitialDelay(15, TimeUnit.SECONDS)
                .build()
        WorkManager.getInstance(app)
            .enqueueUniqueWork("position-$key-$id", ExistingWorkPolicy.KEEP, work)
    }

    companion object {
        private val lock = Any()
        private val uploadLock = Any()
    }
}

class BookSync(context: Context, params: WorkerParameters) : Worker(context, params) {
    override fun doWork(): Result {
        val c = Connection.current(applicationContext) ?: return Result.success()
        if (c.api != inputData.getString("origin")) return Result.success()
        val id = inputData.getString("id") ?: return Result.failure()
        val store = BookStore(applicationContext, c)
        return try {
            store.upload(id)
            Result.success()
        } catch (e: Exception) {
            if (e is HttpFailure && e.status == 409 || runAttemptCount >= 8) Result.failure()
            else Result.retry()
        }
    }
}
