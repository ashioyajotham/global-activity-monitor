# P4 — Offline claim scoring

Run from the repository root without a Gemini key.

```sh
node scripts/score-claims.js evaluation/cycles.json
node scripts/evaluate-claim-scoring.js
node --test tests/claim-scoring.test.js
```

The replay accepts the same timestamped article snapshots as [incident linking](incident-links.md). Each scan supplies its own articles. The command prints JSON and makes no provider requests. Production still uses its existing classifier and lead selection.

## Reading a scan

Each claim has an assessment with a rubric version, category, score, reasons and zero-based indices into its evidence array. The indices identify the available scoring context, including the action and extracted signals. A null score means the rubric abstained. Inspect these claims even when they do not appear in incidents. Publication time, venue and link eligibility remain separate checks.

The incident takes its strongest scored claim, breaking ties by recency and then claim ID. A story shows the peak across its active incidents. Follow the peak incident ID and its assessment claim ID back to the original evidence. Multiple outlets cannot add severity by repetition. A higher estimate from a single report can still dominate, so the peak alone cannot establish confidence.

## Provisional scale

| Reported development | Base score |
| --- | ---: |
| Talks or policy | 2 |
| Military review | 2.8 |
| Warning, plan, accusation or sanctions | 3 |
| Threat or generic operation | 3.5 |
| Naval activity | 4 |
| Deployment or ordinary armed attack | 5 |
| Insurgent attack | 5.5 |
| Invasion | 8 |

Other categories and modifiers are in `scripts/score-claims.js`. A reported warning can score even if its subject is hypothetical. Denials, retrospective coverage and unsupported actions can abstain. Reported deaths or injuries can raise a score using the existing logarithmic scale within one claim. An upper bound does not increase the base. The score expresses potential impact on GAM's scale. It is neither a probability nor a verification decision.

## Before rollout

The evaluator checks primary categories, including expected abstentions, on existing development fixtures. These fixtures do not independently validate severity. The synthetic Cuba test checks ordering and category transitions. Real reports may omit conflict context or contain several actions within a single clause. Review abstentions, mixed clauses and disputed high estimates on held-out full reports before considering a production switch. Compare snapshots with identical inputs and timestamps.

## P5 — Compare the latest saved scan

Run once on the service host or against a consistent SQLite backup. The Docker image includes this command. It uses DB_PATH if the path is omitted.

```sh
node scripts/compare-scan.js /data/monitor.db > comparison.json
node scripts/compare-scan.js /data/monitor.db labels.json > reviewed.json
```

The CLI opens the database read-only and reads the latest run and matching last_seen rows in one transaction. Run against a fixed backup for repeatable reviews and check the run ID before comparing files. Older scans cannot be reconstructed because articles are updated in place. Nothing runs during discovery. There are no API calls, alert changes or public endpoints.

Each eligible report counts once. The stored decision includes any Gemini routing that actually happened. The shadow side receives only title, snippet, URL and publication time and selects its strongest scored claim. Structured agency and geography-only records are excluded. This measures report classification before map, staging and incident filters. A category change can reflect selection of a different claim.

Inspect servingOnly and shadowOnly rows first, then category changes and absolute score differences of at least two points. Delta is shadow minus serving. Only paired numeric scores enter the mean. Evidence indices reference each claim's spans in the original title or snippet. Look up IDs locally in evidence_articles to review text. Output omits prose and URLs.

For independent review, use a JSON object mapping article IDs to true for a current relevant event or false otherwise. Omit unresolved cases. Include agreements as well as disagreements to catch shared mistakes. Without matched labels the errors field is null. Counts from a targeted review cannot estimate overall error rates. Keep the serving path in place while assessing coverage and severity on fresh scans.
