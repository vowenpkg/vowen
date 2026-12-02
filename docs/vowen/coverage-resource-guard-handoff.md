# Coverage resource guard handoff

## Current state

The coverage guard code lives on local `main` in `16e23171` (`fix: stop coverage under host pressure`). The current branch moved past that commit. This handoff describes the change in that commit.

## What changed

- Heavy jobs still check host memory before starting. Coverage now also checks memory every 10 seconds while it runs.
- The monitor uses the same host rules. Critical pressure, under 4 GiB free headroom, or unknown sensor data blocks coverage. Swap use gives extra context, but swap alone does not block a run.
- The monitor runs only for an active `coverage` job. It stops when that job ends and starts no daemon.
- When a check turns unsafe, the monitor sends `SIGTERM` to the coverage process. Heavy-job signal handlers clear admission state and send the signal again after cleanup.
- After a guarded stop, let host pressure drop first. Then resume the same exact-input checkpoint if the coverage runner supports it. If the runner takes a job-count flag, lower parallel work before you retry. Keep the resource guard on and let it check if the retry is safe. Rust coverage retries with both `CARGO_BUILD_JOBS=2` and `CARGO_BUILD_JOBS=1` still hit critical pressure on one 32 GiB macOS host. Lower job counts do not guarantee safety or let you skip the guard.
- The native-lane runner now catches `SIGINT` and `SIGTERM` and stops its detached child group. It sends `SIGKILL` after one second if the process group stays alive.
- Five focused tests check start admission, monitor cleanup, coverage-only checks, unsafe samples, and sensor errors. Test fixtures also confirm that high swap use alone does not block a run.

## Validation

Passed after the change:

```sh
node_modules/.bin/vitest run test/.vowen/scripts/process/job/heavy/admission.test.mts
node_modules/.bin/oxlint \
  .vowen/scripts/process/job/heavy/admission.mts \
  .vowen/scripts/cover/native-lanes.mts \
  test/.vowen/scripts/process/job/heavy/admission.test.mts
```

The focused Vitest run passed all 5 tests. The targeted Oxlint command and `git diff --check` also passed. A full Vowen coverage run and TypeScript type check did not run for this change. The repo's pnpm check needed setup, and no local `tsc` binary was present. Direct Vitest and Oxlint tools were ready to run.

## Follow-up checks

1. Run the Vowen native coverage suite on the configured build toolchain. Confirm the guard and child cleanup work together in a real stopped run.
2. Check that the minimum-headroom limit still matches the host admission policy before you change either value. Do not add a second separate limit.
3. Check that any new coverage runner starts child tasks through a path that gets the heavy-job signal or owns process-group cleanup.

## Recovering from a resource stop

Do not start another full run right after a critical-pressure stop. Confirm the owned test or build process group is gone. Check current pressure and free headroom, then wait for the host to recover. Next, resume the same coverage input set so valid saved checkpoints get reused. If the tool supports lower job counts, lower them for the retry. Do not turn off the resource guard or delete a valid checkpoint. Do not kill unrelated user tasks to force a run through. Swap helps as diagnostic context, but the host guard's pressure and headroom rules stay in charge.

When lower job counts change the runner's source, fixtures, toolchain, or other hashed inputs, expect a fresh run instead of checkpoint reuse. Do not relabel or copy old profiles into a new run. For Rust coverage, one Cargo job can be a fair low-load retry after host recovery. Still, both one and two jobs hit critical pressure on the host that drove this rule. If the guard stops another retry, wait for a calmer host window. Do not repeat right away or weaken the guard.

The code lives in `.vowen/scripts/process/job/heavy/admission.mts` and `.vowen/scripts/cover/native-lanes.mts`. Tests mirror those paths under `test/.vowen/scripts/`.
