# How FreezeLine learned about roads

Two small neural networks, trained from scratch in numpy, that run in the browser (`js/road.js`, weights in `js/road-model.js`, about 9 KB).

1. **Road temperature** (13 inputs, layers 20 and 12): the last 12 hours of air temperature, dew point, wind, cloud, sun and precipitation in, pavement temperature out.
2. **Chance of ice** (21 inputs, layers 16 and 8): that road temperature over the last 24 hours, plus rain, snow and damp air, in. A chance from 0 to 100% out.

## Data

- **What really happened:** pavement sensors run by state highway departments, archived by the Iowa Environmental Mesonet (Iowa State University).
- **What was forecast:** Open-Meteo's archive of forecasts made the day before, so the networks learn from the same kind of forecast the app uses.
- **Training:** Dec 1, 2024 to Mar 15, 2025. 187 roads for temperature. 137 of them also report ice well enough to learn from.
- **First test:** Dec 1, 2025 to Mar 15, 2026, on 69 different roads. Never trained on, but we looked at these scores while building, so they are not the result we quote (`results-first-test.json`).
- **Final exam:** the same winter on 136 more roads in 14 states, picked at random after the networks and cut-offs were frozen, all more than 15 km from every road used before. 110 of them report ice. It came in two parts, each scored once: 57 roads (`exam/`), then 79 more (`exam2/`) when we tested a new model. The results below are both parts together. Each part alone is in `results-exam1.json` and `results-exam2.json`.

## Final exam results (`results.json`)

| | Before | Now |
|---|---|---|
| Road temperature, average miss near freezing | 4.5°F | **2.8°F** |
| Right side of 32°F, near freezing | 74.2% | **80.7%** |
| Hours with ice that were flagged | 62.6% | **72.6%** |
| Hours with ice shown red | 24.5% | **38%** |
| Hours without ice that were flagged | 21.6% | **19.9%** |
| Hours without ice shown red | **4.2%** | 5.1% |
| Ice was there when the app said "ice likely" | 48.3% | **54%** |
| Ice was there when the app said "low" | 7% | **5.1%** |

"Before" is the hand-written rules FreezeLine used first, scored on the same hours. They are still the fallback when a forecast is missing something.

The chances are close to what happens: hours given about 25% had ice 26% of the time, 35% had it 36%, and 45% had it 43%. High up it is a little too sure (65% said, 60% happened). Low down it is a little too relaxed (14% said, 18% happened).

The second part of the exam was harder than the first: 71% of icy hours flagged, against 75%. That is why we quote both together and not the first alone.

## Checked again in December 2026

We ran the same model, unchanged, on December 1 to 24, 2026, a winter it had never seen. It flagged **70.5%** of icy hours (72.6% last winter) and **16%** of hours without ice (19.9%). When it said "low," there was ice 3.5% of the time. Every road and morning, including the bad ones, is in [dec2026/](dec2026/README.md). The numbers in the app still come from the final exam above.

## More roads didn't help

We trained again on 419 roads and two winters, more than twice the data, and wrote down what would count as a win before scoring it. On the 79 new exam roads it flagged more ice (80.5% against 71%), but mostly by flagging more of everything: false alarms went from 19.1% to 25.3%. At the same number of false alarms it was about 1 point better, which could be luck. When it said "ice likely" it was right less often (53.6% against 56.6%), and that broke the rule. So the app keeps the first model. Extra inputs, like snow still lying on the road, didn't help on the practice roads either. The limit is probably the day-before forecast.

## Limits

- The label is what a sensor reported (ice, snow, frost, slush, or an "ice watch": a thin damp film at or below freezing), not a person looking at the road. The [December check](dec2026/README.md) also gives the score without the watch readings. Sensors can be wrong. Ones that were clearly broken, judged only by their own readings, were left out.
- Roads that reported ice more than 60% of the winter, or ice on warm pavement, were left out too.
- It learned US highways. Side streets, bridges, shade, plows and salt are not in it.
- 27.4% of icy hours were still missed. Low never means none.

## Run it again

Needs Node 22+ and Python with numpy. Run from this folder, in this order:

`node collect.mjs`, `node soil.mjs`, `python train.py`, `python ice.py`, `python prep.py`, `node score.mjs .. first`

Then each exam, from `exam/` and `exam2/`: `node ../collect.mjs`, `node ../soil.mjs`, `python prep_exam.py`, `node ../score.mjs ../..`. For the numbers above, put the `d` and `soil` files of both in one folder with their `lab.json` and `qc.json` merged, and score that.

`collect.mjs` takes a few minutes because it is gentle with the free servers. `sel.json` lists the roads (`more.mjs` is how the second batch was picked).
