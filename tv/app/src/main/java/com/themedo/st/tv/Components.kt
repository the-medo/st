package com.themedo.st.tv

import android.text.format.DateFormat
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Border
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Card
import androidx.tv.material3.CardDefaults
import androidx.tv.material3.Icon
import androidx.tv.material3.LocalContentColor
import androidx.tv.material3.MaterialTheme
import androidx.tv.material3.Text
import androidx.tv.material3.darkColorScheme
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.crossfade
import kotlinx.coroutines.delay
import java.util.Date

val Accent = Color(0xFF7FD6C2)
val Background = Color(0xFF0E1116)
val CardColor = Color(0xFF1B2028)
val Muted = Color(0xB3FFFFFF)
val Faint = Color(0x66FFFFFF)

/** Overscan-safe margins for a 960x540dp TV canvas. */
val EdgeH = 48.dp
val EdgeV = 27.dp

@Composable
fun StTvTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Accent,
            onPrimary = Background,
            background = Background,
            onBackground = Color.White,
            surface = CardColor,
            onSurface = Color.White,
        ),
    ) {
        // Text outside a tv-material Surface would otherwise default to black.
        CompositionLocalProvider(LocalContentColor provides Color.White, content = content)
    }
}

/** Card sizes in dp; the TV renders 1920x1080 at 2x, so the canvas is 960x540. */
enum class CardSize(val width: Dp, val height: Dp, val shape: ImageShape, val imageWidth: Int) {
    Landscape(176.dp, 99.dp, ImageShape.Landscape, 400),
    LargeLandscape(248.dp, 140.dp, ImageShape.Landscape, 560),
    Poster(104.dp, 156.dp, ImageShape.Poster, 240),
}

private val cardShape = RoundedCornerShape(8.dp)

@Composable
private fun cardBorder() = CardDefaults.border(
    focusedBorder = Border(BorderStroke(2.dp, Color.White), shape = cardShape),
)

@Composable
fun MediaCard(
    item: Item,
    server: String,
    size: CardSize,
    onFocus: (Item) -> Unit,
    onClick: (Item) -> Unit,
    onLongClick: (Item) -> Unit,
    modifier: Modifier = Modifier,
    showLabels: Boolean = true,
    label: String = item.title,
    sublabel: String = item.subtitle,
    badges: Boolean = false,
) {
    Column(Modifier.width(size.width)) {
        Card(
            onClick = { onClick(item) },
            onLongClick = { onLongClick(item) },
            modifier = modifier
                .size(size.width, size.height)
                .onFocusChanged { if (it.isFocused) onFocus(item) },
            shape = CardDefaults.shape(cardShape),
            scale = CardDefaults.scale(focusedScale = 1.06f),
            border = cardBorder(),
            colors = CardDefaults.colors(containerColor = CardColor),
        ) {
            Box(Modifier.fillMaxSize()) {
                val url = imageUrl(server, item, size.shape, size.imageWidth)
                if (url != null) {
                    AsyncImage(
                        model = url,
                        contentDescription = item.title,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    Text(
                        item.title,
                        modifier = Modifier.align(Alignment.Center).padding(8.dp),
                        textAlign = TextAlign.Center,
                        fontSize = 12.sp,
                        maxLines = 3,
                    )
                }
                item.progress?.let { ProgressBar(it, Modifier.align(Alignment.BottomStart)) }
                if (badges) WatchedBadge(item, Modifier.align(Alignment.TopEnd).padding(6.dp))
            }
        }
        if (showLabels) CardLabels(label, sublabel)
    }
}

@Composable
private fun CardLabels(label: String, sublabel: String) {
    Text(
        label,
        modifier = Modifier.padding(top = 6.dp),
        fontSize = 12.sp,
        fontWeight = FontWeight.Medium,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
    )
    if (sublabel.isNotEmpty()) {
        Text(sublabel, fontSize = 11.sp, color = Faint, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/**
 * Moves focus here and says whether it did. Since Compose 1.8 a requester that is not attached yet
 * only logs a warning instead of throwing, so retry loops need the answer, not an exception.
 */
fun FocusRequester.tryFocus(): Boolean = runCatching { requestFocus(FocusDirection.Enter) }.getOrDefault(false)

/** A tick on a watched title, or how many episodes of a show are left to watch. */
@Composable
fun WatchedBadge(item: Item, modifier: Modifier = Modifier) {
    val unplayed = item.userData?.unplayedItemCount ?: 0
    when {
        item.played -> Box(modifier.size(20.dp).background(Accent, CircleShape), contentAlignment = Alignment.Center) {
            Icon(Glyphs.Check, contentDescription = "Watched", tint = Background, modifier = Modifier.size(14.dp))
        }
        item.isSeries && unplayed > 0 -> Text(
            "$unplayed",
            modifier.background(Accent, RoundedCornerShape(10.dp)).padding(horizontal = 7.dp, vertical = 1.dp),
            fontSize = 11.sp,
            fontWeight = FontWeight.Bold,
            color = Background,
        )
    }
}

/** A labelled button with an optional glyph; the primary one is mint. */
@Composable
fun ActionButton(
    label: String,
    icon: ImageVector?,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
) {
    Button(
        onClick = onClick,
        modifier = modifier,
        contentPadding = PaddingValues(start = if (icon != null) 16.dp else 20.dp, end = 20.dp, top = 8.dp, bottom = 8.dp),
        scale = ButtonDefaults.scale(focusedScale = 1.05f),
        colors = ButtonDefaults.colors(
            containerColor = if (primary) Accent else Color(0x26FFFFFF),
            contentColor = if (primary) Background else Color.White,
            focusedContainerColor = Color.White,
            focusedContentColor = Background,
        ),
    ) {
        if (icon != null) {
            Icon(icon, contentDescription = null, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(8.dp))
        }
        Text(label, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    }
}

/**
 * A list of choices sliding over the right edge of the screen, for a sort order, a genre or a
 * subtitle track. Its own window keeps focus inside it; Back closes it.
 */
@Composable
fun ChoicePanel(
    title: String,
    options: List<String>,
    selected: Int,
    onChoose: (Int) -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        val focus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            repeat(25) {
                delay(60)
                if (focus.tryFocus()) return@LaunchedEffect
            }
        }
        Box(Modifier.fillMaxSize()) {
            Column(
                Modifier.align(Alignment.CenterEnd).fillMaxHeight().width(340.dp)
                    .background(Color(0xF5161B23))
                    .padding(start = 20.dp, end = 20.dp, top = EdgeV + 8.dp),
            ) {
                Text(title, fontSize = 20.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 14.dp, bottom = 14.dp))
                LazyColumn(
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    contentPadding = PaddingValues(bottom = EdgeV),
                ) {
                    itemsIndexed(options) { index, label ->
                        val isSelected = index == selected
                        Button(
                            onClick = { onChoose(index) },
                            modifier = Modifier.fillMaxWidth()
                                .then(if (index == selected.coerceIn(0, options.lastIndex)) Modifier.focusRequester(focus) else Modifier),
                            shape = ButtonDefaults.shape(RoundedCornerShape(8.dp)),
                            scale = ButtonDefaults.scale(focusedScale = 1f),
                            contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp),
                            colors = ButtonDefaults.colors(
                                containerColor = Color.Transparent,
                                contentColor = if (isSelected) Accent else Color.White,
                                focusedContainerColor = Color.White,
                                focusedContentColor = Background,
                            ),
                        ) {
                            Text(label, fontSize = 15.sp, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            if (isSelected) Icon(Glyphs.Check, contentDescription = "Selected", modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }
        }
    }
}

/** The S.T. Seam mark in ivory, generated from brand/st-seam.svg. */
@Composable
fun SeamMark(size: Dp, modifier: Modifier = Modifier) {
    Image(painterResource(R.drawable.seam_mark), contentDescription = "S.T.", modifier = modifier.size(size))
}

/** The logo beside the time, for the top right corner. */
@Composable
fun BrandClock(modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        SeamMark(22.dp)
        Box(Modifier.padding(horizontal = 14.dp).size(1.dp, 18.dp).background(Faint))
        Clock()
    }
}

/** Opens the S.T. library: everything on Jellyfin, not only what is new or in progress. */
@Composable
fun LibraryTile(
    counts: LibraryCounts?,
    onFocus: () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    size: CardSize = CardSize.Landscape,
) {
    Column(Modifier.width(size.width)) {
        Card(
            onClick = onClick,
            modifier = modifier.size(size.width, size.height).onFocusChanged { if (it.isFocused) onFocus() },
            shape = CardDefaults.shape(cardShape),
            scale = CardDefaults.scale(focusedScale = 1.06f),
            border = cardBorder(),
            colors = CardDefaults.colors(containerColor = CardColor),
        ) {
            Box(
                Modifier.fillMaxSize().background(
                    Brush.linearGradient(listOf(Color(0xFF2A2C31), Color(0xFF191918))),
                ),
                contentAlignment = Alignment.Center,
            ) {
                SeamMark(46.dp)
            }
        }
        CardLabels("Library", counts?.short?.takeIf { it.isNotEmpty() } ?: "Movies and shows")
    }
}

/** Three by three dots, the usual sign for "all apps". */
@Composable
private fun AppGridGlyph(modifier: Modifier = Modifier) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(3.dp)) {
        repeat(3) {
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                repeat(3) { Box(Modifier.size(5.dp).background(Accent, RoundedCornerShape(1.5.dp))) }
            }
        }
    }
}

@Composable
fun AllAppsTile(onFocus: () -> Unit, onClick: () -> Unit, modifier: Modifier = Modifier, width: Dp = 80.dp, height: Dp = 68.dp) {
    Card(
        onClick = onClick,
        modifier = modifier.size(width, height).onFocusChanged { if (it.isFocused) onFocus() },
        shape = CardDefaults.shape(cardShape),
        scale = CardDefaults.scale(focusedScale = 1.08f),
        border = cardBorder(),
        colors = CardDefaults.colors(containerColor = Color(0xFF242B35)),
    ) {
        Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
            AppGridGlyph()
            Text("All apps", fontSize = 11.sp, modifier = Modifier.padding(top = 6.dp))
        }
    }
}

/** A pinned app that is not on this TV; opens its Play Store page. */
@Composable
fun MissingAppTile(app: PinnedApp, onFocus: () -> Unit, onClick: () -> Unit, modifier: Modifier = Modifier, width: Dp = 120.dp) {
    Card(
        onClick = onClick,
        modifier = modifier.size(width, width * 9 / 16).onFocusChanged { if (it.isFocused) onFocus() },
        shape = CardDefaults.shape(cardShape),
        scale = CardDefaults.scale(focusedScale = 1.08f),
        border = cardBorder(),
        colors = CardDefaults.colors(containerColor = CardColor),
    ) {
        Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
            Text(app.label, fontSize = 14.sp, fontWeight = FontWeight.Medium)
            Text("Not installed", fontSize = 10.sp, color = Faint, modifier = Modifier.padding(top = 2.dp))
        }
    }
}

/** A low, narrow tile for things used rarely: Inputs, settings. */
@Composable
fun SmallActionTile(label: String, glyph: String, onFocus: () -> Unit, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Card(
        onClick = onClick,
        modifier = modifier.size(100.dp, 32.dp).onFocusChanged { if (it.isFocused) onFocus() },
        shape = CardDefaults.shape(RoundedCornerShape(6.dp)),
        scale = CardDefaults.scale(focusedScale = 1.06f),
        border = CardDefaults.border(focusedBorder = Border(BorderStroke(2.dp, Color.White), shape = RoundedCornerShape(6.dp))),
        colors = CardDefaults.colors(containerColor = Color(0xFF242B35)),
    ) {
        // Tight enough for "Audiobooks" on one line in the 100 dp column.
        Row(Modifier.fillMaxSize().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(glyph, fontSize = 13.sp, color = Accent)
            Text(label, fontSize = 12.sp, maxLines = 1, softWrap = false, modifier = Modifier.padding(start = 6.dp))
        }
    }
}

/** A pill for choosing a tab, sort order or season; a picker chip ends with a small arrow. */
@Composable
fun Chip(label: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, picker: Boolean = false) {
    Button(
        onClick = onClick,
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp),
        scale = ButtonDefaults.scale(focusedScale = 1.05f),
        colors = if (selected) {
            ButtonDefaults.colors(
                containerColor = Accent, contentColor = Background,
                focusedContainerColor = Color.White, focusedContentColor = Background,
            )
        } else {
            ButtonDefaults.colors(
                containerColor = Color(0x1FFFFFFF), contentColor = Color.White,
                focusedContainerColor = Color.White, focusedContentColor = Background,
            )
        },
    ) {
        Text(if (picker) "$label  ▾" else label, fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}

@Composable
fun ProgressBar(progress: Float, modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().height(4.dp).background(Color(0x80000000))) {
        Box(Modifier.fillMaxHeight().fillMaxWidth(progress).background(Accent))
    }
}

@Composable
fun AppTile(
    app: TvApp,
    onFocus: () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 144.dp,
) {
    val bitmap = remember(app.packageName) { app.image?.asImageBitmap() }
    Card(
        onClick = onClick,
        modifier = modifier.size(width, width * 9 / 16).onFocusChanged { if (it.isFocused) onFocus() },
        shape = CardDefaults.shape(cardShape),
        scale = CardDefaults.scale(focusedScale = 1.08f),
        border = cardBorder(),
        colors = CardDefaults.colors(containerColor = CardColor),
    ) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            when {
                bitmap != null && app.isBanner -> Image(
                    bitmap, app.label, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize(),
                )
                bitmap != null -> Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Image(bitmap, app.label, modifier = Modifier.size(width / 3))
                    Text(app.label, fontSize = 11.sp, maxLines = 1, modifier = Modifier.padding(top = 4.dp))
                }
                else -> Text(app.label, fontSize = 13.sp)
            }
        }
    }
}

/** A tile for an action rather than an app: Inputs, settings. */
@Composable
fun ActionTile(
    label: String,
    glyph: String,
    onFocus: () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    width: Dp = 144.dp,
) {
    Card(
        onClick = onClick,
        modifier = modifier.size(width, width * 9 / 16).onFocusChanged { if (it.isFocused) onFocus() },
        shape = CardDefaults.shape(cardShape),
        scale = CardDefaults.scale(focusedScale = 1.08f),
        border = cardBorder(),
        colors = CardDefaults.colors(containerColor = Color(0xFF242B35)),
    ) {
        Column(Modifier.fillMaxSize(), Arrangement.Center, Alignment.CenterHorizontally) {
            Text(glyph, fontSize = 22.sp, color = Accent)
            Text(label, fontSize = 12.sp, modifier = Modifier.padding(top = 2.dp))
        }
    }
}

@Composable
fun ShelfTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        modifier = modifier.padding(start = EdgeH, bottom = 8.dp),
        fontSize = 14.sp,
        fontWeight = FontWeight.SemiBold,
        color = Muted,
    )
}

/** A titled horizontal row of media cards. */
@Composable
fun MediaShelf(
    shelf: Shelf,
    server: String,
    actions: HomeActions,
    modifier: Modifier = Modifier,
    size: CardSize = if (shelf.shape == ImageShape.Poster) CardSize.Poster else CardSize.Landscape,
    firstItemModifier: Modifier = Modifier,
) {
    Column(modifier) {
        ShelfTitle(shelf.title)
        LazyRow(
            contentPadding = PaddingValues(horizontal = EdgeH),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            itemsIndexed(shelf.items, key = { _, it -> it.id }) { index, item ->
                MediaCard(
                    item, server, size,
                    onFocus = actions.focus,
                    onClick = { actions.open(it, false) },
                    onLongClick = { actions.open(it, true) },
                    modifier = if (index == 0) firstItemModifier else Modifier,
                )
            }
        }
    }
}

/** Installed apps, then the TV's input picker and this app's settings. */
@Composable
fun AppsShelf(
    state: HomeState,
    actions: HomeActions,
    modifier: Modifier = Modifier,
    title: String? = "Apps",
    firstItemModifier: Modifier = Modifier,
) {
    Column(modifier) {
        title?.let { ShelfTitle(it) }
        LazyRow(
            contentPadding = PaddingValues(horizontal = EdgeH),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            itemsIndexed(state.apps, key = { _, it -> it.packageName }) { index, app ->
                AppTile(
                    app,
                    onFocus = { actions.focus(null) },
                    onClick = { actions.launch(app) },
                    modifier = if (index == 0) firstItemModifier else Modifier,
                )
            }
            if (state.hasInputs) {
                item(key = "inputs") {
                    ActionTile("Inputs", "⇄", onFocus = { actions.focus(null) }, onClick = actions.inputs)
                }
            }
            item(key = "settings") {
                ActionTile("S.T. TV", "⚙", onFocus = { actions.focus(null) }, onClick = actions.settings)
            }
        }
    }
}

/** Full-bleed artwork of the focused item, fading into the background on the left and bottom. */
@Composable
fun Backdrop(item: Item?, server: String, modifier: Modifier = Modifier, alpha: Float = 0.7f) {
    val context = LocalContext.current
    Box(modifier) {
        val url = item?.let { backdropUrl(server, it, 1280) }
        if (url != null) {
            AsyncImage(
                model = ImageRequest.Builder(context).data(url).crossfade(400).build(),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                alpha = alpha,
                modifier = Modifier.fillMaxSize(),
            )
        }
        Box(
            Modifier.fillMaxSize().background(
                Brush.horizontalGradient(0f to Background, 0.55f to Background.copy(alpha = 0.55f), 1f to Color.Transparent),
            ),
        )
        Box(
            Modifier.fillMaxSize().background(
                Brush.verticalGradient(0.35f to Color.Transparent, 1f to Background),
            ),
        )
    }
}

/** Title, facts and synopsis of the focused item. */
@Composable
fun ItemDetails(item: Item, modifier: Modifier = Modifier, titleSize: Int = 30, overviewLines: Int = 3) {
    Column(modifier) {
        Text(
            item.title,
            fontSize = titleSize.sp,
            fontWeight = FontWeight.Bold,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        val facts = factsLine(item)
        if (facts.isNotEmpty()) {
            Text(facts, fontSize = 13.sp, color = Muted, modifier = Modifier.padding(top = 4.dp), maxLines = 1)
        }
        item.overview?.takeIf { it.isNotBlank() }?.let {
            Text(
                it,
                fontSize = 13.sp,
                lineHeight = 18.sp,
                color = Muted,
                maxLines = overviewLines,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(top = 8.dp).width(460.dp),
            )
        }
    }
}

fun factsLine(item: Item, genres: Boolean = true): String = listOfNotNull(
    if (item.isEpisode) listOfNotNull(item.episodeCode, item.name).joinToString(" ") else null,
    item.year?.toString(),
    item.officialRating,
    item.runtimeMinutes?.takeIf { it > 0 }?.let { if (it >= 60) "${it / 60} h ${it % 60} min" else "$it min" },
    item.communityRating?.let { "★ %.1f".format(it) },
    item.resumeMs.takeIf { it > 0 }?.let { ms ->
        item.runTimeTicks?.let { total -> "${((total / TICKS_PER_MS - ms) / 60_000).coerceAtLeast(1)} min left" }
    },
    item.genres.takeIf { genres && it.isNotEmpty() && !item.isEpisode }?.take(2)?.joinToString(", "),
).joinToString("  ·  ")

@Composable
fun Clock(modifier: Modifier = Modifier) {
    val context = LocalContext.current
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) {
        while (true) {
            now = System.currentTimeMillis()
            delay(60_000 - now % 60_000)
        }
    }
    Text(DateFormat.getTimeFormat(context).format(Date(now)), modifier = modifier, fontSize = 18.sp, color = Muted)
}

@Composable
fun Wordmark(modifier: Modifier = Modifier) {
    SeamMark(24.dp, modifier)
}

/** Shown where the focused title would be while the library has nothing to offer. */
@Composable
fun EmptyLibraryNote(state: HomeState, modifier: Modifier = Modifier) {
    if (!state.loaded || state.error != null) return
    Column(modifier) {
        Text("Nothing to watch yet", fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Text(
            "Movies and shows added to Jellyfin appear here, with what you were watching first.",
            fontSize = 13.sp, color = Muted, modifier = Modifier.padding(top = 6.dp).width(460.dp),
        )
    }
}

/** Fades scrolled content out over its top [height], so a half-hidden row title does not show as a sliver. */
fun Modifier.fadingTopEdge(height: Dp): Modifier = this
    .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    .drawWithContent {
        drawContent()
        drawRect(
            brush = Brush.verticalGradient(0f to Color.Transparent, 1f to Color.Black, startY = 0f, endY = height.toPx()),
            size = Size(size.width, height.toPx()),
            blendMode = BlendMode.DstIn,
        )
    }

@Composable
fun ErrorNote(message: String, modifier: Modifier = Modifier) {
    Text(message, modifier = modifier.padding(horizontal = EdgeH), fontSize = 13.sp, color = Color(0xFFFFB4A9))
}
