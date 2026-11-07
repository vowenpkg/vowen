# Task scope

- Finish the work the user authorized and validate the affected behavior.
- Start with focused tests for changed behavior; broaden verification when a failure or dependency requires it.
- Run required repository gates, but do not treat their unrelated failures as authorization for repairs.
- Run optional repository-wide tests, coverage sweeps, audits, or cleanup only when the user authorizes that scope.
- Fix regressions caused by your change. Report unrelated defects with a concrete follow-up reference and continue the authorized task.
- Repair unrelated defects only when the user authorizes that work. A general instruction to finish does not expand the task.
- Stop after the authorized work and its required validation finish. Do not add maintenance work to fill idle time.

`task-scope-guard` blocks known broad verification commands after an explicit human scope restriction. It uses the available transcript and permits later explicit authorization. It does not infer scope for arbitrary edits. `observed-test-failure-stop-guard` reports recorded failures without forcing expanded repairs after a scope restriction.
