# S.T. Widgets

Books, Upcoming, Agenda, Upcoming tasks, Agents, Agent usage, Gallery, Floor lamp, Add note, Talk to S.T. and Mobile mode for Android 12 and later. The companion appears in the home-screen widget picker. The existing Chrome installation handles planner editors and conversations.

## Install

1. Install [Obtainium](https://github.com/ImranR98/Obtainium/releases/latest) and allow it to install apps.
2. [Add S.T. Widgets to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.themedo.st.widgets%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fthe-medo%2Fst%22%2C%22author%22%3A%22the-medo%22%2C%22name%22%3A%22S.T.%20Widgets%22%2C%22additionalSettings%22%3A%22%7B%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5ES%5C%5C%5C%5C.T%5C%5C%5C%5C.%20Widgets%20%5C%22%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Est-widgets%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5B0-9%5D%2B%5C%5C%5C%5C.%5B0-9%5D%2B%5C%5C%5C%5C.%5B0-9%5D%2B%5C%22%2C%5C%22sortMethodChoice%5C%22%3A%5C%22smartname%5C%22%2C%5C%22verifyLatestTag%5C%22%3Afalse%7D%22%7D), then install **S.T. Widgets** through Obtainium. Enable **background silent installs** in Obtainium for automatic updates.
3. Connect to your tailnet. Open the S.T. home page on the phone and tap **Connect Android widgets**. Confirm the private address in the dialog.
4. Long-press the home screen, choose **Widgets → S.T. Widgets**, and place or resize a widget. You can also connect by tapping an unconfigured widget and entering the private Tailscale HTTPS address of the S.T. console.

**Floor lamp** starts at one column by two rows. Long-press it on the home screen and drag its vertical resize handle to make it three rows tall. Tap a shade to toggle that bulb, or tap the stand to turn the lamp on. Each lit shade shows a bright warm-white beam, even at 1% brightness. Tap **•••** underneath the stand, then choose a bulb for power, brightness, colour or the 2700 K warm-white reset. The widget follows the shade order saved in **Device dashboard → Arrange bulbs**. It reads the lamp again when you use a control. When the widget is placed on a paired phone, it registers for silent updates if the S.T. server has Android push configured. Home Assistant power and availability changes for these three bulbs trigger a collapsible FCM data message. The phone fetches the latest lamp state over Tailscale and redraws the widget. The message contains a refresh hint and delivery identifiers. Agent notifications and mobile mode have separate subscriptions. Android can delay normal-priority delivery during Doze. Periodic widget refresh and opening the bulb menu also read the current state.

**Agenda** groups events by day in calendar-colored pills. Timed events show the local start time. Tap a pill to open that occurrence, today’s date to open Calendar, or **+** to add an event. **Upcoming tasks** starts with overdue tasks, shows a heading for each day from today through the next six days, and groups the following two weeks under **Other**. Only tasks with a scheduled date appear. Tap a task to open its native detail sheet. Tap the circle to complete the occurrence, the title to rename it, or a field to edit its schedule, project, priority, description, labels, location or deadline. The menu opens the full task in S.T. The priority-colored circle in the widget still completes an occurrence directly. Tap **+** to add a task from the home screen. Choose a project and priority, or open **+** inside the editor for a description or location. P1 is red, P2 orange, P3 blue and P4 neutral. **Date** sets the schedule, time and repeat rule. **Deadline** sets a separate finish-by date. **Agents** shows project icons and conversation titles. Orange titles need input, blue titles are working and bold white titles have a finished, unread reply. Tap a conversation to open it, **+** to start one, or the space left of refresh to open Agents. **Talk to S.T.** starts the system speech recognition activity and returns the reply to this phone. Speech provider and offline language support depend on the handset. The personal phone uses its own S.T. voice endpoint.

**Upcoming** combines scheduled tasks and calendar events in the same day sections as Upcoming tasks, ordered by time. It keeps task priority circles, direct completion and native detail editing, alongside Agenda’s calendar-colored event pills and occurrence links. Ongoing events appear under Today; ended events disappear. The next seven days have individual headings, with the following two weeks under **Other**, including dates on those event pills. Tap **+** and choose **Task** or **Calendar event** to open the existing task sheet or calendar editor. The title opens the planner. The separate Agenda and Upcoming tasks widgets remain available.

**Add note** is a one-cell **+**. Tap it, write your note, and tap **Save** to put it in your default S.T. notebook. The first line supplies the title.

**Agent usage** starts in Weekly view for the Codex, Claude and Antigravity accounts used by New conversation. Tap **Weekly** beside **Usage left** to see Session, then tap **Session** to switch back. Each widget remembers its selection and switches immediately using the saved readings. Each meter shows the percentage left and the reset time on your phone’s clock. One-off limit resets show their remaining count and next expiry in either view. The compact view omits Claude usage credits and Antigravity’s “Other models” session and weekly limits. Tap a provider or the title to open New conversation, or tap refresh to check usage now.

The list widgets remember their last data on the phone and refresh about every 30 minutes as Android permits. Tap ↻ or the offline retry message for an immediate check. The refresh button shows a spinner and **Refreshing…** replaces the status while the check is queued or running; saved items stay visible. The spinner clears when the check finishes, and a failed check restores the retry message. Upcoming, Agenda and Upcoming tasks refresh together, including after task creation, edits and completion. Widget links open the requested page in the installed S.T. web app. Both the normal console address and the paired Tailscale address are supported. If Android has no matching app, the link opens in the default browser.

**Gallery** shows photos from the dedicated **Faceplate** album in Immich. It starts in shuffle mode and changes photos about every 30 minutes as Android permits. Tap the shuffle icon for another photo now. Tap the picture or the gallery icon to browse thumbnails and pin a favorite. Choose **Switch to shuffle** in the picker to resume rotation. Each widget remembers its own choice and keeps the last photo available offline. Gallery requires the matching S.T. gateway and STapp coordinator.

Conversation links from widgets and new phone notifications reopen the conversation with its message composer, including after its previous terminal has ended. Older saved-history links offer **Continue conversation**. Archived or unavailable conversations stay in their history view.

To check link handling, long-press the **S.T. web app** icon, tap **App info → Open by default** and enable **Open supported links**. If **Add link** appears, select the console’s hostname. If App info shows Chrome, open the S.T. home page in Chrome and choose **Install app** from the menu. A plain home-screen shortcut opens in a browser tab.

## Books

Pair with the same S.T. instance as your other widgets. Open **S.T. Widgets → Open Books** or tap the **Books** widget. The Books web page also offers a headphone icon on Android. Books requires the [owner's Audiobookshelf connection](../sm-manager/PRODUCTION_V2.md#audiobookshelf).

Tap a cover for streaming or download options. Download a book before going offline, then find it under **Downloads**. The first play after switching devices checks the saved time, including an intentional rewind. If the check fails, choose **Retry** or explicitly **Play offline** using the phone's copy. Pending progress retries when connected. When both devices have moved, the player asks which time to use. Check the phone before removing a download or clearing app data.

The widget adapts to the available space. Resize it vertically for a larger cover, progress and saved time. Playback also works with Android's media controls and headphones. The system controls the lock-screen layout. Tap the player to open chapters, skip ten seconds, add bookmarks, change speed or set a sleep timer. The service streams original tracks or plays private downloads in the background.

## Mobile mode

Open **S.T. Widgets** from the app launcher, connect to S.T. if needed, and tap **Enable phone notifications**. Allow Android notifications when prompted. This registers this installation and enables mobile mode. Tap **Send test notification** to check that an alert reaches the notification tray. An unregistered Mobile mode widget opens this setup too.

Tap the phone icon beside **Active chats** or tap the widget to change the same setting on the Steam Machine. The Agents icon turns orange and the widget turns green when enabled. The server sends a notification when a conversation needs input or finishes with an unread reply. Tap the alert to open that conversation. Switching on starts with the current inbox and leaves older items quiet.

The widget confirms a tap with the server over Tailscale. Changes made in Agents appear on the next widget refresh. Native notifications use Firebase Cloud Messaging (FCM); Google Play services wakes S.T. Widgets to display an Android notification even when the app and Chrome are closed. No phone polling or foreground service is needed. The phone needs internet for delivery; Tailscale is needed for registration and opening private conversations. Android notification settings, a force-stopped app, or device power restrictions can prevent delivery.

Chrome's **Enable phone notifications** on S.T. Home remains a separate Web Push option. If you previously enabled it and now use native alerts, disable that site's Chrome notifications to avoid receiving both. A different browser's registration does not register S.T. Widgets.

### Server setup

Create a Firebase project and register an Android app with package `com.themedo.st.widgets`. Enable the FCM HTTP v1 and Firebase Installations APIs. Give a dedicated service account only `cloudmessaging.messages.create` in that project. Keep its JSON key on the server.

Place these files in the Agents service's private `$OVIS_STATE_DIR/st-mobile/` directory, with directory permissions `0700` and file permissions `0600`:

- `firebase-service-account.json`: the dedicated sender's service account key.
- `firebase.json`: Android client options extracted from Firebase's `google-services.json`:

```json
{
  "projectId": "your-firebase-project",
  "applicationId": "1:123456789:android:your-app-id",
  "senderId": "123456789",
  "apiKey": "your-android-client-api-key"
}
```

These values come from `project_info.project_id`, the matching client's `client_info.mobilesdk_app_id`, `project_info.project_number`, and its `api_key[0].current_key`. The authenticated owner API returns these public client options when the phone registers. The APK contains no installation-specific Firebase configuration and needs no extra CI secrets. The private sender key never reaches the phone. Follow the normal SM Manager deployment procedure to load the configuration; do not restart production for a branch preview.

Registered tokens are saved in private `android-devices.json`. Token refresh replaces the previous token for that installation; Android periodically renews registration and retries network failures. FCM explicitly retired tokens are removed. A failed test reports failure instead of claiming successful delivery. Missing Firebase configuration leaves browser push working and reports native push as unavailable.

Native alerts send the conversation title, generic completion/input text and conversation link through FCM; they do not include replies or transcripts. These two agent alert types use high priority, a 90-second lifetime and bounded retries. The Android receiver rejects expired alerts, deduplicates retries, and ignores alerts for an old S.T. connection. Enabling mobile mode takes a fresh baseline without replaying the old inbox.

FCM references: [Android setup](https://firebase.google.com/docs/cloud-messaging/android/get-started), [server authentication and HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api).

### Verify notifications

From `sm-manager`, run `bun test services/ovis/mobile-mode.test.ts services/ovis/native-push.test.ts`. From `widgets`, run the Android unit tests and APK build below. The instrumented `PushDeliveryTest` checks native notification posting, duplicate suppression and rejection of alerts for an old connection on an emulator with notification permission granted. Its live test is skipped unless a private `files/push-fixture.json` containing `{ "id": "a-test-installation-uuid", "config": { ...Firebase client options... } }` is supplied to the debug app. It writes the resulting token only to private `files/push-fixture-token`, allowing a host-side sender to verify real FCM delivery with the app process closed. Never commit fixture options, tokens or sender credentials.

## Release

The Android version is **1.0.N**, where N counts changes to Android packaging and runtime sources on the first-parent history of main. The release tag is `widgets-v1.0.N`. Documentation, tests, web, planner and voice-server changes alone leave the phone version alone.

The Android workflow builds and tests the APK. For a qualifying push to main it signs the release with the repository’s `ST_WIDGETS_KEYSTORE` and `ST_WIDGETS_PASSWORD` secrets and publishes `st-widgets.apk` to GitHub Releases. The keystore is PKCS12 with alias `widgets`. Keep the original signing key and password backed up privately. Obtainium tracks Android release titles and the matching APK asset. It picks up the newest version on the next background check or manual refresh.

For a local build, use JDK 17 and Android SDK 36. Run from this directory.

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

With an Android emulator connected, verify Upcoming’s rows, completion and creation flows, plus shared refresh feedback, repeated taps, queued refreshes after edits and offline recovery:

```sh
./gradlew :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=com.themedo.st.widgets.UpcomingWidgetTest,com.themedo.st.widgets.RefreshStateTest
```

The gateway obtains widget data through the owner's existing Tailscale identity and relays task completions with the displayed record version and a stable operation key. Browser navigation uses the web origin returned by the same installation. Production also needs the matching gateway, DAVe web patch, planner adapter and STapp coordinator.
