# Claude statusline

Install the vowen statusline with Claude Code 2.1.289 or later:

```sh
claude plugin marketplace add ./.claude/plugins/vowen-statusline/marketplace
claude plugin install vowen-statusline@socket-vowen-local --scope user
```

The statusline shows the current model, context usage, and local spend snapshot under the prompt. It reads the snapshot from disk and makes no network requests. Missing snapshots and unsupported usage values produce a session-only display.
