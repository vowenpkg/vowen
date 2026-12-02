import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const root = new URL('../../../', import.meta.url)

function run(relative: string, args: string[] = []) {
  const script = fileURLToPath(new URL(relative, root))
  const env = { ...process.env }
  delete env.VOWEN_VITEST_DIR
  return spawnSync(process.execPath, [script, ...args], {
    cwd: fileURLToPath(root),
    encoding: 'utf8',
    env,
    timeout: 10_000,
  })
}

test('test wrapper requires a child command before resolving installed tools', () => {
  const result = run('scripts/testing/with-test-tools.mts')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Provide a Node test command/)
})

test('utility runners require an existing Vitest installation and never install it', () => {
  for (const script of [
    'scripts/quality/pasta/run.mts',
    'scripts/quality/pasta/contracts.mts',
    'scripts/audit/run-pasta.mts',
  ]) {
    const result = run(script)
    assert.notEqual(result.status, 0, script)
    assert.match(result.stderr, /VOWEN_VITEST_DIR/, script)
  }
})
