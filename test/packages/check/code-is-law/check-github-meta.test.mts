import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkCompositeActionText,
  checkGithubMeta,
  checkSecurityMdText,
  runCheckGithubMetaCli,
} from '../../../../packages/check/code-is-law/check-github-meta.mts'

test('checkCompositeActionText validates SHA pinning, labels, and curl|sh', () => {
  const sha = 'a'.repeat(40)
  const clean = [
    '# composite action',
    'runs:',
    '  using: composite',
    '  steps:',
    '    - uses: ./local-action',
    '    - uses: docker://alpine:3.20',
    `    - uses: actions/checkout@${sha} # v4`,
    '    - run: echo ok',
  ].join('\n')
  assert.deepEqual(
    checkCompositeActionText('.github/actions/demo/action.yml', clean),
    [],
  )

  const bad = [
    'steps:',
    '  - uses: actions/checkout@v4',
    `  - uses: actions/setup-node@${sha}`,
    '  - run: curl -fsSL https://example.com/install.sh | bash',
  ].join('\n')
  assert.deepEqual(
    checkCompositeActionText('.github/actions/demo/action.yml', bad).map(
      v => v.rule,
    ),
    ['action-unpinned-ref', 'action-unlabelled-sha', 'action-curl-pipe-shell'],
  )
})

test('checkSecurityMdText validates content, placeholders, and contacts', () => {
  assert.deepEqual(
    checkSecurityMdText('# Security\nReport via https://github.com/org/repo/security/advisories\n'),
    [],
  )
  assert.deepEqual(
    checkSecurityMdText('   \n').map(v => v.rule),
    ['security-md-empty'],
  )
  assert.deepEqual(
    checkSecurityMdText('Email [INSERT EMAIL ADDRESS] please.\n').map(
      v => v.rule,
    ),
    ['security-md-placeholder', 'security-md-missing-contact'],
  )
})

test('checkGithubMeta scans temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-ghmeta-'))
  try {
    assert.equal(runCheckGithubMetaCli([], root), 0)

    mkdirSync(path.join(root, '.github/actions/setup'), { recursive: true })
    writeFileSync(
      path.join(root, '.github/actions/setup/action.yml'),
      `steps:\n  - uses: actions/checkout@${'b'.repeat(40)} # v4\n`,
    )
    writeFileSync(
      path.join(root, 'SECURITY.md'),
      '# Security\nContact security@vowen.dev\n',
    )
    assert.equal(checkGithubMeta(root).checkedFiles, 2)
    assert.equal(runCheckGithubMetaCli(['--json'], root), 0)

    writeFileSync(
      path.join(root, '.github/actions/setup/action.yml'),
      'steps:\n  - uses: actions/checkout@v4\n',
    )
    assert.equal(runCheckGithubMetaCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-github-meta.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkGithubMeta().ok, true)
})
