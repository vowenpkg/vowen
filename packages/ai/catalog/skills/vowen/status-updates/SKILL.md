---
name: status-updates
description: Prepare linked work status updates.
user-invocable: true
allowed-tools: Read, Write, Edit, Bash(node .vowen/scripts/notion/planning/update.mts:*), Bash(node .vowen/scripts/notion/standup/update.mts:*), Bash(pnpm run notion:planning:update:*), Bash(pnpm run notion:standup:update:*), Bash(gh:*)
model: claude-haiku-4-5
effort: low
context: fork
metadata:
  internal: true
---

# Status updates

Prepare the requested person's status update from current Linear and GitHub
evidence. Keep each person's section separate. Resolve the active person's
Notion section from the current Git identity and the page's section headings;
do not hardcode a name in generated content. Every work item links to its
Linear issue, with related PRs nested below it as clickable links.

## Gather once

1. Read the active Git identity with `git config user.name` and
   `git config user.email`. Match it to the corresponding Notion section; do
   not assume the current terminal directory's owner or hardcode a person's
   name in generated content.
2. Confirm the destination document and its section from the user's request.
3. Read the person's favorite Linear issues in one query. Capture identifier,
   title, current status, cycle, project, assignee, and URL. Do not infer status
   from an older report or move an issue to match a PR.
4. For issues with active PR work, resolve all linked PRs together. Use `gh`
   to confirm each PR's state, draft flag, review decision, and check summary.
   Do not describe an open PR as `In Review` unless review is requested or it
   has a submitted review; use `open` when that is the verified state.
5. Include only changed or decision-relevant work since the previous update.
   Group child PRs under the correct issue when that keeps the update shorter.
   Keep blockers explicit and name the blocking issue.
6. Do not include another person's work or Native CLI items owned by another
   agent. Do not change Linear status as part of writing a report.

## Format and edit

Generate the formatted update from a temporary JSON input and update only the active user's section.

<details><summary><b>Payload shape, layout rules, and Notion MCP editing</b></summary>

Build a temporary JSON input for the Notion update scripts with this shape:

```json
{
  "items": [
    {
      "issue": "SURF-1024",
      "status": "In Progress",
      "summary": "Started OAuth/OIDC OpenAPI examples.",
      "pullRequests": [{ "repository": "example-org/depscan", "number": 28018 }]
    },
    {
      "status": "In Review",
      "summary": "Passkey verification; CI is green and review is requested.",
      "issue": "SURF-1974",
      "pullRequests": [{ "repository": "example-org/depscan", "number": 27742 }]
    }
  ]
}
```

Run `node .vowen/scripts/notion/standup/update.mts --input <path> --format notion`
for the standup, or `node .vowen/scripts/notion/planning/update.mts --input <path> --format notion`
for the planning document, adding `--person <resolved-user-url>`. Use the package script when the repository registers
a wrapper. Use `--format markdown` for Markdown links. Do not hand-type issue
or PR URLs.

The standup layout has `In Progress`, `In Review`, and `Todo` sections. The
planning layout has exactly two top-level sections: `Status` (with current
`In Progress` and `In Review` work) and `Plan for the week` (Todo items only).
Do not copy in-progress or in-review work into the weekly plan.

Both planning sections must contain a parent bullet with the active user's
native Notion mention. Put issue bullets directly under that parent and PR
bullets under their issue. Do not use a person heading, a separate status
heading, or unindented issue bullets. Resolve `--person` from the active Git
identity through Notion user lookup; never hardcode a person's name or UUID.
Inspect the generated hierarchy before writing. Preserve the existing parent
mention when pasting child items through the browser; HTML paste alone does
not guarantee creation of a native user mention.

For a page with named user-mention list items, save the complete fetched page
text and resolve the person's Notion user URL. Prepare targeted MCP arguments:

```sh
pnpm run notion:planning:update --input <items.json> --format update-json \
  --page-snapshot <page.txt> --page-id <page-uuid> --person <user-url>
```

Pass the resulting object to Notion `update_page`. The formatter preserves
other people's blocks and separates Status from the weekly Todo list. It
rejects missing or duplicate sections, ambiguous identities, and protected
child content. Empty status groups are omitted. `--format notion` emits HTML
for browser paste, not Notion MCP Markdown.

If Notion rejects text copied from its own fetch response, refresh once and
check the exact match. A mismatch between read and write serialization is an
external failure; do not replace the whole page or retry guessed mention tags.
Keep the generated draft and use an authenticated browser for the same two
named sections when available.
Do not work around a matcher error by adding a person heading below the meeting
heading. The parent-bullet structure is required for both Status and Plan for
the week. If the user has manually fixed the page, leave that page unchanged
and apply requested formatter fixes only to future updates.

Edit only the named person's placeholder or section. Prefer the Notion MCP's
targeted content update when it preserves surrounding blocks. If only the
browser is available, paste the generated `notion` HTML into the person's
placeholder with HTML paste so headings, bullets, and short clickable labels
are created together. Replace only that person's old child blocks when
updating an existing section. Never replace the whole page. Preserve the
planning document's distinct `Status` and `Plan for the week` sections. Read
back only the edited section when needed; do not re-fetch or re-audit the whole
page.

</details>

## Writing rules

- Use one concise line per work item, with status, result, and next step.
- Planning Status reports verified progress since the previous update: lead
  with what merged, which PR opened, or the concrete result, and link the PR.
  Do not substitute a list of release acceptance criteria or future actions.
  If no merge or open-PR evidence was checked, do not imply those events.
- Plan for the week states intended outcomes and next actions for Todo work.
  Keep blockers brief and linked; separate them from completed progress.
- Nest related PR links under their Linear issue; avoid bare PR numbers.
- Separate Linear status from PR status. A PR can be in review while its
  broader Linear issue stays In Progress.
- Say `checks pass` only when current check results confirm it.
- Omit empty sections unless the user asks for all three headings.
- Preserve collaborators' sections and comments.
