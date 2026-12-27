# P1 · Offline claim comparison

Run from the repository root with Node 22 or newer. The runner reads local JSON and writes a single JSON sidecar to stdout. It does not contact Gemini, open the monitor database or change serving behavior.

```sh
node scripts/claim-shadow.js > /tmp/gam-shadow.json
node scripts/claim-shadow.js evaluation/events.json > /tmp/gam-context.json
node --test tests/claim-shadow.test.js
```

With no filename the input is evaluation/cases.json. Supply a JSON array of news reports with title, optional snippet, URL and publication time, or evaluation rows with an article object. Use raw unstructured reports only. Agency records keep their own ingestion path. Model output, external geocodes, embeddings and labels are excluded. Keep exports private because they include headline text and quotes.

Each row compares the existing keyless classification and resolved country with one candidate claim extracted before classification. Inspect differences by id. A candidate is an action worth reviewing, not a publication or alert decision. A venue difference can be a deliberate abstention. The two comparisons overlap and include rejected articles. No benchmark label is used to select a winner.

## What to inspect

- reportId identifies the normalized report. revision hashes normalized title and snippet. claimId adds the source span. The extractor version is independent of identity.
- scope and evidence use JavaScript UTF-16 offsets with an exclusive end into the normalized title. Every quote must round-trip or the command fails. Defaults distinguish assumed status and time from explicit evidence. Publication time never substitutes for occurrence time.
- P1 reads one headline clause. A snippet changes revision and can affect the baseline, but does not supply shadow roles or coordinates. Empty roles mean insufficient support. A venue is a textual association, including in denied or historical claims. No pin is created.
- Actor and casualty extraction covers a narrow set of direct verbs and simple victim phrases. Quantity is a reported count, never a verified total. Avoid aggregating it across reports. The output has no incident links, category decisions or model enrichment.

## Initial comparison against PR #10

Of 72 development rows, 32 differed on at least one measure. Candidate status differed on 15 and country on 22. The headline-only patrol case in the separate role suite now yields Boko Haram, kill, 56, Chadian soldiers and no site even when the existing classifier excludes it. The 16 role fixtures have six disagreements overall.

Before switching any consumer, review disagreements by cause. Deployment and diplomatic headlines often lack recognized actions. Sports, figurative language and retrospective reporting still produce candidates. Add held-out cases for attribution, denials, uncertain counts and subject/object reversal. P2 should separate clauses before using snippet evidence, then measure field correctness against reviewed labels. Do not interpret agreement with the existing monitor as accuracy.
