# anti-prose-guard

Enforces the [prose doctrine](../../../../../template/base/universal/docs/vowen/agents.md/prose-style-and-doctrine.md).
Use the [STE reporting rules](../../../../../template/base/universal/docs/vowen/agents.md/reporting-in-ste100.md) for written guidance.

## Events

The hook registers its events in [index.mts](index.mts).

- PreToolUse checks new document content before Write or Edit.
- PostToolUse checks the latest reply after a tool finishes. The session ledger suppresses repeated notices.
- Stop checks the latest reply before the turn ends. Ledger entries do not suppress this check.

## Matchers

[patterns.mts](patterns.mts) defines the document patterns and categorical bans.
Document edits use the full pattern table. Reply checks use only the categorical bans.
CHANGELOG edits also use the implementation-detail patterns.
Shared matcher modules own reusable expressions. This README does not maintain a separate list of banned words.

## Scope and exceptions

Document checks cover README.md, CHANGELOG.md, and Markdown under docs/ in vowen repositories.
Enforcement documentation is exempt so it can describe the patterns.
Reply checks also run outside vowen repositories. Reply checks remove code fences before scanning.
Pattern metadata defines any additional code-span exceptions.

## Bypass

For document patterns, type `Allow prose-antipattern bypass`.
For CHANGELOG implementation details, type `Allow changelog-impl-detail bypass`.
Reply checks have no bypass. Rewrite the flagged sentence.

## Tests

Run the focused hook integration tests from the vowen root:

```sh
pnpm test test/repo/integration/hooks/anti-prose-guard.test.mts
```
