package com.themedo.st.tv

import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.tv.material3.Text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

private const val TAG = "StTvLibrary"
private const val PAGE = 60

enum class LibraryTab(val label: String, val itemType: String) {
    Movies("Movies", "Movie"),
    Shows("Shows", "Series"),
}

enum class LibrarySort(val label: String, val sortBy: String, val descending: Boolean) {
    Title("A–Z", "SortName", false),
    Added("Recently added", "DateCreated,SortName", true),
    Year("Newest first", "ProductionYear,PremiereDate,SortName", true),
    Rating("Top rated", "CommunityRating,SortName", true),
}

/**
 * The library's tab, sort order, loaded pages and focused title. Kept above the screens, so coming
 * back from a show or from playback returns to the same place in the grid.
 */
class LibraryModel(private val api: Jellyfin?, private val scope: CoroutineScope) {
    var tab by mutableStateOf(LibraryTab.Movies)
        private set
    var sort by mutableStateOf(LibrarySort.Title)
        private set
    /** One genre, or null for all of them. */
    var genre by mutableStateOf<String?>(null)
        private set
    var unwatched by mutableStateOf(false)
        private set
    /** The genres of the current tab, for the genre picker. */
    var genres by mutableStateOf<List<String>>(emptyList())
        private set
    var items by mutableStateOf<List<Item>>(emptyList())
        private set
    var total by mutableIntStateOf(-1)
        private set
    var loading by mutableStateOf(false)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    var focused by mutableStateOf<Item?>(null)
        private set
    var focusedIndex by mutableIntStateOf(0)
        private set

    private var job: Job? = null
    private var genresFor: LibraryTab? = null

    val complete: Boolean get() = total >= 0 && items.size >= total
    val filtered: Boolean get() = genre != null || unwatched

    fun show(
        tab: LibraryTab = this.tab,
        sort: LibrarySort = this.sort,
        genre: String? = if (tab == this.tab) this.genre else null,
        unwatched: Boolean = this.unwatched,
    ) {
        if (tab == this.tab && sort == this.sort && genre == this.genre && unwatched == this.unwatched && items.isNotEmpty()) return
        this.tab = tab
        this.sort = sort
        this.genre = genre
        this.unwatched = unwatched
        loadGenres()
        job?.cancel()
        items = emptyList()
        total = -1
        loading = false
        error = null
        focused = null
        focusedIndex = 0
        loadMore()
    }

    fun ensureLoaded() {
        loadGenres()
        if (items.isEmpty() && !loading) loadMore()
    }

    private fun loadGenres() {
        if (api == null || genresFor == tab) return
        val tab = tab
        genresFor = tab
        genres = emptyList()
        scope.launch {
            genres = runCatching { api.genres(tab.itemType) }
                .onFailure { if (it is CancellationException) throw it; Log.w(TAG, "loading genres failed", it); genresFor = null }
                .getOrDefault(emptyList())
        }
    }

    fun focus(index: Int, item: Item) {
        focusedIndex = index
        focused = item
        // Fetch the next page well before the last row comes into view.
        if (index >= items.size - 21) loadMore()
    }

    private fun loadMore() {
        if (api == null || loading || complete) return
        loading = true
        val tab = tab
        val sort = sort
        val genre = genre
        val unwatched = unwatched
        val start = items.size
        job = scope.launch {
            try {
                val page = api.browse(tab.itemType, sort.sortBy, sort.descending, start, PAGE, genre, unwatched)
                items = items + page.items
                total = page.total
                if (focused == null) focused = items.firstOrNull()
                error = null
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "loading the library failed", e)
                error = "Jellyfin is not reachable right now"
            } finally {
                loading = false
            }
        }
    }
}

@Composable
fun rememberLibrary(session: Session): LibraryModel {
    val api = remember(session.token) { session.client() }
    val scope = rememberCoroutineScope()
    return remember(api) { LibraryModel(api, scope) }
}

private enum class LibraryPicker { Sort, Genre }

/** Library header: tabs, then the sort order, genre and unwatched filter; logo and time on the right. */
@Composable
private fun LibraryHeader(model: LibraryModel) {
    var picker by remember { mutableStateOf<LibraryPicker?>(null) }
    Row(
        Modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text("Library", fontSize = 22.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(end = 20.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            LibraryTab.entries.forEach { tab -> Chip(tab.label, tab == model.tab, onClick = { model.show(tab = tab) }) }
        }
        Box(Modifier.padding(horizontal = 16.dp).size(1.dp, 20.dp).background(Faint))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Chip(model.sort.label, selected = false, onClick = { picker = LibraryPicker.Sort }, picker = true)
            Chip(model.genre ?: "All genres", selected = model.genre != null, onClick = { picker = LibraryPicker.Genre }, picker = true)
            Chip("Unwatched", selected = model.unwatched, onClick = { model.show(unwatched = !model.unwatched) })
        }
        Spacer(Modifier.weight(1f))
        BrandClock()
    }
    when (picker) {
        LibraryPicker.Sort -> ChoicePanel(
            "Sort by",
            LibrarySort.entries.map { it.label },
            selected = model.sort.ordinal,
            onChoose = { model.show(sort = LibrarySort.entries[it]); picker = null },
            onDismiss = { picker = null },
        )
        LibraryPicker.Genre -> ChoicePanel(
            "Genre",
            listOf("All genres") + model.genres,
            selected = model.genre?.let { model.genres.indexOf(it) + 1 } ?: 0,
            onChoose = { model.show(genre = if (it == 0) null else model.genres[it - 1]); picker = null },
            onDismiss = { picker = null },
        )
        null -> Unit
    }
}

@Composable
fun LibraryScreen(
    model: LibraryModel,
    server: String,
    grid: LazyGridState,
    onBack: () -> Unit,
    onOpen: (Item, Boolean) -> Unit,
) {
    BackHandler(onBack = onBack)
    val restore = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        model.ensureLoaded()
        // Back from a show or the player: focus the title that was chosen, or the first one.
        snapshotFlow { model.items.size }.first { it > 0 }
        val index = model.focusedIndex.coerceAtMost(model.items.size - 1)
        if (grid.layoutInfo.visibleItemsInfo.none { it.index == index }) grid.scrollToItem(index)
        repeat(25) {
            delay(80)
            if (restore.tryFocus()) return@LaunchedEffect
        }
    }

    Box(Modifier.fillMaxSize()) {
        Backdrop(model.focused, server, Modifier.fillMaxWidth().height(360.dp))
        Column(Modifier.fillMaxSize()) {
            LibraryHeader(model)
            Box(Modifier.fillMaxWidth().height(112.dp).padding(start = EdgeH, top = 14.dp)) {
                val focused = model.focused
                when {
                    model.error != null && model.items.isEmpty() -> ErrorNote(model.error!!, Modifier.padding(start = 0.dp))
                    focused != null -> ItemDetails(focused, titleSize = 24, overviewLines = 2)
                    model.complete && model.filtered -> Column {
                        Text("Nothing matches", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                        Text(
                            listOfNotNull(if (model.unwatched) "unwatched" else null, model.genre, model.tab.label.lowercase())
                                .joinToString(" ").replaceFirstChar { it.uppercase() } + " will show here.",
                            fontSize = 13.sp, color = Muted, modifier = Modifier.padding(top = 6.dp),
                        )
                    }
                    model.complete -> Text("Nothing here yet", fontSize = 22.sp, fontWeight = FontWeight.Bold)
                }
            }
            LazyVerticalGrid(
                columns = GridCells.Fixed(7),
                state = grid,
                modifier = Modifier.weight(1f),
                contentPadding = PaddingValues(start = EdgeH, end = EdgeH, top = 10.dp, bottom = EdgeV),
                horizontalArrangement = Arrangement.spacedBy(20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                itemsIndexed(model.items, key = { _, it -> it.id }) { index, item ->
                    MediaCard(
                        item, server, CardSize.Poster,
                        onFocus = { model.focus(index, it) },
                        onClick = { onOpen(it, false) },
                        onLongClick = { onOpen(it, true) },
                        modifier = if (index == model.focusedIndex) Modifier.focusRequester(restore) else Modifier,
                        showLabels = false,
                        badges = true,
                    )
                }
            }
        }
    }
}

/** A show's page: its artwork and synopsis, a chip per season and that season's episodes. */
@Composable
fun ShowScreen(series: Item, session: Session, server: String, onBack: () -> Unit, onPlay: (Item, Boolean) -> Unit) {
    BackHandler(onBack = onBack)
    val api = remember(session.token) { session.client() }
    var seasons by remember { mutableStateOf<List<Item>>(emptyList()) }
    var season by remember { mutableStateOf<Item?>(null) }
    var episodes by remember { mutableStateOf<List<Item>>(emptyList()) }
    var nextUpId by remember { mutableStateOf<String?>(null) }
    var focused by remember { mutableStateOf<Item?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    /** The next episode that last received focus; focus moves again when watching changes it. */
    var focusedNext by remember { mutableStateOf<String?>(null) }
    var focusedOnce by remember { mutableStateOf(false) }
    val firstEpisode = remember { FocusRequester() }
    val row = rememberLazyListState()

    // Coming back from the player refreshes the watched marks and progress bars.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { reload++ }

    // Again after each return from the player, so focus follows to the episode that is next now.
    LaunchedEffect(series.id, reload) {
        if (api == null) return@LaunchedEffect
        try {
            val next = orNull { api.nextUp(limit = 1, seriesId = series.id).firstOrNull() }
            if (seasons.isNotEmpty() && next?.id == nextUpId) return@LaunchedEffect
            nextUpId = next?.id
            if (seasons.isEmpty()) seasons = api.seasons(series.id)
            // Open on the season of the next episode to watch.
            season = seasons.firstOrNull { it.id == next?.seasonId }
                ?: season
                ?: seasons.firstOrNull { (it.userData?.unplayedItemCount ?: 0) > 0 }
                ?: seasons.firstOrNull()
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "loading seasons failed", e)
            error = "Jellyfin is not reachable right now"
        }
    }

    LaunchedEffect(season?.id, reload) {
        val chosen = season ?: return@LaunchedEffect
        if (api == null) return@LaunchedEffect
        try {
            episodes = api.episodes(series.id, chosen.id)
            error = null
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "loading episodes failed", e)
            error = "Jellyfin is not reachable right now"
        }
    }

    // Focus the next episode when the page opens, and again when finishing one moved it on.
    LaunchedEffect(episodes, nextUpId) {
        if (episodes.isEmpty() || (focusedOnce && focusedNext == nextUpId)) return@LaunchedEffect
        if (nextUpId != null && episodes.none { it.id == nextUpId } && focusedOnce) return@LaunchedEffect
        // Wait until the episode is laid out: on a slow first start that takes longer than a frame or two.
        val index = episodes.indexOfFirst { it.id == nextUpId }.coerceAtLeast(0)
        if (row.layoutInfo.visibleItemsInfo.none { it.index == index }) row.scrollToItem(index)
        snapshotFlow { row.layoutInfo.visibleItemsInfo.any { it.index == index } }.first { it }
        repeat(20) {
            delay(50)
            if (firstEpisode.tryFocus()) {
                focusedOnce = true
                focusedNext = nextUpId
                return@LaunchedEffect
            }
        }
    }

    val startIndex = episodes.indexOfFirst { it.id == nextUpId }.takeIf { it >= 0 } ?: 0
    Box(Modifier.fillMaxSize()) {
        Backdrop(series, server, Modifier.fillMaxWidth().height(400.dp), alpha = 0.8f)
        Column(Modifier.fillMaxSize()) {
            BrandClock(Modifier.align(Alignment.End).padding(end = EdgeH, top = EdgeV))
            Box(Modifier.fillMaxWidth().height(184.dp).padding(start = EdgeH, top = 4.dp)) {
                // The refreshed copy, so progress and watched marks are current after playback.
                val shown = focused?.let { f -> episodes.firstOrNull { it.id == f.id } ?: f } ?: series
                ItemDetails(shown, overviewLines = 4)
            }
            error?.let { ErrorNote(it, Modifier.padding(bottom = 8.dp)) }
            if (seasons.size > 1) {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = EdgeH),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(bottom = 14.dp),
                ) {
                    itemsIndexed(seasons, key = { _, it -> it.id }) { _, item ->
                        Chip(item.name, item.id == season?.id, onClick = {
                            season = item
                            focused = null
                        })
                    }
                }
            } else {
                season?.let { ShelfTitle(it.name, Modifier.padding(bottom = 2.dp)) }
            }
            LazyRow(
                state = row,
                contentPadding = PaddingValues(horizontal = EdgeH),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                itemsIndexed(episodes, key = { _, it -> it.id }) { index, episode ->
                    MediaCard(
                        episode, server, CardSize.Landscape,
                        onFocus = { focused = it },
                        onClick = { onPlay(it, false) },
                        onLongClick = { onPlay(it, true) },
                        modifier = if (index == startIndex) Modifier.focusRequester(firstEpisode) else Modifier,
                        label = listOfNotNull(episode.episode?.toString(), episode.name).joinToString(". "),
                        sublabel = episodeNote(episode),
                    )
                }
            }
        }
    }
}

/** Runtime, time left, or that it was watched. */
private fun episodeNote(episode: Item): String = when {
    episode.userData?.played == true -> "Watched"
    episode.resumeMs > 0 && episode.runTimeTicks != null ->
        "${((episode.runTimeTicks / TICKS_PER_MS - episode.resumeMs) / 60_000).coerceAtLeast(1)} min left"
    else -> episode.runtimeMinutes?.takeIf { it > 0 }?.let { "$it min" }.orEmpty()
}
