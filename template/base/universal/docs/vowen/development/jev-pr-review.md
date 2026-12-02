# Pull-request review

Run `pnpm run review:pr --base <ref> --head <ref>` to prepare a frozen review packet.
For a PR, use `--pr <number>` instead of local revisions. Its actual base and head must be available locally.
Use `--description-file <path>` to supply requirements and `--output <path>` to select the report location.
The default report location is `.claude/reports/`. The packet uses that path with `.packet.json` appended.
`--json` returns structured output. A `prepared` result is not a completed review.

The agent in the current session reads the packet and performs the review.
Use Codex in a Codex session, Claude in a Claude session, and OpenCode in an OpenCode session.
Use native delegation for independent verification. No provider CLI or separate authentication is required.
The script does not enforce the active agent's tool permissions. The agent must follow the read-only review contract.

The workflow freezes source revisions before discovery. Specialists contribute to one finding set, which a separate verifier challenges.
Findings lead with impact in one or two sentences. Native GitHub `suggestion` blocks carry applicable inline fixes.
Only supplemental evidence belongs in `<details>`. Review never installs dependencies, builds, runs tests, executes candidate code, or posts comments.

Your own PR receives local findings. Authorized fixes use a separate delivery workflow with one signed commit above the actual base and an explicit force-with-lease.

## Typed-judgment component

An explicitly supplied runtime adapter can include the JEV review gate. It classifies bounded diff slices through the shared typed-judgment service.
Code policy converts distributions into advisory verdicts. The default CLI does not call this service.

The gate rejects secrets, binary data, private paths, and prompt-like content before transport. It reports provider absence explicitly and preserves deterministic scan results.

A critical semantic result blocks only when its configured deterministic scanner corroborates it. Missing or malformed critical results request security review.

Keep the gate report-only until a held-out vowen corpus reaches the documented precision target. External benchmark claims are research leads.

An injected runtime adapter requires `--send` before calls. Missing consent or unavailable adapters remain explicit review gaps.
Use `--dry-run` to inspect scope without transport. The typed-judgment result contributes evidence to the shared report; it does not create a second review.
Use `pnpm run review:pr doctor --json` to inspect the native review contract without contacting a provider.
