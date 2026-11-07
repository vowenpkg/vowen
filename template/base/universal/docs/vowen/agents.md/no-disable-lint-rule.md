# Keep lint gates strict

## The rule

Lint rules catch bugs and style drift. A `warn` rule still runs but does not block delivery. Set advisory warning-only rules to `off` in the keel config. Keep blocking rules at `error` and fix their findings.

Do not add `"warn"` or disable an error-level rule in these files:

- `.config/vowen/oxlintrc.json`
- `.config/repo/oxlintrc.dogfood.json`
- `template/base/universal/.config/vowen/oxlintrc.json`
- Any `.eslintrc*` or `eslint.config.*`

The keel rule: **fix blocking findings in code**. The lint config sets shared severity. Individual call-site exemptions belong in code.

## What to do instead

### Single call-site exemption

When ONE line genuinely needs to violate a rule (e.g. a third-party callback signature forces an unused parameter), use a per-line disable comment with a reason:

```ts
// oxlint-disable-next-line no-unused-vars -- chrome.tabs API signature
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // tabId IS unused but the API signature requires the slot
})
```

The reason after `--` is mandatory. `git blame` will surface it to the next reader who wonders why.

### Justify the disable per usage, not per import

A disable on an `import` statement suppresses the rule for **every** binding the import brings in and **every** site that uses them. Before adding one, read every usage of the flagged binding. A multi-binding import flagged once often has one legitimate site and one real violation hiding behind the same suppression.

**Why:** a test imports a constant like `HOST_NAME` from `src/` and gets flagged by `no-src-import-in-test-expect`. A blanket import-line disable goes on with the reason "HOST_NAME is the actual, not an expected-value builder." That reason is only half true:

```ts
expect(HOST_NAME).toBe('dev.vowen.trusted_publisher_host') // HOST_NAME is the ACTUAL — fine from src/
expect(manifest['name']).toBe(HOST_NAME) // HOST_NAME is the EXPECTED — a real violation
```

The stated reason was false for the second line, where the disable silently suppressed a genuine "src binding builds the expected value" bug. The fix is a code change, not a disable: assert the second line against the **literal** the constant equals (`'dev.vowen.trusted_publisher_host'`), leaving `HOST_NAME` used only as the actual. The rule then passes on its own terms.

The discipline: **prefer a code fix over a disable**, and when a disable is truly needed, verify the reason holds at _every_ site the suppression covers. If the binding is sometimes a real violation, narrow the usage (use a literal, split the import) rather than blanket-disable.

### File-class exemption via override

When an entire directory needs a rule disabled (e.g. test files don't care about `keel/no-default-export`), use an `overrides` block in the config. ONLY when the rule doesn't apply to that class of file:

```json
{
  "overrides": [
    {
      "files": ["**/test/**", "**/tests/**"],
      "rules": {
        "keel/no-default-export": "off"
      }
    }
  ]
}
```

This is still a weakening, but a SCOPED one with documented justification. Add a comment explaining WHY the rule doesn't apply.

### Do not disable blocking rules globally

Wrong:

```json
{
  "rules": {
    "keel/export-top-level-functions": "off"
  }
}
```

This silences a blocking rule for the entire repo. Every future file can then miss the check. Fix the rule in `.config/vowen/oxlint-plugin/vowen/<name>/` when its behavior is wrong.

## Bypass

`Allow disable-lint-rule bypass`: type this verbatim in a recent message before the edit. Use sparingly:

1. A maintainer decides to disable a blocking rule across all consumers. This is a keel-level decision, not a per-task one.
2. A file class needs a scoped override that the current config does not model. Add a documented override after the bypass.

## Why this matters

Past incident: an autofix wave disabled `prefer-non-capturing-group` globally to clear lint output. Six months later, an unrelated regex in a security-sensitive parser had a capturing-group bug that the rule would have caught.

The per-line comment with a reason is the audit trail. Global blocking disables don't have one.

## Related rules

- `oxlint-disable-next-line` is allowed only with a `-- <reason>` suffix (enforced by the `no-file-scope-oxlint-disable` rule).
- Bypass phrases follow the canonical `Allow <X> bypass` format; see [`bypass-phrases.md`](./bypass-phrases.md).
- `Fix it, don't defer` (in CLAUDE.md): see a lint error? Fix the code, not the rule.

## Enforcement

`.claude/hooks/vowen/no-disable-lint-rule-guard/` blocks new disables and `warn` entries. It permits a warning-only rule to change from `warn` to `off`. Bypass: `Allow disable-lint-rule bypass`.
