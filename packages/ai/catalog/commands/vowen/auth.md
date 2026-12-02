---
description: Flip ~/.claude/settings.json between the vowen balancer route and the claude.ai login with connectors. Args - connectors | balancer | status.
---

Run the auth-route toggle for `$ARGUMENTS` and report what changed.

`$ARGUMENTS` is one of `connectors`, `balancer`, or `status` (default `status`).

## Process

1.  Run the toggle:

        node .vowen/scripts/ai/balancer/auth.mts $ARGUMENTS

2.  Print the script's output verbatim, then remind the operator of the one
    thing the command cannot do: the change takes effect on the NEXT launch, so
    they must QUIT Claude Code fully (every window - a new tab reuses the cached
    settings) and reopen. A live session cannot pick up the change.

## What each route does

- **`connectors`** - strips the balancer's `apiKeyHelper`, base URL, and model
  aliases and sets `AI_BALANCER_ENABLED=0`, so the claude.ai login and the
  organization's connectors load. Backs up to `settings.json.vowen.bak` first.
- **`balancer`** - merges the balancer keys back from `.vowen.bak` and sets
  `AI_BALANCER_ENABLED=1`, so routing resumes. Only the balancer keys are
  restored, so a model, hook, or permission changed on the login survives.
- **`status`** - reports which auth route settings.json currently reflects,
  read-only.

## Rules

- The two routes cannot coexist: connectors need the claude.ai login with no
  competing auth source, and the balancer IS one. This is a GLOBAL user-settings
  edit, so it moves every repo at once; a repo whose own `.claude/settings.json`
  commits an `apiKeyHelper` keeps connectors off regardless.
- Never edit the settings file by hand to toggle - the script owns the backup
  and the merge, and a hand edit paves the `.vowen.bak` reference.

## Example call sites

    /auth status
    /auth connectors
    /auth balancer
