import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runConsumerTests } from './helpers/consumer-tests.mjs'

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-nested-tests-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

test('consumer tests remove inherited Node test context and verify actual assertion effects', t => {
  const root = fixture(t)
  const file = path.join(root, 'owned.test.mts')
  writeFileSync(
    file,
    "import test from 'node:test';import assert from 'node:assert/strict';import{writeFileSync}from'node:fs';test('actual child case',()=>{assert.equal(2+2,4);writeFileSync('executed.json',JSON.stringify({answer:4}))})\n",
  )
  for (const marker of ['child-v8', '']) {
    const env = { ...process.env, NODE_TEST_CONTEXT: marker }
    const result = runConsumerTests([file], { cwd: root, env })
    assert.equal(result.status, 0, JSON.stringify(result.summary))
    assert.equal(result.summary.success, true)
    assert.equal(result.summary.counts.tests, 1)
    assert.equal(result.summary.counts.passed, 1)
    assert.equal(result.summary.counts.failed, 0)
    assert.equal(result.summary.counts.skipped, 0)
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(root, 'executed.json'), 'utf8')),
      { answer: 4 },
    )
    assert.equal(env.NODE_TEST_CONTEXT, marker)
    rmSync(path.join(root, 'executed.json'))
  }
})

test('consumer test completion markers retain real assertion failures', t => {
  const root = fixture(t)
  const file = path.join(root, 'failing.test.mts')
  writeFileSync(
    file,
    "import test from 'node:test';import assert from 'node:assert/strict';test('known mismatch',()=>assert.equal(1,2))\n",
  )
  const result = runConsumerTests([file], { cwd: root })
  assert.equal(result.status, 1)
  assert.equal(result.summary.success, false)
  assert.equal(result.summary.counts.tests, 1)
  assert.equal(result.summary.counts.failed, 1)
  assert.equal(result.summary.counts.passed, 0)
  assert.ok(
    result.summary.failures.some(failure => failure.name === 'known mismatch'),
  )
})
