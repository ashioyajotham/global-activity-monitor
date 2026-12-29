# History and severity review

## What the score measures

Open **Why this score** in a dossier (shown with its numeric value). The highest eligible article score wins. Equal maxima use article ID order for one reproducible citation, with the tie count shown. Rules, Gemini and structured agencies can each supply a rating. The headline chosen for the summary can differ from the score source. An additional outlet does not by itself increase severity. Source diversity affects corroboration and ranking separately.

Decimal scores are provisional. Evaluate the three operational tiers before claiming finer precision. The score is not a probability of escalation. This change does not alter live thresholds, weights, alerts or forecasts.

## Local history

Schema 7 records compact observations within the same transaction as each completed scan. History begins on upgrade. Earlier records lack explicit score provenance. Read one incident with `db.historyFor(incidentId)` or all members of one episode with `db.historyFor(storyId, true)`. Use the lead flag to follow category changes across incidents. A shared story key can span separate episodes. Keep episode IDs distinct.

Unchanged consecutive samples on the same UTC day share the first time, last time and sample count. A missed intervening run, a gap over 30 minutes, a changed observation or a version change starts another segment. Do not interpolate between observations. Daily cleanup keeps compact segments for 365 days after their last sample and defaults to 30 days for raw runs. On persistent storage, monitor disk usage. A writable path alone does not ensure survival after redeploy.

Export a consistent read of compact history before pruning or replacing a host:

```sh
node scripts/export-history.js /data/monitor.db > observations.json
```

Keep exports outside the container. This is an analysis archive, not a full database backup. For repeated exports, use the latest one per database since a segment's end time can change.

## Independent samples on GitHub

After a successful Pages deployment the workflow saves a separate **gam-history** artifact for up to 90 days, subject to repository policy. Each file includes the built Pages sample and attempts one public live API sample if configured. It skips stale, preliminary or unavailable live scans. A missing live scan is a gap. Pages, local and live observations must stay separate. Download artifacts before expiry and keep each in its own directory.

The archive uses public headlines, source identifiers, scores, model and reason codes. It excludes raw responses, URLs, private browser forecasts, API keys and the SQLite file. It cannot recover a lost Render database, every ten-minute scan or changes between samples. It does not feed data back into the live classifier. No paid service is provisioned.

## Blind review

Use one channel and version per analysis. Replay preserves source channels and deduplicates identical scans. Blind review takes the first occurrence of a scoring report per episode, channel and version. This reduces duplication from polling. Reviewers rate only the displayed material. Leave insufficient evidence as null with a note.

```sh
node scripts/severity-review.js replay samples/*/observations.json > replay.json
node scripts/severity-review.js blind samples/*/observations.json > severity-ratings-a.json
cp severity-ratings-a.json severity-ratings-b.json
# Have two reviewers complete the copies independently before inspecting scores.
node scripts/severity-review.js reviewers severity-ratings-a.json severity-ratings-b.json samples/*/observations.json
node scripts/severity-review.js evaluate severity-ratings-a.json samples/*/observations.json
```

| Rating | Provisional interpretation |
| --- | --- |
| monitoring | Statement, decision or threat without demonstrated immediate harm or major disruption |
| elevated | Concrete disruption, displacement, military activity or reported casualties |
| critical | Catastrophic harm, destruction of critical lifesaving infrastructure or declared famine |

Keep the rating lowercase. Compare agreement on jointly rated items and adjudicate disagreements before tuning. The confusion matrix uses reviewer rows and GAM columns. Mean tier error counts a two-tier miss twice. Missing labels do not count as successes. These metrics condition on surfaced reports and cannot measure missed stories.

Run `node scripts/check-severity.js` for the provisional rules-only check. The 36 design examples in `evaluation/severity-anchors.json` refer to numeric suffixes in cases.json. Initial agreement was 31/36. Disagreements concerned displacement, a missile test, a nationwide strike, blocked roads and hospital destruction. These design targets are neither independent human labels nor a representative test of live accuracy. Freeze an unseen review set by episode and date before changing thresholds.
