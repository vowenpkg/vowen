# active-edits-ledger

The PostToolUse hook records edit observations for coordination. It handles
`Edit`, `NotebookEdit`, and `Write` calls and never blocks the tool call.

Each entry stores a normalized absolute path and its observation time.
The actor key uses the first 16 hexadecimal characters of a SHA-256 hash of
the supplied transcript path. The recorder does not read transcript contents.
Calls with the same transcript path share a ledger, including child calls
that report their parent session's path.

The ledger also stores the hook process ID and transcript basename.
These values describe the observation. They do not establish file ownership
or grant permission to edit, stage, or land work. Worktree ownership checks
use the worktree's owner metadata.

The hook writes runtime state under
`<checkout>/.cache/vowen/socket-active-edits/`.
It removes entries older than the 15-minute retention period.
Missing paths, missing actor identity, and recorder failures leave the tool
call unblocked.
