package com.themedo.st.tv

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.BringIntoViewSpec
import androidx.compose.foundation.gestures.LocalBringIntoViewSpec
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.tv.material3.rememberCarouselState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.List
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material.icons.filled.Star
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Carousel
import androidx.tv.material3.ExperimentalTvMaterial3Api
import androidx.tv.material3.Icon
import androidx.tv.material3.NavigationDrawer
import androidx.tv.material3.NavigationDrawerItem
import androidx.tv.material3.Text
import kotlinx.coroutines.delay

@Composable
fun HomeScreen(layout: HomeLayout, model: HomeModel) {
    when (layout) {
        HomeLayout.Cinema -> CinemaHome(model)
        HomeLayout.Dock -> DockHome(model)
        HomeLayout.Spotlight -> SpotlightHome(model)
    }
}

/** Moves focus to the first card once the shelves have loaded, and only then. */
@Composable
fun InitialFocus(ready: Boolean, requester: FocusRequester) {
    var done by remember { mutableStateOf(false) }
    LaunchedEffect(ready) {
        if (!ready || done) return@LaunchedEffect
        repeat(25) {
            delay(80)
            if (requester.tryFocus()) {
                done = true
                return@LaunchedEffect
            }
        }
    }
}

@Composable
private fun TopBar(modifier: Modifier = Modifier) {
    Row(
        modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Wordmark()
        Clock()
    }
}

private sealed interface HomeRow {
    data class Media(val shelf: Shelf, val size: CardSize? = null) : HomeRow
    data object Apps : HomeRow
}

@Composable
private fun HomeRowView(row: HomeRow, model: HomeModel, firstItemModifier: Modifier) {
    when (row) {
        is HomeRow.Media -> MediaShelf(
            row.shelf, model.server, model.actions,
            size = row.size ?: if (row.shelf.shape == ImageShape.Poster) CardSize.Poster else CardSize.Landscape,
            firstItemModifier = firstItemModifier,
        )
        HomeRow.Apps -> AppsShelf(model.state, model.actions, firstItemModifier = firstItemModifier)
    }
}

// ---------------------------------------------------------------------------------------------
// Cinema: the focused title's artwork fills the top of the screen, rows scroll underneath.

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun CinemaHome(model: HomeModel) {
    val first = remember { FocusRequester() }
    InitialFocus(model.state.loaded, first)
    val state = model.state
    val newest = state.newest
    val lamp = rememberLamp()
    // Rows keep the TV's usual scrolling; the column of rows moves a whole row at a time.
    val rowSpec = LocalBringIntoViewSpec.current
    val columnSpec = with(LocalDensity.current) { keepInZone(top = 30.dp.toPx(), bottom = 44.dp.toPx()) }
    val row: @Composable (@Composable () -> Unit) -> Unit = { content ->
        CompositionLocalProvider(LocalBringIntoViewSpec provides rowSpec) { content() }
    }

    Box(Modifier.fillMaxSize()) {
        Backdrop(model.focused, model.server, Modifier.fillMaxWidth().height(400.dp))
        Column(Modifier.fillMaxSize()) {
            BrandClock(Modifier.align(Alignment.End).padding(end = EdgeH, top = EdgeV))
            Box(Modifier.fillMaxWidth().height(168.dp).padding(start = EdgeH, top = 4.dp)) {
                val focused = model.focused
                when {
                    model.libraryFocused -> LibraryDetails(state.counts)
                    focused != null -> ItemDetails(focused)
                    else -> EmptyLibraryNote(state)
                }
            }
            CompositionLocalProvider(LocalBringIntoViewSpec provides columnSpec) {
                LazyColumn(
                    Modifier.weight(1f).fadingTopEdge(14.dp),
                    contentPadding = PaddingValues(top = 4.dp, bottom = EdgeV),
                    verticalArrangement = Arrangement.spacedBy(22.dp),
                ) {
                    state.error?.let { item(key = "error") { ErrorNote(it) } }
                    // One block, so the household column can stand beside both rows.
                    item(key = "continue-apps") {
                        row {
                            Row(Modifier.fillMaxWidth().padding(end = EdgeH), verticalAlignment = Alignment.Bottom) {
                                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(22.dp)) {
                                    ContinueRow(model, Modifier.focusRequester(first))
                                    CinemaApps(state, model.actions)
                                }
                                HouseholdColumn(state, model.actions, lamp)
                            }
                        }
                    }
                    newest?.let { shelf -> item(key = "newest") { row { MediaShelf(shelf, model.server, model.actions) } } }
                }
            }
        }
    }
}

/**
 * The S.T. library tile, then what is in progress and the next episodes of shows being watched.
 * The first title takes the initial focus, the library sits one press to the left; coming back
 * from the library lands on its tile again.
 */
@Composable
private fun ContinueRow(model: HomeModel, firstModifier: Modifier) {
    val items = model.state.upNext
    val libraryFirst = items.isEmpty() || model.returnToLibrary
    Column {
        ShelfTitle(if (items.isEmpty()) "Library" else "Continue watching")
        LazyRow(
            contentPadding = PaddingValues(start = EdgeH, end = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item(key = "library") {
                LibraryTile(
                    model.state.counts,
                    onFocus = model.actions.focusLibrary,
                    onClick = model.actions.library,
                    modifier = if (libraryFirst) firstModifier else Modifier,
                )
            }
            itemsIndexed(items, key = { _, it -> it.id }) { index, item ->
                MediaCard(
                    item, model.server, CardSize.Landscape,
                    onFocus = model.actions.focus,
                    onClick = { model.actions.play(it, false) },
                    onLongClick = { model.actions.play(it, true) },
                    modifier = if (index == 0 && !libraryFirst) firstModifier else Modifier,
                )
            }
        }
    }
}

/** Header text while the library tile has focus. */
@Composable
private fun LibraryDetails(counts: LibraryCounts?) {
    Column {
        Row(verticalAlignment = Alignment.CenterVertically) {
            SeamMark(34.dp)
            Text("Library", fontSize = 30.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 14.dp))
        }
        counts?.summary?.takeIf { it.isNotEmpty() }?.let {
            Text(it, fontSize = 13.sp, color = Muted, modifier = Modifier.padding(top = 6.dp))
        }
        Text(
            "Everything on our Jellyfin, by title or by date added, with every season and episode.",
            fontSize = 13.sp, lineHeight = 18.sp, color = Muted, modifier = Modifier.padding(top = 8.dp).width(460.dp),
        )
    }
}

private val PinnedWidth = 100.dp

/** YouTube and the streaming services, then a way to every other app. */
@Composable
private fun CinemaApps(state: HomeState, actions: HomeActions) {
    Column {
        ShelfTitle("Apps")
        Row(
            Modifier.fillMaxWidth().padding(start = EdgeH, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // Six services, All apps and the household column just fit the 960 dp wide screen.
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                pinnedSlots(state.apps) { it.packageName }.forEach { (pinned, app) ->
                    if (app != null) {
                        AppTile(app, onFocus = { actions.focus(null) }, onClick = { actions.launch(app) }, width = PinnedWidth)
                    } else {
                        MissingAppTile(
                            pinned, onFocus = { actions.focus(null) }, onClick = { actions.getApp(pinned.packageName) },
                            width = PinnedWidth,
                        )
                    }
                }
                AllAppsTile(onFocus = { actions.focus(null) }, onClick = actions.allApps, height = PinnedWidth * 9 / 16)
            }
        }
    }
}

/**
 * The household's own things beside the rows, bottom up: settings, the TV's inputs, the audiobooks and the
 * living-room lamp, the last two only once this TV is paired with S.T.
 */
@Composable
private fun HouseholdColumn(state: HomeState, actions: HomeActions, lamp: LampModel?) {
    val context = LocalContext.current
    val books = remember { Books.available(context) }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        lamp?.let { LampTile(it, onFocus = { actions.focus(null) }, Modifier.padding(bottom = 6.dp)) }
        if (books) SmallActionTile("Audiobooks", "♪", onFocus = { actions.focus(null) }, onClick = actions.books)
        if (state.hasInputs) SmallActionTile("Inputs", "⇄", onFocus = { actions.focus(null) }, onClick = actions.inputs)
        SmallActionTile("Settings", "⚙", onFocus = { actions.focus(null) }, onClick = actions.settings)
    }
}

/** Every installed TV app, pinned ones first. */
@Composable
fun AllAppsScreen(model: HomeModel, onBack: () -> Unit) {
    BackHandler(onBack = onBack)
    val first = remember { FocusRequester() }
    InitialFocus(model.state.apps.isNotEmpty(), first)
    Column(Modifier.fillMaxSize()) {
        Row(
            Modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV, bottom = 16.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Apps", fontSize = 26.sp, fontWeight = FontWeight.Bold)
            BrandClock()
        }
        LazyVerticalGrid(
            columns = GridCells.Fixed(5),
            contentPadding = PaddingValues(start = EdgeH, end = EdgeH, top = 8.dp, bottom = EdgeV),
            horizontalArrangement = Arrangement.spacedBy(22.dp),
            verticalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            itemsIndexed(model.state.apps, key = { _, it -> it.packageName }) { index, app ->
                AppTile(
                    app, onFocus = {}, onClick = { model.actions.launch(app) }, width = 154.dp,
                    modifier = if (index == 0) Modifier.focusRequester(first) else Modifier,
                )
            }
        }
    }
}

private fun rowKey(row: HomeRow) = when (row) {
    is HomeRow.Media -> row.shelf.key
    HomeRow.Apps -> "apps"
}

// ---------------------------------------------------------------------------------------------
// Dock: a Jellyfin top shelf with big cards, then the apps as a grid of tiles.

private sealed interface DockTile {
    data class App(val app: TvApp) : DockTile
    data object Inputs : DockTile
    data object Settings : DockTile
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DockHome(model: HomeModel) {
    val first = remember { FocusRequester() }
    InitialFocus(model.state.loaded, first)
    val state = model.state
    val shelfItems = state.upNext.ifEmpty { state.featured }
    val tiles = state.apps.map { DockTile.App(it) } +
        listOfNotNull(DockTile.Inputs.takeIf { state.hasInputs }, DockTile.Settings)

    CompositionLocalProvider(LocalBringIntoViewSpec provides KeepVisible) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = EdgeV)) {
        item(key = "top-shelf") {
            Box(Modifier.fillMaxWidth().height(342.dp)) {
                Backdrop(model.focused, model.server, Modifier.fillMaxSize(), alpha = 0.9f)
                TopBar()
                Column(Modifier.align(Alignment.BottomStart)) {
                    val focused = model.focused
                    if (focused != null) {
                        ItemDetails(focused, Modifier.padding(start = EdgeH, bottom = 14.dp), titleSize = 26, overviewLines = 2)
                    } else if (shelfItems.isEmpty()) {
                        EmptyLibraryNote(state, Modifier.padding(start = EdgeH, bottom = 24.dp))
                    }
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = EdgeH),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        itemsIndexed(shelfItems, key = { _, it -> it.id }) { index, item ->
                            MediaCard(
                                item, model.server, CardSize.LargeLandscape,
                                onFocus = model.actions.focus,
                                onClick = { model.actions.open(it, false) },
                                onLongClick = { model.actions.open(it, true) },
                                modifier = if (index == 0) Modifier.focusRequester(first) else Modifier,
                                showLabels = false,
                            )
                        }
                    }
                }
            }
        }
        state.error?.let { item(key = "error") { ErrorNote(it, Modifier.padding(top = 12.dp)) } }
        item(key = "apps-title") { ShelfTitle("Apps", Modifier.padding(top = 22.dp)) }
        items(tiles.chunked(5), key = { row -> row.joinToString { tileKey(it) } }) { row ->
            Row(
                Modifier.padding(horizontal = EdgeH, vertical = 9.dp),
                horizontalArrangement = Arrangement.spacedBy(22.dp),
            ) {
                row.forEach { tile ->
                    when (tile) {
                        is DockTile.App -> AppTile(tile.app, onFocus = {}, onClick = { model.actions.launch(tile.app) }, width = 154.dp)
                        DockTile.Inputs -> ActionTile("Inputs", "⇄", onFocus = {}, onClick = model.actions.inputs, width = 154.dp)
                        DockTile.Settings -> ActionTile("S.T. TV", "⚙", onFocus = {}, onClick = model.actions.settings, width = 154.dp)
                    }
                }
            }
        }
        items(state.latest, key = { it.key }) { shelf ->
            MediaShelf(shelf, model.server, model.actions, Modifier.padding(top = 22.dp))
        }
    }
    }
}

/**
 * Scrolls only as far as needed to keep the focused card inside a zone that leaves [top] for its
 * row's title and [bottom] for the title and year under it. Compose asks again on every frame
 * while it scrolls, so the answer depends only on where the card is, never on where it started.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun keepInZone(top: Float, bottom: Float): BringIntoViewSpec = remember(top, bottom) {
    object : BringIntoViewSpec {
        override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
            val zoneEnd = containerSize - bottom
            return when {
                offset < top -> offset - top
                offset + size > zoneEnd -> offset + size - zoneEnd
                else -> 0f
            }
        }
    }
}

/**
 * Scrolls only as far as needed to show the focused item. Android TV's default keeps the focused
 * item about a third of the way down, which would push the Dock's top shelf off screen.
 */
@OptIn(ExperimentalFoundationApi::class)
private val KeepVisible = object : BringIntoViewSpec {
    override fun calculateScrollDistance(offset: Float, size: Float, containerSize: Float): Float {
        val end = offset + size
        return when {
            offset >= 0f && end <= containerSize -> 0f
            offset < 0f || size > containerSize -> offset
            else -> end - containerSize
        }
    }
}

private fun tileKey(tile: DockTile) = when (tile) {
    is DockTile.App -> tile.app.packageName
    DockTile.Inputs -> "inputs"
    DockTile.Settings -> "settings"
}

// ---------------------------------------------------------------------------------------------
// Spotlight: a side menu, rotating featured titles, and rows filtered by the chosen section.

private enum class Section(val label: String, val icon: ImageVector) {
    Home("Home", Icons.Filled.Home),
    Movies("Movies", Icons.Filled.Star),
    Shows("Shows", Icons.AutoMirrored.Filled.List),
    Apps("Apps", Icons.Filled.Menu),
}

@Composable
fun SpotlightHome(model: HomeModel) {
    var section by rememberSaveable { mutableStateOf(Section.Home) }
    val first = remember { FocusRequester() }
    InitialFocus(model.state.loaded, first)
    val state = model.state

    NavigationDrawer(
        drawerContent = {
            Column(
                Modifier.fillMaxHeight().padding(horizontal = 12.dp, vertical = EdgeV),
                verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
            ) {
                Section.entries.forEach { entry ->
                    NavigationDrawerItem(
                        selected = section == entry,
                        onClick = { section = entry },
                        leadingContent = { Icon(entry.icon, contentDescription = null) },
                    ) { Text(entry.label) }
                }
                Spacer(Modifier.height(24.dp))
                NavigationDrawerItem(
                    selected = false,
                    onClick = model.actions.settings,
                    leadingContent = { Icon(Icons.Filled.Settings, contentDescription = null) },
                ) { Text("Settings") }
            }
        },
    ) {
        val rows: List<HomeRow> = when (section) {
            Section.Home -> listOfNotNull<HomeRow>(state.resume?.let { HomeRow.Media(it) }, HomeRow.Apps, state.nextUp?.let { HomeRow.Media(it) }) +
                state.latest.map { HomeRow.Media(it) }
            Section.Movies -> listOfNotNull<HomeRow>(
                state.resume?.let { s -> s.copy(items = s.items.filter { it.type == "Movie" }).takeIf { it.items.isNotEmpty() } }?.let { HomeRow.Media(it) },
            ) + state.latest.filter { s -> s.items.any { it.type == "Movie" } }.map { HomeRow.Media(it, CardSize.Poster) }
            Section.Shows -> listOfNotNull<HomeRow>(state.nextUp?.let { HomeRow.Media(it) }) +
                state.latest.filter { s -> s.items.none { it.type == "Movie" } }.map { HomeRow.Media(it) }
            Section.Apps -> listOf(HomeRow.Apps)
        }
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = EdgeV),
            verticalArrangement = Arrangement.spacedBy(22.dp),
        ) {
            if (section == Section.Home && state.featured.isNotEmpty()) {
                item(key = "featured") { Featured(state.featured, model, Modifier.focusRequester(first)) }
            } else {
                item(key = "header") {
                    Row(Modifier.fillMaxWidth().padding(start = EdgeH, end = EdgeH, top = EdgeV), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(section.label, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                        Clock()
                    }
                }
            }
            if (section == Section.Home && state.featured.isEmpty()) {
                item(key = "empty") { EmptyLibraryNote(state, Modifier.padding(start = EdgeH)) }
            }
            state.error?.let { item(key = "error") { ErrorNote(it) } }
            val featuredFirst = section == Section.Home && state.featured.isNotEmpty()
            itemsIndexed(rows, key = { _, row -> rowKey(row) }) { index, row ->
                val firstRow = index == 0 && !featuredFirst
                HomeRowView(row, model, if (firstRow) Modifier.focusRequester(first) else Modifier)
            }
        }
    }
}

@OptIn(ExperimentalTvMaterial3Api::class)
@Composable
private fun Featured(items: List<Item>, model: HomeModel, modifier: Modifier = Modifier) {
    val carousel = rememberCarouselState()
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(12.dp)
    Carousel(
        itemCount = items.size,
        carouselState = carousel,
        autoScrollDurationMillis = 8_000,
        modifier = modifier
            .fillMaxWidth()
            .height(300.dp)
            .padding(start = 12.dp, end = EdgeH, top = 12.dp)
            .onFocusChanged { focused = it.hasFocus }
            .border(2.dp, if (focused) Color.White else Color.Transparent, shape)
            .clip(shape)
            .onPreviewKeyEvent { event ->
                val enter = event.key == Key.DirectionCenter || event.key == Key.Enter || event.key == Key.NumPadEnter
                if (enter && event.type == KeyEventType.KeyUp) model.actions.play(items[carousel.activeItemIndex], false)
                enter
            },
    ) { index ->
        val item = items[index]
        Box(Modifier.fillMaxSize()) {
            Backdrop(item, model.server, Modifier.fillMaxSize(), alpha = 0.95f)
            Row(Modifier.align(Alignment.TopEnd).padding(end = 24.dp, top = 16.dp)) { Clock() }
            Column(Modifier.align(Alignment.BottomStart).padding(start = 32.dp, bottom = 24.dp)) {
                Text("NEW", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Accent)
                ItemDetails(item, titleSize = 32, overviewLines = 2)
                // The carousel takes focus as a whole, so the button only mirrors that state.
                Text(
                    if (item.isSeries) "▶  Play next episode" else "▶  Play",
                    color = if (focused) Background else Color.White,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier
                        .padding(top = 14.dp)
                        .background(if (focused) Color.White else Color(0x33FFFFFF), RoundedCornerShape(50))
                        .padding(horizontal = 20.dp, vertical = 10.dp),
                )
            }
        }
    }
}
