# Prose style and doctrine

This document owns vowen writing policy and surface routing.
Follow [STE](reporting-in-ste100.md) when writing guidance conflicts.
Use literal language. Preserve technical precision instead of varying words or sentence rhythm for effect.
The [prose skill](../../../.claude/skills/vowen/prose/SKILL.md) provides the editing procedure.

## Surface routing

| Surface                                                                      | Mode           |
| ---------------------------------------------------------------------------- | -------------- |
| PR description/comment, issue body/comment, Linear, commit body, chat report | Conversational |
| `docs/**`, `README.md`, `CHANGELOG.md`, release notes, API reference         | Documentation  |
| sync commits, bot output                                                     | Exempt         |

## Documentation placement and readability

- **No free-floating docs.** Aside from standard root/community filenames
  (`README.md`, `SECURITY.md`, `LICENSE` / `LICENSE.md`, `CONTRIBUTING.md`,
  `CHANGELOG.md`, `CODE_OF_CONDUCT.md`, `AGENTS.md`, `CLAUDE.md`, `ATTRIBUTION.md`),
  every markdown document must live in a `docs/`, `agents/`, or `skills/` directory.
  Keep `.vowen/` free of markdown documents (only the git-tracked empty-dir
  sentinel `.vowen/scripts/setup/disabled-ca-dir/README.md` is exempt).
- **3rd–6th grade reading level + Google developer style.** Write user-facing
  guides at Flesch-Kincaid grade level `<= 6.9` with sentences `<= 28` words,
  following `developers.google.com/style`: active voice, present tense, direct
  second-person ("you"), plain English (no Latin abbreviations such as `e.g.`,
  `i.e.`, `etc.`, no minimizing words such as `simply`, `easily`, `obviously`,
  `just run`, no `let's`, no bare `here` links).
- **Automated gate.** Run `node .vowen/scripts/repository/commands.mts check:docs`
  to enforce placement, relative links, reading level, and prose style.

Edit human-facing API-reference prose without changing technical meaning.
Preserve code, structured data, transcripts, and direct quotations verbatim.
Code comments have separate lint rules. sync commits and generated bot output are exempt from this editing procedure.
These editing exceptions do not bypass repository checks, including the markdown em-dash check.

Mode picks the VOICE. It does not pick the SHAPE, which varies per surface: a
`<details>` fold is right on GitHub and dead markup in Linear, and `**bold**`
posts as literal asterisks in Slack. The per-surface registry is code -
`.vowen/scripts/prose/outbound-surfaces.mts` (`OUTBOUND_SURFACES`,
`OUTBOUND_SURFACE_PROMPT`, `surfaceForTool`) - and it carries what each surface
renders, what to avoid there, a word budget, and the fix affordance.

**The fix affordance is the part that changes behavior.** Where a surface can
apply a patch, offer the patch:

| Affordance          | Surfaces                                     | How a fix is offered                            |
| ------------------- | -------------------------------------------- | ----------------------------------------------- |
| `native-suggestion` | GitHub PR inline review comment              | A ```suggestion block, committable in one click |
| `prose-suggestion`  | GitHub PR summary/body, GitHub issue, Linear | The `Suggestion 💡:` label                      |
| `prose-only`        | Slack, Notion comment, commit body           | One sentence; the surface renders little else   |

So `Suggestion 💡:` is the fallback for surfaces with no commit-a-patch
affordance, not the default everywhere. Describing in prose a change the reader
could have committed in one click is strictly worse for them. The GitHub rows
are verified. The Slack, Linear, and Notion rows encode documented product
behavior this repo cannot check, and say so in the module.

## Sentence joins

Prefer separate sentences over semicolon joins. Use a period or a natural
conjunction when joining complete thoughts. This is a style preference.
Preserve code, quoted text, and required syntax.

## Repository policy terms

Call repository controls settings, checks, requirements, or rules.
Do not call them `settings laws` or `tooling laws`.
The shared jargon matcher feeds `anti-prose-guard` and `vowen/no-prose-jargon`.
Literal legal and scientific meanings, code identifiers, and file paths remain valid.

## Software names

Use code spans for bare library and tool names in prose, such as `rustls` and `rolldown`.
The shared `.claude/hooks/vowen/_shared/known-names.mts` dictionary supplies names to `prose-code-format-nudge`.

## Package comparisons

In package comparisons, use exact package spelling in inline code for both
your library and competitors: `nwsapi` and `@asamuzakjp/dom-selector`. Do not
reserve branding for the favored library. Keep versions outside code spans
unless they form a package spec. Graphic and project titles may retain
branded capitalization. Apply this in both prose modes.

## Numbers and units

Attach abbreviated units directly to numbers in both prose modes: `20ms`,
`40px`, and `1.5MB`. Keep a space with spelled-out units, such as
`20 milliseconds`. Preserve direct quotes and code verbatim.

## Conversational mode rules

- **Lead with the point.** First sentence = the decision, finding, or answer.
  No preamble, no "Thanks for the report", no restating the task.
- **Default to 1-3 sentences.** A comment that could be one line should be one
  line. Cut anything the reader already knows.
- **Show the receipt.** Every technical claim needs evidence from this session:
  a commit SHA, a `file:line` reference, a benchmark line. Never assert
  "faster/works/fixed" without a tool call that produced the result.
- **Code beats prose** when the answer is code - paste the snippet, not a
  paragraph about it.
- **Ask when collaborating.** "What do you think?" pulls people in. Credit good
  work plainly.
- **Make upstream requests collaborative.** State the desired outcome and why it
  helps users. Present implementation ideas as options. Avoid wording that
  claims authority over another maintainer's project, such as "I expect the
  following behavior."
- **Write like a decisive, generous maintainer.** State the proposal or answer,
  name the concrete reason, then give a next action when needed. For a breaking or
  architectural decision, name the migration path and ask focused stakeholders
  when their code or users are affected.
- **Keep directness readable.** Write complete sentences. Explain the
  non-obvious mechanism before requesting a change, at a junior-developer level.
  Cite the code, a small snippet, or a link rather than relying on jargon.
- **No structure for its own sake.** Don't impose Summary/Changes/Testing headers
  on a PR a sentence describes. Use a list only when N parallel items genuinely
  exist.
- **The maintainer's own voice is in scope.** When the agent writes AS the
  primary author - a PR/issue comment, a Linear update, or any prose posted on
  their behalf - the anti-patterns below (especially honesty framing) apply to
  that voice too. Writing in someone's voice is no license to add filler they
  would not.

## Anti-patterns (both modes)

Blocked by `anti-prose-guard` on doc writes; flagged by
`convo-prose-nudge` on `gh pr/issue` commands:

<details>
<summary><b>The banned patterns</b> - throat-clearers, closing filler, hedge-stacking, em-dashes, contrast pairs, self-vouching framing, mannered prose, and the AI-slop tells</summary>

- Throat-clearers: "I've gone ahead and…", "Let me…", "In this PR, I…",
  "I took a look and…"
- Closing filler: "Let me know if you have any questions!", "Hope this helps!",
  trailing summary restating the opening.
- Hedge-stacking: "essentially", "fundamentally", "simply", "just", "basically".
- Em-dashes, every one of them. Not "no chains", none at all: one U+2014 on an
  outbound surface already reads as an agent tell. The fix is mechanical, so it
  stays reviewable: replace the em-dash with a plain hyphen and leave the
  spacing alone, so `—` becomes `-`. A dash inside a code span or a fenced
  block is exempt, because there it is quoted code rather than prose. Gated by
  `.vowen/scripts/check/prose-em-dashes-are-absent.mts`, whose `--fix` applies
  the swap. Every tracked markdown file gates: the corpus is clean, so one dash
  fails the run.
- "not X, it's Y" contrast pairs - state the positive directly.
- Honesty framing: the bare word ("honest", "honestly", "honesty"), "in all
  honesty", "to be honest", "if I'm honest", "Frankly," - just state the claim.
  Claiming honesty implies the rest is not. This is a CATEGORICAL ban, not a
  heuristic: one matcher (`.claude/hooks/vowen/_shared/honesty-framing.mts`) backs all three
  enforcers, so the rule fires the same on chat, `gh` bodies, and doc writes.
  See the [hook guidance](../../../.claude/hooks/vowen/anti-prose-guard/README.md) for document bypasses. Reply checks have no bypass.
- Figurative language and idioms. Replace metaphor with the literal claim.
  Write "this check found two retry failures", not "this check earns its keep".
  Semantic review catches these cases. A word matcher cannot determine meaning.
- Unnecessary adverbs. Remove an adverb when it adds no meaning. Preserve an
  adverb that changes a technical requirement or observation.
- AI-slop tells (ornamental words like delve/tapestry, importance puffery,
  weasel attribution, colon reveals, faux-insight, summary-recap): the shared
  `.claude/hooks/vowen/_shared/ai-slop-patterns.mts` matcher backs all three enforcers, the same
  DRY model as the honesty matcher. The full banned-word + pattern set with
  fixes lives in the prose skill's `.claude/skills/vowen/prose/references/phrases.md`; run human-facing
  prose through it.

</details>

## Larger GitHub bodies

When a PR needs multiple folds, introduce the problem and resulting behavior in complete sentences.
State deployment status in a bold paragraph when it affects the review.
Group folds by deployment, design, branch history when relevant, and validation, in that order.
Preserve bot-owned sections such as `CURSOR_SUMMARY`.
Use at most one GitHub alert per body. Use task lists for actionable follow-ups and links for source evidence.
Use a fold for extended supporting material instead of accumulating footnotes.

## Operating doctrine

- **Decide fast and state the reason + reversal condition.** Don't survey options.
  Decide, name why, name what would change it, move.
- **Use `<details>` only when GitHub prose has supporting evidence, alternatives,
  migration notes, or a multi-item plan.** Keep the decision outside the fold and
  use a specific summary. A one-line or 1-3 sentence reply stays flat.
- **Four rules govern the inside of a fold** - `.vowen/scripts/prose/pr-body-law.mts`
  states them as data (`PR_BODY_LAW`, `PR_BODY_LAW_PROMPT`) and `prBodySmells()`
  reports the shapes advisorily:
  - **The summary carries the claim.** Short bold noun phrase, a spaced plain
    dash, specific finding, so the reader decides whether to expand without
    expanding. `What changed` fails; `The change - one home per case, plus the
    vars that outrank it` passes. The separator is `-` and nothing else, the
    one spelling the corpus converges on: a colon reads as a label and an
    em dash is banned outright by the rule above. `CLAIM_SEPARATOR_RE` still
    accepts the older spellings on read, so nothing already written breaks.
  - **Open with the takeaway, then support it.** Lead-with-the-point, one level
    down. A fold opening on a list or a code fence leaves the reader to assemble
    the point.
  - **Enumerable facts are a table.** Three or more parallel items with a shared
    shape get two columns (`variable | what leaks without it`); each row then has
    room for its own caveat. Seven of them in a paragraph is unreadable.
  - **Status sections use labeled lines.** **Ran** / **Did not run** /
    **Trade-off** / **CI is unaffected**, so a reviewer asking only "did they
    actually test this" finds it instantly.
- **Report meaningful progress.** Give results, elapsed inactivity, or changes since the previous update. A bare "still running" adds no information.
- **Verify before claiming.** Subagent output counts and file lists are leads, not
  facts - grep/read before relaying.
- **Complete the assigned task.** Record unrelated findings. Ask before working
  on them. Continue the assigned work.
- **A standard that isn't executable is policy on paper.** A correction heard once
  → promote to a hook, lint rule, or check script.
- **Default to the high-bar invariant when unsure.** Quality is the baseline.

## Output styles

The `Vowen` output style loads this doctrine and the STE reporting rules.
It sets `keep-coding-instructions: true` to preserve coding instructions.
Its file is `.claude/output-styles/vowen.md`. It references policy instead of repeating it.

## Enforcement

| Layer                                             | What                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Vowen` output style                              | Conversational mode on every chat reply                                                                                                                                                                                                                                                                                                                       |
| `anti-prose-guard`                                | Blocks doc/CHANGELOG/README writes with AI tells, including the framing-word ban from Anti-patterns above                                                                                                                                                                                                                                                     |
| `convo-prose-nudge`                               | Nudges `gh pr/issue` body commands with AI scaffolding                                                                                                                                                                                                                                                                                                        |
| `changelog-entry-shape-nudge`                     | Nudges a `CHANGELOG.md` entry bullet that links no detail into a `docs/{vowen,repo}/agents.md/` topic doc                                                                                                                                                                                                                                                     |
| `no-description-aside-guard`                      | Blocks a package manifest `description` field ending in a listy parenthetical aside                                                                                                                                                                                                                                                                           |
| `prose-code-format-nudge`                         | Nudges a bare software identifier in prose (e.g. `rustls`) that should be a code span                                                                                                                                                                                                                                                                         |
| `.vowen/scripts/prose/pr-body-law.mts`            | The four in-fold rules as importable data, plus `prBodySmells()` - `pr-body-style-guard` appends its findings as an advisory addendum on a `gh pr`/`gh issue create`/`edit` verdict; still never the sole reason for a block, since these heuristics need more real-body evidence first                                                                       |
| `.vowen/scripts/prose/review-comment-law.mts`     | The review-comment law (inline AND top-level), as importable data plus `REVIEW_COMMENT_LAW_PROMPT`. `pr-comment-brevity-guard` BLOCKS on the three calibrated rules (`terse-prose`, `brief-summary-intro`, `clean-bill-of-health`) via `inlineBrevitySmell`/`summaryIntroSmell`; `pr-comment-shape-nudge` and the rest of `reviewCommentSmells` stay advisory |
| `prose` skill                                     | Applies both modes when drafting/editing any human-facing text                                                                                                                                                                                                                                                                                                |
| `.claude/rules/vowen/prose-style-and-doctrine.md` | Compact reference for the skill + rule docs                                                                                                                                                                                                                                                                                                                   |

See also: `.claude/skills/vowen/prose/SKILL.md`,
`.claude/skills/vowen/prose/references/conversational.md`.
