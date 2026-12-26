# December 2026 check. Written Dec 25, 2026, before any of this data was downloaded.
- Roads: every road picked for both final exams (exam/sel.json + exam2/sel.json). None dropped by hand. A road only drops out by the same automatic sensor checks as before (ice.py, prep.py), unchanged.
- Dates: Dec 1 to Dec 24, 2026, UTC. A winter the model has never seen. Nov 28-30 is loaded only as history and is not scored.
- Forecasts: made the day before (Open-Meteo previous runs, day 1). Model: js/road-model.js as it is live today. Nothing is retrained or tuned.
- Scores: exactly the ones in ml/score.mjs.
- One new number for the pitch: at 7 AM local time, how often the forecast road temperature was within 3 F of the sensor. Counted over all road-mornings, and again for mornings when the sensor read 23 to 41 F.
- Whatever comes out is reported, better or worse than last winter. It does not replace the final exam numbers.

## Added Dec 25, 2026, after the download and before any score was computed
- Two simple rivals, using the same day-ahead forecast: (A) "air at or below 32 F"; (B) "air at or below 32 F and at least 0.1 mm of rain or snow in the last 12 hours". Same hours, same labels.
- 7 AM ice table: at 7 AM local, count mornings with ice that got any warning, mornings with ice that got none, and mornings without ice that got a warning. Every road with an ice label, every morning.
