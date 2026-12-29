# Reading the monitor

[Project home](../README.md) · [Run and deploy](operations.md) · [Evaluate results](../evaluation/README.md)

## Read a card before acting on it

Start with the headline and open **Supporting Coverage**. Check whether the articles describe the same event, whether one cites another, and whether the date refers to the incident or the report. The active news window is 24 hours. **48h Live Wire** also includes eligible resolution updates that carry no new crisis score.

| Field | How to interpret it |
|---|---|
| Score out of 10 | The highest eligible severity in the incident. Monitoring starts below 4.5, Elevated at 4.5 and Critical at 7.5. |
| Developing | GAM has not established its confirmation criteria. A developing report can still have a high severity score. |
| Confirmed | A scored, located incident has two reporting origins treated as independent or a qualifying agency observation. The checks can miss syndication and common upstream sources. |
| Composite signal | Feed priority based on severity, recency, source diversity, recent change and unusual reporting volume. It is not a probability. |
| Rising | A recent increase in severity or source diversity contributed to ranking. It can appear even when the rounded severity looks flat. |
| Country surge | Activity over six hours compared with a smoothed country baseline. A sudden increase in coverage can drive it. |
| Country centroid | Approximate national placement. Do not infer the incident's exact location from these coordinates. |

The first observation establishes an alert baseline. For a later increase, the alert logic looks for confirmation, new evidence and two consecutive successful scans at the increased score. A failed scan resets the streak. See [the pipeline](../pipeline.js) for the scoring and alert rules.

## Categories

GAM distinguishes Armed Conflict, Terrorism & Insurgency, Military Operations, Geopolitical Tension, Diplomacy, Policy, Civil Unrest, Humanitarian Crisis and Disaster. An adopted border rule can be **Policy**, a treaty **Diplomacy**, and sanctions **Geopolitical Tension**.

A person living in a refugee camp can win a poetry award without a new humanitarian emergency occurring. The award is the development. The camp is context. The [evaluation fixtures](../evaluation/cases.json) retain this example alongside reports of interrupted water supplies and new displacement.

## Storylines and country views

The feed starts in **Storylines**. Expand a card for its active developments in order of newest evidence. Select a development to inspect its own location, sources, confidence and score. Its dossier also links to the other developments in that story, including those hidden by a feed filter. The map keeps individual locations. Filters and verification totals count incidents. The rail shows both visible cards and incident counts.

- **Countries** gives one overview per known geographic parent, even across unrelated issues. Reports with no clear country remain separate. Country grouping does not create map coordinates.
- **Incidents** restores the individual feed. Distinct named places are protected from accidental corroboration through shared incident keys.
- **Forecast from this dossier** records the selected incident and the current storyline context. Open **Linked forecasts** on any member to review or export forecasts for that episode. The forecast stays in the local log when the feed expires. Earlier forecasts can match incoming reports or be linked manually.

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

### Reviewing unlocated reports

**Active** lists incidents with a map location. **Conf** and **Dev** filter those incidents by verification. A country-level location is still approximate.

**Watch** keeps unlocated reports visible for review when severity reaches 7.5, at least two independent origins report the incident, or an authoritative agency reports it. **Pending** holds other unlocated reports. Both tabs are list-only. The monitor recalculates placement each scan. Resolving a location can move an incident to Active without confirming it. Reports expire under the usual freshness rules.

Switch to Countries to browse distinct events in one place together. A strike and a protest in the same city retain separate evidence. Briefs prefer a matching source sentence where available. The original headline remains in supporting coverage. Recognized anniversary retrospectives stay in the Live Wire.

### Reviewing an active forecast

While the page is open, GAM checks incoming dossiers and the current feed when you open the log. The Forecasts badge counts questions with new signals or a deadline awaiting review. Without watch terms it counts questions with unseen reports instead. Reopen the log for the latest evidence. A report can be related even if it disputes the predicted event.

- Dossier forecasts follow their incident and storyline. Standalone questions can match both names in a two-party storyline, including US for United States. Use **Evidence & tracking** to pin a particular story or incident if matching misses or misreads your question. Switching tracking keeps earlier evidence.
- Only dated source articles published after creation through the deadline qualify. The newest 60 distinct report IDs are retained locally per forecast. A changed headline at the same ID does not count twice. The browser cannot collect expired reports it never received. **Mark reviewed** acknowledges updates without closing the forecast.
- Compare publication dates with **Replay by observation time** to see when this browser first saw each retained report. Verify the actual event date separately. If the question asks about invasion, decide in advance whether an air raid counts.
- **Revise estimate** appends a timestamped probability and reason until the deadline. Only the locked original counts for Brier and calibration. Calibration groups binary outcomes by original percentage and shows the sample size. One result cannot establish calibration.
- Forecasts, revisions and captured source references stay in this browser and are included in JSON exports. Tracking requires no API key and never sends your question to Gemini. Evidence review remains manual.


### Signals to follow

Open **Forecasts → Evidence & tracking** or add signals when creating a question. Each line describes a headline to watch. Use + to require every phrase in the same headline, in either order. Add another line for a different wording. These are literal whole phrases, so include singular and plural forms separately. Signals also scan Live Wire headlines outside the selected dossier.

For “AGI by 2030”, first define the evaluation and the independent reviewer that would qualify. A sample watch might include:

| Field | Example line | Interpretation |
| --- | --- | --- |
| Early signs | `AI + benchmark record` | A capability result worth investigating |
| Counterevidence | `AI + failed replication` | A finding to check against the earlier result |
| Possible outcome | `AGI + independently verified` | Read the source and verify that it meets the locked criteria |

The assessment shows the first retained report per signal and flags changes since review. Both directions yield mixed signals. A question, denial or speculation can trigger a wording warning. This heuristic can miss nuance. It cannot infer statistical drift, assign new odds or establish an outcome. GAM's public feeds may miss specialist reporting. Adding signals rechecks retained reports and currently available feeds only.

A deadline without qualifying evidence leaves the outcome unclear. Use **Evidence & tracking → Scoring and final outcome** for an optional documented decision. Changing watch terms never changes the scoring criteria.
