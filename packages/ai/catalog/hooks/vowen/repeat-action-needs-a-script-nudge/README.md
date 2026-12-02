# repeat-action-needs-a-script-nudge

The vowen [code-first-then-ai](../../../../../template/base/universal/docs/vowen/agents.md/code-first-then-ai.md)
doctrine: when the operator repeats a manual action three times in quick
succession, nudge them toward wrapping it in a vowen script. A repeated manual
step is a script waiting to be born - the nudge fires before muscle memory
hardens into undocumented lore.

## How it works

The hook inspects the last N tool calls from the current session. When the same
non-trivial tool call pattern repeats at least three times within a short
window, the hook posts a one-line nudge naming the pattern and suggesting a
script name.

## Configuration

No configuration. The hook uses a fixed repeat threshold and window.

## When it fires

- **Event:** PostToolUse
- **Surface:** every repo
