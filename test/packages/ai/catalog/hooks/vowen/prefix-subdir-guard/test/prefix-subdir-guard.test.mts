import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  candidatePrefixes,
  check,
  inspectPrefixSubdir,
  isExemptFlatPath,
  logicalStem,
} from '../../../../../../../../packages/ai/catalog/hooks/vowen/prefix-subdir-guard/index.mts'

test('logicalStem strips compound suffixes and final extensions', () => {
  assert.equal(logicalStem('vpg-action.mts'), 'vpg-action')
  assert.equal(logicalStem('vpg-action.test.mts'), 'vpg-action')
  assert.equal(logicalStem('tools-vpg.d.mts'), 'tools-vpg')
  assert.equal(logicalStem('hook-bundle.config.mts'), 'hook-bundle')
  assert.equal(logicalStem('Makefile'), 'makefile')
})

test('candidatePrefixes returns hyphen prefixes longest first', () => {
  assert.deepEqual(candidatePrefixes('tls-trust-bootstrap'), [
    'tls-trust',
    'tls',
  ])
  assert.deepEqual(candidatePrefixes('vpg-action'), ['vpg'])
  assert.deepEqual(candidatePrefixes('plain'), [])
})

test('isExemptFlatPath exempts workflows, checks, fixtures, and generated tests', () => {
  assert.equal(isExemptFlatPath('.github/workflows/vpg-binaries.yml'), true)
  assert.equal(
    isExemptFlatPath('.vowen/scripts/check/workflow-token-is-read-only.mts'),
    true,
  )
  assert.equal(isExemptFlatPath('test/generated/read-json-2.test.mts'), true)
  assert.equal(isExemptFlatPath('scripts/build/vpg-action.mts'), false)
})

test('inspectPrefixSubdir blocks when prefix subdir already exists', () => {
  const finding = inspectPrefixSubdir('/repo/scripts/build/vpg-action.mts', {
    dirEntries: [
      { isDir: true, name: 'vpg' },
      { isDir: false, name: 'distribution.mjs' },
    ],
    fileExists: false,
  })
  assert.deepEqual(finding, {
    prefix: 'vpg',
    reason: 'existing-subdir',
    siblings: [],
    suggestedPath: '/repo/scripts/build/vpg/action.mts',
  })
})

test('inspectPrefixSubdir blocks when bare sibling exists', () => {
  const finding = inspectPrefixSubdir(
    '/repo/packages/prim/src/audit-visitors.mts',
    {
      dirEntries: [{ isDir: false, name: 'audit.mts' }],
      fileExists: false,
    },
  )
  assert.deepEqual(finding, {
    prefix: 'audit',
    reason: 'bare-sibling',
    siblings: ['audit'],
    suggestedPath: '/repo/packages/prim/src/audit/visitors.mts',
  })
})

test('inspectPrefixSubdir blocks on 3rd file in a flat cluster and deduplicates compound suffixes', () => {
  const twoDistinct = inspectPrefixSubdir(
    '/repo/scripts/ai/model-targets.mts',
    {
      dirEntries: [
        { isDir: false, name: 'model-catalog.mts' },
        { isDir: false, name: 'model-catalog.d.mts' },
        { isDir: false, name: 'model-choices.mts' },
      ],
      fileExists: false,
    },
  )
  assert.equal(twoDistinct?.reason, 'flat-cluster')
  assert.equal(twoDistinct?.prefix, 'model')
  assert.deepEqual(twoDistinct?.siblings, ['model-catalog', 'model-choices'])
  assert.equal(twoDistinct?.suggestedPath, '/repo/scripts/ai/model/targets.mts')

  // Only 1 distinct sibling (even with .d.mts pair) is allowed.
  const oneDistinct = inspectPrefixSubdir(
    '/repo/scripts/ai/model-targets.mts',
    {
      dirEntries: [
        { isDir: false, name: 'model-catalog.mts' },
        { isDir: false, name: 'model-catalog.d.mts' },
      ],
      fileExists: false,
    },
  )
  assert.equal(oneDistinct, undefined)
})

test('inspectPrefixSubdir ignores generic verb prefixes unless subdir exists', () => {
  const allowed = inspectPrefixSubdir('/repo/scripts/util/get-version.mts', {
    dirEntries: [
      { isDir: false, name: 'get-config.mts' },
      { isDir: false, name: 'get-paths.mts' },
    ],
    fileExists: false,
  })
  assert.equal(allowed, undefined)

  const blockedWhenSubdirExists = inspectPrefixSubdir(
    '/repo/scripts/util/get-version.mts',
    {
      dirEntries: [{ isDir: true, name: 'get' }],
      fileExists: false,
    },
  )
  assert.equal(blockedWhenSubdirExists?.reason, 'existing-subdir')
})

test('inspectPrefixSubdir allows edits to existing files, exempt paths, plain stems, and missing directories', () => {
  assert.equal(inspectPrefixSubdir(''), undefined)
  assert.equal(
    inspectPrefixSubdir('/repo/.github/workflows/vpg-binaries.yml'),
    undefined,
  )
  assert.equal(
    inspectPrefixSubdir('/repo/scripts/plain.mts', {
      dirEntries: [],
      fileExists: false,
    }),
    undefined,
  )
  assert.equal(
    inspectPrefixSubdir('/repo/scripts/build/vpg-action.mts', {
      dirEntries: [{ isDir: true, name: 'vpg' }],
      fileExists: true,
    }),
    undefined,
  )
  assert.equal(
    inspectPrefixSubdir('/nonexistent-vowen-dir-xyz/foo-bar.mts'),
    undefined,
  )
})

test('check blocks real filesystem writes for subdirs and flat clusters and respects bypass phrase', async t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-prefix-guard-'))
  t.after(() => rmSync(tmp, { force: true, recursive: true }))

  mkdirSync(path.join(tmp, 'vpg'))
  const target = path.join(tmp, 'vpg-action.mts')

  const blocked = await check({
    tool_input: { content: 'export const x = 1\n', file_path: target },
    tool_name: 'Write',
  })
  assert.equal(blocked?.kind, 'block')
  assert.match(blocked?.message ?? '', /prefix-subdir-guard/u)
  assert.match(blocked?.message ?? '', /vpg\/action\.mts/u)

  // Flat cluster block message on real filesystem.
  writeFileSync(path.join(tmp, 'audit.mts'), '')
  const clusterBlocked = await check({
    tool_input: {
      content: 'export const a = 1\n',
      file_path: path.join(tmp, 'audit-visitors.mts'),
    },
    tool_name: 'Write',
  })
  assert.equal(clusterBlocked?.kind, 'block')
  assert.match(clusterBlocked?.message ?? '', /flat `audit-\*` cluster/u)

  // Editing an existing file is allowed.
  writeFileSync(target, 'export const x = 1\n')
  const editExisting = await check({
    tool_input: { content: 'export const x = 2\n', file_path: target },
    tool_name: 'Write',
  })
  assert.equal(editExisting, undefined)

  // Bypass phrase in transcript allows creating a new file.
  const transcript = path.join(tmp, 'transcript.jsonl')
  writeFileSync(
    transcript,
    `${JSON.stringify({ message: { content: 'Allow prefix-subdir bypass', role: 'user' }, type: 'user' })}\n`,
  )
  const bypassed = await check({
    tool_input: {
      content: 'export const y = 1\n',
      file_path: path.join(tmp, 'vpg-other.mts'),
    },
    tool_name: 'Write',
    transcript_path: transcript,
  })
  assert.equal(bypassed, undefined)
})
