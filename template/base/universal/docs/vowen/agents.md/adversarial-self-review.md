# Adversarial self-review

Adversarial review is a verification perspective within the shared review workflow. It contributes to one finding set and one report.

1. Freeze the base, head, merge-base, and requirements before discovery.
2. Check whether the proposed change addresses the actual failure.
3. Let independent finders inspect the same frozen evidence without sharing conclusions.
4. Combine candidates and deduplicate root causes before independent verification.
5. Challenge each actionable candidate against reachable code, intended behavior, and existing tests. Agreement is not proof; a single reviewer can find a real defect.
6. Allow one rebuttal. Label unresolved findings and missing reviewers explicitly.
7. Recheck meaningful fixes within the configured budget. Do not restart for cosmetic changes.

A bot that found no issues is different from an absent or stale bot review. Record the reviewed revision and available evidence. Read existing CI results; do not install, build, run tests, or execute candidate code during review.

Follow [PR review comments](pr-review-comments.md) for delivery. Keep your own PR findings local and use the separately authorized fix-and-push workflow. Do not run or publish a second adversarial review.
