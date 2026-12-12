package com.themedo.st.tv

import android.content.Context
import android.util.Log
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/*
 * Audiobookshelf, reached through the TV's SSH link (Link.kt): the S.T. host lets this TV's key tunnel to
 * Audiobookshelf's proxy on its loopback port 13378, and nowhere else. That proxy signs in callers it trusts
 * as the household's Audiobookshelf user (its trusted-proxy login), so the TV keeps no password; it only
 * needs the address the proxy calls itself, set once from a computer:
 *   adb shell am start -n com.themedo.st.tv/.MainActivity --es books_origin https://HOST:13378
 *
 * Every request names a placeholder host; the interceptor below points it at the tunnel's local port, gives
 * the proxy the Host it accepts and adds the access token, signing in or renewing the token as needed. API
 * calls, cover images and the player's audio all go through the one client.
 */

private const val PLACEHOLDER_HOST = "audiobookshelf.invalid"
const val BOOKS_BASE = "http://$PLACEHOLDER_HOST/audiobookshelf"
private const val PROXY_HOST = "127.0.0.1:$AUDIOBOOKSHELF_PORT"
/** Marks the sign-in requests, which carry the proxy's origin instead of a token. */
private const val SIGN_IN = "X-St-Sign-In"

@Serializable
data class BookMetadata(
    val title: String = "",
    val subtitle: String? = null,
    val authorName: String? = null,
    val narratorName: String? = null,
    val seriesName: String? = null,
    val description: String? = null,
    val publishedYear: String? = null,
)

@Serializable
data class BookChapter(val start: Double = 0.0, val end: Double = 0.0, val title: String = "")

@Serializable
data class BookTrack(
    val index: Int = 0,
    val startOffset: Double = 0.0,
    val duration: Double = 0.0,
    val contentUrl: String = "",
    val mimeType: String? = null,
)

@Serializable
data class BookMedia(
    val metadata: BookMetadata = BookMetadata(),
    val duration: Double = 0.0,
    val numAudioFiles: Int = 0,
    val numTracks: Int = 0,
    val numChapters: Int = 0,
    val chapters: List<BookChapter> = emptyList(),
    val tracks: List<BookTrack> = emptyList(),
)

@Serializable
data class BookItem(
    val id: String,
    val libraryId: String = "",
    val mediaType: String = "",
    val media: BookMedia = BookMedia(),
    val isMissing: Boolean = false,
    val addedAt: Long = 0,
) {
    val title: String get() = media.metadata.title
    val author: String? get() = media.metadata.authorName?.takeIf { it.isNotBlank() }
    val isAudiobook: Boolean get() = mediaType == "book" && !isMissing && (media.numAudioFiles > 0 || media.numTracks > 0 || media.tracks.isNotEmpty())
    val coverUrl: String get() = "$BOOKS_BASE/api/items/$id/cover?width=480&format=jpeg"
}

@Serializable
data class BookProgress(
    val libraryItemId: String = "",
    val currentTime: Double = 0.0,
    val duration: Double = 0.0,
    val progress: Double = 0.0,
    val isFinished: Boolean = false,
    val hideFromContinueListening: Boolean = false,
    val lastUpdate: Long = 0,
)

@Serializable
private data class BookLibrary(val id: String, val name: String = "", val mediaType: String = "")

@Serializable
private data class LibrariesReply(val libraries: List<BookLibrary> = emptyList())

@Serializable
private data class ItemsReply(val results: List<BookItem> = emptyList(), val total: Int = 0)

@Serializable
private data class InProgressReply(val libraryItems: List<BookItem> = emptyList())

@Serializable
private data class MeReply(val mediaProgress: List<BookProgress> = emptyList())

class BooksException(message: String, val status: Int? = null) : IOException(message)

/** Hours and minutes, as a book's length or what is left of it. */
fun bookDuration(seconds: Double): String {
    val minutes = (seconds / 60).toLong()
    return when {
        minutes >= 60 -> "${minutes / 60} h ${minutes % 60} min"
        else -> "${minutes.coerceAtLeast(1)} min"
    }
}

/** Where a position in the whole book falls: the track that holds it, and how far into that track. */
fun trackAt(tracks: List<BookTrack>, seconds: Double): Pair<Int, Double> {
    if (tracks.isEmpty()) return 0 to 0.0
    val index = tracks.indexOfLast { it.startOffset <= seconds }.coerceAtLeast(0)
    val track = tracks[index]
    return index to (seconds - track.startOffset).coerceIn(0.0, track.duration.coerceAtLeast(0.0))
}

/** The chapter playing at a position in the whole book, or null for a book without chapters. */
fun chapterAt(chapters: List<BookChapter>, seconds: Double): Int? =
    chapters.indexOfLast { it.start <= seconds + 0.5 }.takeIf { it >= 0 }

object Books {
    private const val TAG = "StBooks"

    @Volatile private var http: OkHttpClient? = null
    @Volatile private var accessToken: String? = null
    @Volatile private var refreshToken: String? = null
    private val tokenLock = Any()

    /** Whether this TV can reach Audiobookshelf: paired with S.T. and told the proxy's address. */
    fun available(context: Context): Boolean = StLink.available(context) && Session(context).booksOrigin != null

    fun client(context: Context): OkHttpClient = http ?: synchronized(this) {
        http ?: OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(30, TimeUnit.SECONDS)
            .addInterceptor(Tunnel(context.applicationContext))
            .build()
            .also { http = it }
    }

    suspend fun libraryBooks(context: Context): List<BookItem> = withContext(Dispatchers.IO) {
        val libraries = decode<LibrariesReply>(get(context, "api/libraries")).libraries.filter { it.mediaType == "book" }
        libraries.flatMap { library ->
            decode<ItemsReply>(get(context, "api/libraries/${library.id}/items?sort=media.metadata.title&minified=1&limit=500"))
                .results
        }.filter { it.isAudiobook }
    }

    suspend fun inProgress(context: Context): List<BookItem> = withContext(Dispatchers.IO) {
        decode<InProgressReply>(get(context, "api/me/items-in-progress?limit=24")).libraryItems.filter { it.isAudiobook }
    }

    suspend fun progress(context: Context): Map<String, BookProgress> = withContext(Dispatchers.IO) {
        decode<MeReply>(get(context, "api/me")).mediaProgress.associateBy { it.libraryItemId }
    }

    suspend fun item(context: Context, id: String): BookItem = withContext(Dispatchers.IO) {
        decode(get(context, "api/items/$id?expanded=1"))
    }

    suspend fun progressOf(context: Context, id: String): BookProgress? = withContext(Dispatchers.IO) {
        try {
            decode<BookProgress>(get(context, "api/me/progress/$id"))
        } catch (e: BooksException) {
            if (e.status == 404) null else throw e
        }
    }

    /** Saves where listening got to, as Audiobookshelf's own players do; other devices then resume there. */
    fun saveProgress(context: Context, id: String, seconds: Double, duration: Double, finished: Boolean) {
        val body = buildJsonObject {
            put("currentTime", seconds)
            put("duration", duration)
            put("progress", if (duration > 0) (seconds / duration).coerceIn(0.0, 1.0) else 0.0)
            put("isFinished", finished)
        }
        val request = Request.Builder().url("$BOOKS_BASE/api/me/progress/$id")
            .patch(body.toString().toRequestBody(JSON)).build()
        execute(context, request)
    }

    private fun get(context: Context, path: String): String =
        execute(context, Request.Builder().url("$BOOKS_BASE/$path").build())

    private fun execute(context: Context, request: Request): String =
        client(context).newCall(request).execute().use { response ->
            if (!response.isSuccessful) throw BooksException("Audiobookshelf answered ${response.code}", response.code)
            response.body?.string().orEmpty()
        }

    private inline fun <reified T> decode(text: String): T = json.decodeFromString(text)

    /** Forgets the tokens, so the next request signs in again. */
    fun signOut() = synchronized(tokenLock) {
        accessToken = null
        refreshToken = null
    }

    private val JSON = "application/json".toMediaType()

    /**
     * Points requests for the placeholder host at the tunnel and signs them. A failed connection means the
     * tunnel went with its session, so the request is tried once more on a fresh one; a 401 means the token
     * ran out (they last an hour), so it is renewed and the request tried once more.
     */
    private class Tunnel(private val context: Context) : Interceptor {
        override fun intercept(chain: Interceptor.Chain): Response {
            val request = chain.request()
            if (request.url.host != PLACEHOLDER_HOST) return chain.proceed(request)
            if (request.header(SIGN_IN) != null) return send(chain, request, token = null)
            val token = token(chain)
            val response = send(chain, request, token)
            if (response.code != 401) return response
            response.close()
            return send(chain, request, renew(chain, token))
        }

        private fun send(chain: Interceptor.Chain, request: Request, token: String?): Response {
            fun attempt(): Response {
                val port = StLink.tunnel(context)
                val builder = request.newBuilder()
                    .url(request.url.newBuilder().host("127.0.0.1").port(port).build())
                    .header("Host", PROXY_HOST)
                if (request.header(SIGN_IN) != null) {
                    val origin = Session(context).booksOrigin ?: throw BooksException("Audiobookshelf isn't set up on this TV")
                    builder.removeHeader(SIGN_IN).header("Origin", origin)
                } else if (token != null) {
                    builder.header("Authorization", "Bearer $token")
                }
                return chain.proceed(builder.build())
            }
            return try {
                attempt()
            } catch (e: IOException) {
                if (e is BooksException || e is BridgeError || chain.call().isCanceled()) throw e
                Log.i(TAG, "Tunnel request failed, reconnecting: ${e.message}")
                StLink.reset()
                attempt()
            }
        }

        private fun token(chain: Interceptor.Chain): String =
            accessToken ?: synchronized(tokenLock) { accessToken ?: signIn(chain) }

        /** A fresh token after [stale] was refused: renewed with the refresh token, or by signing in again. */
        private fun renew(chain: Interceptor.Chain, stale: String): String = synchronized(tokenLock) {
            accessToken?.takeIf { it != stale }?.let { return it }
            accessToken = null
            refreshToken?.let { refresh ->
                val renewed = runCatching {
                    tokens(chain, Request.Builder().url("$BOOKS_BASE/auth/refresh").header(SIGN_IN, "1")
                        .header("x-refresh-token", refresh).post(ByteArray(0).toRequestBody(null)).build())
                }.getOrNull()
                if (renewed != null) return renewed
            }
            signIn(chain)
        }

        private fun signIn(chain: Interceptor.Chain): String {
            Log.i(TAG, "Signing in to Audiobookshelf through the S.T. host")
            return tokens(chain, Request.Builder().url("$BOOKS_BASE/auth/trusted-proxy").header(SIGN_IN, "1")
                .post(ByteArray(0).toRequestBody(null)).build())
        }

        /** Runs a sign-in or refresh and keeps the tokens it hands out. */
        private fun tokens(chain: Interceptor.Chain, request: Request): String = send(chain, request, null).use { response ->
            if (!response.isSuccessful) {
                throw BooksException(
                    if (response.code == 403) "The S.T. host refused this TV's Audiobookshelf sign-in"
                    else "Audiobookshelf sign-in answered ${response.code}",
                    response.code,
                )
            }
            val user = json.parseToJsonElement(response.body?.string().orEmpty()).jsonObject["user"]?.jsonObject
                ?: throw BooksException("Audiobookshelf sent no user")
            val access = user["accessToken"]?.jsonPrimitive?.content ?: throw BooksException("Audiobookshelf sent no token")
            // A refresh returns the next refresh token in its body; a sign-in only sets it as a cookie.
            refreshToken = user["refreshToken"]?.jsonPrimitive?.content?.takeIf { it != "null" && it.isNotBlank() }
                ?: refreshCookie(response.headers("Set-Cookie"))
                ?: refreshToken
            accessToken = access
            access
        }
    }
}

/** The refresh token from a sign-in's cookies; the proxy prefixes the cookie names with its own. */
fun refreshCookie(setCookies: List<String>): String? = setCookies.asSequence()
    .map { it.substringBefore(';').trim() }
    .firstOrNull { it.substringBefore('=').endsWith("refresh_token") }
    ?.substringAfter('=')
    ?.takeIf { it.isNotBlank() }
