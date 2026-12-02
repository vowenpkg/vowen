# Worktree sweep

Queues a detached maintenance worker when a session starts or ends and after a Git merge or cherry-pick.
The worker has a sixty-second limit and records its result in the common Git directory.
Successful cleanup stays silent. Cleanup errors do not block the session.

The shared engine preserves dirty, active, locked, primary, and unverified worktrees.
Only verified content containment permits removal. The sweep never deletes branches.
Visit sweeps share a six-hour stamp and a lock under the repository Git directory.
Failed or incomplete sweeps remain eligible for the next visit.
Active or recently edited sources receive another check on the first visit after five minutes.
Landing sweeps bypass the visit stamp and verify the current local target branch.
