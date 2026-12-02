# Code style

The CLAUDE.md `### Code style` section is the short list of heaviest invariants. This file is the full set of subrules and their rationale. When a rule has a sister skill or hook, the SKILL.md / hook README is canonical for the enforcement details. This file is the reading-order overview.

## Comments

Default to none. Write one only when the WHY is non-obvious to a senior engineer. **When you do write a comment, the audience is a junior dev**: explain the constraint, the hidden invariant, the "why this and not the obvious thing," in full sentences with limited jargon. Don't label it ("for junior devs:", "intuition:", etc.). Write in that voice. No teacher-tone, no condescension, no flattering the reader.

Keep it short. One or two lines. **The delete test: if a reviewer would delete the comment, don't write it.** A comment earns its place when it names an external quirk, a non-obvious invariant, or a real trade-off - the thing that would make a future reader stop and re-read before changing the code. It does not earn its place by restating what the code does or pasting PR/commit context inline. Code tells you what and how; the comment tells you why.

Keep narrative out of source files. Investigation findings, cost figures, incident timelines, and task/plan/removed-code notes (`// Plan:`, `// As requested`, `// removed X`) narrate process, not behavior, and never belong in the file - that context goes in the commit message and PR description, where `git blame` reaches it. Enforced by `.claude/hooks/vowen/no-meta-comments-guard/`. This is a default, not a ban: follow the neighboring convention for public API docstrings, and don't strip existing comments as part of an unrelated change.

## Character comparisons

Use `charCodeAt(index)` for strict equality comparisons against one UTF-16 code unit. Annotate numeric character codes with the character: `110 /* 'n' */`, `34 /* '"' */`, and `39 /* "'" */`. Escape control characters and backslashes in these comments.

`vowen/prefer-char-code-comparison` enforces this convention. Its fixer preserves array access, string extraction, and expressions whose string type or index behavior cannot be established safely.

## Completion

Never leave `TODO` / `FIXME` / `XXX` / shims / stubs / placeholders. Finish 100%. If too large for one pass, ask before cutting scope.

## `null` vs `undefined`

Use `undefined`. `null` is allowed only for null-prototype objects (`Object.setPrototypeOf(..., null)` / `__proto__: null`) or external API requirements.

## Object literals

Use null-prototype objects for config, return shapes, options bags, and internal state. Avoid `Object.create(null)` and bare `{ __proto__: null }` because V8 allocates them in permanent slow dictionary mode (see [Optimizing objects with null prototypes](https://adventures.nodeland.dev/archive/optimizing-objects-with-null-prototypes/)). Prefer `Object.setPrototypeOf({}, null)` for dynamic-key lookup tables, `Object.setPrototypeOf({ ... }, null)` for fast-mode option bags/config/return shapes, or a null-protoed class (`Object.setPrototypeOf(Cls.prototype, null)`) for repeated hot-path instances. `vowen/no-slow-null-prototype` enforces this across `src/`, `scripts/`, and `test/` without conflicting with `vowen/options-null-proto` or `vowen/returned-object-null-proto` (pass `{ "strict": true }` to also forbid populated `{ __proto__: null, ... }` literals). Also keep object shapes and property data types consistent (use classes or fixed-shape factories), avoid `delete` on object properties (`vowen/no-delete-deopt`) because V8 transitions objects to slow dictionary mode; omit the property at construction, assign `undefined`, or use a `Map`.

## Ternary conditions

Use a positive condition and put its true case first. Rewrite `!ready ? retry : success` as `ready ? success : retry`. `vowen/prefer-positive-ternary` enforces this and swaps branches automatically.

## Working directory

Never call `process.chdir()`. It mutates global process state, so concurrent work (parallel installs, spawned subprocesses, other async tasks) silently inherits the new cwd and relative paths resolve wrong. Pass an explicit `cwd` to `spawn` / `exec` / path builders instead of changing the process's directory.

## Imports

No runtime dynamic `import()`, including `await import()`. Use static imports for unconditional dependencies. For conditional or deferred loading, call synchronous `require()` inside the appropriate `if`, `else`, function, or other block. In ESM and `.mts` files, create the binding with `createRequire(import.meta.url)` from `node:module`. Type-only import expressions are unaffected. Use `import fs from 'node:fs/promises'` for asynchronous filesystem APIs, or combine them with synchronous APIs through `import { existsSync, promises as fs } from 'node:fs'`. Call asynchronous APIs through the filesystem binding. Do not use runtime namespace imports from `node:fs/promises` or cherry-pick its methods. `path` / `os` / `crypto` use default imports. `node:url` uses named imports such as `fileURLToPath` and `pathToFileURL`.

Named imports only; no `import * as ns from '…'`. A namespace import pulls a module's whole surface under one binding. That hides the used names from grep and "find references", defeats per-name dead-code analysis and tree-shaking, and composes poorly with the named-export convention. An `import * as lib` reads as "uses everything", so the vowen API-usage audit can't tell which exports are live. Replace it with `import { a, b } from '…'`. The `vowen/no-namespace-import` oxlint rule enforces this report-only: rewriting a namespace import to named imports needs the set of members the file reads, which the rule does not infer for you. Exempt: test files (mocking a whole module with `import * as mod` plus `vi.spyOn(mod, …)` is the canonical spy pattern and has no named equivalent), and bare or `node:` builtins (idiomatic, not a vowen-surface concern).

## Module directories

Nest files by domain under `.vowen/scripts/git/` and `.vowen/scripts/github/`. Put GitHub administration under `.vowen/scripts/github/admin/`. Put its push lock in `github/admin/push/lock.mts`. The `vowen/git-directories-are-hierarchical` rule checks this layout.

## Type-only imports

A specifier imported only for its type, never a value, uses `import type { X } from '…'` (or the inline `import { type X, y } from '…'` form when the same statement also imports a value). A type-only binding erases at compile time; importing it as a value import keeps a runtime dependency on a module the emitted code never touches. Enforced edit-time by `.claude/hooks/vowen/prefer-type-import-guard/`.

## Object type guards

Reach for `isPlainObject` from `.vowen/scripts/objects/plain-object.mts` to narrow an `unknown` config value to a plain record, never a hand-rolled `isRecord` / `isRecordValue` / `typeof x === 'object' && x !== null && !Array.isArray(x)`. The Vowen helper excludes arrays AND built-ins (`Date`, `RegExp`), so a config capability is provably the `{}` shape the code navigates into. A hand-rolled copy drifts: `utils.mts` once carried its own `isRecordValue` that admitted arrays, which is exactly the case the guard exists to reject. Enforced by `vowen/prefer-vowen-lib-predicates` (report-only - the rule names the helper; the rewrite is yours).

## Refined Record types

A `Record<string, T>` is a smell when the key is a path or a domain type: it admits any string, so a path-typed map gains a key that is not a path. Reach for a `Map<string, T>` when the key is a path or an opaque id (iteration order, `has()`/`get()` instead of `in`/`[]`), or a branded key union when the domain is closed. The dependency map in `emit-ownership.mts` was `Record<string, string[]>` until the type gate read `null` as not assignable to `string[]` - the plain-`{}` fix silenced the gate without fixing the shape. Enforced by `vowen/prefer-refined-record` (report-only - Map for path keys, a branded key for a closed domain; the choice is the caller's).

## HTTP

Do not use `fetch()` for outbound requests in scripts. Use the repository's configured request path so timeouts, response handling, and network policy remain explicit. No shared Vowen HTTP helper is documented here.

## Subprocesses

Prefer the local async process wrapper in `.vowen/scripts/process/child-process.mts` over synchronous process creation. Async calls do not block the event loop. Use the synchronous operation only when the caller requires synchronous semantics. Pass stdin through the returned child's stream when the wrapper exposes it. Handle non-zero exits according to the wrapper's documented result and error contract. Enforced edit-time by `.claude/hooks/vowen/prefer-async-spawn-guard/`.

## File existence

`existsSync` from `node:fs`. Never `fs.access` / `fs.stat`-for-existence / async `fileExists` wrapper.

## File deletion

Prefer the local `strictDelete` and `strictDeleteSync` helpers. Use the approved SDK's safe deletion operation when strict deletion does not fit and the repository depends on that SDK. Do not bypass the location guard. Follow the [file deletion rules](file-deletion.md). Use asynchronous cleanup in asynchronous code and synchronous cleanup in synchronous code.

## JSON formatting

For a formatted JSON report, use `JSON.stringify(value, null, 2)` and add one trailing newline when the output is a text file. Use an explicit serializer when the report has another indentation or newline contract. No shared Vowen formatter is documented here.

`vowen/prefer-vowen-lib-json-format` reports native JSON formatting with literal indentation and no custom replacer. Review the value type and newline requirements before replacing the call. The rule does not change code automatically. Compact serialization, custom replacers, and the formatter's implementation stay outside this rule.

## Edits

Edit tool, never `sed` / `awk`.

## Generated reports

Write checkout reviews and scan reports to `.claude/reports/`, which is ignored by Git. Record plans in `.claude/plans/`. These files describe work in progress or the state of one checkout.

Track selected benchmark inputs and generated result data in `assets/bench/`. Keep the generation scripts and enough evidence to reproduce the published comparison. Store large raw profiles in temporary or ignored storage. Explain measurements and decisions in `docs/repo/perf/journal.md`.

## Fixture names

Fixture and example names in test source are fake but DESCRIPTIVE: `example.js`, `helpers/example.js`, `/path/to/example`, `@example/module`. Never a single-letter placeholder (`x.js`, `./a.js`, `/path/to/x`): it carries no meaning at the call site, collides silently when a second fixture joins it, and greps for nothing. The `@example` npm scope is the sanctioned fake module scope - it is empty on npm (0 packages, `@example/module` 404s; verified 2026-08-08), so a fake module name under it can never collide with a real dependency. A string whose segments are ALL single letters (`a/b/c`) is path-shape algebra, not a named fixture, and stays legal. Enforced by `.vowen/scripts/check/fixture-names-are-descriptive.mts`, which gates every tracked test file and fails on one finding; keep an intentional single-letter name with `fixture-name: allow` on the line, which is the escape for a test whose subject IS single-character names.

### People in fixtures are fictional

A fixture names a FICTIONAL person: `octocat` (GitHub's own published
placeholder, and the vowen's habit), with `example-user`, `example-org` and
`example-bot` beside it for extra actors. Never a real maintainer's login or
name.

Three reasons, and the third is the one that bites. A fixture asserting on a
real login reads as a live account's behaviour rather than a stand-in. It greps
against real people, so a search for a teammate turns up test data. And it
commits a personal identifier to a public surface, which is the same objection
[`public-surface-hygiene`](public-surface-hygiene.md) makes to a real customer
or private repo name.

`test-identities-are-fictional.mts` enforces it, and derives what counts as
REAL at run time from the checkout's own git identity. Nothing real is written
down: a committed deny list of maintainer logins would be the leak the rule
exists to stop, and it would go stale the moment the team changed. The gate
reports a file and line, never the identity itself, for the same reason.

A test whose SUBJECT is a real identity - the git-identity plumbing has to name
one somewhere - keeps it with `real-identity: allow` on the line, or
`real-identity: allow-file` for the file. The corpus is clean, so every tracked
test file gates and one finding fails the run.

## Inclusive language

See [`inclusive-language.md`](inclusive-language.md) for the substitution table.

## Sorting

Sort alphanumerically (literal byte order, ASCII before letters). Applies to: object property keys (config + return shapes + internal state, `__proto__: null` first); named imports inside a single statement (`import { a, b, c }`); `Set` / `SafeSet` constructor arguments; allowlists / denylists / config arrays / interface members; **string-equality disjunctions** (`x === 'a' || x === 'b'` and the De Morgan dual `x !== 'a' && x !== 'b'`). Position-bearing arrays (where index matters) keep their meaningful order. Full details in [`sorting.md`](sorting.md). When in doubt, sort.

## Env-var checks

`'CI' in process.env` presence check over truthy. Whether `CI` is set is what matters; the value is irrelevant.

## `node:os` import

`import os from 'node:os'` (default import). Not `import { tmpdir, homedir } from 'node:os'`. Default-import shape lets call sites read `os.tmpdir()` etc. Clearer at the call site that this is an OS-level lookup.

## Logger

Use the local logger when the current script provides one. The logger owns level routing and transcript-safe rendering. Do not invent a shared logger import. The logger guard enforces its local contract.

## Doc filenames

Follow the [documentation practices](../development/documentation.md). Put shared guidance in `docs/vowen/` and repository details in `docs/repo/`. Use `perf/` and `testing/` for those topics.

Use lowercase words separated by hyphens for topic documents under `docs/` and `.claude/`. Keep maintained `README.md` files at the repository root. Preserve required root filenames such as `CHANGELOG.md`, agent instruction filenames, and upstream-owned filenames.

Use `practices.md` for instructions, `design.md` for implementation design, and `journal.md` for experiments and decisions. Create only the documents needed for the subject. Do not repeat the parent directory's topic in a filename. For example, use `docs/repo/testing/coverage.md` and `docs/repo/perf/caching.md`.

The filename guard is `.claude/hooks/vowen/markdown-filenames-are-canonical-at-edit/`. Its shared `REDUNDANT_DIR_TOKENS` table in `_shared/markdown-path.mts` supplies the existing directory checks. The documentation contract also requires a review of ownership, purpose, and prose.

Use matching topic names for documents and scripts that share a responsibility. Compare both existing names and choose the clearer one. Follow the [check naming rules](check-names.md) for check scripts.

## Inline `<script>` defer/async

`<script defer>` and `<script async>` without a `src=` attribute are a spec no-op. The HTML parser ignores the deferral on inline scripts. Wrap the body in a `DOMContentLoaded` listener instead. Enforced by `.claude/hooks/vowen/inline-script-defer-guard/` + the `vowen/no-inline-defer-async` oxlint rule. Bypass: `Allow inline-defer bypass`.

## ESLint / Biome config refs

Stale. The vowen runs oxlint / oxfmt. Don't reference `.eslintrc` / `eslint-config-*` / `biome.json` / `@biomejs/*` in any new code (enforced by the `vowen/no-eslint-biome-config-ref` oxlint rule).

## `structuredClone` vs JSON round-trip

`structuredClone(x)` is not needed for JSON-shaped data. A JSON round trip can copy values that are known to contain only JSON types. Do not claim a performance advantage without measuring the target workload. Keep `structuredClone` when values include types that JSON cannot preserve, such as `Date`, `Map`, `Set`, `RegExp`, `ArrayBuffer`, or typed arrays. Enforced edit-time by `.claude/hooks/vowen/prefer-json-clone-guard/` and the `vowen/no-structured-clone-prefer-json` oxlint rule. Bypass: `Allow no-structured-clone-prefer-json bypass`.

## Ellipsis character, not three dots

In user-facing text (string / template / comment), a trailing ellipsis is the single character `…` (U+2026), not three literal dots `...`. It reads as one glyph and matches vowen typography. Only WORD-FINAL ellipses are flagged (`Loading...` → `Loading…`); the spread/rest operator (`...args`), path globs (`/Users/<user>/...`), and CLI placeholder notation (`[path...]`, `args...`) are left untouched. Enforced + auto-fixed by the `vowen/prefer-ellipsis-char` oxlint rule. Bypass for an intentional three-dot form: `// oxlint-disable-next-line vowen/prefer-ellipsis-char`.

## Binary resolution: `node_modules/.bin`, not global `which`

Don't shell out to `which` / `command -v` / `where` to locate a project binary. Those commands search the global `PATH`. Resolve a project binary from the installed package metadata or `node_modules/.bin`, and account for Windows command shims. Use `PATH` when the executable is intentionally system-provided, such as `git`. Enforced by the `vowen/no-which-for-local-bin` oxlint rule. Bypass for a genuine global lookup: `// oxlint-disable-next-line vowen/no-which-for-local-bin`.

## Comments: cross-port Lock-step

See [`parser-comments.md`](parser-comments.md) §5–7 for the full Lock-step comment spec (port provenance, byte-identical header block, deviation paragraphs). Enforced edit-time by `.claude/hooks/vowen/lock-step-ref-nudge/` and CI-gate-time by `.vowen/scripts/check/lock-step-refs-resolve.mts` + `.vowen/scripts/check/lock-step-headers-match.mts`. Bypass: `Allow lock-step bypass`.

## Pointer comments

`// see X` comments need both a destination and an inline one-line claim of what's at the destination (enforced by `.claude/hooks/vowen/pointer-comment-nudge/`). "see X" alone forces the reader to chase the link to learn anything; "see X: it does Y" gives the reader Y up front and X for verification.

## `Promise.race` / `Promise.any` in loops

Never re-race a pool that survives across iterations (the handlers stack). See `.claude/skills/vowen/plugging-promise-race/SKILL.md`.

## Prefer `Promise.allSettled` for order-independent batches

When you `await Promise.all([...])` and DISCARD the resolved array, the await is its own statement. The only thing `Promise.all` does that `Promise.allSettled` doesn't is abort the whole batch on the first rejection, leaving the sibling promises' rejections unhandled. For order-independent concurrent work prefer `Promise.allSettled(...)` so one failure doesn't abandon the rest (then `.filter(Boolean)` / inspect the settled results). Keep `Promise.all` when you consume the positional result (`const [a, b] = await Promise.all(...)`) or genuinely want fail-fast - for the latter, mark it: `// oxlint-disable-next-line vowen/prefer-all-settled -- fail-fast: <reason>`. Enforced by `vowen/prefer-all-settled` (report-only; the fix changes error semantics, so it's the author's call).

## Prefer the keyed combinators for named values

The positional forms fit a list of the SAME kind of thing. When you are
combining a fixed set of NAMED things, positional destructuring bites: put the
names in a different order than the calls and the values swap, with no error
anywhere.

<details>
<summary><b>Detail</b> - the full table (5 rows)</summary>

```ts
// Runs fine. config now holds the lockfile and lockfile holds the config.
const [config, lockfile] = await Promise.all([readLockfile(), readConfig()])
```

Keys can't swap. Use the keyed combinator implemented by the repository when
one is available. If no such helper exists, await the values separately and
assign them by name.

```ts
const configPromise = readConfig()
const manifestPromise = readManifest()
const lockfilePromise = readLockfile()
const config = await configPromise
const manifest = await manifestPromise
const lockfile = await lockfilePromise
```

Decision table:

| Shape of the work                                                | Use                                          |
| ---------------------------------------------------------------- | -------------------------------------------- |
| A fixed set of named values, fail-fast                           | `pAllKeyed({...})`                           |
| A fixed set of named values, per-key failure handling            | `pAllSettledKeyed({...})`                    |
| A list of the same kind, result consumed positionally, fail-fast | `Promise.all([...])`                         |
| A list of the same kind, order-independent, failures inspected   | `Promise.allSettled([...])` (the rule above) |
| List with a concurrency cap / retries                            | `pEach` / `pFilter` (`promises/iterate`)     |

Same rejection semantics as their positional cousins: `pAllKeyed` fail-fast
with every value subscribed (no unhandled-rejection stragglers), and
`pAllSettledKeyed` always resolves with `{ status, value | reason }` records.
The result is a null-prototype object; own enumerable keys, symbols included.

</details>

## `Safe` suffix

Non-throwing wrappers end in `Safe`, such as `applySafe` and `weakRefSafe`. The wrapper catches the thrown value and returns `undefined` or its documented fallback. Use this suffix instead of `Try`, `OrUndefined`, or `Maybe`. The `safeDelete` and `safeDeleteSync` names have a prefix and can throw.

## `node:smol-*` modules

Feature-detect, then require. From outside vowen-btm (vowen-lib, vowen-cli, anywhere else): `import { isBuiltin } from 'node:module'; if (isBuiltin('node:smol-X')) { const mod = require('node:smol-X') }`. The `node:smol-*` namespace is provided by vowen-btm's smol Node binary; on stock Node `isBuiltin` returns false and the require would throw. Wrap the loader in a `/*@__NO_SIDE_EFFECTS__*/` lazy-load that caches the result. See `vowen-lib/src/smol/util.mts` and `vowen-lib/src/smol/primordial.mts` for canonical shape. <!-- docs-refs-ignore: paths in the vowen-lib repo --> **Inside** vowen-btm's `additions/source-patched/` JS, the smol binary's own bootstrap code, use `internalBinding('smol_X')` directly. That's the C++-binding access path and it's guaranteed available there.

## Agent-readability: name for grep

A coding agent (and a hurried human) navigates by grep/ripgrep, not a dependency graph or language server, and pays roughly 10 tokens per line it reads. So how code is _named_ and _typed_ is what makes it findable or noise. Three rules:

- **Use one term per concept.** Choose one spelling across the codebase. Do not alternate `orgId` and `organizationId` for the same value. This rule requires review.
- **An exported name carries a domain word.** A single generic token (`create`, `parse`, `get`, `handle`, `diff`) is a grep-noise magnet. In one audit `create` matched 1585 times across 459 files, versus 43 across 19 for `createStripeClient`. One-word names are about 61% unique, two-word about 88%, three-word about 96%, so every export should carry a domain word. Enforced by `vowen/exported-name-has-domain-word` plus the edit-time `generic-export-name-nudge`; the shared denylist and the sanctioned-convention exemptions (`check`, `main`, `run`, …) live in `.config/oxlint-plugin/lib/generic-name-tokens.mts`.
- **The definition line is the one line the agent is guaranteed to read.** Put the orienting one-liner at the `@file` header or directly above the export - the vowen already does this. If code deliberately does not do something a reader expects, say so at the definition where they will search, not in a distant note.
- **Types are documentation.** A typed signature answers "what flows through here?" without reading the body, and every `any` forces an implementation read (already `error` vowen-wide). Branded ID types (`UserId` instead of a bare `string`) let the compiler name the mistake, so the fix is one turn instead of a debugging session.
