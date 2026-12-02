# code-is-law-route-nudge

Confidence-gated `UserPromptSubmit` hook that queries `data/actions-registry.generated.json` via `routeIntentWithScores` and surfaces a non-blocking nudge only when a script or task matches with high confidence (`score >= 45`).

Disable with `VOWEN_ROUTE_NUDGE=off`.
