# Repository automation

Run these from the Vowen checkout. The scripts report observations to stdout.
Use a temporary directory for measurements, screenshots, and charts.

| Task                                                                         | Command                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resolve a file and symbol at an upstream revision                            | `node scripts/audit/automation/upstream.mts --repo OWNER/REPO --ref TAG --path FILE --symbol TEXT`                                                                                                                                                                           |
| Capture a rendered reference alongside the lookup                            | Add `--docs HTTPS_URL --screenshot /tmp/docs.png`                                                                                                                                                                                                                            |
| Wait for named workflows at an exact commit and inspect their cache evidence | `node scripts/audit/automation/ci-receipt.mts --repo OWNER/REPO --sha SHA --workflow CI --wait-seconds 600`. Repeat `--workflow` for each expected run.                                                                                                                      |
| Compare two built executables on the same runner                             | `node scripts/audit/automation/experiment.mts --baseline EXE1 --candidate EXE2 --upstream SHA --patch FILE --model MODEL_REV --runs 5 --chart /tmp/timing.png -- ARGS`. Supply the same model and inference settings in ARGS. Redirect stdout to save the JSON measurements. |
| Review image or page changes                                                 | `node scripts/audit/automation/visual-compare.mts --before OLD --after NEW --out /tmp/compare.png`. For page captures use `--before-steps FILE` and `--after-steps FILE` with the screenshot helper’s walkthrough format.                                                    |
| Check registry access and configuration                                      | `node scripts/audit/automation/release-readiness.mts --repo OWNER/REPO --npm PACKAGE --crate CRATE --checkout PATH --depot ORG_ID`. Supply only the providers used by the repository.                                                                                        |
| Inspect Vowen worktree cleanup candidates                                    | `node .vowen/scripts/worktree-sweep.mts`. The existing sweep is read-only by default.                                                                                                                                                                                        |
| Inspect or configure both private GitHub Apps                                | See the [GitHub App setup skill](../../../packages/ai/catalog/skills/vowen/setting-up-private-github-apps/SKILL.md).                                                                                                                                                        |

A cache miss records a lookup result. The CI receipt separately checks whether
the Aiah runtime build step actually ran. Unavailable logs leave cache status
indeterminate. A pending, failed, or missing requested workflow returns a
nonzero exit status.
