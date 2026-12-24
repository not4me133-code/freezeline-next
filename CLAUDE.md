# FreezeLine

Static web app (no build step, no backend) that forecasts black-ice risk along a route, hour by hour.

## Data (all free, no keys)
- Place picker: Esri World Geocoding `suggest` as you type (geocode.arcgis.com, no key, CORS allowed; towns, addresses, landmarks, businesses; biased to the other place / your location; debounced, stale requests aborted). Coordinates come from `findAddressCandidates` with the magicKey only for the picked place. If Esri fails: Open-Meteo towns as you type plus a Nominatim search row (only when the user asks, max 1 request/second; its policy forbids search-as-you-type). Photon blocks requests from vercel.app sites, so it is not used. Never guess a place: the user picks from the list.
- OSRM demo server (router.project-osrm.org): route geometry + road names. Max 1 req/s, cache results.
- Open-Meteo forecast (`past_days=3&forecast_days=4&timezone=auto&timeformat=unixtime`): 36 hours of leave times plus the drive itself; hours past the end are "no data", never the last hour repeated; one point about every 12 miles (10 to 24); every point is reindexed by UTC unix timestamp onto point 0's timeline so routes crossing timezone boundaries stay aligned.
- Bridge detection: instant road-name check (`isBridgeName` in `js/geo.js`) enriched asynchronously via OSM Overpass (`way["bridge"="yes"]`, cached in `localStorage`, non-blocking fallback).
- NWS active winter alerts (US only, `api.weather.gov/alerts/active?point=...`, non-blocking banner inside the forecast sheet).
- Every network call: 8s timeout (5s for optional enrichments); on failure show a plain error message or fall back gracefully.
- Live forecasts are reused for up to 15 min, shown with their real age; tapping "Updated" always fetches. They refetch when older than 30 min or from an earlier clock hour (checked every minute, and on returning to the tab); "Updated N min ago" in the legend is tappable. The last trip (two places) is remembered in localStorage `fl:trip` and reloaded with fresh weather; deep links (?view) skip it.
- Validation script: `node scripts/backtest.mjs` backtests `js/risk.js` (`scoreHour()`) against real historical Central NJ winter storms using Open-Meteo ERA5 archive data (`soil_temperature_0_to_7cm` proxy).

## The learned road model, Dec 24, 2026 (this is what the app uses)
- js/road.js: two small nets, weights in js/road-model.js (made by ml/, never edited by hand). roadTemps() = pavement temperature, iceChance() = chance of ice. Needs past_days=3 of history and wind, cloud and sun in the forecast.
- scoreHour(): chance >= 0.40 or freezing rain = High, >= 0.15 = Elevated, else Low. If the model can't run it falls back to ruleHour(), the old rules below. Always use surfaceAt(P, h) for road temperature, never min(air, soil).
- Numbers shown in the app and README come from ml/results.json (57 roads picked after everything was frozen, unseen winter, day-ahead). results-first-test.json is the earlier test, looked at while building: never quote it as the result. If the model or cut-offs change, pick new exam roads and update every number. Never round up a claim.
- pct() words the chance. Freezing rain shows words, not a number.
- The freeze line (js/freeze.js): the 32°F road line, a MapLibre custom WebGL2 layer over a grid of up to 240 forecast points. SHARE keeps the line to at most half of Open-Meteo's free hourly and daily limits, and 420 of the 600 a minute (limits: 600 a minute, 5,000 an hour, 10,000 a day per visitor) so the drive always has room; grids are kept in localStorage `fl:grids` for 30 min. It follows setHour, playback, the 3D drive and the home screen slider. It is a forecast, live only.
- Road sensors (js/sensors.js): live pavement readings from the Iowa Environmental Mesonet, only for the states on the drive. Dead probes are dropped (tidy, plausible). On the map only when looking at now.

## Older risk rules, now the fallback (ruleHour in js/risk.js) — cite FHWA anti-icing manual, Vaisala, Alaska DOT
surface = min(air temp, soil_temperature_0cm); precip counts when >= 0.1 mm.
- High: freezing drizzle/rain codes 56,57,66,67; or surface <= 0C with precip in last 3h; or flash freeze (air from >0 to <=0 within 6h after precip).
- Elevated: surface -2..+2C with precip in last 12h; or surface <= 0C with precip in last 24h (leftover snow/ice, or "Refreeze" if air crossed below 0C in the last 6h); or surface <= 0C and dew point >= surface - 1 (frost).
- Low: everything else.
Never say "safe". Say "Low / Elevated / High forecast risk" and always show the reason.
On screen, reasons are in plain words (PLAIN in js/app.js, keyed by risk.js `short`). A tapped road opens its own timeline (detailHTML): what fell and when the road froze, in time order, then "You pass · road 29°F, icy" at the real hour (the loudest line), then when it eases. Built only from that stretch's forecast; no generic tips or prose. Headlines say how many miles and on which road ("Ice likely on 11 miles · Mostly on NY 812"), never "11 of 431 mi".

## Design rules
- Full-height dark map is the canvas; compact side rail (left on desktop, below map on phones). No marketing hero, no card grids.
- Public Sans (css/font.css, keep OFL.txt). Times, miles, temperatures use font-variant-numeric: tabular-nums.
- Color is functional only: dark slate UI, muted green low, amber elevated, red high. No gradients, glow, glassmorphism, badges, eyebrow labels, uppercase mono labels, purple.
- Map: OpenFreeMap / OpenMapTiles vector tiles via MapLibre GL JS; no key needed. Attribution: Esri, OpenStreetMap, Open-Meteo, OSRM, NWS, OpenFreeMap, OpenMapTiles.
- Slider sits outside the map. Reduced motion respected. Keyboard reachable.
- UI system (top of css/app.css): radius 10/14/18/24 + pills; type 12/13/15/17/20/24; --e1 (on the map) and --e2 (floating) elevation, with a hairline edge in dark mode. Use the tokens, not new one-off values.

## Drive checks added Dec 23, 2026
- This project was started from the live Vercel version, which was newer than the old GitHub repo. Do not merge or push to the old repo.
- Times on another day always name it ("Thu 9 PM", `when()` in js/app.js).
- NWS alerts: js/alerts.js decides which count, warnings first, with start or end time; checked at up to 8 points along the drive.
- Bridges: `matchBridges()` in js/geo.js counts a bridge only when both ends sit on the route and it runs the same way. A failed lookup is never shown as "no bridges".

## Big update, Dec 23, 2026
- Ice chart (buildGrid): x = hour you leave, y = the drive from start (top) to finish, color = risk when you reach that stretch. Plow view keeps the bars.
- Round trip: state.leg (0 there, 1 back), state.out, state.backHr. backOf(d) is the same roads reversed. Use rt(d), never d.route, in anything about the picked drive.
- Low now but not later: the headline is "Low risk until Thu 4 PM". Never "clear" or "safe".
- Shared links: places go after the # (never sent to the server), "Your location" rounded to 2 decimals. sharedDrive() validates; always esc() labels, they can come from a link.
- Saved drives: localStorage fl:saved, max 6.
- Live only. The user removed the Buffalo replay, storm story, intro and every demo on Dec 23, 2026 ("no app has replays"). Do not bring them back. The storm data is only a test fixture.
- A new drive draws gray, then its ice shows along it (iceWave).

## Polish and 3D drive, Dec 23, 2026
- "Drive it in 3D" (js/ride.js): the map tilts behind a car. Sun height (js/sun.js), snow or rain, road temperature and ice all come from this drive's forecast for the minute you'd be there. Slower on ice. Slide the bar to any spot. It is a preview of the forecast, not a replay. With reduced motion it opens paused with no falling snow.
- One base map (OpenFreeMap liberty), recolored in js/map.js: `setTone(0..1)` goes day to night. Themes are the two ends. Colors go in before the map loads, so nothing flashes. Route colors use feature-state; keep line-width expressions reading feature-state or MapLibre 5.6 throws.
- Privacy: "Your location" is named by town only (`reverse()`, `town()`), on screen and in shared links. Never a street.
- Advice names the nearest leave time with low risk the whole way; if there is none, the nearest without likely ice.
- No signal: sw.js opens the app (network first), forecast() falls back to the last forecast up to 12 hours old with its real age. The service worker is off on localhost.
- Saved routes are pruned to 6 so storage never fills and saving a drive never fails silently.

## The globe, Dec 24, 2026
- The home screen is a globe with the live freeze line on it. `startEmpty()` in js/app.js frames North America beside the panel; `js/air.js` draws the thin rim of air. Finding a drive dives from the globe to the road (`dive` in draw() and fit()).
- js/map.js: a globe only when the visit starts at home (`useGlobe()`). Going fully flat makes MapLibre rebuild its programs and freezes the picture for half a second, so `flatten()` waits until nothing is moving. Do not put 'mercator' inside the zoom range of the dive.
- js/freeze.js: the shader reads temperatures with texelFetch and does its own cubic. Do not go back to linear texture filtering: it works in 1/256 steps and frays the line when zoomed in. The hours are blended in code and re-sent as one small sheet.
- `freeze.here` says whether the line on hand reaches the part of the map on screen; the home panel says "Loading…" when it doesn't.
- tests/freeze.test.mjs runs the loading with a fake map, weather service and clock. Keep it passing when touching load().
- `when()` names the day for any time not today, and for today too once a later day is picked.
