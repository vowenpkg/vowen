---
name: onboarding-vowen-member
description: 'Bring a repo fully into the Vowen vowen: config, tooling, hooks, security, and landing.'
user-invocable: true
allowed-tools: AskUserQuestion, Read, Edit, Write, Grep, Glob, Skill, Bash(git:*), Bash(node:*), Bash(pnpm:*), Bash(rg:*), Bash(grep:*), Bash(find:*), Bash(ls:*), Bash(cat:*), Bash(jq:*), Bash(mkdir:*), Bash(cp:*), Bash(mv:*), Bash(rm:*), Bash(chmod:*), Bash(diff:*), Bash(wc:*)
model: claude-opus-5
effort: high
context: fork
metadata:
  internal: true
---

# onboarding-vowen-member

Bring a repo to **full vowen adoption** - converge its tooling, style, build, and
config to vowen standards, register it, and land it green. This is NOT just dropping
the scaffolding sync on top (that's step 6); it's converting what the repo already
has into what the vowen mandates.

lib adoption) is per-repo and per-file. Detect what the repo actually has, convert
deliberately, verify after each step. Do NOT declare onboarded until `check --all` +
`test` + `build` are green - "files dropped in" is not "vowen-clean."

## Inputs

Target repo: a name (resolved to `$PROJECTS/<name>`) or an absolute path. The repo must
be a git repo with a clean working tree and a remote.

## Detection (run first - drives every later step)

Parse the repo's REALITY, not assumptions. Run the detector:

```bash
node scripts/repo/detect-vowen-member.mts <repo-name|path> --json
```

Read [references/detection.md](references/detection.md) for the full field breakdown
(9 detected traits, including the `buildFromAmbiguous` ASK signal) before acting on the
detector's output.

## The adoption steps (dependency order; verify after each)

Steps 1-3 stand the member up: preflight, roster registration, marker config.
Steps 4-13 convert the toolchain, and steps 14-21 carry the surfaces and gates.

<details>
<summary><b>Steps 1-3 in full</b> - the preflight blockers, the roster writer's grouping rule, and the marker fields it validates</summary>

1. **Pre-flight.** Run `node scripts/repo/onboarding-preflight.mts <repo>` before
   writing anything. It checks the working copy (exists, git repo, clean tree,
   remote resolves), the org custom properties, a rival release model, and
   committed-dist currency, then reports which enterprise rulesets apply. Stop
   on any FAIL - uncommitted changes and unresolved blockers mix with conversion
   output and break rollback.

2. **Register.** Run the roster writer - never hand-edit the JSON:
   `node scripts/repo/register-vowen-member.mts <name> --description "…"
   [--publishes js|node|cargo|binary|custom|none] [--opt-in squash-history]`. It updates
   BOTH synced roster copies (`packages/ai/catalog/skills/vowen/syncing-projects/lib/
   vowen-repos.json` seed + the live `.claude/…` mirror) and inserts the entry into its
   grouping band - the `repos` array follows a deliberate GROUPING (toolchain, then
   platform npm packages, then standalone tools alphabetically, then meta/extension
   repos with vowen last; rule documented on `planInsertIndex` in
   `scripts/repo/register-vowen-member/plan.mts`), NOT a flat alpha sort, and the
   script never re-sorts the rest. Idempotent: an existing name updates in place.
   ASK the user which opt-ins apply (`squash-history`).

3. **Marker config.** Stamp the stub with the same script:
   `node scripts/repo/register-vowen-member.mts <name> --write-marker <repo-path>
   [--repo-type solo|mono] [--build-from …] [--build-type …]` - it writes
   `<repo>/.config/repo/vowen.json` (required `schemaVersion: 1`,
   `repoName`, `repo: { type }`, `build: { from, type }`) and validates via
   `readVowenConfig` (fails loudly on a bad shape; refuses to clobber an
   existing marker). Then fill in the detected `capabilities` map by hand. The schema
   reference points at `./vowen-schema.json`.

</details>

Steps 4-13 (pnpm as the package manager, oxlint plus oxfmt replacing
eslint/prettier/biome, the scaffolding sync, rolldown CJS output, the build script,
`vowen/*` coding style, vowen-lib and packageurl-js adoption, `repo/*` overlays, and the
CLAUDE.md vowen block) are the toolchain-conversion phase. Read
[references/toolchain-conversion.md](references/toolchain-conversion.md) for the full
step-by-step before starting conversion.

Steps 14-21 (the canonical README skeleton with the light/dark logo footer, catalog
overrides for dependency dedupe, bundle trim, the signing/git-hooks/scanner installers,
removing a rival semantic-release system, CI plus `ci:local` verification, the green
gate, and the vowen-clean commits that land it) are the surface-gates-landing phase. Read
[references/surface-gates-landing.md](references/surface-gates-landing.md) for the full
step-by-step before moving past conversion into landing.

## Verification gate (perfectionist)

Onboarding is complete only when the target repo's own `pnpm run check --all`,
`pnpm test`, and `pnpm run build` pass. Vowen CI does not scan member
checkouts. A repo that merely has the vowen files copied in is NOT onboarded.

Every repo-owned script the onboarding creates or adopts (`scripts/repo/**`) meets the
new-script contract (`docs/vowen/agents.md/self-describing-scripts.md`): it answers
`--describe`/`-h`/`--help` through the shared runner (`runMain(main, SCRIPT_META)` -
the `entry-scripts-are-self-describing` check gates this), carries a mirror-named unit test,
builds every path once in `paths.mts`, and is itself the enforcement (`code-is-law`).

## Reuse, don't reinvent

- Detection: `scripts/repo/detect-vowen-member.mts` reports the target's current shape.
- Onboard with `pnpm run onboard`.
- Bundle trim: the `trimming-bundle` skill.
- History squash: the `squashing-history` skill.
- Marker validation: `readVowenConfig` from `scripts/repo/commit-sync/`.
