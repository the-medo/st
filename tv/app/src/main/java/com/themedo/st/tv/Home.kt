package com.themedo.st.tv

import android.content.Context
import android.util.Log
import android.widget.Toast
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

enum class HomeLayout(val label: String, val description: String) {
    Cinema("Cinema", "Artwork of the focused title fills the screen behind the rows"),
    Dock("Dock", "Jellyfin top shelf above a grid of apps"),
    Spotlight("Spotlight", "Side menu, rotating featured titles and rows"),
}

data class Shelf(val key: String, val title: String, val items: List<Item>, val shape: ImageShape)

data class HomeState(
    val resume: Shelf? = null,
    val nextUp: Shelf? = null,
    val latest: List<Shelf> = emptyList(),
    val apps: List<TvApp> = emptyList(),
    val hasInputs: Boolean = false,
    val counts: LibraryCounts? = null,
    val error: String? = null,
    val loaded: Boolean = false,
) {
    /** Every library's recent additions in one row, newest first, one card per show. */
    val newest: Shelf?
        get() = newestAdditions(latest.flatMap { it.items })
            .takeIf { it.isNotEmpty() }
            ?.let { Shelf("newest", "Newest additions", it, ImageShape.Poster) }

    /** Recently added titles with artwork worth showing big, newest first, one per show. */
    val featured: List<Item>
        get() = latest.flatMap { it.items }
            .filter { it.backdropImageTags.isNotEmpty() || it.parentBackdropImageTags.isNotEmpty() }
            .distinctBy { it.seriesId ?: it.id }
            .take(8)

    /** Continue watching first, then next episodes that are not already in it. */
    val upNext: List<Item>
        get() {
            val resumeItems = resume?.items.orEmpty()
            val ids = resumeItems.map { it.id }.toSet()
            return resumeItems + nextUp?.items.orEmpty().filter { it.id !in ids }
        }
}

fun newestAdditions(items: List<Item>, limit: Int = 30): List<Item> =
    items.sortedByDescending { it.addedAt }.distinctBy { it.seriesId ?: it.id }.take(limit)

class HomeActions(
    val focus: (Item?) -> Unit,
    /** A show opens its page; anything else plays. The flag starts from the beginning. */
    val open: (Item, Boolean) -> Unit,
    /** Always plays: a show starts its next episode. */
    val play: (Item, Boolean) -> Unit,
    val launch: (TvApp) -> Unit,
    /** Opens the Play Store page of a pinned app that is not installed. */
    val getApp: (String) -> Unit,
    val inputs: () -> Unit,
    val settings: () -> Unit,
    val library: () -> Unit,
    val focusLibrary: () -> Unit,
    val allApps: () -> Unit,
    val books: () -> Unit,
)

class HomeModel(
    val state: HomeState,
    val focused: Item?,
    /** The S.T. library tile has focus, so the header describes the library instead of a title. */
    val libraryFocused: Boolean,
    /**
     * The library was opened from its tile and nothing else has had focus since, so coming back puts focus
     * on the tile again. Not the same as libraryFocused: while the rows load, the tile is the only thing
     * that can take focus and gets it on its own.
     */
    val returnToLibrary: Boolean,
    val actions: HomeActions,
    val server: String,
)

private const val TAG = "StTvHome"

/** Where the home screen can send the user. */
class HomeNavigation(
    val settings: () -> Unit,
    val signedOut: () -> Unit,
    val library: () -> Unit,
    val show: (Item) -> Unit,
    /** A film's page. */
    val title: (Item) -> Unit,
    val allApps: () -> Unit,
    /** The audiobook shelf (BooksScreen.kt). */
    val books: () -> Unit,
)

/**
 * Loads the shelves, refreshes them whenever the app comes back to the front, and handles clicks.
 * Kept above the screens, so returning from the library or settings keeps the rows as they were.
 */
@Composable
fun rememberHome(session: Session, navigation: HomeNavigation): HomeModel {
    val context = LocalContext.current
    val api = remember(session.token) { session.client() }
    val scope = rememberCoroutineScope()
    var state by remember { mutableStateOf(HomeState()) }
    var focused by remember { mutableStateOf<Item?>(null) }
    var libraryFocused by remember { mutableStateOf(false) }
    var returnToLibrary by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }

    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { refresh++ }

    // Keyed on the client as well, so signing in loads the rows without waiting for a resume.
    LaunchedEffect(refresh, api) {
        if (refresh == 0 || api == null) return@LaunchedEffect
        val apps = loadTvApps(context)
        val hasInputs = inputsIntent(context) != null
        // Apps never depend on the server, so they show while the shelves load.
        state = state.copy(apps = apps, hasInputs = hasInputs)
        state = try {
            // One quiet retry: the TV's network is often still waking up when it comes out of standby.
            val shelves = runCatching { loadShelves(api) }.getOrElse { first ->
                if (first is CancellationException || (first as? JellyfinException)?.status == 401) throw first
                delay(2_000)
                loadShelves(api)
            }
            shelves.copy(apps = apps, hasInputs = hasInputs, loaded = true)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "loading shelves failed", e)
            if (e is JellyfinException && e.status == 401) {
                session.signOut()
                navigation.signedOut()
                return@LaunchedEffect
            }
            // Keep the last good shelves; only say so when there is nothing to show.
            val hasShelves = state.resume != null || state.nextUp != null || state.latest.isNotEmpty()
            state.copy(loaded = true, error = if (hasShelves) null else "Jellyfin is not reachable right now")
        }
        if (focused == null) focused = state.upNext.firstOrNull() ?: state.featured.firstOrNull()
    }

    var pendingFocus by remember { mutableStateOf<Item?>(null) }
    LaunchedEffect(pendingFocus) {
        // Settle before swapping artwork, so scrolling along a row stays smooth.
        delay(220)
        pendingFocus?.let { focused = it }
    }

    val actions = remember(api) {
        val play: (Item, Boolean) -> Unit = { item, fromStart -> scope.launch { playItem(context, api, item, fromStart) } }
        HomeActions(
            focus = { item ->
                libraryFocused = false
                returnToLibrary = false
                if (item != null) pendingFocus = item
            },
            open = { item, fromStart ->
                when {
                    fromStart -> play(item, true)
                    item.isSeries -> navigation.show(item)
                    item.type == "Movie" -> navigation.title(item)
                    else -> play(item, false)
                }
            },
            play = play,
            launch = { app -> runCatching { context.startActivity(app.intent) } },
            getApp = { pkg -> runCatching { context.startActivity(storeIntent(pkg)) } },
            inputs = { inputsIntent(context)?.let { runCatching { context.startActivity(it) } } },
            settings = navigation.settings,
            library = {
                returnToLibrary = true
                navigation.library()
            },
            focusLibrary = { libraryFocused = true },
            allApps = navigation.allApps,
            books = navigation.books,
        )
    }
    return HomeModel(state, focused, libraryFocused, returnToLibrary, actions, api?.server.orEmpty())
}

private suspend fun loadShelves(api: Jellyfin): HomeState = coroutineScope {
    val resume = async { api.resume() }
    val nextUp = async { api.nextUp() }
    val counts = async { orNull { api.counts() } }
    val libraries = api.libraries().filter { it.collectionType == "movies" || it.collectionType == "tvshows" }
    val latest = libraries.map { library ->
        async {
            val items = orNull { api.latest(library.id) } ?: emptyList()
            Shelf("latest-${library.id}", "New in ${library.name}", items, ImageShape.Poster)
        }
    }
    HomeState(
        resume = Shelf("resume", "Continue watching", resume.await(), ImageShape.Landscape).takeIf { it.items.isNotEmpty() },
        nextUp = Shelf("next", "Next up", nextUp.await(), ImageShape.Landscape).takeIf { it.items.isNotEmpty() },
        latest = latest.awaitAll().filter { it.items.isNotEmpty() },
        counts = counts.await(),
    )
}

/** Movies and episodes play directly; a show plays its next episode. */
suspend fun playItem(context: Context, api: Jellyfin?, item: Item, fromStart: Boolean) {
    if (api == null) return
    val target = try {
        when {
            item.isPlayable -> item
            item.isSeries -> api.nextUp(limit = 1, seriesId = item.id).firstOrNull() ?: api.firstEpisode(item.id)
            else -> null
        }
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.w(TAG, "finding what to play failed", e)
        null
    }
    if (target == null) {
        Toast.makeText(context, "Nothing to play for ${item.title}", Toast.LENGTH_SHORT).show()
        return
    }
    context.startActivity(PlayerActivity.intent(context, target.id, if (fromStart) 0 else target.resumeMs))
}
