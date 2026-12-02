import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

const stateRoot = mkdtempSync(path.join(os.tmpdir(), 'npm-browser-selection-'))
const previousStateDir = process.env['VOWEN_STATE_DIR']
process.env['VOWEN_STATE_DIR'] = stateRoot

const {
  readNpmBrowserSelection,
  rememberVerifiedNpmBrowserSelection,
  resolveNpmBrowserSelection,
  writeNpmBrowserSelection,
} = await import('../../../../../.vowen/scripts/npm/browser/selection.mts')

test.after(() => {
  if (previousStateDir === undefined) {
    delete process.env['VOWEN_STATE_DIR']
  } else {
    process.env['VOWEN_STATE_DIR'] = previousStateDir
  }
  rmSync(stateRoot, { force: true, recursive: true })
})

test('readNpmBrowserSelection reads valid selections and rejects malformed inputs', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-browser-read-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const missingPath = path.join(dir, 'missing.json')
  assert.equal(await readNpmBrowserSelection({ path: missingPath }), undefined)

  // Default path (points into stateRoot via VOWEN_STATE_DIR) when nothing written yet.
  assert.equal(await readNpmBrowserSelection(), undefined)

  const validPath = path.join(dir, 'valid.json')
  writeFileSync(
    validPath,
    JSON.stringify({ account: 'alice', browserId: 'chrome' }),
  )
  assert.deepEqual(await readNpmBrowserSelection({ path: validPath }), {
    account: 'alice',
    browserId: 'chrome',
  })

  const oversizedPath = path.join(dir, 'oversized.json')
  writeFileSync(oversizedPath, 'a'.repeat(2049))
  assert.equal(
    await readNpmBrowserSelection({ path: oversizedPath }),
    undefined,
  )

  const invalidJsonPath = path.join(dir, 'bad.json')
  writeFileSync(invalidJsonPath, '{not-json')
  assert.equal(
    await readNpmBrowserSelection({ path: invalidJsonPath }),
    undefined,
  )

  for (const payload of [
    null,
    'string',
    123,
    {},
    { account: 'alice', browserId: '' },
    { account: 'alice', browserId: '   ' },
    { account: 'alice', browserId: 'x'.repeat(513) },
    { account: 'alice', browserId: 'bad\u0007id' },
    { account: 42, browserId: 'chrome' },
    { account: '   ', browserId: 'chrome' },
  ]) {
    const p = path.join(dir, 'shape.json')
    writeFileSync(p, JSON.stringify(payload))
    assert.equal(await readNpmBrowserSelection({ path: p }), undefined)
  }
})

test('writeNpmBrowserSelection validates, persists atomically, and cleans up on error', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-browser-write-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  assert.equal(
    await writeNpmBrowserSelection(
      { account: '', browserId: 'chrome' },
      { path: path.join(dir, 'ignored.json') },
    ),
    false,
  )

  // Default path write + read round-trip.
  assert.equal(
    await writeNpmBrowserSelection({
      account: 'default-user',
      browserId: 'arc',
    }),
    true,
  )
  assert.deepEqual(await readNpmBrowserSelection(), {
    account: 'default-user',
    browserId: 'arc',
  })

  // Explicit nested path write.
  const nestedPath = path.join(dir, 'nested', 'selection.json')
  assert.equal(
    await writeNpmBrowserSelection(
      { account: 'bob', browserId: 'firefox' },
      { path: nestedPath },
    ),
    true,
  )
  assert.deepEqual(JSON.parse(readFileSync(nestedPath, 'utf8')), {
    account: 'bob',
    browserId: 'firefox',
  })

  // Force rename failure by pointing target at a non-empty directory so catch + safeDelete run.
  const blockingDir = path.join(dir, 'blocking-target')
  mkdirSync(blockingDir)
  writeFileSync(path.join(blockingDir, 'keep.txt'), 'keep')
  assert.equal(
    await writeNpmBrowserSelection(
      { account: 'bob', browserId: 'firefox' },
      { path: blockingDir },
    ),
    false,
  )
})

test('rememberVerifiedNpmBrowserSelection only writes when fully verified and matching', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-browser-remember-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const target = path.join(dir, 'selection.json')

  const invalidCases = [
    {
      account: 'alice',
      browserAccount: 'alice',
      browserId: 'chrome',
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: target,
      verified: false,
    },
    {
      account: 'alice',
      browserAccount: 'alice',
      browserId: 'chrome',
      browserTaskFinished: true,
      browserTaskStarted: false,
      path: target,
      verified: true,
    },
    {
      account: 'alice',
      browserAccount: 'alice',
      browserId: 'chrome',
      browserTaskFinished: false,
      browserTaskStarted: true,
      path: target,
      verified: true,
    },
    {
      account: 'alice',
      browserAccount: 'alice',
      browserId: undefined,
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: target,
      verified: true,
    },
    {
      account: undefined,
      browserAccount: undefined,
      browserId: 'chrome',
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: target,
      verified: true,
    },
    {
      account: 'alice',
      browserAccount: 'mallory',
      browserId: 'chrome',
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: target,
      verified: true,
    },
  ]

  for (const config of invalidCases) {
    assert.equal(await rememberVerifiedNpmBrowserSelection(config), false)
  }
  assert.equal(await readNpmBrowserSelection({ path: target }), undefined)

  assert.equal(
    await rememberVerifiedNpmBrowserSelection({
      account: 'alice',
      browserAccount: 'alice',
      browserId: 'chrome',
      browserTaskFinished: true,
      browserTaskStarted: true,
      path: target,
      verified: true,
    }),
    true,
  )
  assert.deepEqual(await readNpmBrowserSelection({ path: target }), {
    account: 'alice',
    browserId: 'chrome',
  })
})

test('resolveNpmBrowserSelection resolves saved, explicit matching, explicit differing, and invalid browserId', async t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'npm-browser-resolve-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const target = path.join(dir, 'selection.json')

  assert.equal(await resolveNpmBrowserSelection({ path: target }), undefined)
  assert.deepEqual(
    await resolveNpmBrowserSelection({ browserId: 'safari', path: target }),
    { account: undefined, browserId: 'safari' },
  )

  assert.equal(
    await writeNpmBrowserSelection(
      { account: 'carol', browserId: 'chrome' },
      { path: target },
    ),
    true,
  )

  assert.deepEqual(await resolveNpmBrowserSelection({ path: target }), {
    account: 'carol',
    browserId: 'chrome',
  })
  assert.deepEqual(
    await resolveNpmBrowserSelection({ browserId: 'chrome', path: target }),
    { account: 'carol', browserId: 'chrome' },
  )
  assert.deepEqual(
    await resolveNpmBrowserSelection({ browserId: 'firefox', path: target }),
    { account: undefined, browserId: 'firefox' },
  )
  assert.equal(
    await resolveNpmBrowserSelection({ browserId: '   ', path: target }),
    undefined,
  )
  assert.equal(
    await resolveNpmBrowserSelection({ browserId: 'bad\nline', path: target }),
    undefined,
  )
})
