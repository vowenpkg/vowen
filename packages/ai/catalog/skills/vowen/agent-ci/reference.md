# Local CI diagnostics

## Results

`pnpm run ci:diagnose` emits a JSON result on its final line.
The result identifies the paused runner, log path, failure classification, and elapsed time.
A code classification requires a registered repair through `pnpm run ci:fix`.
An environment classification identifies a local execution limit.
Neither classification authorizes direct source edits.

Exit 77 from Local CI means the runner is paused and available for retry.
The diagnostic script captures that state without treating it as a successful verification.
A local success covers only the jobs that ran.
Use the fix receipt to verify required jobs for the exact delivered SHA remotely.

## Commands

| Command                                                      | Purpose                                           |
| ------------------------------------------------------------ | ------------------------------------------------- |
| `pnpm run ci:local`                                          | Run the configured workflow set.                  |
| `pnpm run ci:diagnose --workflow <path>`                     | Diagnose a single workflow.                       |
| `pnpm run ci:diagnose --retry <runner>`                      | Resume a paused runner after a registered repair. |
| `pnpm run ci:diagnose --retry <runner> --from-step <number>` | Resume from an earlier step.                      |
| `pnpm run ci:fix --json`                                     | Run registered repairs and local verification.    |
| `pnpm run ci:fix --deliver --json`                           | Deliver authorized repairs and verify remote CI.  |

## Local execution limits

Docker supplies container jobs. A missing daemon prevents those jobs from starting.
macOS jobs require the configured VM tools and a supported host.
Unsupported platforms can cause jobs to skip.
Workflow credentials come from the existing credential provider.
Do not interpret skipped jobs or missing credentials as successful verification.
