import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { checkWorkflowActionsLockCoverage } from '../../.vowen/scripts/check/workflow-actions-are-locked.mts'

function fixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'workflow-lock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  writeFileSync(
    path.join(root, '.github/workflows/ci.yml'),
    'on: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo ok\n',
  )
  return root
}

function check(root: string, workflows = ['.github/workflows/ci.yml']) {
  return checkWorkflowActionsLockCoverage({
    repositoryRoot: root,
    dependencies: { listWorkflowFiles: () => workflows },
  })
}

function lock(root: string, workflows: string) {
  writeFileSync(
    path.join(root, '.github/workflows/actions.lock'),
    `version: 'v0.0.3'\nworkflows: ${workflows}\n`,
  )
}

test('inline-only workflows require a lockfile', t => {
  const result = check(fixture(t))
  assert.equal(result.lockPresent, false)
  assert.match(result.findings.join('\n'), /required for every workflow/)
})

test('an empty dependency list covers an inline-only workflow', t => {
  const root = fixture(t)
  lock(root, "\n  '.github/workflows/ci.yml': []")
  const result = check(root)
  assert.deepEqual(result.findings, [])
  assert.deepEqual([...result.coveredWorkflows], ['.github/workflows/ci.yml'])
})

test('a lockfile must include every tracked workflow', t => {
  const root = fixture(t)
  lock(root, "\n  '.github/workflows/ci.yml': []")
  const result = check(root, [
    '.github/workflows/ci.yml',
    '.github/workflows/release.yml',
  ])
  assert.deepEqual(result.findings, [
    '.github/workflows/release.yml: missing from actions.lock; run gh actions-lock',
  ])
})

test('repositories without workflows need no lockfile', t => {
  assert.deepEqual(check(fixture(t), []).findings, [])
})

test('stale workflow entries fail verification', t => {
  const root = fixture(t)
  lock(
    root,
    "\n  '.github/workflows/ci.yml': []\n  '.github/workflows/old.yml': []",
  )
  assert.deepEqual(check(root).findings, [
    '.github/workflows/old.yml: actions.lock names a workflow that is not tracked',
  ])
})

test('omitted dependencies cannot hide referenced actions', t => {
  const root = fixture(t)
  lock(root, "\n  '.github/workflows/ci.yml': ['actions/checkout@v6']")
  assert.match(check(root).findings.join('\n'), /invalid lock/)
})

test('an invalid dependency mapping is still rejected', t => {
  const root = fixture(t)
  writeFileSync(
    path.join(root, '.github/workflows/actions.lock'),
    "version: 'v0.0.3'\nworkflows:\n  '.github/workflows/ci.yml': []\ndependencies: null\n",
  )
  assert.match(
    check(root).findings.join('\n'),
    /dependencies must be a mapping/,
  )
})
