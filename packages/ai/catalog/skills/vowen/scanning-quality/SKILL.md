---
name: scanning-quality
description: Scan for bugs, races, workflow flaws and insecure defaults; verify and rank findings.
user-invocable: true
allowed-tools: Workflow, Task, Read, Grep, Glob, Write, AskUserQuestion, Bash(pnpm run check:*), Bash(pnpm run test:*), Bash(pnpm run setup-security-tools:*), Bash(pnpm test:*), Bash(git status:*), Bash(git diff:*), Bash(git log:*), Bash(rg:*), Bash(grep:*), Bash(find:*), Bash(ls:*)
model: claude-opus-5
effort: high
context: fork
metadata:
  internal: true
---

# scanning-quality

Audit the requested code and report verified findings. Preserve existing local edits.
An audit authorizes reading, validation, and a local report. Update dependencies,
install tools, delete files, or fix findings only when the task already authorizes those actions.

For PR review, use [reviewing-code](../reviewing-code/SKILL.md) as the orchestrator.
Contribute relevant static scan findings to its single finding set and independent verification pass.
Do not run the scan workflow, repository scripts, builds, or tests during PR review.
The workflow below applies to a separately requested quality audit.

## Scope

Use the requested paths, revisions, and scan types. Select applicable scan types
when the request leaves them open. Ask only when an unresolved choice would
materially change the requested scope or result. Do not reconfirm supplied scope.

Interactive and non-interactive runs use the same scope and mutation boundaries.
The existing `--non-interactive`, `non-interactive`, and
`SCANNING_QUALITY_NONINTERACTIVE=1` inputs suppress questions.
Record unresolved decisions in a headless report and continue independent checks.

## Scan Types

Scan prompts in [`reference.md`](reference.md):

1. **critical** - Crashes, security vulnerabilities, resource leaks, data corruption
2. **logic** - Algorithm errors, edge cases, type guards, off-by-one errors
3. **cache** - Cache staleness, race conditions, invalidation bugs
4. **workflow** - Build scripts, CI issues, cross-platform compatibility
5. **workflow-optimization** - CI optimization (build-required conditions on cached builds)
6. **security** - GitHub Actions workflow security (zizmor scanner)
7. **documentation** - README accuracy, outdated docs, missing documentation
8. **patch-format** - Patch file format validation

Modular scan types (one file per type under `scans/`, easier to extend than the monolithic `reference.md`):

9. **variant-analysis**: for each High/Critical finding from above, search the rest of the repo for the same shape. See [`scans/variant-analysis.md`](scans/variant-analysis.md).
10. **insecure-defaults**: fail-open defaults, hardcoded credentials, lazy fallbacks. See [`scans/insecure-defaults.md`](scans/insecure-defaults.md).
11. **differential**: security-focused diff against a base ref. See [`scans/differential.md`](scans/differential.md).
12. **bundle-trim**: for repos that ship a built bundle (today: rolldown), identify unused module paths the bundler statically pulled in but the runtime never reaches. Reports candidates; the trim loop itself lives in the [`trimming-bundle`](../trimming-bundle/SKILL.md) skill. See [`scans/bundle-trim.md`](scans/bundle-trim.md).
13. **deadcode-removal**: surface dead source files, test-only helpers, stale `// eslint-disable` / `// oxlint-disable` directives, and dead string-literal constants. Captures the vowen rule that `vowen/export-top-level-functions` REQUIRES `export` on helpers (exports exist for tests), so the scan never recommends dropping `export` to colocate. See [`scans/deadcode-removal.md`](scans/deadcode-removal.md).

Adding a new scan type: drop a file under `scans/<name>.md` describing mission, method, output shape, when-to-skip; same shape as the three above. The orchestrator picks them up by directory listing; no edits to this SKILL.md needed beyond appending to the list.

The split exists because adding a 12th, 15th, 20th scan type into `reference.md` produces exactly the "this and also that and also the other thing" file CLAUDE.md's File-size rule warns about. Per-type files keep each scan reviewable in isolation.

## Process

### Phase 1: Validate Environment

```bash
git status
```

Record the relevant working-tree baseline. Preserve uncommitted changes and continue the read-only scan.

### Phase 2: Check required tools

Use installed tools at the vowen pins. If required setup is already authorized,
use `pnpm run setup-security-tools` for `zizmor`. The supported installer owns
versions, integrity checks, and release age. Do not select or install an ad hoc
scanner with `pipx` or `uvx`.

If a tool is unavailable, record the missing check and continue the remaining scan.
List cleanup candidates as findings. Keep updates and cleanup within separately
authorized work; they are not audit prerequisites.

### Phase 3: Structural Validation

```bash
pnpm run check:paths
```

Report validation results and rank findings by demonstrated impact. `check:paths` runs all vowen path checks through `paths-are-valid.mts`. Run repository-specific structural checks as additional checks.

### Phase 4: Execute Scans

Run the enabled scans as a **`Workflow`** (not ad-hoc `Task` spawns). The scan set is independent fan-out + a dependent variant-analysis stage + a dedup/synthesize barrier - exactly what `Workflow` models, and the structured-output schema makes each finder return validated data instead of free text the orchestrator re-parses. The skill invoking `Workflow` is a sanctioned opt-in; pass the enabled-scan list as `args`.

Author the script inline (don't pre-Write it). Shape:

1. **`phase('Scan')` - parallel independent finders.** One `agent()` per enabled scan type whose prompt is the scan's `reference.md` section (legacy 1-8) or `scans/<type>.md` (modular). Each uses `agentType: 'Explore'` (read-only sweep), a `FINDINGS_SCHEMA` (`{ scanType, findings: [{ file, line, issue, severity: critical|high|medium|low, pattern, trigger, fix, impact }] }`), and runs under `parallel(...)` - `variant-analysis` is NOT in this batch (it depends on the others).
2. **Barrier → dedup.** Collect all finder results, `.filter(Boolean)`, flatten findings, then `dedupeFindings(...)` from `.vowen/scripts/scanning-quality/findings.mts` (dedup by `file:line:issue` with a normalized issue key - needs all findings at once, so the barrier is justified). The dedupe key, the refute threshold, and the grade rubric all live in that one tested module.
3. **`phase('Variant')` - dependent stage.** For each High/Critical deduped finding, one `agent()` (the `scans/variant-analysis.md` prompt) searching the repo for the same shape; fold new variants in with `mergeVariants(base, variants)` (dedups across the combined set).
4. **`phase('Verify')`: adversarial pass** (thorough/release runs only): per High/Critical finding, spawn a skeptic that tries to REFUTE it (`{ isReal, why }` schema); `dropRefuted(findings, votesByIndex)` removes the ones a majority refuted. A tie keeps the finding, the conservative direction. Skip for a quick scan: call `log()` that it was skipped so the report doesn't read as fully verified. Skeptic prompts must demand INDEPENDENT re-derivation, not agreement: a vote whose `why` merely restates the finding's own reasoning counts as no evidence. The prompt requires the skeptic to (a) name the exact code path/input that makes the bug reachable, (b) for concurrency claims, walk the await boundaries explicitly (JS continuations between awaits are atomic: two synchronous statements after the same `await` can NEVER interleave with another caller), and (c) check whether the "bug" is documented intentional behavior before confirming. A run where skeptics refute ZERO findings is a credulity signal. The orchestrator must hand-verify the top findings itself before reporting. A real scan of this shape once confirmed 46/46, including two false positives.
5. **Synthesize**: a final `agent()` takes the deduped+verified JSON and writes the A-F prioritized markdown report (sections by severity, file:line refs, fixes, coverage metrics). The narrative is the agent's; the grade itself is `gradeOf(findings)` from the lib, the same A-F rubric scanning-security uses, so the two scanners can't disagree on a count→letter.

Return `{ report, findingCount, bySeverity }` from the script (`bySeverity` = `countBySeverity(findings)` from the lib). Each finder's `FINDINGS_SCHEMA` replaces the old free-text "File / Issue / Severity / Pattern / Trigger / Fix / Impact" shape - same fields, now validated.

### Phase 5: Save and report

Save the report under `.claude/reports/YYYY-MM-DD-scanning-quality.md`.
Use an existing report for the same task. Report its absolute path.
If file writing is unavailable, return the report in the response and state that limitation.

Include the scan scope, validation results, evidence, findings by severity, and skipped checks.
Separate verified findings from hypotheses. Do not commit reports or start remediation
unless the task authorizes that work. Continue requested fixes after saving the audit evidence.

## Handoffs

Route general quality remediation to [looping-quality](../looping-quality/SKILL.md).
Route verified security findings through [patching-findings](../patching-findings/SKILL.md).
