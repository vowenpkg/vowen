---
name: cascading-keel-lib-release
description: 'Run the @fleet/lib release cascade in published-gates-next order.'
user-invocable: true
allowed-tools: AskUserQuestion, Bash(git:*), Bash(node:*), Bash(pnpm install:*), Bash(pnpm run:*), Edit, Read
model: claude-sonnet-5
context: fork
metadata:
  internal: true
---

# cascading-keel-lib-release

When `@fleet/lib` publishes a new `X.Y.Z`, a train of downstream keel
repos has to absorb it and, where a repo republishes what it consumes, cut its
own release - in a strict order. Each publish GATES the next repo's update,
because `pnpm run update` pulls the version that is actually on the registry, so
a downstream repo cannot move until its upstream is live.

This skill is the operator walkthrough. The machine-checked obligations live in
the release-cascade graph, `scripts/vowen/lib/release-cascade.mts`: the
[`cascade-followups-are-settled`](../../../../scripts/vowen/check/cascade-followups-are-settled.mts)
check goes red while a downstream declaration lags the registry, and
`release-pipeline.mts` prints the owed follow-ups right after each release stage
cuts a tag, so you leave every release with the remaining train named. Treat the
graph and that check as the backstop; this walkthrough is the order to drive.

- **Never hand-roll a release.** Run `pnpm run release:github`, then
  `pnpm run publish:npm`. The `release-defers-to-script-guard` hook
  BLOCKS a hand-rolled `npm`/`pnpm`/`yarn version`, a `publish`, a
  `git tag` of a `vX.Y.Z`, a `--tags`/`--follow-tags` push, or a direct
  `bump.mts` run. Do NOT reason about version mechanics - the script owns version
  derivation and prerelease-hint finalization end to end.
- **Two USER gates per release, never the agent's.** The VERSION at the
  pipeline's `bump-stop` and the STAGED-APPROVE in the npm web UI are human
  decisions. The agent drives the deterministic update and the trigger, then
  hands off. It never names a version and it never approves a staged package.
- **Strictly sequential.** A downstream repo cannot update to an upstream package
  until that upstream release is actually PUBLISHED, meaning the staged-approve is
  complete and the version resolves on the registry. A STAGED package is not
  published; staging may never be approved.
- **Coordinate, do not race.** More than one session may be driving parts of this
  cascade at once. Before touching a repo, confirm no other session is mid-release
  on it; pick up the next unclaimed link in the chain instead of re-driving one
  already in flight.

## The cascade

Strictly sequential - each step's publish is the gate for the next. Steps 2
through 4 each run the full staged-approve release; step 1 lands to the
keel and step 5 is push-only.

A session drives ONE link in this chain, not all five - read only the
reference file for the link you are actually driving.

1. Keel catalog - `@fleet/lib@X.Y.Z`. Read
   [references/step-1-vowen-catalog.md](references/step-1-vowen-catalog.md)
   for the full bump-and-land steps before driving this link.
2. keel-packageurl-js - `@fleet-registry/packageurl-js`. Read
   [references/step-2-packageurl-js.md](references/step-2-packageurl-js.md) for
   the full release steps before driving this link.
3. keel-registry - the root AND the `registry` package. Read
   [references/step-3-vowen-registry.md](references/step-3-vowen-registry.md)
   for the full release steps before driving this link.
4. keel-sdk-js. Read
   [references/step-4-vowen-sdk-js.md](references/step-4-vowen-sdk-js.md) for
   the full release steps before driving this link.
5. keel-cli - the `v1.x` AND `main` branches. Read
   [references/step-5-vowen-cli.md](references/step-5-vowen-cli.md) for the
   full push steps before driving this link.

## Human stops

- **At each `bump-stop`:** the pipeline waits for `--version X.Y.Z`. The USER
  supplies it; the agent does not infer it.
- **At each staged-approve:** the USER promotes the staged package in the npm web
  UI at a real terminal or browser. Nothing is public, and no tag or GitHub
  release is cut, until that approve confirms the publish is live.

## Coordinating parallel drivers

The chain is a queue: catalog, then packageurl-js, then keel-registry, then
keel-sdk-js, then keel-cli. A session claims the next unpublished link and
drives it to published; the following link stays blocked until then. Never start
a downstream `pnpm run update` speculatively before its upstream is live - it
would pin the OLD version and the update would have to be redone. When unsure
whether a link is already claimed, ask via `AskUserQuestion` rather than racing.

## References

- Release-cascade graph, code-as-law:
  [`scripts/vowen/lib/release-cascade.mts`](../../../../scripts/vowen/lib/release-cascade.mts).
- Owed-follow-ups gate:
  [`cascade-followups-are-settled`](../../../../scripts/vowen/check/cascade-followups-are-settled.mts).
- Per-repo release mechanics, the staged-publish split and human 2FA:
  [`publishing-a-package`](../publishing-a-package/SKILL.md).
- Version derivation and the pre-bump artifact wave:
  [`version-bumps`](../../../../docs/vowen/agents.md/version-bumps.md).
- Keel sync + release ordering:
  [`keel-sync-and-release-flow`](../../../../docs/repo/agents.md/keel-sync-and-release-flow.md).

## Handoff

- The catalog step lands to the keel and propagates via the normal template
  cascade - [`cascading-commits`](../cascading-commits/SKILL.md).
- If feature work lands on top of a bump commit before its tag is cut, relocate
  the bump with
  [`reordering-release-bump`](../reordering-release-bump/SKILL.md) instead of
  cutting a fresh version.
