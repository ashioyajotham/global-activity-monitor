# One report can describe several events

Proposed design. The accompanying evaluator runs offline. No server, database, alert or forecast behavior changes in this phase.

## Decisions to make once

A report is a version of source text. A claim is one assertion from that version. An incident links claims about the same occurrence. A storyline links related incidents. Map pins belong to incidents with location evidence. Verification counts independent origins supporting the specific claim. A shared storyline never establishes a location, casualty count or confirmation.

For a report that attributes a strike to Israeli forces and names a Hezbollah commander, retain the actor and target even if no site is given. A separate report placing a strike near Beirut can establish a venue for its own claim. Before linking them as one incident, check the time, action, target identity and competing matches. A job title alone cannot identify a person. If only the broader relationship is clear, show both under a storyline. Keep civil unrest outside that strike even if the same group participates.

## Proposed claim contract

Extend the existing schema 1 event record in event-record.js. Keep its assertion, temporality, development, impact and citations. Move extraction before the final relevance decision so an excluded report can still be audited. Keep a compatibility adapter for existing consumers.

| Field | Interpretation |
| --- | --- |
| reportId, revision, claimId | Existing report ID plus digest of normalized source text and claim span. Keep extractor version separate. Never use an array position as a persistent ID. |
| scope | Title or snippet clause, with offsets into the stored normalized revision. Keep agency records on their structured path. |
| actors, action, targets | Typed entities, normalized action and original phrases. Nationality qualifies an entity. It does not locate an event. Unknown roles stay empty. |
| venue | Resolved, ambiguous or unreported. Only resolved venues have a country or geometry. Store precision, competing candidates and why a candidate won. A country approximation never counts as city precision. |
| occurred | Optional time range and precision. Publication and observation times stay separate. Use publication time only as a documented matching fallback. |
| evidence | For each supported field store source, start, end, exact text, method and rule or model version. Use JavaScript UTF-16 offsets, end exclusive. Derived values refer to their inputs. Distinguish defaults from explicit evidence. |
| links | Incident and storyline decisions carry supporting and conflicting features, match method and rejected alternatives. Link IDs stay independent of category, lead and display name. |

A review of possible military action is a reported review. The contemplated strike is hypothetical. A denial relates to a prior claim and supplies no independent confirmation of that claim. Two distinct clauses about casualties in Gaza and Yemen get separate scopes. Never move numbers, actors or sites between them. When the split is uncertain, retain the primary claim and expose the remainder for review.

## Migration by pull request

1. **Measure first (this draft).** Run the offline checks below. Collect reviewed positives, exclusions and explicit abstentions. Reserve a later time window for a blind comparison. Keep syndicated copies and updates from the same incident on one side of the split.
2. **Extract in shadow.** Start with one primary clause and one record per report. Reuse the gazetteer, action and impact matches in pipeline.js and context checks in event-record.js. Emit a sidecar from an offline runner. Compare headline-only and headline-plus-snippet versions of the patrol report. Require actor, action, quantity, target and a missing venue in the headline-only case. Include negations, reviews and the poet profile. Validate every citation against the exact revision. No consumer switches yet.
3. **Separate scopes.** Represent multiple claims per report. Replace whole-text impact matching and independent headline parsing in storylines.js with claim fields. Add mixed roundups, corrections and disagreements. Deduplicate by origin and claim before scoring. Preserve source links and show why a report was left unpinned.
4. **Link in shadow.** Compare only compatible time, actor, action and venue candidates. Reject conflicting named sites or targets. Keep ambiguous matches separate. Test incident pairs separately from storyline pairs. Test permutations, article edits, lead changes, expired evidence and disappearance of a source. Preserve existing IDs when unambiguous. Record splits and merges without rewriting captured forecasts.
5. **Switch one consumer at a time.** Start with the audit view, then location, classification, grouping and finally scoring and alerts. Each switch needs a legacy fallback. Replay the same archived inputs against both paths. Suppress notifications during shadow runs. On rollback restore the prior reader and alert state without replaying old alerts as new.

Gemini may propose missing fields with exact supporting spans. Reject mismatched quotes and incompatible geography. Cache by revision, schema and model version. Run the same inputs without credentials and with recorded responses, including malformed and timed-out responses. Keep deterministic results available when enrichment fails.

## Evaluation and release checks

Run from the repository root.

```sh
npm test
npm run evaluate
node scripts/evaluate.js --cases evaluation/events.json
node scripts/evaluate-storylines.js
node scripts/evaluate-event-roles.js
```

The last command is diagnostic. It prints errors and does not fail CI for known model misses. The 16 English examples mix adapted production cases and synthetic controls. They are development examples, not a production accuracy estimate. A null venue means the supplied text does not support a pin. A missing story label skips pair scoring. A missing expected card is counted separately and excluded from pair denominators. Venue scoring checks normalized country codes only. Card scoring checks the default grouping before UI filters, not incident identity.

| Same keyless inputs | PR #9 | PR #10 |
| --- | ---: | ---: |
| Correct country out of 9 supported | 7 | 9 |
| Wrong country | 2 | 0 |
| Supported country missing | 0 | 0 |
| Unsupported pin out of 7 unlocated | 3 | 0 |
| Missing expected cards out of 9 labeled reports | 1 | 1 |
| Fragmented pairs out of 2 covered positive pairs | 2 | 0 |
| Overmerged pairs out of 26 covered negative pairs | 0 | 0 |

The patrol update without a snippet failed relevance on both versions. The two remaining positive pairs cannot measure that missing report. The original 72-case development suite gave both versions the same country recall (31/32).

Before rollout, review false pins and missing reports alongside precision. Track field accuracy, citation validity, exact place precision, incorrect incident merges, storyline splits, duplicate alerts, ID churn, latency and model cost. Require zero invalid citations, no copied confirmations or speculative pins in adversarial fixtures, and no regression on existing checks. Set production tolerances after measuring a held-out baseline. Existing SQLite snapshots support alert replay. Re-extraction requires versioned text captured at scan time because the article table keeps the latest text.
