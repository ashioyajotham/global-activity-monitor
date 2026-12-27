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
