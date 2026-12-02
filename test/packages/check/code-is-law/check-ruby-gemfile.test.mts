import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkRubyGemfile,
  checkRubyGemfileText,
  runCheckRubyGemfileCli,
} from '../../../../packages/check/code-is-law/check-ruby-gemfile.mts'

test('checkRubyGemfileText catches plaintext sources, embedded creds, and unpinned git gems', () => {
  const clean = [
    '# ruby deps',
    "source 'https://rubygems.org'",
    "gem 'rails', '~> 8.0'",
    "gem 'foo', github: 'org/foo', tag: 'v1.2.3'",
  ].join('\n')
  assert.deepEqual(checkRubyGemfileText(clean), [])

  const bad = [
    "source 'http://rubygems.org'",
    "source 'https://user:pass@gems.example.com'",
    "gem 'bar', github: 'org/bar'",
  ].join('\n')
  assert.deepEqual(
    checkRubyGemfileText(bad).map(v => v.rule),
    [
      'gemfile-plaintext-source',
      'gemfile-embedded-creds',
      'gemfile-unpinned-git-gem',
    ],
  )
})

test('checkRubyGemfile runs on temp fixtures and live Vowen repo', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gemfile-'))
  try {
    assert.equal(checkRubyGemfile(root).present, false)
    assert.equal(runCheckRubyGemfileCli([], root), 0)

    writeFileSync(path.join(root, 'Gemfile'), "source 'https://rubygems.org'\n")
    assert.equal(runCheckRubyGemfileCli([], root), 0)
    assert.equal(runCheckRubyGemfileCli(['--json'], root), 0)

    writeFileSync(path.join(root, 'Gemfile'), "source 'http://rubygems.org'\n")
    assert.equal(runCheckRubyGemfileCli([], root), 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-ruby-gemfile.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
  assert.equal(checkRubyGemfile().ok, true)
})
