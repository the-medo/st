# Around the house

Open **Views → Robot** and tap **Live** at the top right. On the independent
`?house=map` page, close the map first. The button reads **Household** when
mirroring is off or the feed is absent. **Mirror activity** and **Show alerts**
are independent preferences saved in this browser.

The droid makes short visits, checks each active source in turn, then returns
to his clock routine. If a source stays active he can revisit it after ten
minutes. A pinned camera stays pinned. Building, van deliveries and listening
take precedence. In Auto lighting the droid turns on task lights during a
visit. Nothing in the physical home is controlled by this feature.

| Source | In the house | Faceplate alerts |
| --- | --- | --- |
| Xiaomi washer | A spinning drum under the kitchen counter | Cycle finished, then a reminder after ten minutes if the door has stayed closed |
| Prusa Connect Local | A moving print head in the workroom | Print finished or printer needs attention |
| Agents | S.T. works at the desk | None |
| WiZ | Three shades in the reading room reflect power, colour and brightness | None |
| VeSync | The greenhouse fan spins and S.T. checks the air | None |
| Jellyfin and Steam | A miniature TV plays an original animation in the reading room | None |
| Rain | Rain falls in outdoor rooms | Rain starts |
| Parcel | A box appears on the front drive if the property includes it | Parcel arrives |

Alerts appear for one minute across the awake faceplate views. Tap the check
to dismiss one or tap the message to see the last fifteen minutes of events
(up to eight). Night mode stays asleep. Alerts use the display only. They
do not send chat messages, play speech or subscribe anyone to phone push.
Historical replays and unpublished previews receive no live readings.

## Host configuration

The host installer copies `runtime/household.py` and runs
`scripts/configure-droid`. With a property present, this enables
`st-droid-household.service`. On an upgrade from an older renderer, build
and install the kiosk, then run `st droid preview`, check the independent
map and run `st droid publish` from the owner shell. Check for pending edits to
the private property before publishing. Update separately installed panel
relays with the panel installer.

The collector polls every ten seconds. It uses the existing Home Assistant
connection, the floor lamp arrangement and local registry when available,
`st agents list --json`, local Steam launch wrappers, and the local Connect
history database in read-only mode. Only a single printer with a fresh state
heartbeat is used. Steam launches without a visible SteamLaunch reaper may
need an explicit game sensor. A paused video does not count as playback.

Optional settings live in **~/.config/stapp/household.json**. Keep it
owner-readable only and merge settings into the existing file. Examples use
fictional entity names. Omit keys to retain automatic discovery.

```json
{
  "entities": {
    "washer": "sensor.laundry_status",
    "door": "sensor.laundry_door",
    "washEnd": "event.laundry_complete",
    "bulbs": ["light.top", "light.middle", "light.bottom"],
    "purifier": "fan.air_cleaner",
    "weather": "weather.home",
    "parcel": "binary_sensor.package_delivered"
  },
  "disabled": []
}
```

- Set `jellyfinToken` to a Jellyfin token with session access for the local
  server on port 8096. The collector reads active Movie, Episode and Video
  sessions. The panel only receives a playing flag.
- A single Home Assistant weather entity is detected automatically. To use
  [Open-Meteo](https://open-meteo.com/) as a fallback, set `weatherLocation`
  to an array of city latitude and longitude. This sends the chosen coordinates,
  rounded to two decimal places, to Open-Meteo every ten minutes. The collector
  never infers a location. This is modelled precipitation for the area.
- An optional `entities.rain`, `parcel`, `movie` or `game` may point to a Home
  Assistant sensor reporting on/off, playing, in_game or delivered. The parcel
  signal should reset once collected. No email account is read. An explicit
  `entities.printer` can replace local printer detection.
- The `disabled` array accepts `home_assistant`, `prusa`, `jellyfin`, `agents`
  and `steam`. Remove `weatherLocation` to turn off external weather requests.

After changing settings, run `systemctl --user restart st-droid-household`.
Inspect `journalctl --user -u st-droid-household` for source failures. Stop
the service to stop all sampling. The authenticated `/api/household`
endpoint and browser discard readings older than 45 seconds. The collector
keeps its short-lived state in `STAPP_DATA/household.json`, outside the
web root and the property archive.

## Checks

From `stapp`, run `python3 tests/household.py` for source fixtures and
transitions. Build the daemon before running `python3 tests/integration.py`.
In `apps/kiosk`, run `bun run typecheck`, `bun run build` and
`bun run test:browser` with `BROWSER_EXECUTABLE` pointing to Chromium.
