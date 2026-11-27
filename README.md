# Global Activity Monitor

A hybrid geopolitical & global crisis monitor that combines **authoritative structured crisis feeds** (USGS, GDACS, ReliefWeb UN OCHA), **multi-outlet news ingestion** (RSS + GDELT DOC 2.0), and **optional batched Gemini structured triage** (failing open to deterministic rules) on a real-time world map.

---

## Architecture (`evidence-v1` Hybrid)

- **Authoritative Structured Crisis Feeds ([crisis-feeds.js](file:///Users/ashioyajotham/global-activity-monitor/crisis-feeds.js))**
  - **USGS Earthquakes** (GeoJSON): M5.5+ earthquakes or M5.0+ with PAGER alerts / tsunami advisories (`verified-sensor`).
  - **GDACS**: Active Orange and Red global disaster alerts (cyclones, floods, earthquakes, volcanoes, wildfires).
  - **NASA EONET v3**: Active satellite-tracked severe storms, wildfires, volcanoes, floods, and landslides (`verified-sensor`).
  - **Optional ReliefWeb v2 (UN OCHA)**: Enabled when `RELIEFWEB_APPNAME` is configured.
  - Zero API keys for the 3 default feeds, zero text-classification noise, pre-geocoded coordinates, and direct `confirmed` (`authoritative`) status.
- **News Ingestion ([feeds.js](file:///Users/ashioyajotham/global-activity-monitor/feeds.js), [discovery.js](file:///Users/ashioyajotham/global-activity-monitor/discovery.js), [server.js](file:///Users/ashioyajotham/global-activity-monitor/server.js))**
  - **RSS Feeds**: 12 international, regional, and investigative feeds polled concurrently every 5 minutes (preserving RSS `<category>` tags).
  - **GDELT DOC 2.0**: 4 consolidated English queries (`sourcelang:english`) polled every 10 minutes with 429 backoff.
- **Optional Gemini Structured Triage ([llm-triage.js](file:///Users/ashioyajotham/global-activity-monitor/llm-triage.js))**
  - When `GEMINI_API_KEY` is set, uncached English news articles are triaged in batches via the Gemini REST API (`responseMimeType: application/json`) and cached permanently in SQLite (`llm_triage_cache`).
  - Filters metaphorical language (e.g., *"political tsunami"*), sports, business, and opinion; extracts calibrated severity (`2`/`5`/`8`), target location, actors, and a 1-sentence factual summary.
  - **Fail-open by design**: when unset or on any API error, falls back transparently to hardened deterministic rules in [pipeline.js](file:///Users/ashioyajotham/global-activity-monitor/pipeline.js).
- **Evidence Pipeline & Ranking ([pipeline.js](file:///Users/ashioyajotham/global-activity-monitor/pipeline.js), [countries-data.js](file:///Users/ashioyajotham/global-activity-monitor/countries-data.js))**
  - Canonical URL normalization, cross-provider deduplication, and wire/syndication origin collapsing.
  - Hierarchical cross-outlet clustering (country + category + city/country merging + country-excluded token overlap).
  - News-derived situations require **2+ distinct reporting origins** to confirm; authoritative agency feeds confirm directly.
  - Composite ranking (`rankScore = severity + diversityBonus + recencyBonus`) and filtered, situation-linked `/api/news` river.
- **Persistence & Alerts ([db.js](file:///Users/ashioyajotham/global-activity-monitor/db.js))**
  - SQLite (`better-sqlite3`, WAL mode) with flap-resistant escalation alerts (novel evidence + 2 consecutive healthy cycles) and persistent caches for geocoding and LLM triage.

---

## Running Locally

Requires Node.js `>=22`.

```bash
npm install
cp .env.example .env   # optional: add GEMINI_API_KEY or GOOGLE_MAPS_API_KEY
npm start
```

Open `http://127.0.0.1:4000`.

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP/WebSocket server port |
| `HOST` | `127.0.0.1` | Bind address |
| `AUTH_PASSWORD` | _(empty)_ | Enables HTTP Basic Auth when set |
| `AUTH_USER` | `monitor` | Basic Auth username |
| `DB_PATH` | `./monitor.db` | SQLite database file path |
| `GEMINI_API_KEY` | _(empty)_ | Enables optional batched Gemini structured triage |
| `GEMINI_MODEL` | `gemini-2.5-flash-lite` | Gemini model ID (e.g., Gemini 4 Carbon model ID) |
| `LLM_BATCH_SIZE` | `15` | Articles per batched Gemini triage call |
| `LLM_DAILY_BUDGET` | `500` | Daily safety cap for LLM triage calls |
| `GOOGLE_MAPS_API_KEY` | _(empty)_ | Enables optional city-level geocoding |
| `GEOCODE_DAILY_BUDGET` | `2500` | Daily cap for Geocoding API calls |
| `ENABLE_GDELT_GEO` | _(empty)_ | Set to `1` to also poll GDELT GEO 2.0 |

### Scripts & Endpoints

- `npm test` — Run deterministic unit & hybrid integration tests (`node --test tests/*.test.js`).
- `npm run cleanup` — Prune snapshots and unreferenced articles older than 30 days.
- `GET /api/activities` — Active situations (authoritative, confirmed, developing) and source health.
- `GET /api/news` — Filtered, ranked, situation-linked news river.
- `GET /api/trends` / `GET /api/trends/:id?days=7` — Historical severity points.
- `GET /api/escalations` — Confirmed escalation alerts.
- `GET /api/health` / `GET /api/stats` — Runtime and database diagnostics.

---

## License

MIT
