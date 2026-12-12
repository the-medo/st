package com.themedo.st.tv

import android.content.Context
import android.util.Log
import androidx.activity.compose.BackHandler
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.tv.material3.Border
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.ClickableSurfaceDefaults
import androidx.tv.material3.Surface
import androidx.tv.material3.Text
import coil3.ImageLoader
import coil3.compose.AsyncImage
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import androidx.compose.foundation.BorderStroke

/** Cover art goes through the tunnel like everything else from Audiobookshelf. */
object BookCovers {
    @Volatile private var loader: ImageLoader? = null

    fun loader(context: Context): ImageLoader = loader ?: synchronized(this) {
        loader ?: ImageLoader.Builder(context.applicationContext)
            .components { add(OkHttpNetworkFetcherFactory(callFactory = { Books.client(context) })) }
            .build()
            .also { loader = it }
    }
}

class BooksState(
    val loaded: Boolean = false,
    val listening: List<BookItem> = emptyList(),
    val all: List<BookItem> = emptyList(),
    val progress: Map<String, BookProgress> = emptyMap(),
    val error: String? = null,
)

class BooksModel(val state: BooksState, val reload: () -> Unit)

/** The audiobooks, kept above the screens so a book's page returns to the shelf as it was. */
@Composable
fun rememberBooks(active: Boolean): BooksModel {
    val context = LocalContext.current
    var state by remember { mutableStateOf(BooksState()) }
    var refresh by remember { mutableIntStateOf(0) }
    // Coming back from the player shows where listening got to.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { if (state.loaded) refresh++ }
    LaunchedEffect(refresh, active) {
        if (!active) return@LaunchedEffect
        state = try {
            coroutineScope {
                val listening = async { Books.inProgress(context) }
                val all = async { Books.libraryBooks(context) }
                val progress = async { Books.progress(context) }
                BooksState(true, listening.await(), all.await(), progress.await())
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w("StBooks", "loading audiobooks failed", e)
            BooksState(true, state.listening, state.all, state.progress, error = "Audiobookshelf isn't reachable: ${e.message}")
        }
    }
    return BooksModel(state) { refresh++ }
}

private val coverShape = RoundedCornerShape(8.dp)

/** A shelf title inside the grid, which already keeps the screen's edge. */
@Composable
private fun GridTitle(text: String) {
    Text(text, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, color = Muted, modifier = Modifier.padding(bottom = 2.dp))
}

@Composable
private fun BookCover(book: BookItem, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    Box(modifier.clip(coverShape)) {
        Text(
            book.title, fontSize = 12.sp, maxLines = 4, color = Muted,
            modifier = Modifier.align(Alignment.Center).padding(10.dp),
        )
        AsyncImage(
            model = book.coverUrl,
            imageLoader = BookCovers.loader(context),
            contentDescription = book.title,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@Composable
private fun BookCard(
    book: BookItem,
    progress: BookProgress?,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(Modifier.width(132.dp)) {
        Card(
            onClick = onClick,
            onLongClick = onLongClick,
            modifier = modifier.size(132.dp),
            shape = CardDefaults.shape(coverShape),
            scale = CardDefaults.scale(focusedScale = 1.06f),
            border = CardDefaults.border(focusedBorder = Border(BorderStroke(2.dp, Color.White), shape = coverShape)),
            colors = CardDefaults.colors(containerColor = CardColor),
        ) {
            Box(Modifier.fillMaxSize()) {
                BookCover(book, Modifier.fillMaxSize())
                progress?.takeIf { !it.isFinished && it.progress > 0 }?.let {
                    ProgressBar(it.progress.toFloat(), Modifier.align(Alignment.BottomStart))
                }
            }
        }
        Text(
            book.title, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1,
            overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp),
        )
        Text(
            if (progress?.isFinished == true) "Finished" else book.author.orEmpty(),
            fontSize = 11.sp, color = Faint, maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * The audiobook shelf: what is being listened to, then the whole library. A book in progress plays on OK
 * and opens its page when OK is held; any other book opens its page.
 */
@Composable
fun BooksScreen(model: BooksModel, onBack: () -> Unit, onOpen: (BookItem) -> Unit, onPlay: (BookItem) -> Unit) {
    BackHandler(onBack = onBack)
    val state = model.state
    val first = remember { FocusRequester() }
    LaunchedEffect(state.loaded, state.all.isNotEmpty() || state.listening.isNotEmpty()) {
        if (state.all.isNotEmpty() || state.listening.isNotEmpty()) first.tryFocus()
    }
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV, bottom = 8.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Audiobooks", fontSize = 26.sp, fontWeight = FontWeight.Bold)
            BrandClock()
        }
        when {
            !state.loaded -> Text("Opening Audiobookshelf…", color = Muted, modifier = Modifier.padding(start = EdgeH, top = 24.dp))
            state.error != null && state.all.isEmpty() -> Column(Modifier.padding(start = EdgeH, top = 24.dp)) {
                Text(state.error, color = Muted, fontSize = 14.sp, modifier = Modifier.width(620.dp))
                ActionButton(
                    "Try again", Icons.Default.Refresh, onClick = model.reload,
                    modifier = Modifier.padding(top = 16.dp).focusRequester(first), primary = true,
                )
                LaunchedEffect(Unit) { first.tryFocus() }
            }
            state.all.isEmpty() && state.listening.isEmpty() ->
                Text("No audiobooks in Audiobookshelf yet.", color = Muted, modifier = Modifier.padding(start = EdgeH, top = 24.dp))
            else -> LazyVerticalGrid(
                columns = GridCells.Adaptive(148.dp),
                contentPadding = PaddingValues(start = EdgeH, end = EdgeH, top = 8.dp, bottom = EdgeV),
                verticalArrangement = Arrangement.spacedBy(18.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                if (state.listening.isNotEmpty()) {
                    item(span = { GridItemSpan(maxLineSpan) }, key = "listening") {
                        Column {
                            GridTitle("Continue listening")
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(16.dp), contentPadding = PaddingValues(vertical = 6.dp)) {
                                itemsIndexed(state.listening, key = { _, it -> it.id }) { index, book ->
                                    BookCard(
                                        book, state.progress[book.id],
                                        onClick = { onPlay(book) }, onLongClick = { onOpen(book) },
                                        modifier = if (index == 0) Modifier.focusRequester(first) else Modifier,
                                    )
                                }
                            }
                        }
                    }
                }
                item(span = { GridItemSpan(maxLineSpan) }, key = "library-title") { GridTitle("Library") }
                items(state.all, key = { it.id }) { book ->
                    BookCard(
                        book, state.progress[book.id],
                        onClick = { onOpen(book) }, onLongClick = { onOpen(book) },
                        modifier = if (state.listening.isEmpty() && book == state.all.first()) Modifier.focusRequester(first) else Modifier,
                    )
                }
            }
        }
    }
}

/** One book: its cover and details, Play or Resume, and its chapters, each of which plays from its start. */
@Composable
fun BookScreen(id: String, onBack: () -> Unit, onPlay: (String, Double?) -> Unit) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    var book by remember { mutableStateOf<BookItem?>(null) }
    var progress by remember { mutableStateOf<BookProgress?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { refresh++ }
    LaunchedEffect(id, refresh) {
        try {
            coroutineScope {
                val item = async { Books.item(context, id) }
                val saved = async { Books.progressOf(context, id) }
                book = item.await()
                progress = saved.await()
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            if (book == null) error = "Audiobookshelf isn't reachable: ${e.message}"
        }
    }
    val play = remember { FocusRequester() }
    LaunchedEffect(book != null) { if (book != null) play.tryFocus() }
    val current = book
    if (current == null) {
        Text(error ?: "Opening…", color = Muted, modifier = Modifier.padding(start = EdgeH, top = 80.dp))
        return
    }
    val meta = current.media.metadata
    val started = progress?.takeIf { !it.isFinished && it.currentTime > 30 }
    Row(Modifier.fillMaxSize().padding(start = EdgeH, end = EdgeH, top = 56.dp, bottom = EdgeV)) {
        BookCover(current, Modifier.size(232.dp))
        Column(Modifier.weight(1f).padding(start = 32.dp, end = 24.dp)) {
            Text(current.title, fontSize = 26.sp, fontWeight = FontWeight.Bold, maxLines = 2, overflow = TextOverflow.Ellipsis)
            listOfNotNull(
                current.author?.let { "by $it" },
                meta.narratorName?.takeIf { it.isNotBlank() }?.let { "read by $it" },
            ).joinToString("  ·  ").takeIf { it.isNotEmpty() }?.let { Text(it, fontSize = 14.sp, color = Muted, modifier = Modifier.padding(top = 6.dp)) }
            Text(
                listOfNotNull(
                    meta.seriesName?.takeIf { it.isNotBlank() },
                    bookDuration(current.media.duration),
                    meta.publishedYear,
                    current.media.chapters.size.takeIf { it > 0 }?.let { "$it chapters" },
                ).joinToString("  ·  "),
                fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 4.dp),
            )
            when {
                progress?.isFinished == true -> Text("Finished", color = Accent, fontSize = 13.sp, modifier = Modifier.padding(top = 14.dp))
                started != null -> Column(Modifier.padding(top = 14.dp).width(320.dp)) {
                    Text("${bookDuration(current.media.duration - started.currentTime)} left", fontSize = 13.sp, color = Accent)
                    ProgressBar(started.progress.toFloat(), Modifier.padding(top = 6.dp).clip(RoundedCornerShape(2.dp)))
                }
            }
            Row(Modifier.padding(top = 20.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                ActionButton(
                    if (started != null) "Resume" else "Play", Icons.Default.PlayArrow,
                    onClick = { onPlay(current.id, null) }, primary = true, modifier = Modifier.focusRequester(play),
                )
                if (started != null || progress?.isFinished == true) {
                    ActionButton("From the start", null, onClick = { onPlay(current.id, 0.0) })
                }
            }
            meta.description?.takeIf { it.isNotBlank() }?.let {
                Text(
                    it.replace(Regex("<[^>]+>"), " ").replace(Regex("\\s+"), " ").trim(),
                    fontSize = 13.sp, lineHeight = 19.sp, color = Muted, maxLines = 7, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(top = 22.dp),
                )
            }
        }
        if (current.media.chapters.isNotEmpty()) {
            val playing = started?.let { chapterAt(current.media.chapters, it.currentTime) }
            Column(Modifier.width(300.dp)) {
                Text("Chapters", fontSize = 15.sp, fontWeight = FontWeight.Medium, modifier = Modifier.padding(bottom = 8.dp))
                LazyColumn(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    itemsIndexed(current.media.chapters) { index, chapter ->
                        ChapterRow(index, chapter, index == playing, onClick = { onPlay(current.id, chapter.start) })
                    }
                }
            }
        }
    }
}

@Composable
private fun ChapterRow(index: Int, chapter: BookChapter, current: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(6.dp)
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth().height(34.dp),
        shape = ClickableSurfaceDefaults.shape(shape),
        scale = ClickableSurfaceDefaults.scale(focusedScale = 1.02f),
        colors = ClickableSurfaceDefaults.colors(
            containerColor = if (current) Color(0x1A7FD6C2) else Color.Transparent,
            contentColor = Color.White,
            focusedContainerColor = Color.White,
            focusedContentColor = Background,
        ),
    ) {
        Row(Modifier.fillMaxSize().padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Text("${index + 1}", fontSize = 11.sp, modifier = Modifier.width(26.dp))
            Text(
                chapter.title.ifBlank { "Chapter ${index + 1}" }, fontSize = 13.sp, maxLines = 1,
                overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            Text(bookDuration(chapter.end - chapter.start), fontSize = 11.sp)
        }
    }
}
