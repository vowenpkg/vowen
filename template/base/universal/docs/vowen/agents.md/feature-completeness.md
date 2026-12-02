---
enforcement: hook + check + human-review
---

# Feature Completeness

## Required background verification

Implementation includes focused regression tests. Do not ask for separate permission to add or run those tests.
Run verification as a background task through the registered runner. Keep landing, pushing, and release preparation moving in the foreground.
Keep requested feature work in the foreground. Assign test-failure diagnosis, fixes, and reruns to a background task with named paths and a clear completion condition.
Use a separate worktree or disjoint files so repairs do not race feature edits. Retain the task handle and inspect its result.
Bring a repair into the foreground only when it directly blocks the requested action. Continue independent feature work while it runs.
Bind each required follow-up to the exact candidate SHA and retain it until verified or explicitly superseded by verified descendant coverage.
Never report pending tests as passed. Repair failures in scoped follow-up commits.
Required merge checks and staged artifact verification remain prerequisites for those writes.

**Why:** background repairs keep feature work moving while preserving responsibility for test failures.

A feature is not done until it ships with full enforcement and verification.

## Completeness Checklist

Every feature must include:

1. **Code-as-law check script** (`.vowen/scripts/check/<feature>.mts`)
   - Verifies configuration is correct
   - Verifies wiring is in place (imports, function calls)
   - Runs in preflight and CI

2. **Unit tests** (`test/repo/unit/<feature>.test.mts`)
   - Test each function in isolation
   - Cover happy path and error cases
   - Test edge cases and boundary conditions

3. **Integration tests**
   - Test component interactions
   - Test the wiring between modules
   - Verify data flows correctly through the system

4. **E2E tests**
   - Simulate real user scenarios
   - Test the full request/response flow
   - Verify the feature works end-to-end

5. **Preflight integration**
   - Add check script to `preflight.mts` STAGES array
   - Record required verification before push and run it in the background
   - Keep write prerequisites synchronous when the operation requires them

## Enforcement

The `feature-incomplete-guard` hook blocks commits that add new exports without corresponding:

- A check script that verifies the wiring
- Test coverage for the new code

## Examples

### Training Model Gating (Reference Implementation)

```text
.vowen/scripts/ai/model/training-policy.mts   # Core logic
.vowen/scripts/github/repo-visibility.mts         # Supporting module
.vowen/scripts/fs/path-to-repo.mts            # Supporting module
.vowen/scripts/check/training-models-respect-visibility.mts  # Code-as-law
.vowen/scripts/preflight.mts                       # Wired into preflight
test/repo/unit/model-training-policy.test.mts     # Unit tests
test/repo/unit/repo-visibility.test.mts           # Unit tests
test/repo/unit/training-model-gating.test.mts     # Integration + e2e tests
```

The check script verifies:

- MODELS_THAT_TRAIN set is populated
- modelTrainsOnData() function works
- filterLadderForTrainingPolicy() filters correctly
- Roster exists and has expected entries
- Visibility lookup works
- proxy.mts imports required functions
- proxy.mts calls extractFilePathsFromRequest()
- proxy.mts calls recordFileAccesses()
- proxy.mts calls filterLadderForTrainingPolicy()

## Coverage Follow-up

- Target: 90%+ coverage vowen-wide
- Add focused tests for new behavior. Aggregate coverage reports do not block delivery.
- The scheduled coverage workflow reports results and threshold drift.

## What "Done" Means

A feature is done when:

1. The code works (manual verification)
2. The code is tested (automated verification)
3. The wiring is enforced (code-as-law check)
4. The check runs in preflight (gate enforcement)
5. All tests pass
6. The commit is landed

Never mark a feature complete without all six layers.
