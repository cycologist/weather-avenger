# Avercast

Avercast compares several weather services for any place on Earth and shows one consensus forecast. Pick a location on the world map, search for a city, or use your current position. The main screen shows the consensus forecast with low and high ranges for temperature, wind, humidity and precipitation over the next seven days, plus extra consensus fields when the services report them. The 7-day chart switches between temperature, precipitation and wind strength with direction.

Both the web app and the Android app use the hosted **Weather Avenger Consensus API** by default:

```text
https://mvdvps.duckdns.org/weather
```

The API is developed in the sibling `../weather-avenger-API` repository. Local development on `http://localhost:3000` is still supported.

## Quick start

The repository-root `.env` (gitignored) configures the hosted API and key. Copy `.env.example` if you need to recreate it:

```bash
cp .env.example .env
# edit .env and set WEATHER_API_URL / WEATHER_API_KEY
npm install
npm start
```

Open <http://localhost:4173>.

The web server reads `.env` on the server side and keeps `WEATHER_API_KEY` out of the browser bundle. To run against a local Weather Avenger API instead, set `WEATHER_API_URL=http://localhost:3000` in `.env`:

```bash
cd ../weather-avenger-API
npm install
UPSTREAM_CONTACT_EMAIL=you@example.com npm start
```

Then start Avercast with `npm start` or `npm run dev` (automatic restarts).

## What it does

- **Location** — world map with pan/zoom and click-to-pick, place search, and browser geolocation. Place search and reverse geocoding use the keyless Open-Meteo and BigDataCloud/Nominatim services.
- **Metric / imperial toggle** — the `°C` / `°F` button in the top bar switches the whole app between metric (`°C`, `km/h`, `mm`, `hPa`, `km`, `m`) and imperial (`°F`, `mph`, `in`, `inHg`, `mi`, `ft`). The choice is remembered and is sent to the API as `units=metric` or `units=imperial`, so values come back in the requested unit system.
- **Consensus forecast** — the app requests the Weather Avenger API’s hourly consensus with `include_raw=true`, groups the raw samples into local calendar days, and displays the daily consensus/low/high breakdown. `meta` and `provenance` are kept on the forecast response.
- **Conditions & extras** — an additional card shows daily extras when reported: peak wind gust, precipitation probability, pressure, cloud cover, visibility, wave height/period/direction, sea-surface temperature, and current speed/direction (marine fields only where the models provide them).
- **Chart switcher** — the 7-day ensemble chart toggles between temperature (line plus low–high band), precipitation (daily-total bars with source range), and wind (mean-speed line, source range, and a direction arrow for every day). The last choice is remembered.
- **Weather services menu** — a source list with enable/disable switches and delete confirmation. Providers and metadata are discovered from the Weather Avenger API at runtime; a fresh menu enables every source the API reports. Changes to the API provider set are picked up on load, refresh, and forecast updates.
- **Source contributions** — an expandable table shows which services reported, how many days each supplied, their status (live, cached or failed), license/attribution metadata, notes, and API provenance metadata.
- **Footer attribution** — the app credits the Weather Avenger API and dynamically lists all upstream services currently reported by it.

### Sources discovered at runtime

Avercast does not hardcode the provider list. The web server and Android WebView bridge discover the API’s enabled sources from `GET /health`, then enrich and update them from the `sources[]` attribution returned by `/v1/consensus`. Fresh installs enable every provider reported by the API. Names, URLs, licenses, weights, status and availability all come from the API, while built-in presentation hints only supply colors and descriptions for known ids.

If every discovered source is enabled, `/api/forecast` omits the `sources` query parameter so the API chooses all of its current defaults and the response can add or remove providers immediately. If you disable or remove a service, the app sends an explicit enabled-id list so that exclusion is respected. If the health endpoint is temporarily unavailable, the last successfully discovered list is used (marked stale).

The current API configuration reports `metno`, `nws`, `brightsky`, `gfs`, `gefs` and `visualcrossing`. When the API configuration changes, restart or refresh the source menu — or wait for the next forecast discovery refresh — and the app follows the new set automatically.

## How the numbers are combined

The Weather Avenger API computes the hourly multi-source consensus and spread. Avercast then aggregates the raw per-source samples into daily values for display:

- **Temperature** — daily temperature is the median of each source’s daily mean, the low is the median of each source’s daily low, and the high is the median of each source’s daily high. The spread is still the difference between the warmest and coolest source daily mean. When only hourly consensus data is available, the API’s hourly median is used and the daily low/high come from the range of hourly medians.
- **Wind** — average of daily mean wind speeds, with the lowest and highest daily mean across sources. The direction is the circular mean of each source’s daily mean bearing, so 350° and 10° average to 0° rather than 180°; it is shown as a 16-point compass point. The arrow points where the wind is blowing to, while the label and tooltip give the direction it comes from. The spread is the widest deviation of any source from that mean, and sources without a bearing are skipped for the direction only.
- **Gusts** — daily peak gust is the maximum of the hourly gust blocks; the card also shows the average gust.
- **Humidity, precipitation, pressure, cloud cover, visibility and marine fields** — daily averages are averaged from hourly consensus blocks, with daily lows/highs where available. Precipitation probability uses the peak hourly value and shows its daily average.
- **Units** — metric API fields are converted to display units (`wind_ms` → km/h, `visibility_m` → km, etc.); imperial responses use `wind_mph`, `precipitation_in`, `pressure_inhg`, `visibility_mi`, `wave_height_ft`, etc.

Missing values are ignored for that metric; a source is never invented as zero. Days without any source are dropped. Wind bearings are circular values and are averaged with unit vectors, not arithmetic means.

## API

The Express server exposes the Avercast UI contract and translates it to the Weather Avenger API:

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Checks the Weather Avenger API and reports source counts |
| `GET /api/sources` | Currently discovered sources in the menu (`api-sources.json`) |
| `POST /api/sources` | Add a source from the API source list: `{ "catalogId": "ecmwf" }` |
| `PATCH /api/sources/:id` | Enable or disable: `{ "enabled": false }` |
| `DELETE /api/sources/:id` | Remove a source |
| `GET /api/catalog` | Sources currently reported by the Weather Avenger API |
| `POST /api/catalog/refresh` | Force a fresh `/health` source discovery |
| `GET /api/forecast?lat=52.52&lon=13.405&days=7&units=metric` | Calls the Weather Avenger API (`/v1/consensus?include_raw=true`) and returns the daily forecast shape. `units` accepts `metric` or `imperial` (default `metric`). |
| `GET /api/geocode?q=Lisbon` | Place search (Open-Meteo geocoding) |
| `GET /api/reverse?lat=38.72&lon=-9.15` | Reverse geocoding (BigDataCloud, then Nominatim) |

Upstream Weather Avenger API calls use:

```text
GET https://mvdvps.duckdns.org/weather/v1/consensus?lat=52.52&lon=13.405&hours=168&units=metric&include_raw=true
```

Each `daily` entry contains `wind: { avg, min, max, direction, directionText, directionSpread, directionCount }`, where `direction` is the meteorological bearing in degrees (0 = north, the direction the wind comes from) and `directionText` is its 16-point compass label. `extras` holds the additional daily blocks (`gust`, `precipProbability`, `pressure`, `cloudCover`, `visibility`, `waveHeight`, `wavePeriod`, `waveDirection`, `seaSurfaceTemp`, `currentSpeed`, `currentDirection`). The forecast response also carries `units`, `meta`, `provenance` and source attribution. When the user has disabled or removed a service, the upstream URL includes an explicit `sources=` list.

## Configuration

Environment variables (loaded from the server-side `.env` when present):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4173` | Avercast web server port |
| `WEATHER_API_URL` | `https://mvdvps.duckdns.org/weather` | Base URL of the Weather Avenger API |
| `WEATHER_API_KEY` | empty | Optional API key sent as `X-API-Key`; kept server-side for web requests |
| `DATA_DIR` | `./data` | Where the source menu (`api-sources.json`) is stored |

Example local development:

```bash
WEATHER_API_URL=http://localhost:3000 PORT=8080 npm start
```

`.env` is gitignored. `.env.example` shows the expected variables.

## Project layout

```text
server/
  index.js          Express app, static files and API bridge routes
  config.js         .env loader, port and Weather Avenger API settings
public/
  index.html        App shell and dialogs
  app.js            UI controller, unit toggle and extras rendering
  map.js            SVG world map (Natural Earth 110m data)
  styles.css        Light/dark theme, extras tiles and responsive layout
  remote-api.js     Android / native /api bridge to the Weather Avenger API
  lib/
    weather-api-bridge.js  Weather API client, metric/imperial transform and /api contract
    aggregate.js, wind.js, time.js, numbers.js
    geocode.js, timezone.js, http.js, cache.js
    ...             Legacy local forecast modules kept for tests/reference
  data/             Natural Earth world.geojson
android/            Capacitor Android project (generated API config is local/gitignored)
scripts/
  write-android-config.mjs  Writes .env API URL/key into the local Android asset
  build-android.sh          Sync, build and install the debug APK
test/               node:test tests for aggregation, API transform and bridge
```

The frontend is plain HTML, CSS and ES modules; there is no build step. Express serves static files and proxies the app’s `/api/*` calls to the Weather Avenger API. `/weather-config.js` is an empty placeholder on the web and is overwritten only in the local Android asset directory.

## Tests

```bash
npm test
```

The tests cover the aggregation rules (including disagreement, missing values, date filtering and circular wind directions), the wind bearing helpers, the public-apis Markdown scraper, the Weather Avenger API client/response transform, hosted URL defaults, imperial units, extras, and the bridge contract.

## Android app

Avercast also has a Capacitor Android shell. The Android build ships the same HTML/CSS/JavaScript UI, with `public/remote-api.js` handling `/api/*` inside the WebView and forwarding requests to the Weather Avenger API. The Node/Express server is not required on the phone, but the Weather Avenger API must be reachable from the device.

### API configuration for Android

`npm run android:sync` runs `cap sync android` and then `scripts/write-android-config.mjs`, which reads `.env` and writes a build-local asset:

```text
android/app/src/main/assets/public/weather-config.js
```

That generated file contains `AVERCAST_API_URL` (default `https://mvdvps.duckdns.org/weather`) and `AVERCAST_API_KEY` from `.env`. It is under the gitignored Android build assets, so the live key does not enter the web bundle or source control. Do not commit it.

Without `.env`, the Android app falls back to the hosted API without a key. For local development, it can also fall back to:

- Android emulator host machine: `http://10.0.2.2:3000`
- Host machine via `adb reverse tcp:3000 tcp:3000`: `http://localhost:3000`

Runtime overrides are also supported through `localStorage` keys `avercast-api-url` and `avercast-api-key` (or query parameters `api` / `apiKey`). Cleartext HTTP is enabled in the Android manifest and Capacitor config for those local/LAN endpoints.

The slim local toolchain is installed under `~/Android`:

- OpenJDK 21: `~/Android/jdk-21`
- Android SDK: `~/Android/Sdk`
- Android platform/build tools 35
- Android emulator and Google APIs API 35 image

Build and optionally install the debug APK:

```bash
./scripts/build-android.sh
```

The resulting APK is copied to:

```text
~/Android/Avercast/Avercast-debug.apk
```

To build the non-debuggable release APK (also signed with the sideload debug
certificate so it can update an existing install):

```bash
source scripts/android-env.sh
npm run android:sync
(cd android && ./gradlew assembleRelease)
cp android/app/build/outputs/apk/release/app-release.apk ~/Android/Avercast/Avercast-release.apk
```

Use the release APK for normal installation and updates. It omits the debug
flag but keeps the same certificate as the debug builds.
