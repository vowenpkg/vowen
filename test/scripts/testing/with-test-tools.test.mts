import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(
  new URL('../../../scripts/testing/with-test-tools.mts', import.meta.url),
)

function run(args: string[], environment: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...environment },
  })
}

test('test-tool wrapper requires a command and installed pinned tools', () => {
  const missingCommand = run([])
  assert.equal(missingCommand.status, 1)
  assert.match(missingCommand.stderr, /Provide a Node test command/)

  const missingTools = run(['-e', 'process.exit(0)'], {
    VOWEN_ROLLDOWN_MODULE: '/missing/rolldown.mjs',
    VOWEN_VITEST_DIR: '/missing/vitest',
  })
  assert.equal(missingTools.status, 1)
  assert.match(missingTools.stderr, /Missing test tool file/)
})

test('test-tool wrapper forwards a command with resolved tool paths', () => {
  const result = run([
    '-e',
    'process.stdout.write(process.env.VOWEN_ROLLDOWN_MODULE)',
  ])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /rolldown\/dist\/index\.mjs$/)
})

test('test-tool wrapper still preloads node_modules source fallback when NODE_OPTIONS sets --conditions=source', () => {
  const result = run(
    [
      '--input-type=module',
      '-e',
      "import '@modelcontextprotocol/client'; process.stdout.write('ok')",
    ],
    { NODE_OPTIONS: '--conditions=source' },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'ok')
})

test('test-tool wrapper reports a child process launch error', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `process.argv = ['node', ${JSON.stringify(script)}, '-e', '']; Object.defineProperty(process, 'execPath', { configurable: true, value: '/missing/node-runtime' }); await import(${JSON.stringify(new URL(`file://${script}`).href)})`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /ENOENT/u)
})
