# CI required checks and follow-ups

Required CI protects source correctness, platform execution, dependency and workflow security, release authorization, and the bytes published to registries. Lint, formatting, naming, prose, documentation hygiene, projection drift, and coverage thresholds are advisory reports. Their findings do not fail CI or block commits, pushes, new tags, merges, promotion, publication, or releases, regardless of the finding count.

Checks and phases declare whether they are required or advisory. Filenames do not determine that policy. Advisory failures retain diagnostics and allow subsequent checks to run. Build, runtime, authentication, workflow integrity, and artifact failures remain required, including when a coverage command encounters them.

Dependabot and GitHub security alerts, vulnerability reports, code-quality findings, and VowenBot issues or pull-request recommendations are optional follow-ups. Their presence, severity label, or unresolved discussion does not block delivery. The author of a change does not exempt its published source or artifact from required correctness and integrity checks.

The full check runner reports the document-budget and options-object checks as advisory findings.

## Required for publication

- The intended source revision builds and passes its required runtime tests.
- Workflow permissions, hosted runner pins, dependency installation, and security controls pass.
- The release reservation is unused and bound to the intended source.
- The staged package matches its recorded bytes and digest, and its release tag points to the exact source commit.
- The public registry artifact matches the staged bytes before release finalization.

These checks remain in the protected publish workflow. Do not bypass them to publish different or unverified bytes.

## Follow-up reports

The configured quality workflows run on their scheduled and on-demand triggers. They report lint, formatting, documentation and naming checks, client configuration drift, and coverage. Quality findings remain actionable follow-ups without a failed CI result.

Promotion and release readiness bind to the intended push run and its named required jobs for the exact source revision. They do not require optional coverage jobs or the success of scheduled/manual runs on the same revision. Local projection drift is a warning; consumers verify the required executable and artifact bytes at their delivery boundary.

The release queue moved these prior blockers out of required CI:

| Former blocker                                                                                                            | New lane                          | Why                                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared-module names, `pnpm run` citations, skill and document references, MCP client projections, and agent-document size | Quality follow-up                 | These checks improve consistency and documentation. They do not determine whether package source builds or whether published bytes are safe.                                                 |
| Current dogfood mirror and untracked payload recovery checks                                                              | Advisory CI and quality follow-up | A Vowen source checkout can be ahead of its last published vowen pack. Validate the new pack from its source bundle. Do not require the old installed payload to match before publishing it. |
| Coverage execution and coverage thresholds                                                                                | Quality follow-up                 | Coverage helps find regressions, but it does not replace runtime tests or artifact validation and must not block package delivery.                                                           |
| Lint and formatting                                                                                                       | Quality follow-up                 | These remain useful and scheduled; formatting or style debt does not hold publication.                                                                                                       |

The npm publisher runs independently from the coverage collection jobs. It
accepts only the default branch and normal publish mode. Coverage results remain
available in the quality follow-up workflow.

The publish pipeline checks only the current release's source, stage, artifact,
digest, registry bytes, tag, and GitHub release. It does not verify npm or Cargo
attestations or inspect earlier releases.

## Performance and fail-fast policy

- **Fail fast in CI (`fail-fast: true`):** PR, push, test, coverage, and fuzz matrix workflows (`ci-gates.yml`, `native-coverage.yml`, `cron-weekly-fuzz.yml`) must set `fail-fast: true` and `cancel-in-progress: true` for pull requests. Stopping sibling matrix jobs on the first failure gives faster feedback and avoids burning runner minutes.
- **Keep `fail-fast: false` only for release, publish, and multi-language security scans:** Release and publish workflows (`publish-npm.yml`, `publish-npm-addons.yml`, `vpg-binaries.yml`) keep `fail-fast: false` so every target artifact still builds and reports independently. CodeQL keeps `fail-fast: false` so one language cannot hide alerts in another.
- **No PNG screenshot capture in CI:** Never launch headless browsers or rasterize PNGs in CI for HTML reports or CLI galleries. When generating HTML reports or portless galleries, reuse the existing Termless and `node-pty` SVGs directly.
