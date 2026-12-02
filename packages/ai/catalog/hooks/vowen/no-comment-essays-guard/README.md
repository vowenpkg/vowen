# no-comment-essays-guard

`PreToolUse(Edit|MultiEdit|Write)` hook. Blocks a delta that adds:

1. **An over-long comment run** - more than two consecutive prose lines inside one comment.
2. **A banner** - a rule of `===` / `---` / `***` characters used as a section divider.
3. **A narration tell** - a labelled restatement of the next line, numbered-step narration, or change-description prose that belongs in the commit message.

Comments default to zero. Code says what and how; a comment earns its place only as a why the reader cannot infer, in one or two lines. An essay above a small change is the PR description in the wrong file - `git blame` and `git log` already reach the real one.

## What resets a run

A run counts only prose. These lines reset it, so a long JSDoc block with tags does not read as an essay:

- a lint or type directive (`oxlint-disable`, `@ts-expect-error`, `c8 ignore`)
- a license or `@generated` marker
- a JSDoc tag line (`@param`, `@returns`)
- a block delimiter (`/*`, `*/`, a bare `*`)
- a blank line

## Exemptions

Test files are skipped entirely - fixtures legitimately carry prose, and a spec that documents a scenario is not slop.

Detection walks comment tokens through the shared AST helper, so a string literal containing `NOTE:` or a URL full of dashes never trips it.

## Relationship to no-meta-comments-guard

That hook owns comment **content**: a comment that references the current task, or narrates code that was deleted. This one owns **shape**: how long a run is, and the tells that mark narration regardless of topic. A comment can trip both, and the two messages are written to complement rather than repeat.

## No bypass

There is no phrase for this one: an essay is never the right answer, so the way past the verdict is to cut the comment to its non-obvious why and move the detail into the doc it links. A vendored upstream header is already exempt by content - the directive pattern matches `copyright`, `licen[cs]e`, `@generated` and `DO NOT EDIT`, so a preserved header never reaches the prose test.
