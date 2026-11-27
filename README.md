# Global Activity Monitor

An evidence-backed global geopolitical situation monitor that ingests English-language news feeds and GDELT DOC 2.0 reporting, filters non-geopolitical noise, clusters cross-outlet reports into situations, ranks them by reported severity + corroboration + recency, and visualizes them on a live world map.

---

## Core Architecture (`evidence-v1`)

- **Ingestion ([feeds.js](file:///Users/ashioyajotham/global-activity-monitor/feeds.js), [discovery.js](file:///Users/ashioyajotham/global-activity-monitor/discovery.js), [server.js](file:///Users/ashioyajotham/global-activity-monitor/server.js))**
  - **RSS Feeds**: 13 international, regional, investigative, and humanitarian feeds polled concurrently every 5 minutes (preserving RSS `<category>` tags for deterministic section filtering).
  - **GDELT DOC 2.0**: 4 consolidated English queries (`sourcelang:english`) polled every 10 minutes with rate-limit backoff. Optional GDELT GEO polling can be enabled with `ENABLE_GDELT_GEO=1`.
- **Evidence Pipeline ([pipeline.js](file:///Users/ashioyajotham/global-activity-monitor/pipeline.js), [countries-data.js](file:///Users/ashioyajotham/global-activity-monitor/countries-data.js))**
  - Canonical URL normalization, cross-provider deduplication, and wire/syndication collapsing (Reuters / AP / AFP copies count as a single reporting origin).
  - Multi-layer noise filtering: URL path + RSS category filtering, expanded sports/entertainment/corporate filters, headline-scoped opinion detection, negation checks, and title-prioritized severity rubric (`2` / `5` / `8`).
  - Rolling 24-hour dated-evidence window (`publishedAt` separated from `observedAt`).
  - Cross-outlet clustering by country + category + hierarchical location (city + country reports merge while preserving city precision) + country-excluded token similarity.
  - **Corroboration**: Situations require **2+ distinct reporting origins** to become `confirmed` and trigger escalations; single-source reports remain visible as `developing`.
  - **Composite Ranking**: `rankScore = severity + diversityBonus + recencyBonus` (raw provisional `score` is preserved separately).
  - **Filtered News River**: `/api/news` filters out irrelevant items, attaches category/severity badges, and links items to their active map situation.
- **Persistence & Alerts ([db.js](file:///Users/ashioyajotham/global-activity-monitor/db.js))**
  - SQLite (`better-sqlite3`, WAL mode) stores runs, articles, snapshots, links, alerts, and geocode cache.
  - Flap-resistant escalation alerts require novel evidence and 2 consecutive healthy discovery cycles.
- **Frontend ([index.html](file:///Users/ashioyajotham/global-activity-monitor/index.html))**
  - D3.js + Natural Earth 110m TopoJSON world map, live WebSocket updates, evidence/category filters (defaulting to all active reports), side dossier panel, escalation bell, and filtered news river.
- **Optional Precise Geocoding ([geocoding.js](file:///Users/ashioyajotham/global-activity-monitor/geocoding.js))**
  - Fail-open Google Geocoding API integration with persistent SQLite caching (`geocode_cache`) and daily call budget (`GEOCODE_DAILY_BUDGET`).

---

## Running Locally

Requires Node.js `>=22`.

```bash
npm install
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
| `ENABLE_GDELT_GEO` | _(empty)_ | Set to `1` to also poll GDELT GEO 2.0 |
| `GOOGLE_MAPS_API_KEY` | _(empty)_ | Enables optional city-level geocoding |
| `GEOCODE_DAILY_BUDGET` | `2500` | Daily cap for Geocoding API calls |

### Scripts & API Endpoints

- `npm test` — Run deterministic pipeline, model, and storage tests (`node --test tests/*.test.js`).
- `npm run cleanup` — Prune snapshots and unreferenced articles older than 30 days.
- `GET /api/activities` — Active situations (confirmed + developing) and source health.
- `GET /api/news` — Filtered, ranked, situation-linked news river.
- `GET /api/trends` / `GET /api/trends/:id?days=7` — Historical severity points.
- `GET /api/escalations` — Confirmed escalation alerts.
- `GET /api/health` / `GET /api/stats` — Runtime and database diagnostics.

---

## License

MIT
