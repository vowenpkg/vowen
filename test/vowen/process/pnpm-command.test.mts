import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import {
  getEnvValue,
  resolvePinnedPathPnpm,
  resolvePnpmCommand,
  resolvePnpmEntry,
} from '../../../.vowen/scripts/process/pnpm-command.mts'

function temporaryDirectory(t: test.TestContext): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-command-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test('pnpm environment reader treats empty values as absent', () => {
  const key = 'VOWEN_TEST_PNPM_ENTRY'
  const before = process.env[key]
  try {
    delete process.env[key]
    assert.equal(getEnvValue(key), undefined)
    process.env[key] = '   '
    assert.equal(getEnvValue(key), undefined)
    process.env[key] = ' /path/to/pnpm '
    assert.equal(getEnvValue(key), ' /path/to/pnpm ')
  } finally {
    if (before === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = before
    }
  }
})

test('pnpm entry resolver returns an existing reported entry directly', t => {
  const directory = temporaryDirectory(t)
  const entry = path.join(directory, 'pnpm.cjs')
  writeFileSync(entry, '')
  assert.equal(resolvePnpmEntry(entry), entry)
})

test('pnpm entry resolver substitutes a valid sibling ESM entry', t => {
  const directory = temporaryDirectory(t)
  const bin = path.join(directory, 'bin')
  mkdirSync(bin)
  const cjs = path.join(bin, 'pnpm.cjs')
  const mjs = path.join(bin, 'pnpm.mjs')
  writeFileSync(mjs, '')
  writeFileSync(
    path.join(directory, 'package.json'),
    JSON.stringify({ name: 'pnpm' }),
  )
  assert.equal(resolvePnpmEntry(cjs), mjs)
})

test('pnpm entry resolver rejects missing or unrelated installations', t => {
  const directory = temporaryDirectory(t)
  assert.throws(
    () => resolvePnpmEntry(path.join(directory, 'pnpm')),
    /entrypoint is unavailable/u,
  )
  const bin = path.join(directory, 'bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'pnpm.mjs'), '')
  writeFileSync(
    path.join(directory, 'package.json'),
    JSON.stringify({ name: 'other' }),
  )
  assert.throws(
    () => resolvePnpmEntry(path.join(bin, 'pnpm.cjs')),
    /entrypoint is unavailable/u,
  )
})

test('pnpm command uses the Node runtime for JS entries and pnpm for default execution', t => {
  const directory = temporaryDirectory(t)
  const entry = path.join(directory, 'pnpm.mjs')
  writeFileSync(entry, '')
  const key = 'npm_execpath'
  const before = process.env[key]
  try {
    process.env[key] = entry
    assert.deepEqual(resolvePnpmCommand(['--version']), {
      command: process.execPath,
      args: [entry, '--version'],
    })
    delete process.env[key]
    assert.deepEqual(resolvePnpmCommand(['--version']), {
      command: 'pnpm',
      args: ['--version'],
    })
  } finally {
    if (before === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = before
    }
  }
})

test('pinned pnpm path resolver always returns a string', () => {
  assert.equal(typeof resolvePinnedPathPnpm(), 'string')
})
