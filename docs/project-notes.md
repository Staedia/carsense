# CarSense project notes

A running record of what's been built, why, and what's next. Paste this into a new working session to pick up where we left off.

_Last updated: 1 Dec 2026 (capability report)_

## The project

- **What:** a car health check that runs on a phone. OBD-II Bluetooth (BLE) dongle → web app (Web Bluetooth) → plain-English report. An AI (Claude or any OpenAI-compatible model) writes the diagnosis when an API key is set; everything else works offline for free.
- **Pitch:** "Existing OBD apps show the data; this explains it."
- **Status:** public side project / portfolio piece, free and open source (AGPL-3.0-only, see Decisions), not for sale. Priorities: ease of use, accuracy, a good portfolio story.
- **Live site:** https://staedia.github.io/carsense/ (GitHub Pages, deploys from `main`, root folder; root `index.html` forwards to `app/`)
- **Repo:** https://github.com/Staedia/carsense
- **Owner's car:** 2019 MG ZS, 1.5 L petrol, CAN bus (the default vehicle in Settings)
- **Owner's computer:** Windows laptop (PowerShell). Keep everything Windows-friendly.

## Hardware

- **Dongle:** Vgate iCar Pro 2S (BLE 5.2, ELM327 v2.3, auto wake/sleep).
- **First real-car test (30 Nov 2026): it connects and works** on the 2019 MG ZS. No UUID changes were needed.
- Still to confirm in detail: which sensors the ZS reports, battery test behaviour, misfire counter, self-tests, trip distance vs odometer (see the checklist below).
- **Phones:** Android uses Chrome. iPhone needs the Bluefy browser (Safari has no Web Bluetooth).

## How it's built

- Plain JavaScript modules. No framework, no npm dependencies, no build step, so it can be hosted as static files.
- `app/js/core/` runs in both the browser and Node, so it's all testable:

| File | Job |
|---|---|
| `transport-ble.js` | Web Bluetooth link to the dongle; one command at a time; joins split packets |
| `elm327.js` | Dongle setup, protocol detection, response parsing, multi-frame messages; reads PIDs, codes, voltage, misfire counters, VIN, freeze frame |
| `pids.js` | Sensor decoding (Mode 01), readiness monitors, Mode 06 records, VIN decoding |
| `dtc.js` | Trouble code decoding |
| `dtc-library.js` | Offline code library: ~370 code titles + plain-English explanations by fault type |
| `freeze-frame.js` | Mode 02 snapshot and its plain-English description |
| `scan.js` | Health check: codes + live sampling → compact summary (~300-400 tokens) |
| `rules.js` | Offline rule-based report (same format as the AI report) |
| `analyze.js` | AI prompt and API calls; never throws, falls back to rules |
| `fuel.js` | Fuel economy from fuel rate or air flow |
| `battery.js` | Battery test and its assessment |
| `trip.js` | Trip recorder, totals, cost, CSV |
| `simulator.js` | Fake dongle + car with fault scenarios (same interface as Bluetooth) |

- `app/js/main.js`: the user interface. Settings and saved trips live in the browser's local storage.
- `cli/demo.mjs`: terminal demo. `cli/serve.mjs`: local server at http://localhost:8080.

## Commands

```
npm test                                         run all tests (48)
npm run serve                                    run the app locally
node cli/demo.mjs --list                         list demo scenarios
node cli/demo.mjs --scenario misfire             health check in the terminal
node cli/demo.mjs --scenario battery --battery   with the battery test first
node cli/demo.mjs --scenario lean --json         also print the summary sent to the AI
```

## Decisions

- Report format shared by the AI and the offline rules: status (Good / Watch / Needs attention), headline, safety warning, up to 3 likely causes, up to 4 checks, safe to drive (yes / with caution / no), missing data, summary.
- AI rules: cite the data, never claim certainty, safety first, plain English. Default model `claude-sonnet-5-5`.
- The app only reads data. Clearing codes (Mode 04) is not offered yet.
- Only the first 11 characters of the VIN (no serial number) are sent to the AI.
- Fuel economy without a fuel-rate sensor is an estimate from air flow (petrol only, about ±10%). Diesels need the car to report fuel rate.
- Cache-busting for GitHub Pages was tried and declined: waiting a few minutes after an update (or refreshing) is fine.
- **Repo history:** the repo was recreated on 24 Nov 2026 with a single clean "Initial commit". All commits are authored as Staedia, with no AI-assistant credits in commits, branches or pull requests. Work branches use neutral names (e.g. `feature/...`).
- Changes go on a branch and reach the live site only when merged into `main` through a pull request.

## Feature history

### Original version
- Connect to ELM327 BLE dongles; read warning light, stored and pending codes
- Health check: samples sensors for 10–90 s and builds a compact summary
- AI report (Claude or OpenAI-compatible, including local Ollama) with offline fallback
- Live gauges; demo mode with 6 simulated faults; terminal demo; tests

### 24 Nov 2026: driver-friendly live data and car self-checks
- Live view: everyday gauges (speed, RPM, coolant, battery, fuel use, tank, load, oil temp) plus a "Show all sensors" switch for technical readings with plain-English hints. Unsupported sensors are hidden and listed.
- Fuel economy live and as a trip average; units setting (L/100 km, mpg UK/US, km/L)
- Battery test: resting voltage, dip while starting, charging voltage, via the dongle's own voltmeter (ATRV). Result feeds the health check.
- Battery gauge falls back to the dongle's voltmeter when the car doesn't report it
- Readiness monitors ("car's self-tests"); flags codes cleared recently (used-car check)
- Mode 06 per-cylinder misfire counters (catches misfires before a code sets)
- VIN read and model-year check
- New demo scenarios: out for a drive, weak battery, codes recently cleared (9 in total)

### 25 Nov 2026: offline features (no AI needed)
- **Code library:** ~370 generic codes with explanations grouped into ~40 fault types: meaning, seriousness (Stop driving / Fix soon / Fix when you can / Minor), common causes, what to check, safe to drive. The offline report uses it for any code without a dedicated rule (e.g. P0524 low oil pressure → "No, stop driving").
- **Code lookup** card that works without a dongle or internet
- **Freeze frame (Mode 02):** the snapshot saved when a code set, e.g. "Set at 64 km/h with a warm engine (87°C), 2,210 rpm, 47% load". Shown in the report, used by the rules and sent to the AI.
- **Trip log:** Start/End trip in the live data card; distance, time, fuel, cost while driving; history with totals, delete, CSV export. Keeps the screen awake during a trip. Fuel price and currency in Settings; mpg units also switch distances to miles.

## To check on the real car (iCar Pro 2S on the MG ZS)

1. ~~It connects~~ ✓ (30 Nov 2026)
2. Live view with "Show all sensors": note what the car doesn't report (oil temp? fuel rate?).
3. Battery test before the first drive of the day. Does the dongle read voltage fast enough to catch the dip while starting? Does its auto-sleep interfere with the engine-off step?
4. Health check after a 10-minute drive: do the self-tests and misfire counter sections appear?
5. A short trip: does the distance roughly match the odometer?
6. Screenshot anything odd, including the "Data sent to the AI" panel.

### 30 Nov 2026: ready to publish
- **Security:** Content Security Policy (only the app's own scripts; network only to known AI providers and localhost), no-referrer policy. Verified that requests to unknown hosts are blocked.
- **Privacy:** "About & privacy" dialog (no server, data stays on device, what goes to the AI, read-only, dongle has no PIN, safety); "Delete all CarSense data on this device" button in Settings; API key guidance (dedicated key, spending limit) with a link to the Anthropic console.
- **Safety wording:** never use the phone while driving (footer, trip hint, About).
- **Sharing:** link-preview tags and image (`app/og-image.png`) for LinkedIn/WhatsApp etc.; PNG home-screen icons (180/192/512).
- **GitHub:** README rewritten as a portfolio page (pitch, screenshots, try-it link, privacy, how it works); fresh screenshots in `docs/`; GitHub Actions workflow running the tests on every push and PR; `SECURITY.md`; `docs/social-preview.png` to upload as the repo's social preview image (Settings → General → Social preview).
- To add another AI provider, its host must be added to `connect-src` in the CSP in `app/index.html`.

### 30 Nov 2026: licence changed to AGPL-3.0
- Switched from MIT to **AGPL-3.0-only** (repo had 0 forks at the time), so nobody can take the code, close it and sell it. Anyone distributing or hosting a modified version must publish their source.
- **Dual licensing:** commercial licences are available from the owner for anyone who wants to use it without the AGPL terms. README asks contributors to agree their contributions can be distributed under both.
- Copyright holder: Staedia. Every source file has an `SPDX-License-Identifier: AGPL-3.0-only` header. About dialog shows the licence and a source link (the AGPL requires offering source to users of a hosted version).
- Monetising discussed: owner is pro open source. Preferred options if ever needed: sponsorship/donations, disclosed dongle affiliate links, optional paid "no API key needed" AI tier (pay for hosting convenience, not features). Avoid open-core. Validate demand first (ask commenters; ask what cars they drive for testing).
- Name "CarSense" is not trademarked; check for existing uses before investing in the brand.

### 1 Dec 2026: first real-car readings (MG ZS 1.5, iCar Pro 2S)
- **Battery test:** resting 12.10 V (ignition on), lowest 8.20 V, charging 14.30 V. The car started normally, so "Needs attention" was too harsh.
  - The single lowest reading caught the split-second inrush dip.
  - The resting reading was taken with the ignition on.
- **Fixed:**
  - The verdict now uses the *sustained* cranking voltage (ignoring the first 0.25 s); the brief dip is shown for information.
  - Resting bands are lowered by 0.2 V when the ignition is on (detected: the engine computer answers with 0 rpm).
  - Cranking bands are set for the OBD port (good ≥ 9.5 V, watch ≥ 9.0 V).
  - The same readings would now give "Watch" for resting and judge the crank on its sustained value.
- **Live data at cold idle:** 800 rpm, coolant 36°C, battery 14.3 V, load 25%, trims +0.8/+0.8%, MAP 34 kPa, timing 8°, intake 28°C, outside 27°C. Healthy.
- **Not reported by the ZS** (from the screenshot; to confirm): fuel use / fuel rate, fuel tank level, oil temp, commanded lambda, **air flow (MAF)**, catalyst temp.
- **No MAF sensor**, so fuel economy now falls back to a speed-density estimate (intake pressure + rpm + intake temp + engine size, VE 85%), about ±15%. New "Engine size (litres)" setting, default 1.5.
- **First health check with AI (gpt-4o-mini, before the fixes above were merged):** said "Needs attention".
  - Weak battery: from the old battery numbers.
  - "Misfire cylinder 1": the counter was 1/0/0/0 (avg ~5), which is noise.
  - "O2 sensor issues": it read the healthy pattern (front switching, rear steady) as a fault.
  - Self-tests showed "1 of 1 done": the app was taking the first reply to PID 01, probably from the gearbox computer.
- **Fixed:**
  - Replies from all computers are now combined (warning light from any; a self-test is done only if every computer that runs it says so).
  - AI prompt guardrails: don't list normal readings, the healthy O2 pattern, misfire noise thresholds, how to judge the battery test.
  - The summary carries a pre-computed misfire verdict.
  - Small models misread data more; Claude Sonnet is the recommended model.
- Still to check: rerun after merging (self-test count should be ~7), a trip vs the odometer, and freeze frame when a code exists.

### 1 Dec 2026: car capability report
- The owner asked whether CarSense could do more with the car (e.g. open windows) and wanted a report showing what can and can't be accessed.
- **New "Car capability report" card** (and `node cli/demo.mjs --capability --modules`). Read-only. Lists:
  - dongle: firmware, protocol, speed (ms per engine reading and per voltage reading)
  - which computers answer standard OBD requests (headers on)
  - every Mode 01 reading, with names (flags ones CarSense doesn't show yet)
  - stored/pending/permanent code support; freeze frame contents; Mode 06 test groups; Mode 09 info (calibration ID, computer name)
  - **optional module scan** (CAN 11-bit only): UDS TesterPresent (3E 00) to addresses 0x700–0x7F7 (request half only, skipping 0x7DF), then ReadDataByIdentifier F197 for names. Shows whether body/ABS/airbag modules are reachable or hidden behind a gateway.
  - a plain-English summary, including "Controlling the car (windows, locks, lights): Not supported" with the reason
  - the raw command/reply log
- **Copy / Download** the full text to share with an AI or a developer. Only the first 11 VIN characters are included.
- The dongle state (headers, address, timeout) is always restored, even if cancelled.
- **Decision:** CarSense stays read-only. Controlling windows etc. needs maker-specific commands, often a security unlock, and can bypass anti-pinch protection, so it won't be added. The report only shows whether modules are reachable.
- **Waiting for:** the owner's report from the MG ZS. Key questions it answers: dongle reading speed (affects the battery test), which other modules answer, whether there's a gateway, and the Mode 06 tests available.

### 1 Dec 2026: MG ZS capability report results
- **Dongle:** ELM327 v2.3, CAN 11-bit 500k (protocol 6). About 77 ms per engine reading (engine and gearbox both reply), 34 ms per ATRV, so ~29 voltage readings/s, which is plenty for the battery test.
- **Computers answering standard OBD:** 7E8 engine ("1.5VCT", "ECM-Engine Control"), 7E9 gearbox ("TCM-TransmisCtrl"). The gearbox answers PIDs 01, 05, 0C, 0D too, and usually first.
- **Mode 01 (26):** 01, 03, 04, 05, 06, 07, 0B, 0C, 0D, 0E, 0F, 11, 13, 14, 15, 1C, 21, 2E, 30, 31, 42, 45, 46, 47, 4C, 4E.
  - No MAF (10), fuel level (2F), oil temp (5C), lambda (44), catalyst temp (3C) or fuel rate (5E).
- **Not shown in CarSense yet (candidates):**
  - 03 fuel system status (open/closed loop)
  - 1C OBD standard
  - 2E commanded evap purge
  - 45/47/4C throttle details
  - 4E time since codes cleared (useful for used-car checks)
- **Codes:** stored and pending from engine and gearbox. Permanent (0A): no reply (normal outside the US).
- **Freeze frame:** the engine saves 12 values; the gearbox only 4.
- **Mode 06 (11 tests):** O2 B1S1/B1S2, catalyst B1, VVT B1/B2, O2 heaters B1S1/B1S2, misfire counters cylinders 1–4.
- **Mode 09:** VIN, calibration IDs, CVN, in-use performance counters, computer names.
- **Other modules: 8 answer, no security gateway.** Addresses 720, 721, 724, 730, 740, 750, 760, 761. All declined the F197 name request in the default session.
- **Bugs found and fixed:**
  - Engine and gearbox multi-frame replies interleave with headers off ("ECMITCM-Engine Co"). The same could scramble trouble codes or hide the engine's freeze frame behind the gearbox's empty one.
  - Fix: codes, freeze frame, VIN and Mode 09 are read with CAN headers on (ATH1) for that request, and each computer's ISO-TP message is reassembled separately (`parseHeaderedResponses`, `Elm327.requestAll`).
  - The freeze frame now prefers the engine (7E8) and reads values from the computer that stored it.
- **Module identification** now also tries part number (F187), supplier (F18A), hardware number (F191) and software version (F195).
- The simulator models this car: the gearbox answers first, replies interleave, and modules mostly give part numbers rather than names.

### 1 Dec 2026: version number and update check
- The owner wanted a way to know they're on the latest version before testing (GitHub Pages lets phones cache files for ~10 minutes).
- The footer shows **"Version …"** and a **Check for updates** link.
- On opening (and when the app returns to the foreground), the app fetches `version.json` with no cache. If it's newer than the running version, a banner offers **Update now**, which re-downloads every app file (`cache: 'reload'`) and reloads.
- **Release step:** bump `VERSION` in `app/js/version.js` and `app/version.json` together; `npm test` checks they match and that `APP_FILES` lists every module. Version format: `YYYY-MM-DD.n`.

### 1 Dec 2026: versioned file URLs (cache-busting), done properly
- Right after the version-check release, the owner's phone loaded the new `index.html` (with the "Check for updates" button) but old cached `main.js`, so the button did nothing. This is the mixed-cache problem that was declined earlier; it actually happened, so it's now fixed.
- `index.html` has an **import map** that points every module at `…js?v=VERSION`; the stylesheet and main script carry `?v=VERSION` too. A new page therefore always loads matching new code.
- The CSP stays strict: `script-src 'self' 'sha256-…'` allows exactly that import map.
- **Release step is now one command: `npm run release` (then `npm test`).** It bumps `version.js`, `version.json`, the import map, the links and the CSP hash. Tests fail if any of them disagree.
- Import maps need iOS 16.4+ / Chrome 89+; older browsers ignore them and just load unversioned files (still works, only without cache-busting).
- Current version: 2026-12-01.3.

### 1 Dec 2026: second MG capability report (after the multi-ECU fix)
- **Confirmed fixed:**
  - computer names: engine "ECM-Engine Control", gearbox "TCM-TransmisCtrl"
  - calibration IDs: engine `U71TA87R7415AN01`, gearbox `1000590301`
  - freeze frame per computer: the engine can save 11 values, the gearbox 3; nothing stored
- **Module IDs** were shown as garbage because MG sends them as packed digits (BCD), not text. Fixed (`idText`): trailing AA/FF/00 filler is dropped, and an all-FF record means "not set".
- **MG ZS module part numbers (UDS F187):**

| Address | Reply | Part number | Other | Likely module (unconfirmed) |
|---|---|---|---|---|
| 720 | 728 | 1042502701 | supplier 0544764491 | |
| 721 | 729 | 1063772801 | hardware 1053409101 | |
| 724 | 72C | 1034723603 | supplier 7224034785 | |
| 730 | 738 | 1042916701 | supplier 0421539008 | |
| 740 | 748 | 1033701001 | hardware 1032724401 | Body control module (forum: talking to 740 sets off the alarm on UK/EU MGs) |
| 750 | 758 | 1047692701 | supplier 0544969533 | |
| 760 | 768 | 1007078201 | hardware 1031224405 | Instrument cluster (a log shows the cluster replying from 768 with the odometer) |
| 761 | 769 | 1043076701 | supplier 0654556455 | |
| 7E0 | 7E8 | name "1.5VCT" | | Engine |
| 7E1 | 7E9 | 1000590101 | supplier 0690658877 | Gearbox |

- **Safety:** a forum post says requests to the BCM (740) set off the alarm on UK/EU-spec MGs. The module scan checkbox now warns about this; it stays opt-in. Waiting on whether the owner's (likely AU-spec) car reacted.
- First use of `npm run release`: version 2026-12-01.4.

### 1 Dec 2026: Car status at a glance + health history (version 2026-12-01.5)
- The owner wanted the feature most people would use, built from the capability report's discoveries. No remote control is possible: Bluetooth range only, the car must be on, and the app is read-only.
- **New "Car status" card,** shown automatically a few seconds after connecting (about 40 requests), with a **Refresh** link. Traffic-light rows:
  - **Warning light & codes:** from every computer, labelled "(engine)" or "(gearbox)", with tap-to-expand explanations.
  - **Battery:** charging bands when running; resting bands (allowing for ignition on) when off.
  - **Engine warm-up:** from PID 03 fuel system status (open loop = warming up, closed loop = ready, fault states flagged); coolant as a fallback.
  - **Car's self-tests:** n of m done, plus time and km since codes were cleared (new PID 4E).
  - **Early warnings:** one row per part from **Mode 06 test results** judged against the car's own limits (`selftests.js`). Ratio 0 = far from the limit, 1 = at it; ≥ 0.85 = "near its limit", outside the limits = "failing". Handles upper-only, lower-only and two-sided limits and signed values. Tests without limits or not yet run are ignored. Misfire MIDs are left to the counters.
- **Health history (`history.js`):** a small snapshot per connection (battery, running, coolant, part ratios) in localStorage `carsense.history.v1`, per car (VIN prefix). **Never saved in demo mode.** Snapshots within 20 minutes replace each other; capped at 400.
- **Trends** (last 90 days, at least 3 points over at least 7 days; oldest third vs newest third):
  - resting battery down ≥ 0.15 V
  - charging voltage down ≥ 0.3 V
  - a part's ratio up ≥ 0.15
- The health check summary has `self_test_results`; offline rules add an "early warning" or "failing its self-test" finding; the AI prompt explains them.
- New demo cars: "Just started (cold engine)" and "Ageing catalyst (early warning)". The simulator reports MG-like Mode 06 tests (O2, catalyst, VVT ×2, heaters) with limits.
- **To check on the real MG:** what the early-warning rows show (real Mode 06 values and limits), and whether the warm-up row tracks the drive.

### 1 Dec 2026: Scan all modules (version 2026-12-01.6)
- Prompted by a comment on the owner's post: someone's own app gave different codes than FORScan on a Ford Fiesta, changing every rescan.
  - Likely causes: interleaved engine + gearbox replies (the bug fixed in #6), the AI decoding raw bytes, and FORScan reading Ford's extra modules.
  - Also corrected a claim in the thread: generic OBD-II codes are readable by any scanner by law. FORScan is public; Ford's dealer tool is the restricted one.
- The owner asked again about controlling lights/windows via the BCM. **Decision: no.**
  - It needs UDS IO control in an extended session, often security access, plus MG's private IDs, which would mean guessing on the body module.
  - It can bypass anti-pinch and may trigger the alarm.
  - It breaks the read-only promise.
- **New "Scan all modules" card (`modules.js`).** Read-only:
  - TesterPresent (3E 00) discovery of 0x700–0x7F7, then ReadDataByIdentifier F197/F187/F18A/F191/F195 for identity
  - then **ReadDTCInformation 19 02 FF** per module
- **Decoding:** 3-byte UDS DTCs become a code plus a failure type byte (SAE J2012-DA table, e.g. 0x13 circuit open, 0x31 no signal, 0x87 missing message). States from the status byte: active (bit 0), stored (bit 3), pending (bit 2), history (bit 5), plus "warning light requested" (bit 7).
- Modules that decline are reported plainly: NRC 0x7E/0x7F = "only answers in workshop mode", 0x11/0x12/0x31 = "does not support this request", 0x33 = "requires a security unlock".
- **Discovered modules are remembered per car** (`carsense.modules.v1`, keyed by VIN prefix; demo mode keeps them in memory only). Later scans skip discovery (13 requests vs ~290). A "Look for modules again" checkbox is there if one is missing.
- Current (non-history) module codes from this session feed the next health check (`other_module_codes`); the rules add a finding (severity 2 if active or a warning light is requested); the AI prompt explains them.
- Discovery code moved out of `capability.js` into `modules.js` (shared). `withDongleSession` restores the headers, address and timeout even on cancel.
- New demo car: "Faults in other modules" (ABS active C0035 no signal; body stored B1325, past B1A01; airbag declines).
- Code library advice no longer says "clear the code" (CarSense can't); it now says "have the code cleared (any garage can)".
- **To check on the real MG:** which of the 8 modules answer 19 02 and what codes they hold.

### 1 Dec 2026: first real Car status and module scan on the MG (fixes in version 2026-12-01.7)
- **Car status:** Watch, "oxygen sensors near their limit". Everything else good: no codes, 14.1 V charging, warmed up (77°C), 7/7 self-tests, codes last cleared 16,835 km / 46 days ago; catalyst, VVT and O2 heaters OK.
  - The O2 warning is **unverified**: some manufacturer Mode 06 tests may not mean "closer to the limit = worse". The raw values are now visible ("Self-test details" in Car status, and in the capability report) so it can be checked.
- **Scan all modules:** many codes, none active.
  - Module 761: several "actuator stuck" B1A3E/B1A3F/B1A06 stored, plus B1A05/B1A4B past, and U0146 past. Possibly HVAC flaps; unconfirmed.
  - B1491 past (another module).
  - Gearbox (past): P0741, P0742, P0751, P0761, P0766, P2707, P0867, P1731.
  - Engine (past): P000B.
  - Likely one event (e.g. a low-voltage start; the battery is borderline) rather than many faults. Advice: if the gearbox shifts normally, don't worry; watch for harsh shifts or slipping.
- **Fixes:**
  - Library: P0741-P0744 TCC, shift solenoids A-E (P0750-P0774) and F (P2706-P2710), P0780, P0867-P0869, P000A-P000D, U0129/U0131/U0146/U0168/U0184/U0198/U0199. 415 codes.
  - Module scan: current codes first, past faults folded into "N past faults (tap to show)" per module, a note that past faults are common, the headline counts current codes per module correctly, and **Copy full list / Download** (plain text with state, failure type and title, totals).
  - Self-test raw values: `summarizeTestResults` keeps each test's value, limits, limit kind and position; `testDetailText`; shown in Car status (expander) and in the capability report ("SELF-TEST RESULTS").
- **Waiting for:** the owner's full module list (Copy full list), and the self-test details for the O2 sensors.

### 1 Dec 2026: correct self-test maths, wording, past-codes tab (version 2026-12-01.8)
- **Full MG module list:** 10 modules, 0 active, 3 stored (module 761 "actuator stuck" B1A3E/B1A3F/B1A06), 329 past.
  - The past codes contradict each other (e.g. throttle sensor shorted to battery *and* ground; lean *and* rich; misfires on all cylinders; P0604/P0605/P0606 memory faults). This is typical of a software update or a severe electrical event; history, not faults.
  - Practical checks: dashboard airbag/ABS lights go out after starting; climate vents and temperature work (761 may be HVAC flaps; unconfirmed).
- **Owner decisions:**
  - Fix the maths properly.
  - Don't guess module types.
  - Move past codes to their own tab.
  - Code library: the owner's car isn't the benchmark. **Policy:** fill generic SAE ranges systematically (they apply to every make), only where the meaning is certain; manufacturer codes (P1/B1/C1/U1) stay labelled maker-specific.
- **Self-test maths (`evaluateTest`) rewritten.** The old version assumed "nearer either edge = worse" for two-sided windows, and treated exactly-on-limit values as measurements, which made a false "O2 near its limit".
  - New rules:
    - **pass/fail is exact** (outside the limits = failing)
    - **"near the limit" (≥ 85% of the room used) only when the danger side is known:** a single limit (0000/FFFF or 8000/7FFF means "no limit"), or a standard O2 TID with a defined direction (05/06/07/09/0A higher is worse, 08 lower is worse; 01-04 informational)
    - **manufacturer two-sided tests (TID 80+): pass/fail only**
    - **value exactly on a limit, or min == max: not judged** ("not a measurement")
  - On the MG's real values, everything passes; 6 O2 records are not judged. This is a regression test.
- **Wording:** PID 4E is engine running time since codes were cleared, not calendar time. It now reads "Since codes were last cleared: 16,835 km and about 1,100 hours of engine running."
- **Module scan:** **Current** and **Past codes** tabs. The status and headline count current codes only; past codes are grouped per module and folded, with a short explanation. Copy/Download still give the full list.

### 1 Dec 2026: UI redesign, tabs and progressive disclosure (version 2026-12-01.9)
- **Review findings (before):** after connecting, the page was 4.4 phone screens long, with 9 cards of equal weight. Everyday and expert tools were mixed together, each card had a 4–6 line explanation, there were 8 green rows in Car status when all was fine, and empty "–" gauges and an empty Trips card were shown.
- **Owner's idea:** hide complicated data in drop-downs. **Agreed approach:** drop-downs for detail within a card; a bottom tab bar for whole features.
- **New layout** (all card IDs and logic unchanged; only the page arrangement and render code changed):
  - **Home:** connect card, an intro ("What CarSense does") when not connected, Car status, Health check (symptoms and sample time under "Options"), and the report.
  - **Live:** gauges appear only once live view starts (a one-line hint before that); "Show all sensors"; trip strip and Start/End trip; "Trip saved. See the Trips tab."
  - **Trips:** history, totals, export (always available, even when not connected).
  - **Tools:** battery test, scan all modules, code lookup (works offline), and **Advanced** (capability report) folded.
  - A "connect on Home" note on Live/Tools when not connected.
- **Car status is compact:** codes, battery and engine always shown, plus anything that needs attention. Other OK rows fold into "✓ N more checks OK: …", with self-test details inside.
- **One-line descriptions** on tools, with "ⓘ More about this" expanders for the long text (including alarm notes).
- **Header:** a connection pill ("Connected" / "Demo" / "Not connected") visible on every tab. The vehicle line no longer shows the full VIN; it only flags a model-year mismatch.
- **Result:** Home ~1.7 screens connected, Tools ~1.3, everything one tap away.
- README screenshots regenerated (Car status replaces code lookup in the table).

### 1 Dec 2026: clearer labels (version 2026-12-01.11)
- The owner found the ⓘ "More about this" expanders not obviously tappable, and "Scan all modules" too technical.
- **Expanders:** now an accent-coloured text row with a chevron that flips when opened ("How this test works ⌄"), placed **below** the main button so the action comes first. The same chevron is used on the folded "N more checks OK" row and the Advanced section.
- **Renamed:**
  - "Scan all modules" is now **"Check all systems"**, with the button **"Check for fault codes"** and the description "Looks for fault codes in the engine, gearbox, ABS, airbags, body and more". The details explain that the car has several computers (modules) and that mechanics call this a full module scan.
  - User-facing results say "systems"; individual module labels still show their address/part number.
  - "Trouble code" is now **"fault code"** in user-facing text (Car status, the lookup title, results).
  - Other expander labels: "How this test works", "How this check works", "What's in this report", "Show the self-test values", "Add symptoms or change the sample time".

## Ideas not built yet

- Used-car check report: one tap, printable/shareable
- Guided tests: thermostat (warm-up time), vacuum leak (trims at idle vs 2,500 rpm), O2 sensor response
- Alerts while driving (overheating, not charging, new code)
- Dashboard / HUD mode; warm-up indicator; driving style score
- Service reminders from logged kilometres
- Clear codes (Mode 04) with a warning
- 0–100 km/h timer (approximate); multiple vehicles
- Native app (Capacitor / React Native / Flutter) for background monitoring and auto-connect

## Known limits

- Generic OBD-II only: engine and emissions. No ABS, airbag, body or MG-specific modules.
- A web app can't run in the background, so trips and monitoring need the screen on.

### 1 Dec 2026: outdated docs and labels (version bump)
- README: code count 415, 89 tests, twelve demo cars, Mode 06 described as self-test results, file list adds selftests/glance/history/modules/capability.
- README Limits rewritten: manufacturer codes are read and labelled, not explained; not every system is reachable (security gateway, separate networks such as Ford's MS-CAN, airbag modules in workshop mode only).
- Roadmap: health history is done (charts remain); added the "Your car" summary.
- `describeDtc` now uses the library's wording for codes it can't explain ("Manufacturer-specific engine / gearbox code"), so the health check, AI summary and Car status agree.
- App intro: "a check of all your car's systems"; package.json description updated.

### 2 Dec 2026: Android app (version 2026-12-02.2)
- **Approach:** Capacitor 8.4.3 shell around the unchanged web app (`webDir: app`). Capacitor 9 had been out two days, so not used yet.
- **Native plugin `ObdLink`** (Java, `android/app/src/main/java/io/github/staedia/carsense/`): Bluetooth LE (`BleLink`, same services as the website, one retry for GATT 133), classic Bluetooth SPP (`ClassicLink`: secure, insecure, then channel-1 fallback), Wi-Fi TCP (`WifiLink`, socket bound to the Wi-Fi network because the dongle's network has no internet). Only moves text; all OBD logic stays in `app/js/core/`.
- **JS side:** `transport-native.js` uses `window.Capacitor.nativePromise`/`addListener` directly, so the web app still loads no third-party code. Same `send()` as Web Bluetooth.
- **UI (app only):** dongle picker (last used first, likely dongles ranked first, Wi-Fi address/port), exports go through the Android share sheet (`shareText`), update link hidden (updates = new APK).
- **Privacy/security:** cloud backup and device transfer off; FileProvider limited to `cache/exports/`; Bluetooth scan marked never-for-location; location only on Android 11 and older (required for scanning there).
- **Build:** version name/code from `app/js/version.js` (2026-12-02.2 → 2026120202). Release signing from env vars / GitHub secrets only. Workflow `android.yml` builds on every push/PR (debug APK without secrets), attaches the signed APK to published releases. Tested here: debug + signed release builds, Android lint clean (no errors), web regression check, fake-bridge picker flow, 95 tests.
- **Dev dependencies:** @capacitor/cli, core, android 8.4.3; `tar` overridden to 8.0.5 (advisories in the CLI's tar 7.x). npm audit clean.
- **Not tested on a real phone yet.** Needs: install, permission prompt, Vgate iCar Pro (BLE) connect + Car status, a trip, a share export.
- **Next:** background trip logging (foreground service), Play Store listing.
