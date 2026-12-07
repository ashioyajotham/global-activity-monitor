# Global Activity Monitor

An OSINT geopolitical & global crisis monitor combining **authoritative agency feeds** (USGS, GDACS, NASA EONET), **multi-outlet news corroboration** (RSS + GDELT DOC 2.0), and **optional batched Gemini structured triage** on a real-time world map — deployable both as a **24/7 live WebSocket server** and on **GitHub Pages (`ashioyajotham.github.io/global-activity-monitor`)** in Dual-Mode.

---

## Architecture (`evidence-v1` v5.3)

- **Authoritative Crisis Feeds ([crisis-feeds.js](file:///Users/ashioyajotham/global-activity-monitor/crisis-feeds.js))**
  - **USGS Earthquakes**: M6.0+ or M5.0+ with elevated PAGER (`yellow`/`orange`/`red`) or tsunami advisories, continuous physical severity scaling.
  - **GDACS**: Acute Orange/Red disaster alerts (cyclones, floods, earthquakes, volcanoes, wildfires) using continuous `alertscore` scaling.
  - **NASA EONET v3**: Satellite-tracked severe storms, volcanoes, floods, and wildfires (Point & Polygon support, intensity scaling).
  - **Optional ReliefWeb v2 (UN OCHA)**: Enabled when `RELIEFWEB_APPNAME` is set.
- **News Ingestion & Theater Attribution ([feeds.js](file:///Users/ashioyajotham/global-activity-monitor/feeds.js), [discovery.js](file:///Users/ashioyajotham/global-activity-monitor/discovery.js), [countries-data.js](file:///Users/ashioyajotham/global-activity-monitor/countries-data.js))**
  - **12 international/regional RSS feeds** (every 5m) + **4 consolidated English GDELT DOC 2.0 queries** (every 10m).
  - **175+ sovereign states**, sub-national conflict theaters (`Balochistan`, `Plateau State`, `Khan Younis`, `Donetsk`, `Kherson`, `El Fasher`, etc.), **maritime chokepoints** (`Strait of Hormuz`, `Gulf of Oman`, `Red Sea`, `South China Sea`), **demonyms**, and **non-state OSINT actors** (`Hamas`, `Hezbollah`, `Houthis`, `RSF`, `IDF`, `M23`), with an 800 km ocean-basin cap on reverse geocoding.
- **OSINT Classification, Corroboration & Dynamic Signal Ranking ([pipeline.js](file:///Users/ashioyajotham/global-activity-monitor/pipeline.js), [llm-triage.js](file:///Users/ashioyajotham/global-activity-monitor/llm-triage.js))**
  - Strict kinetic qualifiers for `Armed Conflict` (rejecting wildlife/medical/street-crime/cyber incidents, retrospective features, and snippet-hijacked diplomatic speeches/accusations).
  - Multi-source corroboration across independent reporting origins (`2+` distinct origins to confirm news-derived situations; direct confirmation for authoritative agency feeds).
  - Continuous `1.0–10.0` severity + smooth 6-hour exponential recency decay + logarithmic corroboration + trailing 3-hour SQLite momentum (`↑ RISING` / `↓ COOLING`).
  - Curated non-repetitive **Situation Briefs**, **Key Signals & Actors**, and a **48-hour OSINT-only News River**.

---

## Running Locally

Requires Node.js `>=22`. *(Note: if using Homebrew Node 26 on macOS without bundled root CAs, prefix with `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem`.)*

```bash
npm install
cp .env.example .env
npm start
```

Open `http://127.0.0.1:4000`.

---

## Deploying to `ashioyajotham.github.io/global-activity-monitor` (Option B + Dual-Mode)

The app supports **Dual-Mode Hosting**:

1. **GitHub Pages UI + Automatic Static Snapshot Fallback ([.github/workflows/deploy-pages.yml](file:///Users/ashioyajotham/global-activity-monitor/.github/workflows/deploy-pages.yml))**:
   - In GitHub repository **Settings → Pages**, set **Source** to **GitHub Actions**.
   - Every push to `main` (and every 20 minutes via cron) runs `npm run build:static` ([scripts/build-static.js](file:///Users/ashioyajotham/global-activity-monitor/scripts/build-static.js)), publishing `index.html` + fresh `./data/*.json` snapshots to `https://ashioyajotham.github.io/global-activity-monitor/`.
   - Optional repository secrets: `GEMINI_API_KEY`, `GOOGLE_MAPS_API_KEY`.
2. **Option B — Live 24/7 WebSocket Backend ([Dockerfile](file:///Users/ashioyajotham/global-activity-monitor/Dockerfile), [fly.toml](file:///Users/ashioyajotham/global-activity-monitor/fly.toml), [render.yaml](file:///Users/ashioyajotham/global-activity-monitor/render.yaml))**:
   - Deploy the included `Dockerfile` to **Fly.io** (`fly launch --copy-config`) or **Render** (`render.yaml` Blueprint), with `CORS_ORIGINS=https://ashioyajotham.github.io`.
   - Set the GitHub Repository Variable **`MONITOR_API_URL`** (e.g., `https://global-activity-monitor.fly.dev`).
   - Visitors on `ashioyajotham.github.io/global-activity-monitor` connect directly to your live backend over REST + `/ws` WebSockets (`LIVE`), and automatically fall back to `./data/*.json` (`SNAPSHOT`) if the backend ever restarts or sleeps.

---

## Scripts

- `npm test` — Run unit, OSINT classification, theater attribution, storage, and static-build tests.
- `npm run build:static` — Generate static Dual-Mode `dist/` bundle (`--dry-run` for offline test build).
- `npm run cleanup` — Prune snapshots and unreferenced articles older than 30 days.

---

## License

MIT
