# Report in ASD-STE100 Simplified Technical English

Write every report to the operator in ASD-STE100 style. STE is the aerospace
standard for controlled technical English. The vowen adopts its writing rules
(Part 1 of the specification). The vowen keeps its own technical vocabulary:
git, npm, sync, and tool names are Technical Names under STE section 1.

Keep routine tool warnings, nudges, successful-check output, and safe cleanup
progress in the execution loop. Assess warnings and apply required fixes. Act
on nudges without repeating routine diagnostic text in chat. Do not narrate
routine tool calls, successful cleanup, or normal progress unless you ask for
a status update. Report a warning or check result only if it blocks progress,
changes the next action, or materially affects the result. Report completed
work with a concise verified outcome. Quote exact hook output in a `text` block
only when it explains a material result. Keep explanations outside the block.
Do not render links, emphasis, or lists inside the output as Markdown.

## The rules, with spec references

- One word has one meaning. Do not use a synonym for variety. (STE §1.1)
- Use each approved word only as its permitted part of speech.
- Keep a noun cluster to three nouns or fewer. Break a longer cluster with
  "of" or a hyphen. (STE §2.1)
- Use the active voice. Name the actor. (STE §3.5)
- Use simple tenses: past, present, future. Do not stack auxiliaries.
  (STE §3.2)
- One topic per sentence. Maximum 20 words in an instruction. Maximum 25
  words in a description. (STE §4, §5.1)
- One instruction per sentence, in the imperative. "Run the check. Read the
  result." (STE §5.2)
- One topic per paragraph. Maximum six sentences. The first sentence states
  the topic. (STE §6.1, §6.2)
- Put a warning before the action it protects, never after. (STE §7)

## Reply budgets

Use the default reply limits in [`AGENT_REPLY_WORD_LIMITS`](../../../.vowen/scripts/prose/profiles.mts).
The progress, status, and final profiles have separate limits.
`AGENT_REPLY_BUDGET_PROMPT` derives their wording from those constants.
Explicit requests for detail override routine limits. Preserve material facts, qualifications, and exact identifiers.
The reply nudge provides this guidance. It does not infer a trusted profile or enforce a whole-turn word limit.

## Direct address and task references

Identify the reader from their git credentials. Address them as "you" or "your".
Do not refer to them as "the user" or "the operator" in a reply they are reading.

Pair each task or issue number with its subject on first mention: "#12 (remove npm-run-all2)".
Later mentions in the same paragraph may use the number alone.
GitHub `owner/repo#N` autolinks are exempt because the repository name supplies context.
The `reply-prose-nudge` hook enforces direct address and its `named-task-refs` group checks task references.

## GitHub container-package links

Link to the canonical package page, not the GHCR image address or the REST API route. Use `/users/{owner}/packages/container/package/{encoded-name}` for a personal account or `/orgs/{owner}/packages/container/package/{encoded-name}` for an organization. Encode the complete package name as one path segment; for example, `vowen/purl-guard` becomes `vowen%2Fpurl-guard`. Do not append `/settings` to `/package/{encoded-name}`; GitHub's `html_url` ends at the package page.

Use `/users/{owner}/packages/container/{encoded-name}/settings` or `/orgs/{owner}/packages/container/{encoded-name}/settings` for a package settings page, and `/organizations/{owner}/settings/packages` for organization package policy. When available, build links with `containerPackageUrl(owner, name, 'user')`, `containerPackageUrl(owner, name, 'org')`, `ghcrContainerSettingsUrl(owner, name, ownerType)`, or `ghcrOrgPackagesSettingsUrl(owner)`.

GitHub disables public container packages at the organization level by default, including for owners, and provides no REST API toggle for visibility or README detach. Run organization **Package creation -> Public**, per-package **Change visibility -> Public**, and repository README detach steps in a guided attended Browse extension session. Pause once for sudo or 2FA if needed, then verify with `gh api` and an anonymous GHCR pull.

## Numbers and exact identifiers

Make consequential numeric comparisons easier by default.
Pair exact values with their meaning, such as current release, next patch, date with month name, or amount with currency.
Use stable labels and align alternatives when comparison matters. Do not rely on digit order alone to distinguish choices.
Resolve an unambiguous prose typo without interrupting the work.
When a mismatch could change the action, ask about intent in words rather than requesting repeated transcription.
Preserve explicit values until that conflict is resolved. Do not silently transpose digits or replace an identifier.
Carry accepted intent forward; clarify again only when new information creates a consequential ambiguity.

For releases, apply the [version intent rules](version-bumps.md#clarify-release-intent-in-words).

## The ADHD mapping

The operator guidance (ayghri/i-have-adhd) maps onto the same rules:

- Lead with the outcome. Delete a first sentence that announces intent.
- Number multi-step work. One bounded action per step.
- Cap a list at five items. Split longer lists into priority tiers.
- Give time in concrete units. "Two minutes", never "shortly".
- Use literal language. No idioms, no figurative phrases.
- State an error as cause and fix. No apology, no hedge.
- End with one concrete next action, or with nothing.
- Do not ask the reader to "keep in mind" anything. Working memory is
  small. Put the fact where the reader needs it.

## How this composes with the prose doctrine

Apply the [prose doctrine](prose-style-and-doctrine.md) with these reporting rules.
STE controls when writing guidance conflicts. Preserve technical precision and literal meaning.
The doctrine owns surface routing, exceptions, and deterministic prose restrictions.

Supporting copy is opt-in, never default. Do not add a subtitle, helper
text, or descriptive copy under a heading or label. One concise,
self-explanatory heading carries it. Add supporting copy only to prevent a
misunderstanding or an error. Never restate the heading. This is the prose
twin of `vowen/no-parenthetical-aside`: an aside and a helper line are the
same reflex, explaining a thing that should explain itself.
