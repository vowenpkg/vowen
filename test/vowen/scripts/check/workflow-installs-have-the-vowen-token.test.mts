import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  ORG_TOKEN_SECRET,
  main,
  runsSetupComposite,
  suppliesSocketApiToken,
  unauthenticatedWorkflows,
} from '../../../../.vowen/scripts/check/workflow-installs-have-the-vowen-token.mts'

test('the canonical CI secret is SOCKET_API_TOKEN', () => {
  assert.equal(ORG_TOKEN_SECRET, 'SOCKET_API_TOKEN')
})

test('main accepts the repository workflow set', () => {
  process.argv.push('--quiet')
  try {
    assert.equal(main(), 0)
  } finally {
    process.argv.pop()
  }
})

test('setup input and SOCKET_API_KEY env accept the canonical secret', () => {
  assert.equal(
    suppliesSocketApiToken('socket-api-token: ${{ secrets.SOCKET_API_TOKEN }}'),
    true,
  )
  assert.equal(
    suppliesSocketApiToken('SOCKET_API_KEY: ${{ secrets.SOCKET_API_TOKEN }}'),
    true,
  )
  assert.equal(
    suppliesSocketApiToken('SOCKET_API_TOKEN: ${{ secrets.SOCKET_API_TOKEN }}'),
    false,
  )
  assert.equal(
    suppliesSocketApiToken(
      'socket-api-token: ${{ secrets.SOCKET_API_TOKEN_OTHER }}',
    ),
    false,
  )
})

test('setup composite matcher accepts only the two authenticated local actions', () => {
  assert.equal(
    runsSetupComposite('uses: ./.github/actions/vowen/setup\n'),
    true,
  )
  assert.equal(
    runsSetupComposite('uses: ./.github/actions/vowen/setup-and-install\n'),
    true,
  )
  assert.equal(
    runsSetupComposite('uses: ./.github/actions/vowen/setup-odai\n'),
    false,
  )
})

test('unauthenticatedWorkflows returns only setup workflows without the token', async t => {
  const directory = await mkdtemp(
    path.join(os.tmpdir(), 'vowen-workflow-token-'),
  )
  t.after(() => rm(directory, { force: true, recursive: true }))
  await writeFile(
    path.join(directory, 'missing.yml'),
    'steps:\n  - uses: ./.github/actions/vowen/setup\n',
  )
  await writeFile(
    path.join(directory, 'valid.yml'),
    'steps:\n  - uses: ./.github/actions/vowen/setup\n    with:\n      socket-api-token: ${{ secrets.SOCKET_API_TOKEN }}\n',
  )
  await writeFile(
    path.join(directory, 'unrelated.yaml'),
    'steps:\n  - uses: actions/checkout@v4\n',
  )
  await writeFile(path.join(directory, 'ignored.txt'), 'not a workflow')
  assert.deepEqual(unauthenticatedWorkflows(directory), ['missing.yml'])
})
