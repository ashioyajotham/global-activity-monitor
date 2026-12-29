# Running Global Activity Monitor

[Project home](../README.md) · [Reading a dossier](guide.md) · [Evaluation and replay](../evaluation/README.md)

## Choose a deployment

| Mode | What runs | Where state lives |
|---|---|---|
| Local server | Express, WebSockets, SQLite and the browser UI | `monitor.db` by default |
| GitHub Pages | Static UI with scheduled JSON snapshots | Build cache under `.cache/` |
| Pages with a live backend | The UI connects to a configured server and can fall back to snapshots | Separate server and build databases |

The server schedules discovery every ten minutes and news refreshes every three minutes. Each feed has its own polling cadence. The live API marks failed or more than 20-minute-old scans stale. WebSocket connectivity alone says nothing about source freshness. Check the scan time and provider health.

### Local server

Run `npm ci` and `npm start` from the repository root with Node.js 22 or later. Open [the local monitor](http://127.0.0.1:4000). If npm needs to compile the SQLite binding, install the native build tools for your platform. The [Dockerfile](../Dockerfile) includes a build stage.

For custom settings, copy [the environment template](../.env.example) to `.env` if you do not already have one. Existing process variables take precedence. Keep credentials out of client code and static files.

| Variable | Default | Effect |
|---|---|---|
| `HOST`, `PORT` | `127.0.0.1`, `4000` | HTTP listener |
| `DB_PATH` | Server uses `monitor.db`. Static builder uses `.cache/monitor-pages.db` when unset. | Path to a writable SQLite database |
| `CORS_ORIGINS` | Empty | Comma-separated frontend origins without paths |
| `AUTH_USER`, `AUTH_PASSWORD` | `monitor`, empty | Password enables the server's HTTP Basic Auth middleware |
| `GEMINI_API_KEY` | Empty | Optional structured triage and semantic embeddings |
| `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL` | `gemini-4-carbon`, `gemini-embedding-2` | Configured model identifiers. Verify availability for your account. |
| `LLM_BATCH_SIZE` | 15 | Articles per triage batch, capped at 25 |
| `LLM_DAILY_BUDGET`, `EMBEDDING_DAILY_BUDGET` | 500, 300 | UTC batch counters per database. They do not enforce a provider billing cap. |
| `GOOGLE_MAPS_API_KEY`, `GEOCODE_DAILY_BUDGET` | Empty, 2500 | Optional geocoding with SQLite caching |
| `RELIEFWEB_APPNAME` | Empty | Approved application name for ReliefWeb |
| `ENABLE_GDELT_GEO` | Empty | Set to `1` to add the GEO feed to DOC discovery |
| `MONITOR_API_URL` | Empty | Public backend URL injected by the static builder |

### GitHub Pages

The [Pages workflow](../.github/workflows/deploy-pages.yml) runs on pushes to main, manual dispatch and a 20-minute schedule. It publishes `dist/` with activities, news, escalations and health snapshots. Scheduled runs can be delayed. The cache helps preserve history across builds and can be evicted.

- Set `GEMINI_API_KEY` and `GOOGLE_MAPS_API_KEY` as optional repository secrets. Use repository variables for `GEMINI_MODEL`, `GEMINI_EMBEDDING_MODEL`, `RELIEFWEB_APPNAME` and `MONITOR_API_URL`.
- For a live backend, set `MONITOR_API_URL` to its HTTPS origin. Add the Pages origin to the server's `CORS_ORIGINS`. For example, the original site uses `https://ashioyajotham.github.io`.
- The GitHub Pages hostname triggers snapshot mode when no backend is configured. Serving `dist/` under an arbitrary hostname can cause the UI to request same-origin API routes.
- `npm run build:static -- --dry-run` rebuilds `dist/` with fixtures and an in-memory database. It does not validate production feeds.

### Docker and storage

```sh
docker build -t global-activity-monitor .
docker run --rm -p 127.0.0.1:4000:4000 -v gam-data:/data global-activity-monitor
```

The image binds to `0.0.0.0` inside the container and defaults to `/data/monitor.db`. The [Fly configuration](../fly.toml) references a volume. The [Render blueprint](../render.yaml) sets a path without provisioning a persistent disk. Check storage before relying on historical replay. The server runs cleanup daily. The default retention window is 30 days. Export evaluation samples before pruning.

## API and code map

| GET endpoint | Contents |
|---|---|
| `/api/activities` | Situations, per-incident evidence, storyline metadata and scan health |
| `/api/news` | Ranked wire items and feed health |
| `/api/health`, `/api/stats` | Provider and classifier telemetry, database counts |
| `/api/trends`, `/api/trends/:id` | Recent points and individual history, with up to 30 days via `?days=` |
| `/api/escalations` | Saved alerts, default 50 and maximum 200 via `?limit=` |

[Server](../server.js) and [static builder](../scripts/build-static.js) use the same [pipeline](../pipeline.js). [Event extraction](../event-record.js) describes the claim. [Storylines](../storylines.js) group classified incidents. The [database](../db.js) stores scan history. The [forecast calculator](../public/forecast.js) and [forecast interface](../public/forecast-ui.js) run in the browser. See [the evaluation guide](../evaluation/README.md) for read-only sampling and replay.

## Data sources and attribution

The [gazetteer builder](../scripts/build-gazetteer.js) compacts the [GeoNames cities15000 dataset](https://www.geonames.org/export/) into a local place index and copies [Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) country boundaries from [world-atlas](https://github.com/topojson/world-atlas). GeoNames provides its data under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Natural Earth map data is public domain. Rebuilding requires internet access and `unzip`. The checked-in data is enough to start the server.

[RSS feeds](../feeds.js), [GDELT queries](../discovery.js) and [agency feeds](../crisis-feeds.js) provide reports and observations. Follow each source's links for original context and terms. The UI loads D3, TopoJSON and web fonts externally.

### Checking cache continuity

The initial RSS and agency pass displays PRELIMINARY while the full scan runs. Inspect the telemetry menu after completion. Hits, misses, fresh results and errors are per scan. UTC attempts count outbound batches, including failed attempts. They are local budget counters, not token counts or a billing statement. A miss can remain unprocessed if a request fails or the budget is exhausted.

Compare `cacheSince` in `/api/health` before and after a restart against the same service. The marker is written on first startup with this version. A changed value suggests a different or reset database. An unchanged value alone does not prove a hit. Check actual hits on repeated eligible reports. Snapshot builds and the live API have separate storage. Back the server's DB_PATH directory with persistent storage to retain decisions and daily limits across replacement instances.

The first deployment starts a new cache namespace. Old entries remain in SQLite. Triage keys hash the single-report prompt, including article ID, publisher, normalized title, the first 260 snippet characters and instructions. Embeddings use article ID, task, dimension and the 600-character model input. Both are scoped by model. Removing the API key keeps the rules path available.

### Discovery responsiveness

Run `node scripts/check-responsiveness.js` locally to exercise a cold start with 450 synthetic reports, an in-memory database and concurrent loopback health requests. The script uses no live providers. Compare the slowest request, completed probes, scan time and peak resident memory on the same machine. A single run does not establish production latency.

One worker performs ranking and scan computation. SQLite remains on the server thread. News reads use the last successful ranking, refreshed on feed and situation updates. Priority and breaking status reflect the ranking time. Expired reports are filtered on read.

On the live backend inspect `/api/health` during startup and after a full scan. Under `performance`, `scanMs` is elapsed discovery time including provider waits and is null until a scan finishes. `workerMs` shows the latest elapsed time per task including queueing. `rssMiB` covers the whole process. `loopP99Ms` and `loopMaxMs` measure main-thread delay since startup. Compare with uptime and lastFetch to distinguish slow scans from restarts. Check host logs for memory limits if uptime resets.

See [history and severity review](severity-history.md) for compact retention, off-host sampling and reviewer instructions.
