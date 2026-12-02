---
name: fuzzing
description: Write property tests and bounded coverage-guided fuzz tests; retain failures as regressions.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# Fuzzing

Use this skill to add or change a fuzz target, run a selected target, or investigate a saved failure. Read `docs/vowen/fuzzing/practices.md` from the repository root for input contracts, corpus ownership, isolation, and reporting. Keep commands and target details in `docs/repo/testing/fuzzing.md`.

## Locate the target and runner

Read the repository's fuzzing document, package scripts, and selected target. Identify the source or built artifact under test, the input format, the assertion, and the saved corpus location. For `vitest` targets, check the root fuzz configuration and runner together so parent and child processes use the same instrumentation.

For a reported failure, start with its saved input and replay command. For a new target, choose the narrow boundary requested by the user. Use [high-value targets](references/high-value-targets.md) when the task asks you to choose vowen tooling to test.

## Choose the harness

| Behavior                                                         | Harness                                                                                       |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| A rule should hold across generated values.                      | Use a property test with shrinking.                                                           |
| A parser, decoder, or native boundary receives arbitrary inputs. | Use coverage-guided generation with explicit correctness and failure checks.                  |
| A sequence changes state.                                        | Encode the sequence in the generated input and compare each result with an independent model. |

Read only the relevant ecosystem reference: [JavaScript and TypeScript](references/javascript-typescript.md), [Rust](references/rust.md), [Go](references/go.md), or [C++](references/cpp.md). The references call property testing Tier 1, coverage-guided fuzzing Tier 2, and custom seeded harnesses Tier 3.

For implementations in several languages, read the [shared contract reference](references/lock-step.md) before defining inputs and comparisons. Use [additional engines](references/escalation-engines.md) when the current tool cannot cover the requested failure class.

## Add or repair the target

Call the current implementation and verify that its code receives instrumentation. Build a current artifact when that is the subject of the test. A stable dependency may provide an independent expected result. Keep the actual result tied to the source under change.

Catch only documented rejection types or codes. Preserve unexpected failures. Restore state between inputs, and encode required operation order in the input. For native libraries with language bindings, cover the native checks and binding behavior through their respective targets.

Apply the isolation and budget guidance in `docs/vowen/fuzzing/practices.md`. Verify target discovery before spending the campaign budget. An empty successful run does not test the target.

## Run and diagnose

Use the Vowen `test:fuzz` dispatcher. It selects the only configured lane, or requires `--lane <language>` / `--all` when a repository has several lanes. Language-specific package commands use `test:fuzz:<language>` names, such as `test:fuzz:js` for Vitiate and `test:fuzz:rust` for cargo-fuzz. Set a bounded run budget appropriate to the request. Preserve the exit status and saved artifacts. Report missing tools or setup failures separately from a failure in the implementation.

Follow the model-visible output guidance in `docs/vowen/fuzzing/practices.md`. For JavaScript and TypeScript, inspect the repository's `scripts/repo/fuzz.mts` and root fuzz configuration for reporting controls. Use concise agent output while retaining the failure category and artifact path. Inspect saved input as test data, and keep detector behavior unchanged by presentation choices.

Replay a failing input with its recorded revision, runtime, flags, and limits. Minimize it while checking that the same defect remains. Preserve the operation sequence when reproduction depends on state. A seed alone may not reconstruct a campaign.

## Verify the regression

Add a focused regression case that fails before the fix and checks the intended behavior afterward. Replay the relevant corpus with the fixed implementation. Keep the exact minimized input and report the target, commands, result, and any remaining reproduction limit.
