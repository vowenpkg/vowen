import assert from 'node:assert/strict'
import test from 'node:test'

import {
  parseRepoFilter,
  selectRepos,
  unmatchedSelectorMessage,
} from '../../../../.vowen/scripts/checks/repo-filter.mts'
import type { NamedRepo } from '../../../../.vowen/scripts/checks/repo-filter.mts'

test('parseRepoFilter returns empty array when no --repo flags are present', () => {
  assert.deepEqual(parseRepoFilter([]), [])
  assert.deepEqual(parseRepoFilter(['--fix', '--all', '--json']), [])
})

test('parseRepoFilter collects space-separated and equals-separated repeatable values', () => {
  assert.deepEqual(
    parseRepoFilter(['--repo', 'code-sign', '--repo', 'acorn']),
    ['code-sign', 'acorn'],
  )
  assert.deepEqual(parseRepoFilter(['--repo=code-sign,acorn']), [
    'code-sign',
    'acorn',
  ])
  assert.deepEqual(
    parseRepoFilter([
      '--fix',
      '--repo',
      'example-org/code-sign, , example-org/acorn',
      '--repo=third',
    ]),
    ['example-org/code-sign', 'example-org/acorn', 'third'],
  )
})

test('parseRepoFilter ignores missing values, empty values, and flag-like tokens', () => {
  assert.deepEqual(parseRepoFilter(['--repo']), [])
  assert.deepEqual(parseRepoFilter(['--repo=']), [])
  assert.deepEqual(parseRepoFilter(['--repo', '--fix']), [])
  assert.deepEqual(parseRepoFilter(['--repo=-bad,good']), ['good'])
})

const ROSTER: readonly NamedRepo[] = [
  { name: 'code-sign', owner: 'example-org' },
  { name: 'acorn', owner: 'example-org' },
  { name: 'tool-box', owner: 'other-org' },
]

test('selectRepos returns shallow copy of full roster when selectors is empty', () => {
  const result = selectRepos(ROSTER, [])
  assert.deepEqual(result.selected, ROSTER)
  assert.notEqual(result.selected, ROSTER)
  assert.deepEqual(result.unmatched, [])
})

test('selectRepos matches bare and owner-qualified names case-insensitively in roster order', () => {
  const result = selectRepos(ROSTER, ['OTHER-ORG/TOOL-BOX', 'Code-Sign'])
  assert.deepEqual(result.selected, [
    { name: 'code-sign', owner: 'example-org' },
    { name: 'tool-box', owner: 'other-org' },
  ])
  assert.deepEqual(result.unmatched, [])
})

test('selectRepos marks every matching selector for a repo without duplicating selected', () => {
  const result = selectRepos(ROSTER, [
    'code-sign',
    'example-org/code-sign',
    'CODE-SIGN',
  ])
  assert.deepEqual(result.selected, [
    { name: 'code-sign', owner: 'example-org' },
  ])
  assert.deepEqual(result.unmatched, [])
})

test('selectRepos reports deduplicated unmatched selectors', () => {
  const result = selectRepos(ROSTER, [
    'cod-sign',
    'acorn',
    'cod-sign',
    'missing/repo',
  ])
  assert.deepEqual(result.selected, [{ name: 'acorn', owner: 'example-org' }])
  assert.deepEqual(result.unmatched, ['cod-sign', 'missing/repo'])
})

test('unmatchedSelectorMessage formats law name and unmatched list', () => {
  const msg = unmatchedSelectorMessage('settings-audit', [
    'cod-sign',
    'unknown',
  ])
  assert.equal(
    msg,
    'settings-audit: --repo matched no roster entry: cod-sign, unknown. ' +
      'Sweeping zero repos would report a green that verified nothing, so this ' +
      'is an error. Check the spelling, or register the member first: ' +
      'node scripts/repo/register-vowen-member.mts --name <name>',
  )
})
