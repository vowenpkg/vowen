# Git operation performance

Reduce repeated subprocesses and sequential reads in commit, landing, and push flows.
Keep checks that establish candidate identity, signatures, ancestry, authority, and recovery.
Use the [performance practices](practices.md) to separate measured results from explanations.

## Measure each phase

The command below commits, lands, and pushes the selected change.
Run it only when you intend that delivery. From the Vowen root:

```sh
pnpm run git:commit --message 'docs(perf): explain git delivery measurements' template/base/universal/docs/vowen/perf/git.md --json
```

Edit vowen documentation at its canonical source in Vowen.

Record the receipt ID, source SHA, landed SHA, route, push attempts, and restoration result.
Record whether landing was a fast-forward or required a new commit on a changed base.
Compare equivalent landing paths.

| Measurement   | What to record                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| Commit        | Candidate verification, lock wait, staging, commit command, identity check, and cleanup                 |
| Landing       | Elapsed time, starting base, landing base, and number of commits                                        |
| Push          | Repository reads, ruleset checks, remote reads, signatures, property changes, transfer, and restoration |
| Whole command | Startup, setup, route selection, receipt work, and the three delivery phases                            |

Nested timers describe parts of a phase. Do not add them to the enclosing phase total.
Concurrent timer durations can overlap. Their sum does not equal elapsed time.
Report installation and hydration separately when phase timers exclude them.
Do not call delivery complete until the push succeeds and protections are restored.
Keep CI verification pending until checks succeed for the exact delivered SHA.

Targets are commit at 2.5s or less and push confirmation at 5s or less.
Reduce landing time as far as the required checks permit.
These are delivery targets, not guarantees or permission to skip checks.

## Batch Git reads

Read HEAD and its tree together with `git log -1 --format=%H%x00%T HEAD`.
Validate both object IDs before constructing the candidate.
Use the captured SHA for subsequent reads so a moving HEAD cannot change the operation's identity.
Keep the final committed parent, message, and tree checks.

Read commit IDs and parents together with `git rev-list --parents --reverse` for the captured range.
Check the exact requested order and one-parent chain before signature verification.
Reject an unexpected base, missing commit, reordered chain, or merge.
Verify every commit signature.

For a chain of N commits, batching replaces one range read plus N parent reads with one range read.
Signature verification still requires N calls.
Reuse the validated chain within the operation instead of listing it again for deferred landing.
Preserve object resolution, the landing lock, and final reference checks.

## Overlap independent push reads

A fresh repository GET and a branch-independent ruleset-list GET can start together.
Wait for both reads to settle before proceeding, including when one fails.
Use `Promise.allSettled` when both operations must finish before returning an error.

Reuse the ruleset list only within that push operation.
Continue to fetch managed ruleset details and effective rules for the exact destination branch.
Validate the repository, current admin authority, source SHA, and destination before changing remote state.
Do not reuse authorization or protection results from an earlier delivery.

Read the recovery journal before starting this optimization.
A pending recovery uses the recovery path before a new push can proceed.
Keep restoration readback and its durable receipt on the completion path.
Check `pushAttempts` when comparing timings. A retry is a different workload.

## Recorded delivery example

The delivery journal records before-and-after timings for this change.
It preserves the measurements, receipt IDs, source commits, and limits of the comparison.

## Choose the next change

Measure the largest remaining phase before editing it.
Separate Git subprocess startup, signing, hooks, locks, network transfer, and recovery work.
Do not infer which part dominates from the enclosing commit or push timer alone.

Move cleanup and quality checks to a follow-up only when the delivery contract permits it.
Bind each follow-up to the delivered SHA and retain its pending status until completion.
Keep signing, candidate checks, authority checks, and protection restoration within the delivery operation.
