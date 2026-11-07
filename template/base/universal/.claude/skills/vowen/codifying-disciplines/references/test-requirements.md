# Tests are mandatory - a codification without a test is not done

Every codification this skill produces ships with **thorough tests** (plural - multiple cases that exercise every branch), in the same change. One assertion proves nothing; a token "it blocks the bad thing" test that never checks the good thing passes through, the bypass, or the edge cases is NOT thorough and does not count. Cover, at minimum:

- **Both arms.** Every enforcer has a fires-case AND a does-not-fire case. A guard: a blocked input (exit 2) AND a clean input that passes (exit 0). A reminder: a flagged state AND a quiet state. A lint rule: `invalid` cases AND `valid` cases.
- **Bounded debt.** Test 0, 1, 24, and 25 unique findings: silent success, warning success, warning success, then blocking failure. Verify deduplication, scope, complete finding output, and that past runs do not accumulate. Include a hard correctness or safety finding that blocks even when its count is one.
- **Every branch.** One case per distinct code path: each banned pattern/shape the rule matches, each allowlist exemption, each early-return. If the enforcer has five regexes, the test has ≥five firing cases plus the non-matches they must NOT catch.
- **The escape hatch.** The bypass phrase / disable path, asserted to actually let the action through.
- **Pass-through / non-applicability.** A wrong-tool, wrong-file-type, or out-of-scope input that the enforcer must ignore (a guard must not fire on unrelated Bash; a lint rule must not touch unrelated files).
- **Edge + adversarial inputs.** Empty or malformed payload follows the documented safety contract. Non-applicable advisory inputs may pass quietly; a required safety check must not report success when it cannot validate the operation. Also test var-indirection / quoting that could evade an AST-vs-regex check, look-alikes that should NOT match (`my-semver` vs `semver`), and boundary values.

Per surface:

- **Lint rule** → `RuleTester` test at `.config/vowen/oxlint-plugin/vowen/<name>/test/<name>.test.mts` with a full `valid[]` + `invalid[]` matrix (every shape + every exemption), and an `output` assertion on each autofix case (assert the FIXED TEXT, not just `messageId` - the keel has been bitten by autofix-corruption bugs that passed because tests only checked `messageId`). Confirm the plugin still loads (`oxlint-plugin-loads.mts`); a broken rule import silently disables ALL `keel/` rules.
- **Hook** → `test/index.test.mts` that spawns the hook as a subprocess across the full case set above: each blocked shape, each passing shape, the bypass phrase, a pass-through tool, and the documented malformed-payload disposition. Assert exit code + message per case.
- **Check script** → clean fixture succeeds; classified advisory fixtures warn and succeed; blocking fixtures fail. Cover each distinct finding kind and any shared threshold boundaries.
- **Skill / command** → structural checks (`model:` tier on a mutating skill, citation resolves) + a dry-run of the happy path AND a degraded path (missing input, non-interactive).

The proposal is incomplete until the tests exist, cover every branch, and pass. Run them before committing.
