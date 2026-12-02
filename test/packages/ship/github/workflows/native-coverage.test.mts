import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { parse } from 'yaml'

const source = readFileSync(
  new URL(
    '../../../../../packages/ship/github/workflows/native-coverage.yml',
    import.meta.url,
  ),
  'utf8',
)
const workflow = parse(source)

test('native coverage runs locally in each matrix job without actions or extra dependencies', () => {
  assert.doesNotMatch(source, /^\s*uses:/m)
  assert.deepEqual(workflow.permissions, { contents: 'read' })
  assert.equal(workflow.jobs.coverage.strategy['fail-fast'], true)
  const runners = workflow.jobs.coverage.strategy.matrix.runner
  assert.equal(runners.length, 7)
  for (const platform of ['macos', 'ubuntu', 'windows']) {
    assert.ok(runners.some((runner: string) => runner.startsWith(platform)))
  }
  assert.match(workflow.jobs.coverage.env.NODE_VERSION, /^26\.\d+\.\d+$/u)
  const [major, minor, patch] =
    workflow.jobs.coverage.env.NODE_VERSION.split('.').map(Number)
  assert.ok(
    major > 26 ||
      (major === 26 && (minor > 15 || (minor === 15 && patch >= 1))),
    `Expected NODE_VERSION >= 26.15.1, got ${workflow.jobs.coverage.env.NODE_VERSION}`,
  )
  assert.equal(workflow.jobs.coverage.env.PNPM_VERSION, '12.30.1')
  assert.match(source, /SHASUMS256.txt/)
  assert.match(source, /createHash\('sha256'\)/)
  assert.match(source, /--frozen-lockfile/)
  assert.match(source, /pnpm run test:integration/)
  assert.doesNotMatch(source, /continue-on-error|pull_request_target/)
})

test('every inline step has valid bash syntax and gates run after failed measurements', () => {
  for (const step of workflow.jobs.coverage.steps) {
    const result = spawnSync('bash', ['-n'], {
      input: step.run,
      encoding: 'utf8',
    })
    assert.equal(result.status, 0, `${step.name}: ${result.stderr}`)
  }
  const gate = workflow.jobs.coverage.steps.find((step: { name: string }) =>
    step.name.startsWith('Enforce'),
  )
  assert.equal(gate.if, '${{ !cancelled() }}')
  assert.match(gate.run, /expected:/)
  assert.match(gate.run, /process.platform.*process.arch/)
  assert.match(gate.run, /coverage\/gate.mts/)
})

test('inline Node programs parse before any checkout or network work runs', () => {
  for (const match of source.matchAll(
    /node(?: --input-type=module)? <<'JS'\n([\s\S]*?)\n          JS/g,
  )) {
    const result = spawnSync(
      process.execPath,
      ['--check', '--input-type=module'],
      { input: match[1], encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
  }
})
