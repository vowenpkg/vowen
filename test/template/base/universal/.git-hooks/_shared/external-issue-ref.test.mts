import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  ALLOWED_ISSUE_REF_ORGS,
  scanExternalIssueRefs,
} from '../../../../../../template/base/universal/.git-hooks/_shared/external-issue-ref.mts'

test('ALLOWED_ISSUE_REF_ORGS contains example-org lowercase', () => {
  assert.equal(ALLOWED_ISSUE_REF_ORGS.has('example-org'), true)
  assert.equal(ALLOWED_ISSUE_REF_ORGS.size, 1)
})

test('scanExternalIssueRefs ignores same-repo, allowed org, and comment lines', () => {
  const input = [
    'fix: resolve #123 and example-org/vowen#42',
    'also Example-Org/repo.name#99',
    'url https://github.com/EXAMPLE-ORG/vowen/issues/10',
    'url http://github.com/example-org/vowen/pull/20',
    '# comment line with foreign/repo#1 and https://github.com/foo/bar/issues/2',
    '   # indented comment with other/repo#3',
    '',
  ].join('\r\n')

  assert.deepEqual(scanExternalIssueRefs(input), [])
})

test('scanExternalIssueRefs detects foreign owner/repo#num tokens and github URLs', () => {
  const input = [
    'upstream/pkg#7 at start of line',
    'see (other-org/repo.js#12), and third_org/sub#34.',
    'issue: https://github.com/acme/widget/issues/55',
    'pr: http://github.com/beta.org/tool_name/pull/88#issuecomment-1',
  ].join('\n')

  assert.deepEqual(scanExternalIssueRefs(input), [
    {
      kind: 'token',
      owner: 'upstream',
      repo: 'pkg',
      num: '7',
      raw: 'upstream/pkg#7',
    },
    {
      kind: 'token',
      owner: 'other-org',
      repo: 'repo.js',
      num: '12',
      raw: 'other-org/repo.js#12',
    },
    {
      kind: 'token',
      owner: 'third_org',
      repo: 'sub',
      num: '34',
      raw: 'third_org/sub#34',
    },
    {
      kind: 'url',
      owner: 'acme',
      repo: 'widget',
      num: '55',
      raw: 'https://github.com/acme/widget/issues/55',
    },
    {
      kind: 'url',
      owner: 'beta.org',
      repo: 'tool_name',
      num: '88',
      raw: 'http://github.com/beta.org/tool_name/pull/88',
    },
  ])
})
