import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { setupProgressMachine } from '../../../src/vowen/cli.mts'

function fixture(t: TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-setup-progress-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('setup progress permits only the selected ordered phase transitions', t => {
  const root = fixture(t)
  const progress = setupProgressMachine(root, {
    agent: 'codex',
    snapshot: true,
    githubCoverage: true,
  })

  assert.throws(
    () => progress('jouet', 'running'),
    /Invalid setup progress transition/,
  )
  progress('snippets', 'complete')
  for (const phase of ['jouet', 'snapshot', 'github-code-coverage', 'setup']) {
    progress(phase, 'running')
    const running = JSON.parse(
      readFileSync(path.join(root, '.vowen/setup-progress.json'), 'utf8'),
    )
    assert.equal(running.phase, phase)
    assert.equal(running.state, 'running')
    progress(phase, 'complete')
  }
  assert.throws(
    () => progress('setup', 'running'),
    /Invalid setup progress transition/,
  )
})

test('setup progress permits skipped optional phases and records a paused phase', t => {
  const root = fixture(t)
  const progress = setupProgressMachine(root, {
    agent: undefined,
    snapshot: false,
    githubCoverage: true,
  })

  progress('snippets', 'complete')
  progress('github-code-coverage', 'running')
  progress('github-code-coverage', 'paused')
  const paused = JSON.parse(
    readFileSync(path.join(root, '.vowen/setup-progress.json'), 'utf8'),
  )
  assert.equal(paused.phase, 'github-code-coverage')
  assert.equal(paused.state, 'paused')
  assert.throws(
    () => progress('setup', 'running'),
    /Invalid setup progress transition/,
  )
})
