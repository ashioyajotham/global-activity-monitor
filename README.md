# Global Activity Monitor

**An open-source intelligence (OSINT) watch floor for tracking geopolitical events, crises, and evolving conflict theaters as they unfold — 100% keyless by default.**

[Open the monitor](https://ashioyajotham.github.io/global-activity-monitor/) · [Read a dossier](docs/guide.md) · [Deploy your own](docs/operations.md) · [Evaluate GAM](evaluation/README.md)

A government announces sanctions. A second report describes a review of military options. A third places a naval vessel off the coast. How many things happened, and what does the evidence actually support?

Global Activity Monitor (GAM) groups related developments into dynamic storylines while keeping each incident's evidence, coordinates, and confirmation state strictly separate. A single-source report or a civilian nationality mention never invents a bilateral war, and repeating a headline under a live-blog banner adds zero independent confirmation.

![Global Activity Monitor showing the incident feed, world map and a Kenyan flood dossier with two reporting origins](docs/monitor.jpg)

*Example dashboard using synthetic reports. The screenshot does not show current conditions.*

---

## Architecture

GAM runs **100% keyless out of the box** using deterministic ingestion, grammatical role parsing, offline gazetteer/polygon geocoding, and stemmed IDF clustering. Optional Gemini triage, 256-dimensional embeddings, and Google Geocoding fail open seamlessly when unconfigured or rate-limited.

```mermaid
flowchart LR
    subgraph Sources["Live OSINT Sources"]
        RSS["30 Diversified News & OSINT Feeds\n(Wires · Horn of Africa · Africa · Asia · Europe · Clash Report)"]
        GDELT["GDELT Doc API\n(4 Focused English Themes)"]
        AG["Crisis Agencies\n(USGS · GDACS · NASA EONET)"]
        ADSB["Keyless Live Mil ADS-B\n(adsb.fi · adsb.lol 45s Cache)"]
    end

    subgraph Core["Deterministic Keyless Core (Node.js Worker)"]
        NORM["Normalize & Deduplicate\n(Origin Independence · Freshness)"]
        GEO["Offline Geo Engine\n(34k GeoNames · Natural Earth Polygons)"]
        CLS["Event Classifier & Rubric\n(Continuous Severity · Event Record)"]
        CLU["Incident Clustering\n(Stemmed IDF Cosine · Disjoint Guards)"]
        ST["Dynamic Storyline Graph\n(Coalitions · Spillover · Front Promotion)"]
        AL["Alert State Engine\n(Cold-Boot Safe · Hysteresis)"]
        NORM --> GEO --> CLS --> CLU --> ST --> AL
    end

    subgraph Optional["Optional Enrichment (Fail-Open)"]
        GEM["Gemini Triage & 256d Embeddings\n(SQLite Permanent Cache)"]
        GMAP["Google Geocoding Cache"]
    end

    subgraph Serve["Persistence & Dual-Mode Transport"]
        DB[("SQLite monitor.db\nSnapshots · History · Alerts")]
        API["Express REST + WebSockets\n(Local / Render Live Backend)"]
        SNAP["Static Snapshot Builder\n(GitHub Pages 20m Fallback)"]
        DB --> API
        DB --> SNAP
    end

    subgraph UI["Tactical Watch-Floor UI (Browser)"]
        MAP["D3 World Globe\n(Clustering · Spiderfy · Opt-in ADS-B Overlay)"]
        FEED["Storylines · Countries · Incidents\n(Theater SITREP · Dossier · 48h Live Wire)"]
        NOTIF["Watch-Floor Alerts\n(Web Audio Chimes · Watchlist · ?sit=)"]
        FC["Personal Forecasts Ledger\n(Browser-Local Brier Calibration)"]
    end

    RSS --> NORM
    GDELT --> NORM
    AG --> NORM
    ADSB -.on-demand /api/adsb/mil.-> API
    GEM -.-> CLS
    GEM -.-> CLU
    GMAP -.-> GEO
    AL --> DB
    API --> UI
    SNAP --> UI
```

---

## Explore the Watch Floor

1. **Three Complementary Views**:
   - **Storylines** *(default)*: Groups multi-party conflicts dynamically into **Coalitions**, **Bilateral Fronts**, **Spillover Sub-Theaters**, **Counter-Offensive / Retaliatory Fronts**, and **Non-State Armed Actor Fronts** (`Sudan · RSF`, `Israel · Hezbollah`). Spillover defensive impacts (air-defense interceptions, airspace closures) automatically inherit into their uniquely active parent conflict without hardcoding theaters, while civilian victim nationalities (`"Indian national killed in Dubai"`) and peacekeeping bodies (`UN`, `NATO`) never invent bogus war fronts.
   - **Countries**: Consolidates all developments inside each country grouped cleanly by distinct topic so unrelated local events (e.g. a wildfire vs. a diplomatic summit) stay separable.
   - **Incidents**: Event-first feed with a 3-way scope toggle (**`All`** · **`Standalone`** · **`Sites`**) synced directly with map pins.
2. **Theater SITREP & Live Military ADS-B Watch**:
   - Clicking any active kinetic conflict or insurgency Storyline (`Armed Conflict`, `Military Operations`, `Terrorism & Insurgency`) opens a **Theater SITREP** directly in the right rail (with a 1-click **`Theater SITREP | Incident Dossier`** switcher and collapsible left/right panels via `«`/`»` or `[`/`]`).
   - **Evidence-Linked Operational Rollup**: Aggregates active sites (flagging newly expanded `<12h` fronts), territorial control shifts (`Captured`, `Retaken`, `Besieged`), force movements & posture shifts (`Deployment`, `Advance`, `Withdrawal`, `Airspace / Logistics`), asymmetric/insurgency tactics (`VBIED`, `IED`, `Ambush`, `Base Raid`, `Drone/Mortar`), and cited platforms/munitions/armed units — every chip filters the attributed dispatch log directly, without ever double-counting casualties or fabricating empty sections.
   - **Live Military Airspace (`ADS-B · Mil`)**: Queries keyless `opendata.adsb.fi/api/v2/mil` (with `api.adsb.lol/v2/mil` failover) through a shared 45-second backend cache (`/api/adsb/mil`) with `300 / 550 / 900 km` theater radius controls, dynamic ICAO role classification (`ISR / AWACS`, `UAV / Drone`, `Tanker`, `Combat / Strike`, `Strategic/Tactical Airlift`, `Helicopter`), an opt-in **`Plot on map`** D3 aircraft heading overlay, and one-click **`Copy SITREP`** Markdown export.
3. **Situation Dossier, OSINT Pivots & Source Provenance**:
   - Select any map pin or incident card to inspect severity, verification state (`Confirmed`, `Verified Agency`, `Developing`), **Situation Evolution** (`First seen → Confirmed → Peak → Latest`, plus 30-day country surge when anomalous), 7-day sparkline, and **Supporting Coverage** with independence tags (`Original`, `via Reuters`/`AFP`/`AP`, `Syndicated`, `OSINT`, `Investigative`, `Agency`).
   - Pinned dossiers include one-click **OSINT Coordinate Pivots** pre-centered on the incident's coordinates: **NASA FIRMS** (24h thermal hotspots at `10z`/`11z` for sites, `6z` for areas), **ADS-B Exchange**, **MarineTraffic**, **Google Satellite** (dropping an exact pin on site-specific coordinates), and **OpenStreetMap**.
   - Append `?debug=1` to the URL when troubleshooting to reveal the opt-in **Developer Inspector** (engine provenance, rule vs. Gemini diffs, pin resolution, and local QA flags).
4. **Watch-Floor & 24/7 Offline Notifications**:
   - **In-Browser Watch Floor**: Freshness-gated (`≤ 4h` news / `≤ 6h` agency sensors) alerts surface **Confirmed Escalations**, **New Critical (`≥ 7.5`) Events**, **Counter-Offensive / Retaliatory Front Promotions**, **Watched Storyline / Country Updates**, and **Forecast Signals** via a top-right slide-in toast stack, distinct desktop OS banners (`Always` or `Bg only`), and Web Audio radar chimes (off by default, with a `20%–100%` volume slider and distinct Forecast vs. Escalation tones).
   - **24/7 Offline Push (`notifier.js`)**: Runs automatically from both the 20-minute GitHub Actions cron and `server.js` with SQLite idempotent deduplication, burst coalescing, quiet hours (`ALERT_QUIET_HOURS_UTC`), severity threshold (`ALERT_MIN_SCORE=7.5`), and watched countries (`ALERT_WATCH_COUNTRIES` — 1-click **`Copy env`** from your browser Watchlist):
     - **`ntfy.sh`** *(zero-account iOS/Android/macOS push)*: set secret `NTFY_TOPIC` to any private unguessable topic name and subscribe in the ntfy app — tapping an alert deep-links directly into `?sit=<id>` or `?story=<id>`.
     - **Telegram Bot**: set `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID` for formatted alerts with inline `Open Dossier / Theater SITREP →` buttons.
     - **Discord / Slack / Generic Webhook**: set `ALERT_WEBHOOK_URL` (auto-formats rich Discord embeds, Slack blocks, or JSON).
     - **Keyless Atom Feed**: subscribe any RSS reader or automation tool directly to `alerts.xml` (`/api/alerts.xml` or `https://ashioyajotham.github.io/global-activity-monitor/alerts.xml`) — zero secrets required. Verify local config anytime with `npm run test-notify`.
   - **Offline Forecast Reminders**: Download a standard `.ics` calendar reminder (`Cal .ics`) for any active Forecast deadline directly from the Forecasts ledger.

---

## Forecasts (Personal OSINT Calibration Ledger)

### Aim

Following breaking crises invites **hindsight bias and doom-scrolling amnesia**: headlines swing between *"war imminent"* and *"truce imminent"* daily, and a week later it is easy to forget what you actually expected. **Forecasts** turns live watch-floor intuition into falsifiable, time-boxed probability bets tracked against real dated reporting — helping you measure and improve your own analytical calibration over time.

It is **100% honest and browser-local**: GAM never generates fake AI prophecy text and **never auto-resolves** a forecast from noisy headlines. You lock the odds; GAM watches the feed for dated evidence; you record the final outcome.

### How to Use

1. **Lock a Forecast (Day 0)**:
   - Click **`Forecasts`** in the top command bar, or click **`Forecast this`** inside any Situation Dossier to auto-link its Storyline/Incident.
   - Write a falsifiable yes/no question, set **Your Odds (`0%–100%`)** with the slider or quick presets (`10% · 25% · 50% · 75% · 90%`), and inspect the live **Brier Stakes Preview** (`If Yes` vs `If No` — lower is better; `0.250` equals a coin flip).
   - Choose a horizon (`24h · 48h · 7d · 14d · 30d · Custom`) and optionally expand **Resolution criteria & watch keywords**.
   - Click **`Lock Forecast`**. GAM freezes Day-0 baseline headlines and the linked storyline's starting severity so pre-existing news never masquerades as new post-creation evidence.
2. **Track Evidence & Update Odds (During the Window)**:
   - While GAM runs, it passively collects **only post-creation dated reports** (`created < publishedAt <= deadline`) matching your linked storyline, keywords, or question topic, and records the theater's severity trajectory (`start → peak → latest`).
   - Unread reports and due deadlines highlight **`Forecasts · N`** in the top bar (and optionally play a soft watch-floor chime when sound is armed).
   - Click **`Update %`** anytime to log a mid-window probability revision with a short note — your original opening odds stay locked for official calibration.
3. **Resolve & Review Calibration (At Deadline — or Early)**:
   - Forecasting is hard: a real-world crisis can settle in a day or drag out a month. Click **`Resolve`** at the deadline — or **early** whenever real-world events decisively settle or void the question — to review the window's collected dated headlines and severity trajectory, then record **`Yes`**, **`No`**, or **`Void`**.
   - **Post-Mortem & Track Record**: Each resolved forecast displays your **Opening Brier Score**, **Brier Skill Score** (`% vs coin flip`), and **Revision Value** (`Opening → Final` delta showing whether mid-window updates improved accuracy or overreacted). Once `3+` binary forecasts are scored, an expandable **5-bucket Calibration Table** compares your predicted percentages against actual hit rates.
   - Manage your ledger cleanly with inline 2-step **Delete** and **Export / Import JSON** backups.

---

## Run Locally

Requires **Node.js 22+** and `npm`. Zero API keys or `.env` files are needed.

```sh
git clone https://github.com/ashioyajotham/global-activity-monitor.git
cd global-activity-monitor
npm ci
npm start
```

Open [http://127.0.0.1:4000](http://127.0.0.1:4000). Live reporting requires outbound network access; the [offline test and evaluation suite](evaluation/README.md) (`npm test`) runs deterministically against local fixtures.

---

## What Runs Without a Key?

| Capability | Default (100% Keyless) | Optional Enrichment (Fail-Open) |
|---|---|---|
| Discovery | 30 live-verified feeds (Global wires, Investigative/Independent, Horn of Africa, Pan-Africa, Middle East, Asia-Pacific, Europe, Americas, plus Clash Report / Bellingcat / The War Zone), GDELT Doc, USGS, GDACS, NASA EONET | `EXTRA_RSS_FEEDS` custom feeds & optional ReliefWeb (`RELIEFWEB_APPNAME`) |
| Classification | Deterministic English OSINT rules, continuous severity rubric, structured event records, non-self-confirming OSINT channel guard | Gemini structured triage (`GEMINI_API_KEY`) cached permanently in SQLite |
| Clustering & Storylines | Stemmed IDF cosine clustering, grammatical directed-role coalition/spillover graph, civilian nationality & org filters | Gemini 256d embeddings (`GEMINI_EMBEDDING_MODEL`) & optional `relations` merge |
| Geography | Offline 34k GeoNames city gazetteer, Natural Earth country polygons, maritime basins | Google Maps Geocoding (`GOOGLE_MAPS_API_KEY`) cached in SQLite |
| Theater SITREP & Live Mil ADS-B | Evidence-linked conflict/insurgency asset, movement & control-shift extractor (`public/sitrep.js`), Markdown SITREP export, and live `adsb.fi`/`adsb.lol` military transponder proxy (`/api/adsb/mil`) with opt-in map overlay | — *(100% keyless)* |
| Alerts & Forecasts | Watch-Floor Notifications (Web Audio chimes + volume slider, Watchlist, slide-in toasts, `?sit=` deep-links), `alerts.xml` Atom feed, & Personal Brier Forecast Ledger (`.ics` deadline reminders) | Optional 24/7 offline push via `NTFY_TOPIC`, `TELEGRAM_BOT_TOKEN`+`TELEGRAM_CHAT_ID`, or `ALERT_WEBHOOK_URL` (`notifier.js`) |
| Deployment | Local Node server or Dual-Mode GitHub Pages (live WS/REST + 20m static JSON snapshot fallback) | Render / Docker live backend via `MONITOR_API_URL` |

Check the top-right connection badge (**`LIVE · WS`**, **`LIVE · POLL`**, or **`SNAPSHOT`**) for last scan age, provider health, and classifier coverage. See [configuration and deployment](docs/operations.md) for optional keys, storage, and API routes.

---

## Limits and Privacy

GAM can miss events, group unrelated reports, or split a developing story. Multiple outlets often republish the same wire dispatch; always follow the primary source links in the Situation Dossier before relying on a claim. The [published evaluation](evaluation/README.md) measures deterministic regressions on curated fixtures and does not guarantee production precision.

Notification preferences, Watchlist items, review flags, and Forecasts are stored strictly in your browser (`localStorage`) for the current origin. They never leave your browser — use **Export JSON** before clearing site data.

## Contributing and Citation

See [Contributing](CONTRIBUTING.md) for test expectations and issue guidelines. For research use, [cite the software](CITATION.cff) and note the commit revision.

## Licence

GAM is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [data sources](docs/operations.md#data-sources-and-attribution) for third-party terms.

*Never stop #MonitoringTheSituation.*
