# Error messages: worked examples

Companion to the `## Error Messages` section of `CLAUDE.md`. That section holds the rules. This file holds longer examples and anti-patterns that would bloat CLAUDE.md inlined.

## The four ingredients

Every message needs, in order:

1. **What** - the rule that was broken.
2. **Where** - the exact file, line, key, field, or CLI flag.
3. **Saw vs. wanted** - the bad value and the allowed shape or set.
4. **Fix** - one concrete action, in imperative voice.

The ingredients are not a license for length. Each one is one short line at
most; saw-vs-wanted appears only when the mismatch is non-obvious, and then
in ten words or fewer. A message that narrates the rule's history, restates
context the reader already has, or explains why the rule exists is cut -
the doc carries the why, the message carries the act.

## Testing error messages

Assert an error's identity, never its prose. An exact full-message
assertion (`toThrow('the whole sentence')`, `assert.throws(fn, { message: '…' })`,
`expect(err.message).toBe('…')`) couples the suite to wording, so a pithy
rewrite breaks tests that should still pass. In order of preference:

1. The error **class**, when the code throws a typed error:
   `expect(fn).toThrow(SpecificError)`.
2. The error **code**, when it carries one:
   `assert.equal(err.code, 'ENOENT')`.
3. A **short stable token** (<60 chars - the domain word or code-like
   prefix): `expect(fn).toThrow(/token/)` or `assert.match(err.message, /token/)`.
4. A **regex over the stable head** of the message, never the tail.

Snapshots of error message text are deleted on sight and replaced with one
of the four.

## Library API errors (terse)

Callers may match on the message text, so stability matters. Aim for one
sentence.

| ✗ / ✓ | Message                                                                                                                                                                          | Notes                                                 |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| ✗     | `Error: invalid component`                                                                                                                                                       | No rule, no saw, no where.                            |
| ✗     | `The "name" component of type "npm" failed validation because the provided value "" is empty, which is not allowed because names are required; please provide a non-empty name.` | Restates the rule three times.                        |
| ✓     | `npm "name" component is required`                                                                                                                                               | Rule + where + implied saw (missing). Six words.      |
| ✗     | `Error: bad name`                                                                                                                                                                | No rule.                                              |
| ✓     | `name "__proto__" cannot start with an underscore`                                                                                                                               | Rule, where (`name`), saw (`__proto__`), fix implied. |
| ✗     | `Error: invalid argument`                                                                                                                                                        | No where, no rule, no fix.                            |
| ✓     | `orgSlug is required`                                                                                                                                                            | Rule + where (`orgSlug`), saw (missing), implies fix. |
| ✗     | `Error: request failed`                                                                                                                                                          | No status, no hint what to check.                     |
| ✓     | `Keel API rejected the token (401); check KEEL_API_KEY`                                                                                                                          | Rule (401), where (token), fix (check env var).       |

## Validator / config / build-tool errors (verbose)

The reader is looking at a file and wants to fix the record without
re-running the tool. Give each ingredient its own words.

✗ `Error: invalid tour config`

✓ `tour.json: part 3 ("Parsing & Normalization") is missing "filename". Add a single-word lowercase filename (e.g. "parsing") to this part. One per part is required to route /<slug>/part/3 at publish time.`

Breakdown:

- **What**: `is missing "filename"`. The rule is "each part has a filename".
- **Where**: `tour.json: part 3 ("Parsing & Normalization")`. File + record + human label.
- **Saw vs. wanted**: saw = missing; wanted = a single-word lowercase filename, with `"parsing"` as a concrete model.
- **Fix**: `Add … to this part`. Imperative, specific.

The trailing `to route /<slug>/part/3 at publish time` is optional. Include a _why_ clause only when the rule is non-obvious. Skip it for rules the reader already knows (e.g. "names can't start with an underscore").

## Programmatic errors (terse, rule only)

Internal assertions and invariant checks. No end user will read them. Terse keeps the assertion readable when you skim the code.

- ✓ `assert(queue.length > 0)` with message `queue drained before worker exit`
- ✓ `pool size must be positive`
- ✗ `An unexpected error occurred while trying to acquire a connection from the pool because the pool size was not positive.` Nothing a maintainer can act on that the rule itself doesn't already say.

## Common anti-patterns

**"Invalid X" with no rule.**

- ✗ `Invalid filename 'My Part'`
- ✓ `filename 'My Part' must be [a-z]+ (lowercase, no spaces)`

**Passive voice on the fix.**

- ✗ `"filename" was missing`
- ✓ `add "filename" to part 3`

**Naming only one side of a collision.**

- ✗ `duplicate key "foo"` (which record won, which lost?)
- ✓ `duplicate key "foo" in config.json (lines 12 and 47); rename one`

**Silently auto-correcting.**

- ✗ Stripping a trailing slash from a URL and continuing. The next run will hit the same bug. Nothing learned.
- ✓ `url "https://api/" has a trailing slash; remove it`.

**Bloat that restates the rule.**

- ✗ `The value provided for "timeout" is invalid because timeouts must be positive numbers and the value you provided was not a positive number.`
- ✓ `timeout must be a positive number (saw: -5)`

## Formatting lists of values

When an error needs to show an allowed set, conflicting records, or missing
fields, use `Intl.ListFormat` rather than hand-joining values with commas:

- ✗ `--reach-ecosystems must be one of: npm, pypi, maven (saw: "foo")`. Hand-joined; breaks if the list has one or two entries.
- ✓ `` `--reach-ecosystems must be one of: ${new Intl.ListFormat('en', { type: 'disjunction' }).format(ALLOWED)} (saw: "foo")` ``
- ✗ `missing keys: filename slug title`. No separators, no grammar.
- ✓ `` `missing keys: ${new Intl.ListFormat('en', { type: 'conjunction' }).format(missing)}` `` → `"missing keys: filename, slug, and title"`

Use `type: 'disjunction'` for alternatives. Use `type: 'conjunction'` for required or missing values.

## Working with caught values

`catch (e)` binds `unknown`. Handle the value according to the required
contract. Use standard JavaScript checks unless the repository provides a
verified helper.

### Check an error value

Use `instanceof Error` when errors come from the current JavaScript realm.
When values can cross realms, use a verified cross-realm check.

### Check a Node.js error code

Check that the value is an Error and that its `code` property is a string
before comparing it with a Node.js error code such as `ENOENT`, `EACCES`,
`EBUSY`, or `EPERM`.

- ✓ `if (e instanceof Error && 'code' in e && e.code === 'ENOENT') { … }`

### Format an error message

When you wrap an error, preserve its cause:

```ts
try {
  await readConfig(path)
} catch (e) {
  throw new Error(`Failed to read ${path}`, { cause: e })
}
```

## Voice & tone

- Imperative for the fix: `rename`, `add`, `remove`, `set`.
- Present tense for the rule: `must be`, `cannot`, `is required`.
- No apology ("Sorry, …"), no blame ("You provided …"). State the rule and the fix.
- Don't end with "please". It adds no information and makes the message feel longer than it is.

## Bloat check

Before shipping a message, cross out any word that, if removed, leaves the information intact. If only rhythm or politeness disappears, drop it.

## Enforcement

`.claude/hooks/vowen/error-messages-are-thorough-at-edit/` is a Stop hook that scans code the assistant wrote in the last turn for a low-quality `throw new Error(...)` / `throw new RangeError(...)` whose whole message is a single vague word or short phrase with no field, no value, and no rule. The trivial-vague case is a message that reads only `"invalid"` or `"failed"`. Non-blocking; it flags the pattern so the message can be rewritten with the four ingredients above before the turn ends.
