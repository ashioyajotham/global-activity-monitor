# Global Activity Monitor

An OSINT geopolitical & global crisis monitor combining **authoritative agency feeds** (USGS, GDACS, NASA EONET), **multi-outlet news corroboration** (RSS + GDELT DOC 2.0), and **optional batched Gemini structured triage** on a real-time world map — deployable both as a **24/7 live WebSocket server** and on **GitHub Pages (`ashioyajotham.github.io/global-activity-monitor`)** in Dual-Mode.

---

## Architecture (`evidence-v1` v5.4)

- **Authoritative Crisis Feeds ([crisis-feeds.js](file:///Users/ashioyajotham/global-activity-monitor/crisis-feeds.js))**
  - **USGS Earthquakes**: M6.0+ or M5.0+ with elevated PAGER (`yellow`/`orange`/`red`) or tsunami advisories, continuous physical severity scaling.
  - **GDACS**: Acute Orange/Red disaster alerts (cyclones, floods, earthquakes, volcanoes, wildfires) using continuous `alertscore` scaling.
  - **NASA EONET v3**: Satellite-tracked severe storms, volcanoes, floods, and wildfires (Point & Polygon support, intensity scaling).
  - **Optional ReliefWeb v2 (UN OCHA)**: Enabled when `RELIEFWEB_APPNAME` is set.
- **Adaptive News Ingestion & GDELT GKG Themes ([feeds.js](file:///Users/ashioyajotham/global-activity-monitor/feeds.js), [discovery.js](file:///Users/ashioyajotham/global-activity-monitor/discovery.js))**
  - **12 international/regional RSS feeds** with conditional HTTP `ETag` / `If-Modified-Since` (`304 Not Modified`) caching and adaptive `3m`–`30m` publish-cadence polling.
  - **4 consolidated English GDELT DOC 2.0 queries** combining GKG taxonomic themes (`theme:ARMEDCONFLICT`, `theme:TERROR`, `theme:NATURAL_DISASTER`, `theme:CRISISLEX_CRISISLEXREC`, `theme:PROTEST`, `theme:SANCTIONS`) with targeted kinetic phrases.
- **Offline Geospatial Engine ([geo-engine.js](file:///Users/ashioyajotham/global-activity-monitor/geo-engine.js), [countries-data.js](file:///Users/ashioyajotham/global-activity-monitor/countries-data.js))**
  - **34,269-city GeoNames `cities15000` offline gazetteer** (`data/cities.json`) disambiguating homonyms (`Tripoli, LY` vs `Tripoli, LB`) by `(countryCodeHint, population)`.
  - **Exact Natural Earth `110m` TopoJSON point-in-polygon reverse geocoding** (`data/world-110m.json` + 85 km coastal/island buffer), resolving peripheral territories like Kamchatka to Russia and open-ocean epicenters to their true ocean basin (`OC`).
- **Semantic Clustering, Corroboration & Anomaly Surge Ranking ([pipeline.js](file:///Users/ashioyajotham/global-activity-monitor/pipeline.js), [llm-triage.js](file:///Users/ashioyajotham/global-activity-monitor/llm-triage.js), [embeddings.js](file:///Users/ashioyajotham/global-activity-monitor/embeddings.js))**
  - **8-Category OSINT Taxonomy**: `Armed Conflict`, `Terrorism & Insurgency`, `Military Operations`, `Geopolitical Tension`, `Diplomacy`, `Civil Unrest`, `Humanitarian Crisis`, `Disaster`.
  - **3-Tier Semantic Clustering**: Gemini 4 Carbon (`gemini-4-carbon`) canonical `incidentKey` → Gemini Embedding 2 (`gemini-embedding-2`) 256d SQLite-cached cosine similarity (`>= 0.76`) → corpus IDF-weighted rare-token similarity fallback.
  - **Category-Aware Decay & Laplace-Smoothed Country Anomaly Surges**: Half-lives tuned per category (`6h` kinetic combat to `18h` disasters/humanitarian) + 30-day rolling country activity baseline (`getCountryBaselines`) surfacing quiet-theater flare-ups (`↑ ANOMALOUS SURGE`).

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

- `npm test` — Run unit, OSINT classification, geospatial polygon/gazetteer, semantic embedding, storage, and static-build tests.
- `npm run build:gazetteer` — Rebuild offline `data/cities.json` (GeoNames `cities15000`) and `data/world-110m.json` / `public/world-110m.json`.
- `npm run build:static` — Generate static Dual-Mode `dist/` bundle (`--dry-run` for offline test build).
- `npm run cleanup` — Prune snapshots and unreferenced articles older than 30 days.

---

## License

MIT
