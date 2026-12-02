# dep-zero-inlining

A dep-0 file runs before `pnpm install`, so it cannot import installed
packages. It still must satisfy the lint rules that steer toward shared
behavior, and it does so by inlining a faithful copy of the required helper,
never by a disable comment.

## The rule

- A `.mjs` that runs before install inlines the helper the vowen rule points at.
- The inline copy is faithful: the same branches as the lib function, minus any
  dependency the dep-0 file has no access to.
- Write the copy so it does not trip the rule. The rule
  `vowen/prefer-vowen-lib-error-message` flags the ternary
  `e instanceof Error ? e.message : String(e)`; the inline copy uses `if`
  statements, which is real equivalence rather than a suppressed match.
- Never answer the rule with `oxlint-disable`. A disable rots: the day the rule
  tightens, the suppressed site drifts and nobody sees it.

## errorMessage

The local inline error formatter:

```js
function errorMessage(value) {
  if (value instanceof Error) {
    return value.message || 'Unknown error'
  }
  if (value === null || value === undefined) {
    return 'Unknown error'
  }
  const s = String(value)
  if (s === '' || s === '[object Object]') {
    return 'Unknown error'
  }
  return s
}
```

It omits cause-chain traversal, which a dep-0 file cannot import, and keeps
the other listed branches.

## DRY

Files in one tree share the copy through a committed sibling module
(`.vowen/scripts/setup/lib/error-message.mts`), imported by relative path, which
resolves before install because it is a local file rather than a package. A
composite action ships as its own self-contained tree, so it carries its own
inline copy; the shape is kept identical everywhere by the check below.

## Enforcement

- `.vowen/scripts/check/dep-zero-errors-are-inlined.mts` fails on any
  `oxlint-disable` naming `vowen/prefer-vowen-lib-error-message` in a `.mjs`.
- Wired into preflight through `.vowen/scripts/checks/steps-paths.mts`.
