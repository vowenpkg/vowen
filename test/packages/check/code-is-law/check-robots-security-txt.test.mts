import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkRobotsSecurityTxt,
  checkRobotsTxtText,
  checkSecurityTxtText,
  runCheckRobotsSecurityTxtCli,
} from '../../../../packages/check/code-is-law/check-robots-security-txt.mts'

test('checkSecurityTxtText and checkRobotsTxtText validate RFC 9116 fields, HTTPS URLs, sensitive paths, and LF', () => {
  assert.deepEqual(
    checkSecurityTxtText(
      '.well-known/security.txt',
      '# policy\nContact: mailto:security@example.com\nExpires: 2027-01-01T00:00:00Z\n',
    ),
    [],
  )
  assert.deepEqual(
    checkSecurityTxtText(
      '.well-known/security.txt',
      'Policy: http://example.com/security\n',
    ).map(v => v.rule),
    [
      'security-txt-plaintext-http',
      'security-txt-missing-contact',
      'security-txt-missing-expires',
    ],
  )

  assert.deepEqual(
    checkRobotsTxtText('robots.txt', '# robots\nUser-agent: *\nAllow: /\n'),
    [],
  )
  assert.deepEqual(
    checkRobotsTxtText('robots.txt', 'User-agent: *\r\nDisallow: /.env\r\n').map(
      v => v.rule,
    ),
    ['robots-crlf', 'robots-sensitive-path-disclosure'],
  )
})

test('checkRobotsSecurityTxt scans robots.txt and security.txt and runs CLI', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-robots-'))
  try {
    assert.equal(checkRobotsSecurityTxt(root).checkedFiles, 0)
    mkdirSync(path.join(root, '.well-known'), { recursive: true })
    writeFileSync(
      path.join(root, '.well-known/security.txt'),
      'Contact: https://example.com/sec\nExpires: 2027-01-01T00:00:00Z\n',
    )
    writeFileSync(path.join(root, 'robots.txt'), 'User-agent: *\nAllow: /\n')
    assert.equal(runCheckRobotsSecurityTxtCli([], root), 0)
    assert.equal(runCheckRobotsSecurityTxtCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'robots.txt'), 'Disallow: /.git\n')
    assert.equal(runCheckRobotsSecurityTxtCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  assert.equal(checkRobotsSecurityTxt().ok, true)
  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-robots-security-txt.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
