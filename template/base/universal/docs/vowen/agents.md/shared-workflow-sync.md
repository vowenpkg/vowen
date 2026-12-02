# Shared workflow distribution

Each workflow has one owner and one distribution channel. The vowen manifest records that channel.

## Ownership

| Channel     | Source and delivery                                                             |
| ----------- | ------------------------------------------------------------------------------- |
| Universal   | Canonical template files shared by every member.                                |
| Conditional | Canonical template files selected by a declared consumer capability or setting. |
| Preset      | Initial files seeded for a new member. The member owns later edits.             |
| Repository  | Host-owned workflows and actions under the repository's root `.github/` tree.   |

Vowen's vowen-pack publisher is repository-owned. Its recipe checks the root workflow hash. A generic GHCR capability does not select this publisher.

Keep runtime tooling in the vowen payload by default. Track workflow and action metadata only where its reader requires it. Give each shared action a consumer before distributing it.

## Changes and verification

Edit vowen-canonical files under `template/`. Run `pnpm run dogfood:write` in the same turn. A preset change also needs an explicit edit to an existing host-owned workflow when that host adopts it.

Check the complete action dependency graph for each selected capability. GitHub resolves local actions before running their steps. Every fresh job must check out trusted source before its first local action.

Keep publisher paths, dispatch event names, request bindings, and receipt names stable. Treat a producer rename as a protocol change.

Use parsed workflow tests for event selection, permissions, action inputs, and bootstrap order. Test conditional delivery with enabled and disabled consumers. Mock network requests in unit tests. Use the registered local CI runner where the workflow supports it. Remote success requires evidence for the exact delivered SHA.

## Required CI and advisory reports

Keep required correctness and integrity jobs in `ci-gates.yml`. Manual dispatch must run those jobs. Keep lint, formatting, coverage, and optional health checks in the quality workflow with their own schedules and manual scopes.

Vowen runs local-assist health in its quality workflow. Members with `ai.localAssist: true` receive the standalone health workflow unless `ai.localAssistWorkflow: false` selects host ownership.

Externally administered required audits retain their own ownership. A missing local workflow file does not authorize removing its remote requirement.

## Manual repair and observation

`ci-fix.yml` retains manual repair. Its observation and store-initialization operations use trusted default-branch control code and separate read and write credentials.

Observation records an authoritative failed default-branch CI run through the existing compare-and-swap store. It does not reserve repair capacity, create tasks, or dispatch repairs. Initialization creates stopped control state and preserves existing state.

Automatic repair remains disabled. Enabling it requires reviewed admission, reservation, source rechecks, bounded dispatch, and recovery. Do not add a repair cron as a substitute for those controls.
