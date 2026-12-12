package com.themedo.st.tv

import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.tv.material3.Button
import androidx.tv.material3.ButtonDefaults
import androidx.tv.material3.Text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay

class MainActivity : ComponentActivity() {
    private lateinit var session: Session
    private val layout = mutableStateOf(HomeLayout.Cinema)
    private val introChoice = mutableStateOf(IntroStyle.Backlight)

    /** The opening animation now on screen, whether a key asked to skip it, and a held moment for recording. */
    private val intro = mutableStateOf<IntroStyle?>(null)
    private val introSkipped = mutableStateOf(false)
    private val introFrozenAt = mutableStateOf<Int?>(null)
    /** Counts presses of the remote's Home button while this app is the home screen. */
    private val homePresses = mutableIntStateOf(0)
    private val swallowed = mutableSetOf<Int>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        session = Session(this)
        layout.value = session.layout
        introChoice.value = session.intro
        // A fresh start, as after the TV boots with this as its home screen.
        if (savedInstanceState == null) playIntro()
        applyExtras(intent)
        setContent {
            StTvTheme {
                Box(Modifier.fillMaxSize()) {
                    App(session, layout, introChoice, homePresses.intValue, onPreviewIntro = ::playIntro)
                    intro.value?.let { style ->
                        Intro(style, introSkipped.value, onDone = { intro.value = null }, frozenAt = introFrozenAt.value)
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.hasCategory(Intent.CATEGORY_HOME)) homePresses.intValue++
        val server = session.server
        applyExtras(intent)
        if (session.server != server) recreate() else layout.value = session.layout
    }

    override fun onStart() {
        super.onStart()
        HomeRole.stockHomeWanted = false
        // The TV is waking up: it went to sleep on this screen, or brought it forward as it did (HomeRole.kt).
        if (session.wakeIntro && getSystemService(PowerManager::class.java).isInteractive) {
            session.wakeIntro = false
            playIntro()
        }
    }

    private fun playIntro(style: IntroStyle = session.intro) {
        introFrozenAt.value = null
        introSkipped.value = false
        intro.value = style.takeIf { it != IntroStyle.Off }
    }

    /** Any key skips the animation, and does nothing else: its release is swallowed too. */
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (event.action == KeyEvent.ACTION_UP && swallowed.remove(event.keyCode)) return true
        if (intro.value != null && introFrozenAt.value == null && event.action == KeyEvent.ACTION_DOWN) {
            introSkipped.value = true
            swallowed += event.keyCode
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    /**
     * Set-up from a computer without the remote:
     * `adb shell am start -n com.themedo.st.tv/.MainActivity --es server 192.168.0.10:8096 --es layout Dock`
     *
     * `--es intro Trace` plays an opening animation; adding `--ei intro_at 600` holds it at 600 ms instead,
     * which is how its frames are recorded one by one. `--ez listen true` opens Talk to S.T. as holding Home
     * does; `--ez bridge_key` and `--es bridge` pair it with S.T. (see Bridge.kt), and `--es books_origin` points
     * Audiobooks at Audiobookshelf's proxy on that host (see Books.kt).
     */
    private fun applyExtras(intent: Intent?) {
        intent?.getStringExtra(EXTRA_SERVER)?.let(::normalizeServer)?.let { server ->
            if (server != session.server) {
                session.server = server
                session.signOut()
            }
        }
        intent?.getStringExtra(EXTRA_LAYOUT)?.let { name ->
            HomeLayout.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }?.let { session.layout = it }
        }
        if (intent?.getBooleanExtra(EXTRA_BRIDGE_KEY, false) == true) Thread { BridgeKey.ensure(applicationContext) }.start()
        intent?.getStringExtra(EXTRA_BRIDGE)?.let { address ->
            session.bridge = BridgeTarget.parse(address, intent.getStringExtra(EXTRA_BRIDGE_HOST_KEY).orEmpty())
        }
        intent?.getStringExtra(EXTRA_BOOKS_ORIGIN)?.let { origin ->
            // Only the origin itself: https, a host and a port, nothing after.
            session.booksOrigin = origin.trim().trimEnd('/').takeIf { Regex("https://[A-Za-z0-9.-]+(:\\d+)?").matches(it) }
        }
        if (intent?.getBooleanExtra(EXTRA_LISTEN, false) == true) {
            startActivity(VoiceActivity.intent(this).putExtra(EXTRA_REPLAY, intent.getBooleanExtra(EXTRA_REPLAY, false)))
        }
        intent?.getStringExtra(EXTRA_INTRO)?.let { name ->
            IntroStyle.entries.firstOrNull { it.name.equals(name, ignoreCase = true) }?.let { style ->
                playIntro(style)
                if (intent.hasExtra(EXTRA_INTRO_AT)) introFrozenAt.value = intent.getIntExtra(EXTRA_INTRO_AT, 0)
            }
        }
    }

    companion object {
        const val EXTRA_SERVER = "server"
        const val EXTRA_LAYOUT = "layout"
        const val EXTRA_INTRO = "intro"
        const val EXTRA_INTRO_AT = "intro_at"
        const val EXTRA_LISTEN = "listen"
        const val EXTRA_REPLAY = "replay"
        const val EXTRA_BRIDGE_KEY = "bridge_key"
        const val EXTRA_BRIDGE = "bridge"
        const val EXTRA_BOOKS_ORIGIN = "books_origin"
        const val EXTRA_BRIDGE_HOST_KEY = "bridge_host_key"
    }
}

private sealed interface Screen {
    data object Setup : Screen
    data object Home : Screen
    data object Settings : Screen
    data object Library : Screen
    data object AllApps : Screen
    data object Books : Screen
    /** An audiobook's page, and where Back returns to. */
    data class Book(val id: String, val back: Screen) : Screen
    /** A show's page, and where Back returns to. */
    data class Show(val series: Item, val back: Screen) : Screen
    /** A film's page, and where Back returns to. */
    data class Title(val item: Item, val back: Screen) : Screen
}

@Composable
private fun App(
    session: Session,
    layout: MutableState<HomeLayout>,
    intro: MutableState<IntroStyle>,
    homePresses: Int,
    onPreviewIntro: (IntroStyle) -> Unit,
) {
    var screen by remember { mutableStateOf<Screen>(if (session.signedIn) Screen.Home else Screen.Setup) }
    val context = LocalContext.current
    // The Home button closes whatever page is open; on the home screen itself it starts it afresh.
    LaunchedEffect(homePresses) {
        if (homePresses > 0 && screen != Screen.Setup) screen = Screen.Home
    }
    // As the TV's home screen there is nothing behind it for Back to return to.
    val isHome = remember(screen) { HomeRole.isActive(context) }
    BackHandler(enabled = isHome && screen == Screen.Home) {}
    // Audiobookshelf is only reached once its shelf has been opened, then kept for coming back to it.
    var booksOpened by remember { mutableStateOf(false) }
    val home = rememberHome(
        session,
        HomeNavigation(
            settings = { screen = Screen.Settings },
            signedOut = { screen = Screen.Setup },
            library = { screen = Screen.Library },
            show = { series -> screen = Screen.Show(series, back = Screen.Home) },
            title = { item -> screen = Screen.Title(item, back = Screen.Home) },
            allApps = { screen = Screen.AllApps },
            books = {
                booksOpened = true
                screen = Screen.Books
            },
        ),
    )
    val books = rememberBooks(active = booksOpened)
    val playBook: (String, Double?) -> Unit = { id, start -> context.startActivity(BookPlayerActivity.intent(context, id, start)) }
    val library = rememberLibrary(session)
    val libraryGrid = rememberLazyGridState()
    Box(Modifier.fillMaxSize().background(Background)) {
        when (val current = screen) {
            Screen.Setup -> SetupScreen(session, onSignedIn = { screen = Screen.Home })
            Screen.Home -> key(homePresses) { HomeScreen(layout.value, home) }
            Screen.Library -> LibraryScreen(
                library, home.server, libraryGrid,
                onBack = { screen = Screen.Home },
                onOpen = { item, fromStart ->
                    when {
                        fromStart -> home.actions.play(item, true)
                        item.isSeries -> screen = Screen.Show(item, back = Screen.Library)
                        item.type == "Movie" -> screen = Screen.Title(item, back = Screen.Library)
                        else -> home.actions.play(item, false)
                    }
                },
            )
            // Keyed, so opening a similar film starts its page fresh: scrolled up, focus on Play.
            is Screen.Title -> key(current.item.id) {
                TitleScreen(
                    current.item, session, home.server,
                    onBack = { screen = current.back },
                    onPlay = home.actions.play,
                    onOpen = { other ->
                        screen = if (other.isSeries) Screen.Show(other, back = current) else Screen.Title(other, back = current)
                    },
                )
            }
            is Screen.Show -> ShowScreen(
                current.series, session, home.server,
                onBack = { screen = current.back },
                onPlay = home.actions.play,
            )
            Screen.AllApps -> AllAppsScreen(home, onBack = { screen = Screen.Home })
            Screen.Books -> BooksScreen(
                books,
                onBack = { screen = Screen.Home },
                onOpen = { book -> screen = Screen.Book(book.id, back = Screen.Books) },
                onPlay = { book -> playBook(book.id, null) },
            )
            is Screen.Book -> key(current.id) {
                BookScreen(current.id, onBack = { screen = current.back }, onPlay = playBook)
            }
            Screen.Settings -> SettingsScreen(
                session,
                layout = layout.value,
                onLayout = { session.layout = it; layout.value = it },
                intro = intro.value,
                onIntro = { session.intro = it; intro.value = it; onPreviewIntro(it) },
                onBack = { screen = Screen.Home },
                onSignOut = { session.signOut(); screen = Screen.Setup },
                onStockHome = HomeRole.stockHomeIntent(context)?.let { launch ->
                    { HomeRole.stockHomeWanted = true; context.startActivity(launch) }
                },
            )
        }
    }
}

@Composable
private fun SetupScreen(session: Session, onSignedIn: () -> Unit) {
    var server by remember { mutableStateOf(session.server.orEmpty()) }
    var status by remember { mutableStateOf<String?>(null) }
    var code by remember { mutableStateOf<String?>(null) }
    var connecting by remember { mutableStateOf(false) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focusManager = LocalFocusManager.current
    // A server provisioned over adb starts Quick Connect straight away.
    var attempt by remember { mutableIntStateOf(if (session.server != null) 1 else 0) }
    val fieldFocus = remember { FocusRequester() }
    val connectFocus = remember { FocusRequester() }

    LaunchedEffect(attempt) {
        if (attempt == 0) return@LaunchedEffect
        code = null
        keyboard?.hide()
        focusManager.clearFocus()
        val url = normalizeServer(server)
        if (url == null) {
            status = "Enter the Jellyfin address, for example 192.168.0.10:8096"
            return@LaunchedEffect
        }
        server = url
        val api = Jellyfin(url, session.deviceName, session.deviceId)
        status = "Connecting to $url…"
        connecting = true
        try {
            api.ping()
            if (!api.quickConnectEnabled()) {
                status = "Quick Connect is off on this server. An administrator can turn it on in Dashboard → General."
                return@LaunchedEffect
            }
            session.server = url
            val started = api.initiateQuickConnect()
            code = started.code
            status = null
            val deadline = System.currentTimeMillis() + 10 * 60_000
            while (System.currentTimeMillis() < deadline) {
                delay(3_000)
                if (api.quickConnectState(started.secret).authenticated) {
                    session.signIn(api.authenticateWithQuickConnect(started.secret))
                    onSignedIn()
                    return@LaunchedEffect
                }
            }
            code = null
            status = "The code expired. Press Connect for a new one."
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            code = null
            status = "Could not reach Jellyfin at $url (${e.message})"
        } finally {
            connecting = false
        }
    }

    LaunchedEffect(code, connecting) {
        if (code == null && !connecting) {
            delay(100)
            if (server.isBlank()) fieldFocus.tryFocus() else connectFocus.tryFocus()
        }
    }

    Column(
        Modifier.fillMaxSize().padding(horizontal = 96.dp, vertical = 54.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        BrandTitle(42.dp, 34)
        val shown = code
        if (shown != null) {
            Text("Approve this TV in Jellyfin", fontSize = 22.sp, modifier = Modifier.padding(top = 18.dp))
            Text(
                "On your phone or computer open Jellyfin, choose your profile → Quick Connect, and enter",
                fontSize = 15.sp, color = Muted, modifier = Modifier.padding(top = 8.dp),
            )
            Text(
                shown.chunked(3).joinToString("  "),
                fontSize = 64.sp, fontWeight = FontWeight.Bold, letterSpacing = 6.sp,
                modifier = Modifier.padding(vertical = 18.dp),
            )
            Text("Waiting for approval…", fontSize = 14.sp, color = Faint)
        } else if (connecting) {
            Text(status.orEmpty(), fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 18.dp))
        } else {
            Text("Connect to Jellyfin", fontSize = 22.sp, modifier = Modifier.padding(top = 18.dp, bottom = 14.dp))
            ServerField(server, onChange = { server = it }, onDone = { attempt++ }, modifier = Modifier.focusRequester(fieldFocus))
            Button(onClick = { attempt++ }, modifier = Modifier.padding(top = 16.dp).focusRequester(connectFocus)) {
                Text("Connect")
            }
            status?.let { Text(it, fontSize = 14.sp, color = Muted, modifier = Modifier.padding(top = 14.dp)) }
        }
    }
}

/** The Seam mark with the app's name beside it. */
@Composable
private fun BrandTitle(markSize: androidx.compose.ui.unit.Dp, textSize: Int) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        SeamMark(markSize)
        Text("S.T. TV", fontSize = textSize.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(start = 16.dp))
    }
}

@Composable
private fun ServerField(value: String, onChange: (String) -> Unit, onDone: () -> Unit, modifier: Modifier = Modifier) {
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(8.dp)
    BasicTextField(
        value = value,
        onValueChange = onChange,
        singleLine = true,
        textStyle = TextStyle(color = Color.White, fontSize = 18.sp),
        cursorBrush = SolidColor(Accent),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
        keyboardActions = KeyboardActions(onGo = { onDone() }),
        modifier = modifier
            .width(420.dp)
            .onFocusChanged { focused = it.isFocused }
            .border(2.dp, if (focused) Accent else Color(0x33FFFFFF), shape)
            .background(CardColor, shape)
            .padding(horizontal = 16.dp, vertical = 12.dp),
        decorationBox = { inner ->
            Box {
                if (value.isEmpty()) Text("192.168.0.10:8096", fontSize = 18.sp, color = Faint)
                inner()
            }
        },
    )
}

@Composable
private fun SettingsScreen(
    session: Session,
    layout: HomeLayout,
    onLayout: (HomeLayout) -> Unit,
    intro: IntroStyle,
    onIntro: (IntroStyle) -> Unit,
    onBack: () -> Unit,
    onSignOut: () -> Unit,
    onStockHome: (() -> Unit)?,
) {
    BackHandler(onBack = onBack)
    val context = LocalContext.current
    val decoders = remember { describeDecoders(decoderMimeTypes()) }
    val firstFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(100)
        firstFocus.tryFocus()
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 96.dp, vertical = 54.dp)) {
        BrandTitle(36.dp, 30)
        Text("Home screen layout", fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 22.dp, bottom = 10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            HomeLayout.entries.forEachIndexed { index, entry ->
                val selected = entry == layout
                Button(
                    onClick = { onLayout(entry) },
                    modifier = if (index == 0) Modifier.focusRequester(firstFocus) else Modifier,
                    colors = if (selected) ButtonDefaults.colors(containerColor = Accent, contentColor = Background)
                    else ButtonDefaults.colors(),
                ) { Text(entry.label) }
            }
        }
        Text(layout.description, fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 8.dp))

        Text("Opening animation", fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 22.dp, bottom = 10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            IntroStyle.entries.forEach { entry ->
                Button(
                    onClick = { onIntro(entry) },
                    colors = if (entry == intro) ButtonDefaults.colors(containerColor = Accent, contentColor = Background)
                    else ButtonDefaults.colors(),
                ) { Text(entry.label) }
            }
        }
        Text(
            "${intro.description}. Plays when the TV is switched on and when the app starts; any key skips it.",
            fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 8.dp),
        )

        Text("Home screen", fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 26.dp, bottom = 6.dp))
        val isHome = remember { HomeRole.isActive(context) }
        Text(
            if (isHome) "S.T. is this TV's home screen: the Home button, Back out of an app and switching the TV on all lead here."
            else "The Home button still opens Google TV. Switching over is done from a computer, see HomeRole.kt.",
            fontSize = 14.sp,
        )
        if (onStockHome != null) {
            Text(
                "Google TV's own home stays installed; the remote's Settings button keeps using it.",
                fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 4.dp),
            )
            Button(onClick = onStockHome, modifier = Modifier.padding(top = 10.dp)) { Text("Open Google TV home") }
        }

        Text("Jellyfin", fontSize = 16.sp, color = Muted, modifier = Modifier.padding(top = 26.dp, bottom = 6.dp))
        Text("${session.userName ?: "Not signed in"} on ${session.server ?: "no server"}", fontSize = 14.sp)
        Text("This TV plays without conversion: $decoders", fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 4.dp))
        Text("Version ${BuildConfig.VERSION_NAME} · ${session.deviceName}", fontSize = 13.sp, color = Faint, modifier = Modifier.padding(top = 4.dp))

        Row(Modifier.padding(top = 26.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
            Button(onClick = onBack) { Text("Back to home") }
            Button(onClick = onSignOut) { Text("Sign out") }
        }
    }
}
