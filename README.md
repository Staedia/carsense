# CarSense

**Your car's health, in plain English, on your phone.** Plug a cheap Bluetooth OBD-II dongle into your car, open a web page, and get trouble codes explained, live data, a battery test, fuel economy and a trip log. Add an AI key if you'd like a written diagnosis too.

> Existing OBD apps show the data. CarSense explains it.

[![Tests](https://github.com/Staedia/carsense/actions/workflows/test.yml/badge.svg)](https://github.com/Staedia/carsense/actions/workflows/test.yml)
![No dependencies](https://img.shields.io/badge/dependencies-0-3ecf8e)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-f5a623)](LICENSE)

### ▶ [Try it now](https://staedia.github.io/carsense/): tap **Try demo**, no dongle needed

**Android app:** the same app as an APK, which also works with classic Bluetooth and Wi-Fi dongles. See [docs/android.md](docs/android.md).

| Car status | Health check report | Live data and trip | Battery test |
|---|---|---|---|
| <img src="docs/screenshot-car-status.png" width="200" alt="Car status: all clear, battery charging, engine warmed up, with an early warning that the catalytic converter is near its limit"> | <img src="docs/screenshot-offline-report.png" width="200" alt="Health check report explaining a cylinder 2 misfire, with the trouble code details and freeze frame"> | <img src="docs/screenshot-live-trip.png" width="200" alt="Live gauges with fuel economy and a running trip showing distance, time, fuel and cost"> | <img src="docs/screenshot-battery-test.png" width="200" alt="Battery test result showing resting, starting and charging voltage"> |

## Why

A check-engine light usually means a trip to a garage just to find out what it means. A $20 Bluetooth OBD-II dongle can read the same codes and sensor data, but most apps show raw numbers like `P0171` and `LTFT +12.5%` and leave you to work it out. CarSense turns that into something a non-mechanic can act on: what's wrong, how serious it is, what to check first, and whether it's safe to drive.

It's a web app: no app store, no install, no account. It talks straight to the dongle with **Web Bluetooth**, and there's no server in the middle. There's also an **Android app** built from the same code.

## Features

**Free and offline (no AI, no internet needed)**
- **Car status at a glance:** a few seconds after you connect, a traffic-light summary shows the warning light and codes (from every computer, e.g. engine and gearbox), battery, engine warm-up, the car's self-tests, and **early warnings** from the car's own test results: catalytic converter, O2 sensors, valve timing and more, each judged against the car's own pass/fail limits, so you hear about a part that's wearing out before it sets a code.
- **Check all systems (full module scan):** reads fault codes from every computer that answers, not just the engine: on many cars ABS, airbags, body and instrument cluster too. Each code shows its failure type (e.g. "circuit open", "no signal") and whether it's active now, stored, pending or a past fault. The first scan finds the modules (about 30 seconds) and remembers them, so later scans take seconds. Read-only: it can't clear codes or control anything.
- **Health history and trends:** each connection saves a small snapshot on the phone. Over weeks, slow changes show up, like a battery losing charge or a self-test result creeping towards its limit.
- **Trouble codes explained:** ~415 generic codes in an offline library. Each says what it means, how serious it is (Stop driving / Fix soon / Fix when you can / Minor), common causes, what to check and whether it's safe to drive. There's also a lookup box that works without a dongle.
- **Freeze frame:** what the car was doing when a code was set, e.g. *"Set at 64 km/h with a warm engine (87°C), 2,210 rpm, 47% load."*
- **Live data in plain English:** speed, RPM, coolant, battery, fuel economy, fuel tank, engine load, oil temp. A "Show all sensors" switch adds fuel trims, O2 sensors, air flow, catalyst temperature and more, each with a short hint.
- **Battery test:** resting voltage, the dip while starting and the charging voltage, measured by the dongle itself, with a verdict.
- **Trip log:** distance, time, idling, fuel used, economy and cost per drive. Saved on your phone and exportable as CSV.
- **Car's self-tests:** which emissions self-tests have finished. It flags codes that were cleared recently, which is handy when buying a used car.
- **Misfire counter:** the engine computer's own per-cylinder counts, which can catch a misfire before a code is set.
- **Car capability report:** finds out everything your car and dongle can share: every supported reading, code type, self-test and vehicle-info item, how fast the dongle answers, which computers reply, and (optionally) whether body, ABS or airbag modules are reachable through the OBD port. Read-only. Copy or download it to share with an AI assistant, a developer or a forum.
- **Offline health check:** a transparent rules engine produces a full report (status, likely causes, checks, safe to drive) from all of the above.

**Optional AI diagnosis (bring your own key)**
- Claude, or any OpenAI-compatible model (OpenAI, OpenRouter, Groq, or a local model through Ollama).
- The scan is condensed into a ~300-token summary, so each check costs about a cent. The prompt makes the AI cite the data, never claim certainty and put safety first.
- If the AI call fails for any reason, you get the offline report instead.

**Demo mode:** twelve simulated cars (healthy, out for a drive, just started, ageing catalyst, faults in other modules, running lean, misfire, overheating, charging fault, weak battery, codes recently cleared, worn catalyst), so anyone can try it without hardware.

## Use it in your car

1. **Get a dongle.** For the website it must be Bluetooth Low Energy (BLE). The [Android app](docs/android.md) also works with classic Bluetooth and Wi-Fi dongles. Tested with the **Vgate iCar Pro 2S** on a 2019 MG ZS. Other good picks: Veepeak OBDCheck BLE, vLinker MC+ BLE, OBDLink CX. Avoid no-name "ELM327 v2.1" clones.
2. **Open the app** at https://staedia.github.io/carsense/:
   - **Android:** use Chrome. Choose **Add to Home screen** so it opens like an app.
   - **iPhone:** Safari has no Web Bluetooth, so use the free **Bluefy** browser.
3. **Plug in the dongle**, turn the ignition on, tap **Connect dongle** and pick it from the list. Don't pair it in your phone's Bluetooth settings first.
4. For the best health check, drive for about 10 minutes, then park with the engine idling and tap **Run health check**.

**Optional:** for the AI diagnosis, open **Settings** (gear icon) and add an [Anthropic API key](https://console.anthropic.com/settings/keys) or another provider's key. It's best to make a key just for CarSense and set a monthly spending limit.

## Privacy and security

- **No server, no accounts, no tracking.** The app is static files on GitHub Pages.
- **Your data stays on your phone:** settings, API key and trips are kept in your browser's storage. You can delete them all from Settings.
- **Without an AI key, nothing leaves your phone.** With one, each health check sends a short summary (readings, codes, make/model, the first 11 characters of the VIN) directly from your phone to the provider you chose. Your location and trips are never sent.
- **Read-only:** CarSense never clears codes or changes anything in your car.
- **Locked down:** zero third-party scripts or dependencies, all text escaped before display, and a Content Security Policy that only allows the app's own code and connections to known AI providers.
- **Your key, your browser:** the key is stored in plain text in your browser, like any bring-your-own-key web app. Use a dedicated key with a spending limit.

See [SECURITY.md](SECURITY.md) to report a problem.

## How it works

```
OBD-II port ──► BLE dongle ──Bluetooth──► phone web app ──► report
                                              │
                                              ├── offline rules + code library (always)
                                              └── LLM (optional: Claude / OpenAI-compatible)
```

- **Protocol:** `elm327.js` speaks the ELM327 command language that almost every cheap dongle uses: setup, protocol detection, response cleaning, and multi-frame (ISO-TP) reassembly. It reads Mode 01 (live data), 02 (freeze frame), 03/07 (codes), 06 (the car's self-test results, including misfire counters) and 09 (VIN), plus the dongle's own voltmeter. With headers on, it keeps each computer's replies apart when several answer at once.
- **Compact summary:** `scan.js` samples sensors for 10–90 seconds and reduces the readings to statistics (avg/min/max, temperature trends, idle stability, O2 switch counts), which keeps it to a few hundred tokens.
- **Two report engines, one format:** `rules.js` (offline) and `analyze.js` (AI) produce the same report shape, so the app works with or without a key, and the AI never leaves you with nothing.
- **Simulator:** `simulator.js` is a fake dongle and car behind the same `send(command)` interface as the Bluetooth link. Demo mode and the tests run the real protocol code end to end.
- **No build step:** plain JavaScript modules, no framework, no npm dependencies. The core runs in both the browser and Node.

## Develop

Needs Node.js 18+. There's nothing to install.

```bash
npm test                                         # 95 tests
npm run serve                                    # app at http://localhost:8080 (Bluetooth works on localhost)
node cli/demo.mjs --list                         # list simulated cars
node cli/demo.mjs --scenario misfire             # full health check in the terminal
node cli/demo.mjs --scenario battery --battery   # with the battery test first
node cli/demo.mjs --scenario lean --json         # also print the summary sent to the AI
node cli/demo.mjs --capability --modules         # car capability report
```

With Claude: `ANTHROPIC_API_KEY=sk-ant-... node cli/demo.mjs --scenario lean` (PowerShell: `$env:ANTHROPIC_API_KEY="sk-ant-..."; node cli/demo.mjs --scenario lean`).
With a local model: `node cli/demo.mjs --provider openai --base-url http://localhost:11434/v1 --model qwen2.5:7b`.

**Android app:** `npx cap sync android`, then build in `android/` (or let GitHub build it). See [docs/android.md](docs/android.md). The Android build tools are dev dependencies only; the app itself still loads no third-party code.

**Releasing an update:** run `npm run release`, then `npm test`. It bumps the version everywhere: `app/js/version.js`, `app/version.json`, and the versioned file links in `app/index.html` (with the security policy hash that allows them). Every code file then loads with the version in its URL, so a phone can never mix a new page with old cached code. Phones on an older version show an "Update now" banner, and the version is shown in the footer. `npm test` fails if anything is out of sync.

To use an AI provider that isn't in the list, add its `https://` host to `connect-src` in the Content Security Policy at the top of `app/index.html`.

```
app/
  index.html, styles.css, manifest.webmanifest, icons
  js/main.js                 user interface
  js/core/                   all the logic; runs in the browser and in Node
    transport-ble.js         Web Bluetooth link (queued commands, packet reassembly)
    transport-native.js      Android app link (Bluetooth LE, classic Bluetooth, Wi-Fi)
    elm327.js                ELM327 protocol and OBD-II requests
    pids.js                  sensor decoding, self-tests, Mode 06 records, VIN
    selftests.js             judging the car's self-test results against their limits
    glance.js, history.js    Car status at a glance, health history and trends
    modules.js               Check all systems: finding modules and reading their codes (UDS)
    capability.js            car capability report
    dtc.js, dtc-library.js   trouble-code decoding and the offline code library
    freeze-frame.js          Mode 02 snapshot and its description
    scan.js                  health check: codes + live sampling + compact summary
    rules.js                 offline rule-based report
    analyze.js               AI prompt, Claude / OpenAI-compatible calls, fallback
    fuel.js, battery.js, trip.js   fuel economy, battery test, trip log
    simulator.js             fake dongle + car with fault scenarios
android/                     Android app (Capacitor shell + native dongle plugin)
cli/                         terminal demo and local server
tests/                       node:test suites
docs/                        screenshots and project notes
```

## Limits

- **Manufacturer-specific codes are read, not explained.** CarSense shows them, labelled as manufacturer-specific, with their failure type (e.g. "actuator stuck"); what the code itself refers to is the car maker's own information.
- **Not every system is reachable.** Check all systems only sees modules that answer standard requests through the OBD port. Some cars put systems behind a security gateway, or on a separate network a standard dongle can't reach (e.g. Ford's MS-CAN), and some modules (often airbags) only answer in workshop mode.
- **Estimates:** fuel economy without a fuel-rate sensor is estimated from air flow (petrol only, about ±10%). Battery readings from a dongle are accurate to about ±0.2 V.
- **Misfire counters** are only read on CAN cars (2008+ in most markets), and not every car reports them.
- **Screen must stay on:** phones pause apps in the background, so trips only log while CarSense is open (the website and, for now, the Android app).
- **Not a professional diagnosis.** Reports are educational estimates. If in doubt, see a mechanic, and never use your phone while driving.

## Roadmap

- Charts for health history (fuel trims, battery, misfires) over weeks
- "Your car" summary: what CarSense can and can't read on each car, shown after the first connection
- One-tap used-car check report
- Guided tests: thermostat, vacuum leak, O2 sensor response
- Alerts while driving; dashboard/HUD mode
- Clear codes (with a clear warning)
- Android app: background trip logging; Play Store listing

## License

Copyright (C) 2026 Staedia

CarSense is free and open source under the **[GNU Affero General Public License v3.0](LICENSE)** (AGPL-3.0-only):

- **You can** use it, study it, change it and share it, for free.
- **If you share a modified version, or run one as a website or app for others,** you must publish your full source code under the same licence and keep this copyright notice.
- That means nobody can take CarSense, close it up and sell it as their own.

**Commercial licence:** if you'd like to use CarSense in a product or service without the AGPL's requirements, a separate commercial licence is available. Get in touch by opening an [issue](https://github.com/Staedia/carsense/issues) or through my GitHub profile.

**Contributing:** contributions are welcome. By submitting a pull request, you agree that your contribution can be distributed under the AGPL-3.0 and under the commercial licence above.
