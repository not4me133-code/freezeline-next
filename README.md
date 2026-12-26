# FreezeLine

**Will your drive ice over?** FreezeLine shows, hour by hour, where your route is likely to ice and when to leave to beat it. A second view gives plow and salt crews a treatment order: which roads ice first, and when to pre-treat them.

## Why

Icy pavement alone is linked to **151,944 crashes, 38,770 injuries, and 559 deaths** every year on US roads, alongside **210,341 snow/sleet crashes and 739 deaths** ([FHWA](https://ops.fhwa.dot.gov/weather/weather_events/snow_ice.htm)). Map apps tell you about traffic, not that the road ahead is about to flash-freeze.

## What it does

- **Drivers:** type where you're going. FreezeLine splits the route into short pieces, pulls the hourly forecast for each one, and colors the route green, orange or red. Slide the time and the whole drive answers for that hour; the bar under your finger shows which hours are icy.
- **Two ways to go:** if your road may ice over and another real way there has less ice, it's on the map and one tap away, with its icy miles and time.
- **Round trip:** add a time to drive back and it checks the way home too.
- **Drive it in 3D:** the map tilts behind a car and plays the drive you picked, with the forecast light, snow, road temperature and ice for the minute you would be at each spot.
- **Share it, save it:** send someone a link that opens it with a fresh forecast, or keep it on your device.
- **Open in Google Maps:** hands over the road you picked, not just Google's own choice.
- **°F and miles, or °C and kilometers:** starts with what your area uses, and one tap changes it.
- **Plow crews:** major roads ranked by the hour they're first likely to ice, with a pre-treat-by time. Bridges come first when times tie, because bridge decks freeze before the roads around them.
- **The freeze line:** a live line on the map where road surfaces cross 32°F. Slide the time and it moves. It is the first thing you see, across the whole country, before you type anything.
- **Road sensors:** where states share them, live readings from thermometers in the pavement along your drive, next to what FreezeLine expected.

## How the risk is scored

Black ice depends on the road, not the air. Two small neural networks, trained from scratch for this app, run in the browser:

1. The hourly forecast (air, dew point, wind, cloud, sun, precipitation) becomes a **road temperature**.
2. Road temperature plus recent rain, snow and damp air becomes a **chance of ice**.

They learned from pavement sensors on 187 US highway spots over one winter (137 of them also report ice). The final exam was 136 spots they had never seen, in a winter they had never seen, using only the forecast made the day before:

| | Hand-written rules | Trained model |
|---|---|---|
| Average miss on road temperature, near freezing | 4.5°F | **2.8°F** |
| Icy hours flagged | 62.6% | **72.6%** |
| Hours without ice flagged anyway | 21.6% | **19.9%** |
| Ice was there when it said "ice likely" | 48.3% | **54%** |
| Ice was there when it said "low" | 7% | **5.1%** |

We checked it again on December 1 to 24, 2026, with nothing changed: it flagged 70.5% of icy hours and 16% of hours without ice. [See every road and morning](ml/dec2026/README.md), including the ones it missed.

| Level | When |
|---|---|
| **Ice likely** | 40% chance of ice or more, or any freezing rain |
| **Watch for ice** | 15% to 40% |
| **Low ice risk** | Under 15%. Low is not the same as safe. |

How it was trained and tested, every result, and what it can't do: [ml/README.md](ml/README.md). If a forecast is missing something the networks need, the app falls back to its older rules, based on the FHWA Anti-Icing Manual (FHWA-RD-95-202), Vaisala guidance on dew point and frost, and Alaska DOT/AUTC black-ice research. Missing hours show gray **No data**, never green.

FreezeLine is a forecast. Always check your state 511 road report.

## Data (all free, no API keys)

| What | Source |
|---|---|
| Hourly forecasts, archived forecasts | [Open-Meteo](https://open-meteo.com/) (CC BY 4.0) |
| Driving routes and road names | [Valhalla](https://valhalla.github.io/valhalla/) hosted by [FOSSGIS](https://www.fossgis.de/), with [OSRM](https://project-osrm.org/) as backup, on [OpenStreetMap](https://www.openstreetmap.org/copyright) data |
| Place search | [Esri World Geocoding](https://developers.arcgis.com/rest/geocode/) suggest (towns, addresses, landmarks and businesses as you type, no key); backup: [Open-Meteo Geocoding](https://open-meteo.com/en/docs/geocoding-api) and [Nominatim](https://nominatim.org/) / OpenStreetMap |
| Bridge detection | Bridges the route drives over, from OpenStreetMap via [Overpass](https://overpass-api.de/). Overpasses crossing above the road are left out. If the server is down, the plow list says so and the app tries again. |
| Live and archived road sensors | State transportation departments, via the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/RWIS/) (Iowa State University) |
| Active winter alerts (US) | [NWS API](https://api.weather.gov/alerts/active) (free, no key) |
| Map | [OpenFreeMap](https://openfreemap.org/) / [OpenMapTiles](https://openmaptiles.org/), drawn with [MapLibre GL JS](https://maplibre.org/) |
| Font | Public Sans (SIL Open Font License, see `css/OFL.txt`) |

## Run it

No build step. Any static server works.

```
npm start                   # http://localhost:5173
npm test                    # all tests
node scripts/backtest.mjs   # historical Central NJ storm backtest (Open-Meteo ERA5)
```

Links: `?theme=dark` opens in dark mode. Shared drives keep both places after the `#`, so they are never sent to the site's server.

## Project layout

```
index.html               app shell
css/app.css              styles (mobile-first, bottom sheet; side panel on wide screens)
js/app.js                UI, time slider, round trip, sharing, saved drives, search
js/map.js                MapLibre map and route drawing
js/road.js               the two trained networks (weights in js/road-model.js)
js/risk.js               chance of ice to risk level, and the older rules as a fallback
js/freeze.js             the live 32°F line (WebGL)
js/sensors.js            live road sensors along the drive
js/live.js               address search, routing, live forecast, bridges, NWS alerts
js/geo.js                route splitting, comparing two ways, bridge matching
js/units.js              °F and miles, or °C and km
js/handoff.js            the Google Maps link
js/alerts.js             which weather alerts matter, and when
scripts/backtest.mjs     historical Central NJ storm backtest
ml/                      training, tests and results
tests/                   tests, with one real storm as a check on the rules
```

## Built with AI

This project was built with Claude Code and Antigravity (AI coding assistants). See the submission documentation for what the team designed, validated, and tested.

## License

MIT
