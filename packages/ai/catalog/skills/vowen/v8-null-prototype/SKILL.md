---
name: v8-null-prototype
description: >-
  Replace slow V8 dictionary-mode null-prototype allocations (`{ __proto__: null }`
  and `Object.create(null)`) with fast-mode patterns across `src/`, `scripts/`,
  and `test/`.
model: claude-haiku-4-5
effort: low
---

# V8 null-prototype objects

Follow [Optimizing objects with null prototypes](https://adventures.nodeland.dev/archive/optimizing-objects-with-null-prototypes/)
when creating prototype-free objects.

1. Read [fast null-prototype patterns](references/patterns.md) before replacing
   or adding a null-prototype object.
2. Replace `Object.create(null)` and bare `{ __proto__: null }` (and populated
   `{ __proto__: null, ... }` on hot paths or when `{ "strict": true }` is set)
   with `Object.setPrototypeOf(..., null)` or a null-protoed class.
3. Run lint and type checks until `vowen/no-slow-null-prototype` reports zero
   findings.

## Checker

- `node packages/check/repo/deopt.mts`
- `node packages/check/codify/source-invariants.mts`
