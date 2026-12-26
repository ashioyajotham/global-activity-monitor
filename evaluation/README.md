# Evaluating GAM offline

Run from the repository root on Node 22 or later. These commands make no model requests and do not modify the monitor database. All labels in the committed fixtures are author judgments. Most headlines are synthetic. The poetry case uses the observed headline and summary.

## Reproduce the results

```sh
npm run evaluate
npm run evaluate -- --cases evaluation/check.json
mkdir -p artifacts
node scripts/evaluate.js --json > artifacts/results.json
npm run replay -- --rules --summary evaluation/cycles.json
```

| Set | TP | FP | FN | TN | Precision | Recall | F1 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Development, P1 baseline | 33 | 7 | 3 | 29 | 82.5% | 91.7% | 86.8% |
| Development, P2 | 35 | 4 | 1 | 32 | 89.7% | 97.2% | 93.3% |
| Separate check, P2 | 10 | 3 | 2 | 9 | 76.9% | 83.3% | 80.0% |

The first 72 examples informed rule changes. The 24 check examples were written after those changes and scored without further tuning. Both sets share an author and include similar scenarios. Neither estimates performance on a natural news stream. The development baseline records the parent commit, metrics and missed IDs in baseline.json. A missing country on a relevant story is included in errors if an unambiguous country was expected.

The evaluator measures the article classification stage before grouping, expiry or alerting. Both uncertain and irrelevant decisions count as negative. Category recall requires the correct category on an expected positive. Country recall requires detection and the correct country on a positive with a country label. Omit country for ambiguous bilateral stories. Undefined ratios are null. Use the JSON rows to inspect exact decisions and reasons.

## Event field checks

Run `node scripts/evaluate.js --cases evaluation/events.json` for 16 targeted examples with 19 explicit field labels. The optional `expected.event` object labels only fields to score. Field errors list case IDs. JSON reports include evidence and paired field results when model records are available. A correct classification can still have a wrong event field.

The P2 table above is historical. Both the development and check sets informed P3 changes and now serve as regression tests. P3 matched all 96 category decisions. The California wildfire still lacks a country match. On the 16 event examples, the first run missed one future question. After the question rule changed, 19 of 19 field labels matched. None of these sets measure independent production accuracy.

## Build a private evaluation set

```sh
mkdir -p artifacts
node scripts/evaluate.js --reviews gam-reviews.json > artifacts/review-queue.json
node scripts/evaluate.js --sample monitor.db --limit 500 > artifacts/archive.json
```

Use either input independently. Keep private samples and reports in the ignored artifacts directory. A review export provides titles and situation-level flags. Repeated source IDs are grouped. A wrong location or duplicate is insufficient to label an article irrelevant. The archive sample selects retained English news by hashed article ID, including items never shown. It uses latest stored text, excludes sensors and geographic mentions, and may include fewer than 500 articles. It cannot recover deleted data or reconstruct the exact text at an earlier date.

Adjudicate from the article before inspecting recorded model decisions. Keep rows with insufficient context pending. In a copy of the queue, change each reviewed row's `expected` field from `null` to either `{"category":null}` for no incident, or an object such as `{"category":"Policy","country":"KE"}`. Keep the original IDs and source text. Do not combine flag-enriched examples with unselected archive samples when estimating field precision.

```sh
node scripts/evaluate.js --cases artifacts/adjudicated.json --json > artifacts/report.json
```

Recorded triage decisions, when available, are compared with local rules on the same rows grouped by model. The hybrid result includes current safeguards. Positive decisions require a matching quote. Paired rows are a selected subset and do not measure costs, embedding quality or the model's current API behavior. No comparison appears without usable pairs.

## Replay and alert history

```sh
node scripts/replay.js --snapshots --summary monitor.db
node scripts/replay.js --rules --summary evaluation/cycles.json
```

SQLite mode replays today's alert logic over retained situation snapshots. Alert state starts empty. Failed and partial scans reset streaks. Gaps in retention and missing failure records can change alert timing. Raw mode requires chronological JSON cycles with complete article lists. The optional rules flag strips model triage and embeddings. Omit it to preserve supplied enrichment. Omit summary for newline-delimited situation and alert records. The synthetic flood example confirms on scan two, breaks the streak on scan three and alerts once on scan five.

## Storyline association

Run `node scripts/evaluate-storylines.js` to evaluate pairwise association. Each row in storylines.json supplies the expected story ID, category, country, region and headline. For every pair, a false link counts as an overmerge and a missed link counts as fragmentation. The script reports precision and recall separately. The 20 synthetic examples contain nine positive pairs and 181 negative pairs. They test the grouping layer with given locations and classifications, not field accuracy. Run `node --test tests/storylines.test.js` for raw headlines, model-key collisions, continuity, label changes and forecast attachment.
