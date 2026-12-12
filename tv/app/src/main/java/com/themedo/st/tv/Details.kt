package com.themedo.st.tv

import android.text.format.DateFormat
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.tv.material3.Text
import coil3.compose.AsyncImage
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import java.util.Date

private const val TAG = "StTvTitle"

/**
 * A film's page: its artwork, what it is, who made it, which languages it has, and buttons to resume,
 * start over or mark it watched. Similar titles follow below.
 */
@Composable
fun TitleScreen(
    start: Item,
    session: Session,
    server: String,
    onBack: () -> Unit,
    onPlay: (Item, Boolean) -> Unit,
    onOpen: (Item) -> Unit,
) {
    BackHandler(onBack = onBack)
    val api = remember(session.token) { session.client() }
    val scope = rememberCoroutineScope()
    var item by remember(start.id) { mutableStateOf(start) }
    var similar by remember(start.id) { mutableStateOf<List<Item>>(emptyList()) }
    var similarTitle by remember(start.id) { mutableStateOf("More like this") }
    var reload by remember { mutableIntStateOf(0) }
    val primary = remember { FocusRequester() }

    // Coming back from the player refreshes the time left and the watched mark.
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { reload++ }
    LaunchedEffect(start.id, reload) {
        if (api == null) return@LaunchedEffect
        try {
            item = api.item(start.id)
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Log.w(TAG, "loading the title failed", e)
        }
    }
    LaunchedEffect(start.id) {
        if (api == null) return@LaunchedEffect
        similar = runCatching { api.similar(start.id) }
            .onFailure { if (it is CancellationException) throw it }
            .getOrDefault(emptyList())
        // A small library often has nothing Jellyfin calls similar; the best of the same genre stands in.
        if (similar.isEmpty()) {
            val details = orNull { api.item(start.id) } ?: return@LaunchedEffect
            val genre = details.genres.firstOrNull { it != "TV Movie" } ?: return@LaunchedEffect
            similar = runCatching { api.browse("Movie", "CommunityRating,SortName", true, 0, 13, genre = genre).items }
                .onFailure { if (it is CancellationException) throw it }
                .getOrDefault(emptyList())
                .filter { it.id != start.id }
            similarTitle = "More $genre"
        }
    }
    InitialFocus(ready = true, requester = primary)

    Box(Modifier.fillMaxSize()) {
        Backdrop(item, server, Modifier.fillMaxSize(), alpha = 0.85f)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            BrandClock(Modifier.align(Alignment.End).padding(end = EdgeH, top = EdgeV))
            Column(Modifier.padding(start = EdgeH).width(560.dp)) {
                TitleArt(item, server)
                val facts = listOfNotNull(
                    item.year?.toString(),
                    item.officialRating,
                    item.runtimeMinutes?.takeIf { it > 0 }?.let { if (it >= 60) "${it / 60} h ${it % 60} min" else "$it min" },
                    item.communityRating?.let { "★ %.1f".format(it) },
                    item.technical.takeIf { it.isNotEmpty() },
                ).joinToString("  ·  ")
                if (facts.isNotEmpty()) Text(facts, fontSize = 14.sp, color = Muted, modifier = Modifier.padding(top = 10.dp))
                if (item.genres.isNotEmpty()) {
                    Text(item.genres.joinToString("  ·  "), fontSize = 14.sp, color = Accent, modifier = Modifier.padding(top = 4.dp))
                }
                item.overview?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        it, fontSize = 14.sp, lineHeight = 20.sp, color = Color90,
                        maxLines = 4, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 12.dp),
                    )
                }
                Credits(item)
            }
            Row(
                Modifier.padding(start = EdgeH, top = 22.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val resumeMs = item.resumeMs
                if (resumeMs > 0) {
                    ActionButton(
                        "Resume · ${timeLeft(item)}", Glyphs.Play, onClick = { onPlay(item, false) },
                        modifier = Modifier.focusRequester(primary), primary = true,
                    )
                    ActionButton("From the start", Glyphs.Restart, onClick = { onPlay(item, true) })
                } else {
                    ActionButton("Play", Glyphs.Play, onClick = { onPlay(item, true) }, modifier = Modifier.focusRequester(primary), primary = true)
                }
                ActionButton(
                    if (item.played) "Watched" else "Mark as watched",
                    if (item.played) Glyphs.Check else null,
                    onClick = {
                        val target = !item.played
                        scope.launch {
                            runCatching { api?.setPlayed(item.id, target) }
                                .onFailure { if (it is CancellationException) throw it; Log.w(TAG, "marking failed", it) }
                            reload++
                        }
                    },
                )
                endsAt(item)?.let { Text(it, fontSize = 13.sp, color = Faint, modifier = Modifier.padding(start = 8.dp)) }
            }
            if (similar.isNotEmpty()) {
                ShelfTitle(similarTitle, Modifier.padding(top = 36.dp))
                LazyRow(
                    contentPadding = PaddingValues(start = EdgeH, end = EdgeH, bottom = EdgeV),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    items(similar, key = { it.id }) { other ->
                        MediaCard(
                            other, server, CardSize.Poster,
                            onFocus = {},
                            onClick = onOpen,
                            onLongClick = { onPlay(it, true) },
                            badges = true,
                        )
                    }
                }
            }
        }
    }
}

private val Color90 = androidx.compose.ui.graphics.Color(0xE6FFFFFF)

/** The film's logo art when it has one, its name otherwise. */
@Composable
private fun TitleArt(item: Item, server: String) {
    val logo = logoUrl(server, item, 760)
    if (logo != null) {
        AsyncImage(
            model = logo,
            contentDescription = item.title,
            contentScale = ContentScale.Fit,
            alignment = Alignment.CenterStart,
            modifier = Modifier.heightIn(max = 96.dp).widthIn(max = 380.dp).padding(top = 4.dp),
        )
    } else {
        Text(item.title, fontSize = 36.sp, fontWeight = FontWeight.Bold, lineHeight = 40.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}

/** Director, the first few actors, and the languages of the sound and the subtitles. */
@Composable
private fun Credits(item: Item) {
    val lines = listOfNotNull(
        item.directors.takeIf { it.isNotEmpty() }?.let { "Directed by ${it.take(2).joinToString(" and ")}" },
        item.cast.takeIf { it.isNotEmpty() }?.let { "With ${it.take(4).joinToString(", ")}" },
        listOfNotNull(
            item.languages("Audio").takeIf { it.isNotEmpty() }?.let { "Sound: ${it.take(3).joinToString(", ")}" },
            item.languages("Subtitle").takeIf { it.isNotEmpty() }?.let { "Subtitles: ${it.take(4).joinToString(", ")}" },
        ).joinToString("    ").takeIf { it.isNotEmpty() },
    )
    if (lines.isEmpty()) return
    Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        lines.forEach { Text(it, fontSize = 13.sp, color = Muted, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

private fun remainingMs(item: Item): Long? = item.runTimeTicks?.let { it / TICKS_PER_MS - item.resumeMs }?.takeIf { it > 0 }

/** "17 min left" or "1 h 5 min left". */
fun timeLeft(item: Item): String {
    val minutes = ((remainingMs(item) ?: 0) / 60_000).coerceAtLeast(1)
    return if (minutes >= 60) "${minutes / 60} h ${minutes % 60} min left" else "$minutes min left"
}

/** When the film would end if started (or resumed) now. */
@Composable
private fun endsAt(item: Item): String? {
    val context = LocalContext.current
    val left = remainingMs(item) ?: return null
    return "Ends at " + DateFormat.getTimeFormat(context).format(Date(System.currentTimeMillis() + left))
}
