# uncommitted-sweep-nudge

PostToolUse nudge that counts eligible uncommitted paths in the current checkout. At the configured threshold, it prompts the agent to validate and land a small chunk before continuing.

The count comes from Git state. It does not infer file ownership from transcript history. The nudge is informational and does not block or mutate files.
