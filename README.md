# Global Activity Monitor

An OSINT geopolitical and global crisis monitor combining **authoritative agency feeds** (USGS, GDACS, NASA EONET), **multi-outlet news corroboration** (RSS + GDELT DOC 2.0), and **optional Gemini structured triage & semantic clustering** on a real-time world map — deployable both as a **live WebSocket server** and as a **Dual-Mode GitHub Pages watch floor**.

**Live Watch Floor:** [ashioyajotham.github.io/global-activity-monitor](https://ashioyajotham.github.io/global-activity-monitor/)

---

## Overview

Global Activity Monitor turns high-volume international news and physical disaster telemetry into an analyst-ready global situation picture. Rather than plotting raw headlines or keyword hits, it verifies whether an event is corroborated by independent reporting origins (or confirmed by an authoritative agency), resolves where the event physically occurred, scores severity on a continuous `1.0–10.0` scale, and tracks momentum and regional surges over time.

### Watch-Floor Interface

- **Interactive Global Map**: Full-bleed Natural Earth projection with smooth zoom/pan, regional theater jump presets (`Global`, `Middle East`, `Europe`, `Africa`, `Asia-Pacific`, `Americas`), screen-space collision clustering, and radial spiderfying for co-located incidents.
- **Visual Signal Encoding**: Marker color reflects severity (`Critical >= 7.5`, `Elevated 4.5–7.4`, `Monitoring < 4.5`), while marker geometry separates verification state (`●` multi-source confirmed, `◆` verified agency sensor, `○` single-origin developing).
- **Ranked Situation Feed**: Filterable by verification state (`All`, `Confirmed`, `Developing`), keyword search (`/`), and a 9-category OSINT taxonomy (`Armed Conflict`, `Terrorism & Insurgency`, `Military Operations`, `Geopolitical Tension`, `Diplomacy`, `Policy`, `Civil Unrest`, `Humanitarian Crisis`, `Disaster`).
- **Situation Dossier & 48h Live Wire**: Docked right rail switching between a structured intelligence dossier (executive brief, key signals & actors, signal breakdown, coordinates, 7-day severity sparkline, and deduplicated supporting coverage) and a 48-hour OSINT wire.
- **Live Escalations & Telemetry**: Top-center escalation ticker with pop-up notifications and opt-in browser alerts, bottom watchbar status rankings, and a system telemetry popover showing transport mode (`LIVE · WS` vs. `SNAPSHOT`) and per-provider health.

---

## How It Works

```text
  RSS (12 feeds) + GDELT DOC 2.0 + Crisis Agencies (USGS · GDACS · NASA EONET · ReliefWeb)
                                           │
                                           ▼
        Structured Triage (Gemini 4 Carbon / Deterministic Rules) & Noise Guardrails
                                           │
                                           ▼
     Offline Geospatial Resolution (34k-City GeoNames Gazetteer + Natural Earth Polygons)
                                           │
                                           ▼
   Semantic Clustering (Incident Key → Gemini Embedding 2 256d Vectors → IDF Fallback)
                                           │
                                           ▼
    Corroboration, Category-Aware Decay, 30-Day Country Surge Baselines & SQLite Storage
                                           │
                                           ▼
              Express REST + WebSocket Server  ◄──►  Dual-Mode Web Watch Floor
```

- **Ingestion**: Combines zero-key physical crisis feeds (USGS earthquakes, GDACS acute Orange/Red alerts, NASA EONET severe storms/volcanoes/wildfires, plus optional ReliefWeb v2) with 12 international/regional RSS feeds using conditional HTTP (`ETag` / `If-Modified-Since`) and adaptive publish-cadence polling, alongside GDELT DOC 2.0 GKG queries.
- **Keyless operation**: Both the server and static build use local rules and IDF-based similarity without a Gemini key. Gemini is optional per deployment. Never put a key in public browser code. Policy covers concrete government measures in areas such as migration, trade and security. Treaties remain Diplomacy and sanctions remain Geopolitical Tension. Humanitarian scoring requires evidence of current impact. A refugee reference alone is insufficient.
- **Triage & Clustering**: When `GEMINI_API_KEY` is configured, uncached English articles are triaged in batches and embedded into 256-dimensional vectors stored permanently in SQLite so each article is processed once. Without an API key (or on transient errors), the pipeline fails open to deterministic OSINT rules and corpus IDF-weighted similarity.
- **Geospatial Accuracy**: Resolves towns, sub-national theaters, and maritime chokepoints offline via a compiled GeoNames gazetteer (`data/cities.json`) and performs exact point-in-polygon reverse geocoding over Natural Earth country geometries (`data/world-110m.json`) so peripheral territories and open-ocean events pin accurately.
- **Evidence & Ranking**: News-derived situations require at least two independent reporting origins to confirm, while agency feeds confirm directly. Ranking combines continuous severity, category-specific exponential decay half-lives (`6h–18h`), logarithmic source corroboration, 3-hour velocity, and Laplace-smoothed 30-day country activity baselines.

---

## Storylines and country views

The feed starts in **Storylines**. Expand a card for its active developments in order of newest evidence. Select a development to inspect its own location, sources, confidence and score. Its dossier also links to the other developments in that story, including those hidden by a feed filter. The map keeps individual locations. Filters and verification totals count incidents. The rail shows both visible cards and incident counts.

- **Countries** gives one overview per known geographic parent, even across unrelated issues. Reports with no clear country remain separate. Country grouping does not create map coordinates.
- **Incidents** restores the individual feed. Distinct named places are protected from accidental corroboration through shared incident keys.
- **Forecast from this dossier** records the selected incident and the current storyline context. Open **Linked forecasts** on any member to review or export forecasts for that episode. The forecast stays in the local log when the feed expires. Earlier forecasts without story IDs remain standalone.

### How the lead changes

The pipeline groups related security developments involving a country pair or a country and a recognized actor. It excludes agency alerts, unrelated disasters and routine activities such as exercises and drug interdictions. The rule uses existing country, location and participant data, including optional model extraction. It does not call a model. Country names alone do not establish corroboration. A group is a navigation aid, not evidence that one event caused another.

The initial lead maximizes incident severity × verification weight × category weight × freshness. Confirmation weighs 1.4, armed conflict weighs 1.35 and other security operations weigh 1.15. Other factors default to 1. Freshness halves every 12 hours. A competing category must exceed the incumbent by more than 10% and lead on two distinct scans, or be confirmed and exceed the margin. If the old category disappears, the best remaining incident leads immediately. The last category change and pending challenger are shown in the dossier. These are provisional ranking choices, not probabilities. Incidents retain their own scores, alert state and independent origins.

Continuity uses the existing identities history with a 48-hour maximum gap. Timelines show active members only. Different crises between the same actors can still group together. Ambiguous locations, missing actors and multilateral cases can fragment. The country view and raw incident view remain available for inspection.

## Forecast log

Open **Forecasts** for the complete browser-local log, or use **Forecast from this dossier** to save a copy of the current headline, source references, category, event record and severity with a forecast. A saved forecast remains available after its dossier disappears. No key or additional inference is required.

1. Define a binary event with a deadline. For example, ask whether a specific policy will be published by a set date. Define the qualifying evidence before saving.
2. Enter your probability of Yes, from 0 to 100%. The monitor does not convert severity into probability. Times use the browser timezone and are stored in UTC. The interface locks each forecast on creation.
3. Record an observed Yes with evidence, or wait until the deadline to submit No or Void. Missing data should be marked Void when the outcome cannot be established. A due forecast stays unscored until you decide.
4. The mean Brier score averages (probability − outcome)² over resolved binary questions. A 70% forecast scores 0.09 for Yes or 0.49 for No. Lower is better. Open, due and void questions are excluded. This measures your recorded forecasts, not automated model accuracy.

Export JSON before clearing browser storage. Records stay in local storage on the current web origin and browser profile. They do not sync across devices. People and scripts with access to that origin can read or change them. Device timestamps are not independent proof of preregistration.

## Event records

Both classifiers produce a schema 1 event record on each article classification. Open **Classification audit** to see each source independently. A situation exposes its representative article's record, not a consensus across the cluster. The wire also carries the record. Existing cached classifications without event fields still work.

| Field | Meaning |
|---|---|
| temporality | Current, ongoing, imminent, historical, hypothetical or unknown |
| assertion | Reported, disputed, denied or unknown. Confirmation stays at the situation level. |
| development | Initiation, escalation, continuation, resolution, review, warning, background or unknown |
| impact | One primary impact covering casualties, displacement, infrastructure, policy or deprivation, otherwise unknown |
| evidence | Field, origin, normalized source, zero-based JavaScript string offset and excerpt |

The classifier infers current and reported for eligible news without a more specific cue. These defaults do not establish when an event happened or whether it is true. Explicit local cues take precedence over optional model hints. Quotes establish source text, not entailment. English headline rules can still misread complex sentences, especially multiple events or a denial about only part of a claim.

Historical, hypothetical, background, disputed and denied claims identified by these checks do not create active news situations. A review of military options can score as geopolitical tension. An eligible resolution update can appear unscored in Live Wire. It does not close a previously reported incident. Agency records retain their provider classification. The event record adds no separate model request.

## Reviewing a scan

Open **System Telemetry** from the connection badge. The live API and static snapshots expose the same scan counters under `health.audit` in activities and `audit` in the health response.

- Engine shares cover unique normalized articles before grouping, including rejected items. Agency records have a separate count. Planned keyless operation, early local scans and skipped sections do not count as failed inference.
- Fallbacks count articles affected by a failed or stopped request, exhausted budget or missing/invalid response. UTC call counters reflect successful batches recorded by this deployment. They do not estimate charges or tokens.
- Disagreement compares the rules and Gemini relevance/category decisions for articles with usable model results, including cache hits. It does not measure accuracy. This comparison needs no extra API calls.
- Open **Classification audit** in a dossier to see each source's decision, evidence, location origin and precision. A country approximation does not identify an incident site.
- Private review stores one flag per situation in this browser's local storage. Other users and scripts on the same browser profile and web origin may access it. Export flags as JSON before clearing browser data. Select **No flag** to remove a review. Flags never change public scores or train a model automatically.

## Project Structure

| Path | Role |
|---|---|
| [server.js](server.js) | Express REST API, WebSocket broadcast server, discovery scheduler, CORS & optional Basic Auth |
| [pipeline.js](pipeline.js) | Deduplication, OSINT classification, clustering, corroboration, signal ranking, and brief curation |
| [llm-triage.js](llm-triage.js) & [embeddings.js](embeddings.js) | Batched Gemini structured triage (`gemini-4-carbon`) and 256d semantic embeddings (`gemini-embedding-2`) |
| [geo-engine.js](geo-engine.js) & [countries-data.js](countries-data.js) | Offline GeoNames city resolver, Natural Earth point-in-polygon reverse geocoder, and maritime/actor data |
| [feeds.js](feeds.js), [discovery.js](discovery.js), [crisis-feeds.js](crisis-feeds.js) | Adaptive RSS polling, GDELT DOC 2.0 GKG queries, and USGS/GDACS/EONET/ReliefWeb parsers |
| [db.js](db.js) | SQLite (`better-sqlite3` WAL) storage for runs, snapshots, triage/embedding caches, and 30-day retention |
| [index.html](index.html), [public/styles.css](public/styles.css), [public/app.js](public/app.js) | Zero-build modular frontend watch floor with D3 v7 map and Dual-Mode WebSocket/Snapshot transport |
| [archive/index.legacy.html](archive/index.legacy.html) | Archived single-file legacy UI preserved for reference |
| [scripts/build-static.js](scripts/build-static.js) & [scripts/build-gazetteer.js](scripts/build-gazetteer.js) | Dual-Mode static bundle builder and offline GeoNames/Natural Earth gazetteer compiler |

---

## Quick Start

Requires **Node.js `>= 22`**.

```bash
npm install
cp .env.example .env
npm start
```

Open `http://127.0.0.1:4000`. *(On macOS with Homebrew Node 26 where system root CAs are not bundled, run with `NODE_EXTRA_CA_CERTS=/etc/ssl/cert.pem npm start`.)*

### Key Environment Variables

All external keys are optional — the app runs out of the box with zero API keys using deterministic rules and offline geospatial data.

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `4000` / `127.0.0.1` | Server bind address |
| `DB_PATH` | `./monitor.db` | SQLite database file path |
| `CORS_ORIGINS` | *(empty)* | Comma-separated allowed origins for cross-origin frontends (e.g. `https://ashioyajotham.github.io`) |
| `AUTH_USER` / `AUTH_PASSWORD` | `monitor` / *(empty)* | Optional HTTP Basic Auth (disabled when password is empty) |
| `GEMINI_API_KEY` | *(empty)* | Enables batched structured triage and 256d semantic clustering |
| `GEMINI_MODEL` | `gemini-4-carbon` | Gemini model used for structured OSINT triage |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-2` | Gemini model used for 256d article embeddings |
| `RELIEFWEB_APPNAME` | *(empty)* | Enables UN OCHA ReliefWeb v2 humanitarian feed |
| `GOOGLE_MAPS_API_KEY` | *(empty)* | Optional fallback geocoding API (cached in SQLite) |

---

## Deployment (Dual-Mode Hosting)

Global Activity Monitor supports **Dual-Mode Hosting**, pairing a static GitHub Pages frontend with any live Docker backend:

1. **Frontend & Snapshot Fallback (GitHub Pages)**: [.github/workflows/deploy-pages.yml](.github/workflows/deploy-pages.yml) builds the frontend and refreshes static `./data/*.json` snapshots on every push to `main` and on a 20-minute schedule.
2. **Live WebSocket Backend (Render, Fly.io, or Docker)**:
   - **Render**: Deploy directly from [render.yaml](render.yaml) (configured for the free Docker tier with zero credit card required) and set `GEMINI_API_KEY` in the Render dashboard.
   - **Fly.io / Docker**: Deploy using [Dockerfile](Dockerfile) and [fly.toml](fly.toml) with a persistent volume mounted at `/data`.
3. **Connecting Frontend to Backend**: Set the GitHub repository variable `MONITOR_API_URL` to your live backend URL (and `CORS_ORIGINS` on the backend to your GitHub Pages origin). Visitors connect in real time over REST and `/ws` WebSockets (`LIVE · WS`), and transparently fall back to the static snapshot (`SNAPSHOT`) if the backend is sleeping or restarting — automatically promoting back to `LIVE · WS` once the socket connects.

---

## Scripts & Testing

- `npm run evaluate` — Runs the [offline evaluation and replay workflow](evaluation/README.md). No API key required.
- `npm test` — Runs the full unit and integration suite (classification, corroboration, geospatial resolution, semantic clustering, adaptive polling, SQLite migrations, and HTTP API).
- `npm run build:static` — Generates the static Dual-Mode `dist/` bundle (supports `--dry-run` for offline verification).
- `npm run build:gazetteer` — Recompiles `data/cities.json` and `data/world-110m.json` / `public/world-110m.json`.
- `npm run cleanup` — Prunes snapshots and unreferenced articles older than 30 days.

---

## License

MIT
