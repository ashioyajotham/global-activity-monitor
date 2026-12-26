# Contributing to Global Activity Monitor

Start with the smallest example that shows the problem. For a misclassified story, include a public headline, the expected decision and what GAM returned. For a grouping error, explain which reports belong together and which must remain independent.

## Before opening a pull request

1. Install Node.js 22 or later and run `npm ci`.
2. Add a focused regression test. Use synthetic examples where possible. Keep private review exports, forecasts, credentials and databases out of Git.
3. Run `npm test`. For classifier or grouping changes, follow the [evaluation guide](evaluation/README.md) and report both improvements and regressions. Check that the default path still works without API keys.
4. For interface changes, run `npm run build:static -- --dry-run` and check the affected workflow at desktop and phone widths.

Describe how you verified the change and call out any impact on existing snapshots or saved forecasts.

## Licensing

Contributions intentionally submitted for inclusion follow Section 5 of the [Apache License 2.0](LICENSE). Only submit work you have permission to contribute. Identify any third-party material and its licence, and retain applicable attribution notices.
