# P2 · Offline comparison of multi-event reports

Run from the repository root with Node 22 or newer. The runner reads local JSON and writes a single JSON sidecar to stdout. It does not contact Gemini, open the monitor database or change serving behavior.

```sh
node scripts/claim-shadow.js > /tmp/gam-shadow.json
node scripts/claim-shadow.js evaluation/events.json > /tmp/gam-context.json
node scripts/claim-shadow.js evaluation/claim-scopes.json > /tmp/gam-scopes.json
node --test tests/claim-shadow.test.js tests/claim-scopes.test.js
```

With no filename the input is evaluation/cases.json. Supply a JSON array of news reports with title, optional snippet, URL and publication time, or evaluation rows with an article object. Use raw unstructured reports only. Agency records keep their own ingestion path. Model output, external geocodes, embeddings and labels are excluded. Keep exports private because they include headline text and quotes.

Each row compares the existing keyless classification and resolved country with the first claim extracted before classification. Inspect differences by id. A candidate is an action worth reviewing, not a publication or alert decision. A venue difference can be a deliberate abstention. The two comparisons overlap and include rejected articles. No benchmark label is used to select a winner.

## What to inspect

- reportId identifies the normalized report. revision hashes normalized title and snippet. claimId adds the source span. The extractor version is independent of identity.
- scope and evidence use JavaScript UTF-16 offsets with an exclusive end into the named normalized title or snippet. Every quote must round-trip or the command fails. Defaults distinguish assumed status and time from explicit evidence. Publication time never substitutes for occurrence time.
- `claim` remains the primary record for older readers. `claims` includes that record once and any separately grounded developments. Never concatenate the two. A claim can be retained with `candidate: false` for a denial, retrospective or excluded headline.
- Sentence boundaries and selected conjunctions delimit source text. The extractor checks each clause independently. Secondary claims require an action and a local actor or venue. A country and one of its cities can agree. Competing cities leave the site ambiguous. Nothing inherits the previous sentence's location.
- `brief` is an extract from one clause with some roundup wording removed. Inspect `scope.text` for the original wording. `remainder` preserves fragments without enough evidence and repeated text. Matching numeric restatements can appear under `restatements` as additional spans from the same report.
- `quantity`, `qualifier` and `outcome` belong together. “At least four” is a lower bound. The first recognized casualty figure is kept per clause. Do not sum figures or count claims as independent origins. Two similar claims may describe the same incident. Incident matching belongs to P3.

## Scope checks

The six development reports exercise 13 expected records, including a three-event roundup, two disaster tolls, a review, a denial and anniversary coverage. Tests check action, country, count and candidate status, plus selected bounds, source offsets and actor isolation. The CLI compares only primary claims with the current pipeline. Its disagreement count is not a measure of secondary claim accuracy.

The extractor remains English-only and heuristic. Pronouns, nested attribution, shared subjects, multiple figures in one clause and repeated reports with different wording need review. No consumer switches to these results. Agency feeds, confirmation, scores and alerts remain on the current path.

## Initial comparison against PR #10

Of 72 development rows, 32 differed on at least one measure. Candidate status differed on 15 and country on 22. The headline-only patrol case in the separate role suite now yields Boko Haram, kill, 56, Chadian soldiers and no site even when the existing classifier excludes it. The 16 role fixtures have six disagreements overall.

Before switching any consumer, review disagreements by cause. Deployment and diplomatic headlines often lack recognized actions. Sports, figurative language and retrospective reporting still produce candidates. Add held-out cases for attribution, denials, uncertain counts and subject/object reversal. Measure field correctness against held-out labels before switching consumers. Do not interpret agreement with the existing monitor as accuracy.

For offline replay of incident matches, competing anchors and storyline membership, see [P3 incident links](incident-links.md).
