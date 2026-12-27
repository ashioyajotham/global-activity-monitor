# Global Activity Monitor

**An open-source intelligence monitor for following geopolitical events and crises as they unfold.** Created by [Victor Jotham Ashioya](https://github.com/ashioyajotham).

[Open the monitor](https://ashioyajotham.github.io/global-activity-monitor/) · [Read a dossier](docs/guide.md) · [Deploy your own](docs/operations.md) · [Evaluate GAM](evaluation/README.md)

A government announces sanctions. A second report describes a review of military options. A third places a naval vessel off the coast. How many things happened, and what does the evidence actually support?

Global Activity Monitor (GAM) groups related developments into a storyline while keeping each incident's evidence separate. A report about a ship can support its presence off the coast. It cannot confirm a decision to intervene.

![Global Activity Monitor showing the incident feed, world map and a Kenyan flood dossier with two reporting origins](docs/monitor.jpg)

*Example dashboard using synthetic reports. The screenshot does not show current conditions.*

## Explore a situation

1. Start in **Storylines** to follow related developments. Switch to **Countries** for a geographic overview or **Incidents** for individual reports grouped by event.
2. Select a map pin or feed card. The **Situation Dossier** shows sources, severity, location precision and changes in coverage. A country-level pin is approximate.
3. Expand **Classification audit** to see which rules or model handled a report and which passages supported the decision. Flag mistakes for later review.
4. Choose **Forecast from this dossier** to record a question, probability, deadline and resolution criteria. GAM saves the evidence available at that point and scores your decision once you resolve it.

Storylines use the main action in a headline. A live-blog heading or a second update can mention other countries. For some leadership attacks, a local report can join a single matching bilateral storyline within six hours when the group, leadership role and one participant country agree. Each incident keeps its own evidence. Repeating a long headline under a live-blog heading adds no independent confirmation.

**Read the signals separately.** Severity describes reported impact. Composite signal determines feed priority. Confirmation reflects the monitor's sourcing rules. A forecast probability is a judgment you enter yourself.

**Map pins and participants are separate.** GAM checks the headline first. The opening detail can supply a missing venue or refine the same country. A nationality alone does not establish where an attack happened. A report marked “site unverified” can join a storyline while remaining off the map. Open Classification audit to inspect the location decision.

## Run locally

Use Node.js 22 or later and npm. From a fresh checkout, no API key or configuration file is required.

```sh
git clone https://github.com/ashioyajotham/global-activity-monitor.git
cd global-activity-monitor
npm ci
npm start
```

Open [localhost on port 4000](http://127.0.0.1:4000). Live reporting requires network access. The [offline evaluation suite](evaluation/README.md) runs against local fixtures.

## What runs without a key?

| Capability | Default | Optional enrichment |
|---|---|---|
| Discovery | RSS, GDELT and agency feeds including USGS, GDACS and NASA EONET | ReliefWeb with an approved app name |
| Classification | English-language rules and structured event records | Gemini triage with source excerpts |
| Grouping | Article deduplication, text similarity and actor-based storylines | Gemini embeddings for incident matching |
| Location | Local gazetteer, country boundaries and named places | Google geocoding for eligible places |
| Evaluation | Replay, classification checks, storyline metrics and personal forecast scoring | Paired comparison with recorded Gemini decisions |

The same interface works with a live server or scheduled GitHub Pages snapshots. Check the connection badge for the last scan, provider health and classifier coverage. See [configuration and deployment](docs/operations.md) for optional keys, storage and API routes.

## Limits and privacy

GAM can miss events, join unrelated reports or split a developing story. Several outlets can repeat one account. Follow the source links before relying on a claim. The [published evaluation](evaluation/README.md) uses mostly synthetic examples and measures regressions. Production accuracy remains unmeasured.

Review flags and forecasts stay in the current browser profile and web origin. They do not sync. Export them before clearing site data.

## Contributing and citation

See [Contributing](CONTRIBUTING.md) for tests and reporting guidelines. For research use, [cite the software](CITATION.cff) and identify the revision you used.

## Licence

GAM is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attribution and [data sources](docs/operations.md#data-sources-and-attribution) for third-party terms.

*Never stop #MonitoringTheSituation.*
