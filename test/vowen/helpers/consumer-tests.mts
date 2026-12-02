import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export function runConsumerTests(
  files,
  { cwd, env = process.env, timeout = 60_000 } = {},
) {
  const childEnvironment = { ...env }
  // Presence, even with an empty value, tells Node this is already a child test
  // context. A fresh runner must remove it; keep coverage instrumentation intact.
  delete childEnvironment.NODE_TEST_CONTEXT
  const result = spawnSync(
    process.execPath,
    [
      '--test',
      '--test-reporter=' +
        fileURLToPath(new URL('./consumer-reporter.mts', import.meta.url)),
      ...files,
    ],
    {
      cwd,
      env: childEnvironment,
      encoding: 'utf8',
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    },
  )
  if (result.error) {
    throw result.error
  }
  if (!result.stdout.trim()) {
    throw new Error(
      'Consumer tests produced no completion marker: ' + result.stderr,
    )
  }
  const summary = JSON.parse(result.stdout)
  if (summary.kind !== 'vowen-consumer-tests') {
    throw new Error('Invalid consumer test completion marker')
  }
  return { ...result, summary }
}
