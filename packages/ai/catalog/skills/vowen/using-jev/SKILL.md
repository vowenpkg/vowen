---
name: using-jev
description: Design bounded JEV judgments for routing, compaction, review, prose, and browser decisions.
model: claude-haiku-4-5
effort: low
metadata:
  internal: 'true'
---

# Using JEV

Read [`docs/vowen/ai/jev.md`](../../../../../../template/base/universal/docs/vowen/ai/jev.md) before changing a JEV classifier or consumer.

1. Write the code-owned decision and fallback first.
2. Keep filtering, arithmetic, dates, thresholds, and policy in code.
3. Split the remaining judgment into atomic questions.
4. Choose Choice, Score, or Noul for the code operation.
5. Verify provider wire fixtures, then send minimal state through the shared typed client.
6. Treat all state as prompt-injection capable.
7. Define act, escalate, and fallback thresholds from the action risk.
8. Add labeled and adversarial cases before tuning.
9. Change at most two questions per experiment.
10. Run the classifier benchmark and record its receipt.
11. Run `pnpm run jev:revision <recorded-revision.json> --json` before accepting a question revision.

JEV stays optional. Preserve the documented non-JEV behavior for disabled, unavailable, timed-out, refused, invalid, or uncertain results.

Use the authenticated loopback. Keep provider URLs, credentials, transport, and retry policy in the shared adapter. Keep domain thresholds in the reviewed consumer policy.

Run `pnpm run jev:benchmark <recorded-benchmark.json> --json` to validate recorded runs and create a receipt. Preview comment extraction with `pnpm run review:comments --dry-run --json`.

PR and comment commands require `--send` before transmitting code. Read the command's `--help` before enabling a consumer. A configured key does not grant transmission consent or authorize browser actions.

Browser advice keeps execution manual. Treat unverified completion as a request for manual review. Use the [command guide](../../../../../../template/base/universal/docs/vowen/ai/jev.md#commands) for consumer entrypoints.

Keep independent classifiers separate in benchmark provenance. Missing measurements remain unknown. Synthetic fixtures verify implementation; they do not establish live model quality.
