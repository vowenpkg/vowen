# Test budget headroom

Use the [test performance runbook](../testing/performance.md#check-measured-budget-headroom) to collect comparable timings and assess a passing command before its budget becomes unreliable.

Run `pnpm run check:test-budget-headroom --report /path/to/report.json --budget 10s` for a documented budget covering the measured command. The check requires at least ten complete, successful, unprofiled runs and matching clean source identities. Use the command's actual budget and preserve its coverage mode.

Exit status 0 means `estimated-headroom`. Status 1 means `measured-risk` and calls for optimization. Status 2 means `insufficient-evidence`. Every result remains diagnostic with `gateEvidence: false`. Keep ordinary deadlines unchanged and use the linked runbook to interpret the prediction assumptions.
