# Concise tool output

Keep command output concise so useful results stay readable in the conversation.

- Summarize command results instead of pasting raw output.
- Never print unbounded logs, full process command lines, or large search results.
- Extract only the relevant lines and show at most 20 by default. Raise the limit only when the task needs more detail.
- For long-running or noisy commands, redirect output to a log file. Report the log path, exit status, and a short summary; show only a small, relevant excerpt when needed.
- Filter before displaying. For example, truncate long lines and select error context rather than printing compiler invocations or entire matching log records.
- Preserve enough evidence to explain the result, including failures. Do not hide a failure just to keep output short.

This applies to tool output shown to the user as well as output collected during investigation. A large tool response can overwhelm the conversation even when it is not repeated in the final reply.

Hook blocks should identify the attempted action, state the guard's reason, and include its exact bypass phrase when one exists. Keep the message to the shortest useful explanation; never replace it with a generic “blocked” message. Cross-CLI adapters show guard details on blocks. For native hook diagnostics, set `VOWEN_HOOK_VERBOSE_BLOCKS=1`. Notices should contain the useful reminder alone; do not append instructions about how the assistant should talk about the notice.
