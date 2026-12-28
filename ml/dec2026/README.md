# December 2026 check

Does the model still work in a new winter? We ran the live app's model, unchanged, on December 1 to 24, 2026, using only forecasts made the day before, and compared it with sensors in the road.

The rules are in [RULES.md](RULES.md). They were written before the data was downloaded, and the parts added later say so.

- **Roads:** the same 146 that were picked for the two final exams, none used for training. The automatic sensor checks kept 123 of them in 12 states for temperature, and 95 of those for ice.
- **"Ice"** means the sensor reported ice, snow, slush, frost or an "ice watch": a thin damp film at or below freezing. After seeing the scores, we checked December again without the watch readings. It still warned on 71.1% of icy hours. When it said "ice likely", 40.5% was ice, snow, slush or frost, and another 17.1% was a watch.

## Results

| | Last winter's final exam | December 2026 |
|---|---|---|
| Road temperature, average miss near freezing | 2.8°F | **2.5°F** |
| Right side of 32°F, near freezing | 80.7% | **81%** |
| Hours with ice that were flagged | **72.6%** | 70.5% |
| Hours with ice shown red | **38%** | 27.5% |
| Hours without ice that were flagged | 19.9% | **16%** |
| Hours without ice shown red | 5.1% | **2.1%** |
| Ice was there when the app said "ice likely" | 54% | **57.6%** |
| Ice was there when the app said "watch for ice" | 27.1% | 24% |
| Ice was there when the app said "low" | 5.1% | **3.5%** |

Fewer false alarms than last winter, and a little more missed ice. Red caught clearly less of the ice.

## At 7 in the morning

| | Icy mornings we warned about | Ice-free mornings we warned about |
|---|---|---|
| I-80 at Adair, Iowa | 13 of 14 | 0 of 9 |
| US-212 at Lame Deer Divide, Montana | 6 of 13 | 3 of 10 |
| All 95 spots | **263 of 342** | **601 of 1,783** |

Of the 17 roads with at least 8 icy mornings, Adair is among the best and Lame Deer Divide is second worst. Every road and morning is in `mornings.json`, as `[date, sensor °F, forecast °F, ice (1 yes, 0 no, null not known), level (0 low, 1 watch, 2 likely)]`.

## Against a simple rule

The simple rule is "worry when the air is at or below 32°F." It catches more ice than FreezeLine, 91.2% of icy hours, but it also warns during 35.8% of hours without ice. FreezeLine warns during 16%.

To be fair to both, we set FreezeLine to give exactly as many false alarms as the rule:

| | Simple rule | FreezeLine | Likely range of the lead |
|---|---|---|---|
| Last winter, 110 roads | 91.2% | **96.3%** | 3.5 to 7.3 points |
| December 2026, 95 roads | 91.2% | **94%** | -0.2 to 5.2 points |

Last winter's lead is clear. December's alone could be luck, because 24 days is a short test. We added this comparison after seeing the first December scores.

## Limits

- The sensors can be wrong. The archive doesn't keep the government's quality flags, so we use our own checks, such as dropping readings stuck on one number for 12 hours.
- These are single spots on US highways. Whole trips, side streets, bridges, plows and salt were not tested.
- About 3 in 10 icy hours were still missed. Low never means none.

## Run it again

Needs Node 22+ and Python with numpy, and `../m.pkl` from the training steps in [ml/README.md](../README.md). From this folder:

`node collect.mjs`, `node soil.mjs`, `python prep_exam.py`, `node score.mjs ../..`, `node extra.mjs ../..`, `node fair.mjs ../.. 1796083200 .`

Road sensors: state highway departments, via the [Iowa Environmental Mesonet](https://mesonet.agron.iastate.edu/RWIS/) (Iowa State University). Forecasts: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0).
