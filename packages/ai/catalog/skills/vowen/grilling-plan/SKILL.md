---
name: grilling-plan
description: Review a plan for material unresolved decisions before implementation, especially for shared vowen resources.
model: claude-sonnet-5
effort: medium
metadata:
  internal: true
---

# grilling-plan

Review the plan against the request, repository conventions, and implementation constraints.
Resolve questions from available evidence before asking for input.

## 1. Check existing decisions

Read the files needed to assess the proposed change. For a new hook, lint rule,
check, skill, or agent, inspect the existing enforcement inventory:

```sh
node .vowen/scripts/codify-scan/inventory.mts
```

Extend an existing mechanism when it meets the need. Carry prior decisions and
authorization forward. Do not ask questions that the request or repository already answers.

## 2. Resolve material gaps

Ask about unresolved choices that affect correctness, public behavior, shared
interfaces, scope, or changes that are difficult to reverse.
Give a recommended answer and its reason. Resolve dependent decisions in order.

Use repository conventions and stated assumptions for routine, reversible choices.
Continue independent work while a required answer is pending.
Stop asking when the remaining choices do not materially change the plan.

## 3. Complete the plan

Preserve the vowen plan review requirements:

- Numbered steps name the files, rules, and verification they affect.
- Shared names and schemas are settled before they sync.
- Request a second opinion for changes to vowen-shared resources, including
  `CLAUDE.md`, `template/`, `.claude/hooks/`, and `_shared/`.

Record the plan at `.claude/plans/<name>.md` with its assumptions and material decisions.
Resolve blocking review findings, then continue the authorized implementation.
