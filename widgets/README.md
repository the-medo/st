# S.T. Widgets

Agenda, Upcoming tasks, Agents, Talk to S.T. and Mobile mode for Android 12 and later. The companion appears in the home-screen widget picker. The existing Chrome installation handles planner editors and conversations.

## Install

1. Install [Obtainium](https://github.com/ImranR98/Obtainium/releases/latest) and allow it to install apps.
2. [Add S.T. Widgets to Obtainium](https://apps.obtainium.imranr.dev/redirect?r=obtainium://app/%7B%22id%22%3A%22com.themedo.st.widgets%22%2C%22url%22%3A%22https%3A%2F%2Fgithub.com%2Fthe-medo%2Fst%22%2C%22author%22%3A%22the-medo%22%2C%22name%22%3A%22S.T.%20Widgets%22%2C%22additionalSettings%22%3A%22%7B%5C%22filterReleaseTitlesByRegEx%5C%22%3A%5C%22%5ES%5C%5C%5C%5C.T%5C%5C%5C%5C.%20Widgets%20%5C%22%2C%5C%22fallbackToOlderReleases%5C%22%3Atrue%2C%5C%22apkFilterRegEx%5C%22%3A%5C%22%5Est-widgets%5C%5C%5C%5C.apk%24%5C%22%2C%5C%22versionExtractionRegEx%5C%22%3A%5C%22%5B0-9%5D%2B%5C%5C%5C%5C.%5B0-9%5D%2B%5C%5C%5C%5C.%5B0-9%5D%2B%5C%22%2C%5C%22sortMethodChoice%5C%22%3A%5C%22smartname%5C%22%2C%5C%22verifyLatestTag%5C%22%3Afalse%7D%22%7D), then install **S.T. Widgets** through Obtainium. Enable **background silent installs** in Obtainium for automatic updates.
3. Connect to your tailnet. Open the S.T. home page on the phone and tap **Connect Android widgets**. Confirm the private address in the dialog.
4. Long-press the home screen, choose **Widgets → S.T. Widgets**, and place or resize a widget. You can also connect by tapping an unconfigured widget and entering the private Tailscale HTTPS address of the S.T. console.

**Agenda** groups events by day in calendar-colored pills. Timed events show the local start time. Tap a pill to open that occurrence, today’s date to open Calendar, or **+** to add an event. **Upcoming tasks** starts with overdue tasks, shows a heading for each day from today through the next six days, and groups the following two weeks under **Other**. Only tasks with a scheduled date appear. Tap a task to open its native detail sheet. Tap the circle to complete the occurrence, the title to rename it, or a field to edit its schedule, project, priority, description, labels, location or deadline. The menu opens the full task in S.T. The priority-colored circle in the widget still completes an occurrence directly. Tap **+** to add a task from the home screen. Choose a project and priority, or open **+** inside the editor for a description or location. P1 is red, P2 orange, P3 blue and P4 neutral. **Date** sets the schedule, time and repeat rule. **Deadline** sets a separate finish-by date. **Agents** shows project icons and conversation titles. Orange titles need input, blue titles are working and bold white titles have a finished, unread reply. Tap a conversation to open it, **+** to start one, or the space left of refresh to open Agents. **Talk to S.T.** starts the system speech recognition activity and returns the reply to this phone. Speech provider and offline language support depend on the handset. The personal phone uses its own S.T. voice endpoint.

The list widgets remember their last data on the phone and refresh about every 30 minutes as Android permits. Tap ↻ for an immediate check. Taps use the console’s normal HTTPS address. A matching Chrome WebAPK opens in its standalone window. A Chrome home-screen shortcut opens the same destination in a Chrome tab.

## Mobile mode

On your Android phone, open S.T. Home, tap **Enable phone notifications** and allow notifications in Chrome. This enrolls that phone once. Add the **Mobile mode** 1×1 widget from the S.T. Widgets picker.

Tap the phone icon beside **Active chats** or tap the widget to change the same setting on the Steam Machine. The Agents icon turns orange and the widget turns green when enabled. The server sends a notification when a conversation needs input or finishes with an unread reply. Tap the alert to open that conversation. Switching on starts with the current inbox and leaves older items quiet.

The widget confirms a tap with the server over Tailscale. Changes made in Agents appear on the next widget refresh. Notifications use Web Push and can arrive while S.T. is closed.

## Release

The Android version is **1.0.N**, where N counts changes to Android packaging and runtime sources on the first-parent history of main. The release tag is `widgets-v1.0.N`. Documentation, tests, web, planner and voice-server changes alone leave the phone version alone.

The Android workflow builds and tests the APK. For a qualifying push to main it signs the release with the repository’s `ST_WIDGETS_KEYSTORE` and `ST_WIDGETS_PASSWORD` secrets and publishes `st-widgets.apk` to GitHub Releases. The keystore is PKCS12 with alias `widgets`. Keep the original signing key and password backed up privately. Obtainium tracks Android release titles and the matching APK asset. It picks up the newest version on the next background check or manual refresh.

For a local build, use JDK 17 and Android SDK 36. Run from this directory.

```sh
./gradlew :app:testDebugUnitTest :app:assembleDebug
```

The gateway obtains widget data through the owner's existing Tailscale identity and relays task completions with the displayed record version and a stable operation key. Browser navigation uses the web origin returned by the same installation. Production also needs the matching gateway, DAVe web patch, planner adapter and STapp coordinator.
