---
description: Repair and verify CI through the fix umbrella.
argument-hint: '[--branch <branch>] [--deliver] [--dry-run]'
---

Invoke the [fix skill](../../skills/vowen/fix/SKILL.md).
Run `pnpm run ci:fix --json $ARGUMENTS` from the repository root.
Registered scripts perform all repairs and verification.
Report unsupported findings from the receipt without editing source in this command.
