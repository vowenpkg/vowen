---
name: spend
description: Check remaining account quota and vowen AI spend using the active harness and its signed-in account.
user-invocable: true
model: claude-haiku-4-5
effort: low
metadata:
  internal: true
---

# Spend

Identify the current harness before interpreting usage. In Codex, call
`spend_usage` with `harness: "codex"`, or run
`pnpm run spend-usage --harness codex`. In Claude, select `claude`.
Pass the harness explicitly through a shared MCP server; its environment may
belong to a different client. Unknown context must remain unknown.

Codex reports use the existing signed-in account through
`account/rateLimits/read`. Report the live timestamp, applicable limit bucket,
remaining percentage, window, reset time, and credit balance. Preserve separate
model buckets. A failed API request means unavailable; do not substitute a
cached rollout or another provider's account. Do not read or print auth tokens.

The passive statusline can show a cached rollout. It is labeled cached and
does not establish current allowance. Ledger totals describe recorded vowen
requests, not all Codex consumption. Credits, quota percentages, dollars, and
tokens are different units. Do not promise a task fits a quota by converting
between them without measured consumption evidence.

`spend-report` and `spend-forecast` accept the same `--harness` selector.
Codex reports show account quota. Forecasts do not convert that quota into
Claude dollar allowances. Use `--harness claude` for a Claude dollar forecast.
