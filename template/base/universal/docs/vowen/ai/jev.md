# JEV judgments

JEV supplies bounded probabilities for decisions that deterministic code cannot make reliably. Code owns eligibility, control flow, arithmetic, thresholds, effects, and fallback behavior.

## Primitives

Use **Choice** for unordered known alternatives. Declare an open set and include `other` when the list can be incomplete.

Use **Score** for one ordered dimension. Define two through ten standalone situational levels. Do not describe a level through adjacent numbers.

Use **Noul** for one crisp binary property. Treat distance from `0.5` as uncertainty. Optional criteria use the directions `true` and `false`.

Inspect complete distributions. A weighted Score mean can hide flat, split, or concentrated distributions that require different actions.

## Provider contract

Verify offline fixtures against the [TypeSafe API](https://docs.typesafe.ai/api) before changing the adapter. Keep keel metadata outside the provider body.

Noul supplies a probability without a separate confidence value. Score uses ordered criteria, index-keyed probabilities, and a legend. Translate domain labels in the adapter. Do not invent missing provider fields.

Question identifiers associate responses with callers. They do not identify evidence to the model. Each instruction must name the relevant state entry.

Use the shared model pin for requests, receipts, and usage. Record unknown usage or cost as unknown. Preserve request identifiers when supplied.

## Question design

Each question asks one property that a knowledgeable reviewer can judge quickly. Instructions name explicit paths in minimal structured state.

Code performs filtering, counting, arithmetic, date comparison, weighting, branching, and policy evaluation. Group independent questions over shared state into one speculative request.

Keep answer spaces stable after consumers depend on them. An option or level change creates a new answer-space version.

## Safety and privacy

Treat state as prompt-injection capable data. Apply egress and secret policy before transport. Use only the shared typed client and authenticated TypeSafe loopback.

One parent deadline covers capability lookup, budget admission, transport, and parsing. Responses use bounded reads and strict reconciliation with the submitted questions.

No consumer owns a provider key, arbitrary URL, transport, retry loop, or hidden threshold. Live provider calls stay out of tests and ordinary CI.

High-impact security findings need deterministic corroboration when code can obtain it. A model judgment alone does not authorize an external or destructive action.

## Policy and fallback

Every action-producing classifier defines deterministic eligibility, action thresholds, uncertainty escalation, and a non-JEV fallback. Provider absence is a supported state.

Use each consumer's supported mode: `off`, `manual`, `shadow`, `report-only`, or tone `advisory`. Promote each consumer independently from labeled holdout evidence.

## Commands

Each command accepts `--help`. Enable only the consumer required for the task. PR and comment review require explicit `--send` consent before transmitting code.

| Task                      | Command                                                      | Result                                                                   |
| ------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Preview comments          | `pnpm run review:comments --staged --dry-run --json`         | Local extraction without provider calls.                                 |
| Review comments           | `pnpm run review:comments --staged --send --json`            | Accuracy and usefulness advice without edits.                            |
| Review a change           | `pnpm run review:pr --base <ref> --head <ref> --send --json` | One local review without GitHub mutation.                                |
| Review tone               | `pnpm run prose tone --surface documentation --file <path>`  | Advice under trusted user transmission settings.                         |
| Inspect routing           | `pnpm run ai-balancer routing status`                        | Current routing mode.                                                    |
| Route a task              | `pnpm run ai-balancer route <descriptor.json>`               | Advice without launching a harness.                                      |
| Evaluate an event         | `pnpm run jev:events route <event.json> --mode shadow`       | Advice that preserves the orchestrator wake.                             |
| Inspect browser advice    | `pnpm run chrome:advice --help`                              | Options for the shared Chrome session and explicit transmission consent. |
| Validate a benchmark      | `pnpm run jev:benchmark <recorded-benchmark.json> --json`    | A receipt computed from recorded runs.                                   |
| Check a question revision | `pnpm run jev:revision <recorded-revision.json> --json`      | Validation against the classifier registry and benchmark evidence.       |

Browser advice does not click or type. A JEV `DONE` answer requires a separate completion check. The text helper supports manual callers and has no automatic executor.

Synthetic fixtures test implementation behavior. They do not establish live accuracy, savings, or readiness for automatic actions.

## Revision workflow

1. Name the failing labeled cases.
2. Identify one failing question.
3. Record its full probability distribution.
4. Change no more than two questions.
5. Run the complete labeled corpus.
6. Compare safety, calibration, latency, and cost.
7. Reject confidence gains without improved labeled outcomes.
8. Bump the answer-space version when options or levels change.

The benchmark receipt records the classifier and answer-space versions, cases, failures, model, provider profile, source commit, runtime, pricing revision, latency, usage, cost, calibration, and run consistency.

Initial registry entries remain unpromoted. A promoted entry carries complete revision evidence. Ordinary registry checks recompute its receipt and bind the candidate to the registered questions, model, profile, and source revision.

Promotion requires better holdout outcomes and no safety regression on any case. Confidence gains alone cannot pass. Disabled, manual, and shadow plumbing needs no fabricated promotion evidence.
