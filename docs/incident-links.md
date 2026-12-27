# P3 · Reviewing proposed incident links

The offline runner asks two questions. Do the claims describe the same occurrence? If they describe different occurrences, would a reader benefit from seeing them in one storyline? Both decisions are proposals. No database writes, Gemini requests, alerts, verification changes or map updates occur.

## Replay a scan

Use Node 22 or newer. Each cycle is the complete set of available reports at that instant. Provide the text as it was known then, including the publication timestamp and original URL. A later edit must not appear in earlier cycles. Keep the output local because it includes report text and source URLs.

```sh
node scripts/link-claims.js evaluation/cycles.json > /tmp/gam-links.json
node scripts/evaluate-incident-links.js
node --test tests/incident-links.test.js
```

For a custom replay, supply a JSON array in chronological order.

```json
[
  {
    "now": "2026-12-27T06:30:00Z",
    "articles": [
      {"url":"https://one.example/a","publishedAt":"2026-12-27T05:00:00Z","title":"Boko Haram kills 56 Chadian soldiers"},
      {"url":"https://two.example/b","publishedAt":"2026-12-27T06:00:00Z","title":"Boko Haram attack kills 56 Chadian soldiers, army says"}
    ]
  }
]
```

## Read the results

- `claims` contains the scoped text and field citations. `excluded` explains which claims were undated, future, over 24 hours old or lacked a candidate action. A rejected headline can still be inspected.
- `decisions` records proposed pair matches and reasons for rejecting comparisons within a shared action family and country, organization or identical passage. The six-hour comparison window uses publication time as a fallback. It cannot establish occurrence time.
- `incidents` contains the final groups. Every pair must agree. If A matches B and B matches C but A conflicts with C, all three remain separate and carry an ambiguity flag. A job title by itself cannot establish identity. Different localities, people, casualty bounds or victim descriptions block a match.
- `reportIds` counts distinct reports. `evidenceFamilies` groups potential copies using existing publisher, wire and headline deduplication. Unknown origins are omitted from those families. Never treat their count as automatic verification. Claims retain their own location, quote and quantity.
- `stories` groups incident IDs. A bilateral development can link to a recent report about the same group and leadership role if the country pair is unambiguous. Review the contributing claim IDs and competing keys in `storyEvidence`. Civic protests use the issue and venue. Sharing a city alone does not link incidents.
- `parents` and `transition` preserve lineage between consecutive complete scans. One-to-one overlap on report ID, source field and unchanged clause text preserves an incident ID. A rewritten clause without a surviving anchor gets a new ID. Splits and merges receive new IDs. A story key represents a recurring topic, not an episode or incident ID.

## Limits to measure before rollout

The 21 development reports cover 210 unordered pairs, with only two positive incident pairs and 19 positive storyline pairs. Labels describe intended grouping given the supplied text, not verified historical facts. The evaluator lists missing or ambiguous rows separately. Test larger, independently labeled feeds before switching readers.

The current matcher compares pairs in memory and is intended for small replay batches. It can fragment reports with spelling differences, changing tolls, different languages or delayed publication. A shared actor and casualty count can coincide across incidents. Inspect generic targets and conflicting attributions manually. No existing forecast or alert identities are migrated.

See [offline claim scoring](claim-scoring.md) for the optional P4 replay.
