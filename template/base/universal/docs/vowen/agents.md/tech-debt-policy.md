# Bounded tech-debt policy

Countable maintenance findings should keep routine work moving while they remain small. The shared limit is `TECH_DEBT_VIOLATION_LIMIT` in `.vowen/scripts/constants/tech-debt.mts`: zero is clear, 1–24 unique findings warn, and 25 or more block for one rule family in the current declared scope. Past warnings and command invocations never accumulate toward the limit.

## Eligible findings

A rule can use the threshold only when it reports deterministic, independently actionable findings. The check must show the count, identify each finding, and keep the complete finding set available for follow-up repair. This table is the shared registry for thresholded checks and remediation readiness:

| Rule family                    | Finding unit                                               | At 1–24 | At 25+ | Follow-up PR readiness                                |
| ------------------------------ | ---------------------------------------------------------- | ------- | ------ | ----------------------------------------------------- |
| `vowen/max-file-lines`         | Unique lintable, non-exempt file in the 501–1000 line band | Warn    | Block  | Manual: splitting needs code review and test movement |
| Win32 `platform-literal`       | Unique platform comparison finding                         | Warn    | Block  | Candidate after source and tests are included         |
| `long-doc-sections-are-folded` | Unique unfolded section                                    | Warn    | Block  | Manual: an owner chooses what belongs behind a fold   |
| `agents-have-rule-citations`   | Unique agent definition missing a citation                 | Warn    | Block  | Candidate for one-file repair with review             |

Win32 `cmd-shim`, `url-pathname`, and `spawn-timeout` findings remain hard blockers because they can break commands, paths, or fail-open gates. A file above 1000 lines is also an unconditional hard-cap error.

New adopters use `techDebtDisposition` from the shared module and test 0, 1, 24, and 25 findings, complete output, and hard findings that must remain blocking. Unknown rules keep their current blocking behavior until classified and listed here.

## Always-blocking gates

The threshold never applies to failing tests, types, builds, parsing, security or secret checks, release integrity, signatures and push leases, malformed configuration, or operations that can overwrite another actor's work. These failures can make an artifact unsafe or incorrect, so a low count does not make them harmless.

## Follow-up remediation

Warnings must name the rule and affected paths so an owner can fix them. A future scheduled example-org/odai job can reuse the vowen's `setup-odai` action and open one rule family per follow-up PR. It must scan the default branch, fingerprint each finding from repository, rule, and path, deduplicate open PRs, preserve the full finding report, and run normal checks before delivery. Start with bounded one-file repairs; structural file splitting stays manual until the agent can preserve imports, tests, and module boundaries reliably. Add a registry row before making a warning eligible for automation.
