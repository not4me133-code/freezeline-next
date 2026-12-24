# FreezeLine

**Will your drive ice over?** FreezeLine shows, hour by hour, where your route is likely to ice and when to leave to beat it. A second view gives plow and salt crews a treatment order: which roads ice first, and when to pre-treat them.

## Why

Icy pavement alone is linked to **151,944 crashes, 38,770 injuries, and 559 deaths** every year on US roads, alongside **210,341 snow/sleet crashes and 739 deaths** ([FHWA](https://ops.fhwa.dot.gov/weather/weather_events/snow_ice.htm)). Map apps tell you about traffic, not that the road ahead is about to flash-freeze.

## What it does

- **Drivers:** type where you're going. FreezeLine splits the route into short pieces, pulls the hourly forecast for each one, and colors the route green, orange or red. The ice chart shows the whole drive at once: across is the hour you leave, down is the road from start to finish.
- **Round trip:** add a time to drive back and it checks the way home too.
- **Drive it in 3D:** the map tilts behind a car and plays the drive you picked, with the forecast light, snow, road temperature and ice for the minute you would be at each spot.
- **Share it, save it:** send someone a link that opens it with a fresh forecast, or keep it on your device.
- **Plow crews:** major roads ranked by the hour they're first likely to ice, with a pre-treat-by time. Bridges come first when times tie, because bridge decks freeze before the roads around them.

## How the risk is scored

Road surface temperature is estimated as the colder of the air and ground temperature from the weather model (Open-Meteo blends regional air forecasts like ~3 km US HRRR with global `soil_temperature_0cm` like ICON, which models natural soil — not asphalt or bridge decks). Missing forecast hours show gray **No data**, never green **Low ice risk**.

| Level | When |
|---|---|
| **Ice likely** | Freezing rain or drizzle; or a frozen surface with fresh moisture in the last 3 h; or a flash freeze (wet roads, then the air drops below 32°F within 6 h) |
| **Watch for ice** | Wet roads between 28 and 36°F in the last 12 h; or frost (damp air over a frozen surface) |
| **Low ice risk** | Everything else. Low is not the same as safe. |

Sources for the rules: FHWA Anti-Icing Manual (FHWA-RD-95-202), Vaisala road-weather guidance on dew point and frost, Alaska DOT/AUTC black-ice research, FHWA bridge deck research (FHWA-RD-99-158).

FreezeLine is a forecast estimate, not a road sensor. Always check your state 511 road report.

## Data (all free, no API keys)

| What | Source |
|---|---|
| Hourly forecasts, archived forecasts | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) |
| Driving routes and road names | [OSRM](https://project-osrm.org/) on [OpenStreetMap](https://www.openstreetmap.org/copyright) data |
| Place search | [Esri World Geocoding](https://developers.arcgis.com/rest/geocode/) suggest (towns, addresses, landmarks and businesses as you type, no key); backup: [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) and [Nominatim](https://nominatim.org/) / OpenStreetMap |
| Bridge detection | Bridges the route drives over, from OpenStreetMap via [Overpass](https://overpass-api.de/). Overpasses crossing above the road are left out. If the server is down, the plow list says so and the app tries again. |
| Active winter alerts (US) | [NWS API](https://api.weather.gov/alerts/active) (free, no key) |
| Map | [OpenFreeMap](https://openfreemap.org/) / [OpenMapTiles](https://openmaptiles.org/), drawn with [MapLibre GL JS](https://maplibre.org/) |
| Font | Public Sans (SIL Open Font License, see `css/OFL.txt`) |

## Run it

No build step. Any static server works.

```
npm start                   # http://localhost:5173
npm test                    # risk-rule tests
node scripts/backtest.mjs   # historical Central NJ storm backtest (Open-Meteo ERA5)
```

Links: `?theme=dark` opens in dark mode. Shared drives keep both places after the `#`, so they are never sent to the site's server.

## Project layout

```
index.html               app shell
css/app.css              styles (mobile-first, bottom sheet; side panel on wide screens)
js/app.js                UI, ice chart, round trip, sharing, saved drives, search
js/map.js                MapLibre map and route drawing
js/risk.js               ice-risk rules
js/live.js               address search, routing, live forecast, bridges, NWS alerts
js/geo.js                route splitting & bridge matching
js/alerts.js             which weather alerts matter, and when
scripts/backtest.mjs     historical Central NJ storm backtest
tests/                   tests, with one real storm as a check on the rules
```

## Built with AI

This project was built with Claude Code and Antigravity (AI coding assistants). See the submission documentation for what the team designed, validated, and tested.

## License

MIT
