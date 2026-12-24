# How FreezeLine learned about roads

Two small neural networks, trained from scratch in numpy, that run in the browser (`js/road.js`, weights in `js/road-model.js`, about 9 KB).

1. **Road temperature** (13 inputs, layers 20 and 12): the last 12 hours of air temperature, dew point, wind, cloud, sun and precipitation in, pavement temperature out.
2. **Chance of ice** (21 inputs, layers 16 and 8): that road temperature over the last 24 hours, plus rain, snow and damp air, in. A chance from 0 to 100% out.

## Data

- **What really happened:** pavement sensors run by state highway departments, archived by the Iowa Environmental Mesonet (Iowa State University).
- **What was forecast:** Open-Meteo's archive of forecasts made the day before, so the networks learn from the same kind of forecast the app uses.
- **Training:** Dec 1, 2024 to Mar 15, 2025. 187 roads for temperature. 137 of them also report ice well enough to learn from.
- **First test:** Dec 1, 2025 to Mar 15, 2026, on 69 different roads. Never trained on, but we looked at these scores while building, so they are not the result we quote (`results-first-test.json`).
- **Final exam:** the same winter on 57 more roads in 13 states, picked by `exam/pick.mjs` after the networks and cut-offs were frozen, all more than 15 km from every road used before. 46 of them report ice. Scored once.

## Final exam results (`results.json`)

| | Before | Now |
|---|---|---|
| Road temperature, average miss near freezing | 4.6°F | **2.8°F** |
| Right side of 32°F, near freezing | 74% | **81%** |
| Hours with ice that were flagged | 65% | **75%** |
| Hours with ice shown red | 25.1% | **38.7%** |
| Hours without ice that were flagged | 22% | **21%** |
| Hours without ice shown red | **4.3%** | 5.5% |
| Ice was there when the app said "ice likely" | 45.9% | **50.7%** |
| Ice was there when the app said "low" | 6.3% | **4.4%** |

"Before" is the hand-written rules FreezeLine used first, scored on the same hours. They are still the fallback when a forecast is missing something.

The chances are close to what happens: hours given about 25% had ice 26% of the time, and 35% had it 34%. Higher up it is a little too sure: 45% said, 40% happened; 65% said, 56% happened.

## Limits

- The label is what a sensor reported (ice, snow, frost or slush), not a person looking at the road. Sensors can be wrong. Ones that were clearly broken, judged only by their own readings, were left out.
- Roads that reported ice more than 60% of the winter, or ice on warm pavement, were left out too.
- It learned US highways. Side streets, bridges, shade, plows and salt are not in it.
- 25% of icy hours were still missed. Low never means none.

## Run it again

Needs Node 22+ and Python with numpy. Run from this folder, in this order:

`node collect.mjs`, `node soil.mjs`, `python train.py`, `python ice.py`, `python prep.py`, `node score.mjs .. first`

Then the exam, from `exam/`: `node ../collect.mjs`, `node ../soil.mjs`, `python prep_exam.py`, `node ../score.mjs ../..`

`collect.mjs` takes a few minutes because it is gentle with the free servers. `sel.json` lists the roads (`more.mjs` is how the second batch was picked).
