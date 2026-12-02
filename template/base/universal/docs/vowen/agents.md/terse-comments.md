# Terse comments - zero by default

The default number of comments in a change is **zero**. Code tells you what and how; a comment exists only to tell you a why the reader cannot infer. If you feel the urge to explain what the code does, fix the code - rename, split, add a type - rather than annotate it.

## The delete test

Before writing any comment, ask whether a reviewer would delete it. If removing it loses nothing the code, the commit message, or the PR description already says, do not write it. That is the standard the review applies.

## What earns a comment

Only a non-obvious **why**, in one or two lines:

- An external constraint or quirk - an API bug, a platform behavior, a protocol requirement - with a link where one exists.
- An invariant or ordering requirement the types cannot carry.
- A trade-off: why the obvious approach was rejected.

If the why fits in a name or a type, put it there instead.

## Hard limits

- One terse line is the default; two wrapped lines is the cap. Paragraphs and essays are never acceptable.
- Applies to every language the vowen writes: TypeScript, jsonnet, terraform, YAML, SQL, shell. Config and infra files are not exempt.
- Never narrate. No comment that restates the next lines in English.
- Never paste investigation findings, cost figures, incident timelines, or PR-summary prose into a source file. That context belongs in the commit message and the PR description, where `git blame` and `git log` already reach it. A short pointer to a PR is the most that may sit inline.
- No section-header comments, no changelog comments, no labelled restatements of the code.
- Never restate a value that lives in metadata, a named constant, or config - a threshold, a buffer percentage, a version, a byte cap. The declaration is the source of truth and it moves; the comment does not, so it becomes a confident lie. Name the constant instead and let a reader follow it.

## What this is not

- **Not a ban.** A why the code depends on is welcome and expected - write it, tersely.
- **Not licence to strip good existing comments.** Leave terse why-comments you did not write alone unless your change makes them wrong. Replacing an existing bloated essay with one terse line, or with nothing, is fine.
- **Not a rule about docstrings.** A docstring on a public API surface follows the neighbouring code's convention.

## Enforcement

`no-comment-essays-guard` denies an Edit/Write whose delta adds a comment run longer than two lines, a banner, or a narration tell. The edit is rejected outright, so rewrite with at most a terse why. See `hook-registry.md` for the entry, and the hook's own README for what resets a run and what is exempt.

`no-meta-comments-guard` covers the neighbouring case: a comment whose **content** references the current task or describes deleted code.

## Example

```typescript
// Ten lines of investigation findings, cost figures and rollout plans above a
// two-line change is the PR description, not a comment.

// Vendor API returns 200 with an empty body when rate limited; treat it as a
// retryable failure.
if (response.body.length === 0) {
  throw new RetryableError('empty-body rate limit')
}
```
