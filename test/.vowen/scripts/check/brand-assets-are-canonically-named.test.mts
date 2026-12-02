import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

interface LogEntry {
  readonly level: 'log' | 'warn'
  readonly message: string
}

interface BrandAssetsMockState {
  logs: LogEntry[]
  runMainCalls: Array<{
    fn: () => unknown
    meta: { describe: string; help: string; json: string }
  }>
  setRepoRoot: (value: string) => void
}

const MOCK_KEY = Symbol.for('vowen.test.brandAssetsMocks')
const mockState: BrandAssetsMockState = {
  logs: [],
  runMainCalls: [],
  setRepoRoot: () => {},
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:brand-assets-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:brand-assets-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brandAssetsMocks')]
          export function runMain(fn, meta) {
            state.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    if (url === 'mock:brand-assets-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brandAssetsMocks')]
          const logger = {
            log(message) { state.logs.push({ level: 'log', message }) },
            warn(message) { state.logs.push({ level: 'warn', message }) },
          }
          export function getScriptLogger() {
            return logger
          }
        `,
      }
    }
    if (url === 'mock:brand-assets-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.brandAssetsMocks')]
          export let REPO_ROOT = ''
          state.setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/brand-assets-are-canonically-named.mts',
      )
    ) {
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:brand-assets-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:brand-assets-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:brand-assets-logger' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:brand-assets-paths' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { brandDir, canonicalBrandIssue, main, scanBrandDir } =
  await import('../../../../.vowen/scripts/check/brand-assets-are-canonically-named.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('entrypoint guard registers main with SCRIPT_META and invokes main', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brand-assets-entry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mockState.logs = []
  mockState.setRepoRoot(dir)

  assert.equal(mockState.runMainCalls.length, 1)
  const entry = mockState.runMainCalls[0]!
  assert.equal(entry.meta.json, 'result')
  assert.match(entry.meta.describe, /assets\/ brand marks/)
  assert.match(entry.meta.help, /brand-assets-are-canonically-named/)
  entry.fn()
  assert.equal(mockState.logs.length, 1)
  assert.match(mockState.logs[0]!.message, /skipped/)
})

test('brandDir resolves assets directory under repoRoot', () => {
  assert.equal(
    brandDir('/tmp/example-repo'),
    path.join('/tmp/example-repo', 'assets'),
  )
})

test('canonicalBrandIssue accepts canonical mark names and rejects malformed ones', () => {
  for (const valid of [
    'combomark.svg',
    'combomark-dark.png',
    'logomark.png',
    'logomark-inverse.svg',
    'wordmark.svg',
    'wordmark-light.png',
  ]) {
    assert.equal(canonicalBrandIssue(valid), undefined, valid)
  }

  assert.equal(
    canonicalBrandIssue('logomark'),
    'no extension (expected .svg or .png)',
  )
  assert.equal(
    canonicalBrandIssue('.svg'),
    'no extension (expected .svg or .png)',
  )
  assert.equal(
    canonicalBrandIssue('logomark.jpg'),
    "extension '.jpg' is not .svg or .png",
  )
  assert.equal(
    canonicalBrandIssue('badge.svg'),
    "unknown mark 'badge' (expected combomark / logomark / wordmark)",
  )
  assert.equal(
    canonicalBrandIssue('logomark-mono.svg'),
    "unknown variant 'mono' (expected dark / inverse / light)",
  )
  assert.equal(
    canonicalBrandIssue('logomark-dark-extra.svg'),
    'too many name segments (expected <mark>[-dark|-inverse|-light].<ext>)',
  )
})

test('scanBrandDir returns empty for missing dir and ignores dotfiles, dirs, and out-of-scope files', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brand-assets-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  assert.deepEqual(scanBrandDir(path.join(dir, 'missing')), [])

  const assets = path.join(dir, 'assets')
  mkdirSync(assets)
  mkdirSync(path.join(assets, 'logomark-subdir.svg'))
  writeFileSync(path.join(assets, '.DS_Store'), '')
  writeFileSync(path.join(assets, 'vowen-shield.svg'), '')
  writeFileSync(path.join(assets, 'coverage.svg'), '')
  writeFileSync(path.join(assets, 'favicon-32.png'), '')
  writeFileSync(path.join(assets, 'logomark-dark.svg'), '')
  writeFileSync(path.join(assets, 'wordmark-mono.svg'), '')
  writeFileSync(path.join(assets, 'combomark.jpg'), '')

  assert.deepEqual(scanBrandDir(assets), [
    {
      file: 'combomark.jpg',
      message: "extension '.jpg' is not .svg or .png",
    },
    {
      file: 'wordmark-mono.svg',
      message: "unknown variant 'mono' (expected dark / inverse / light)",
    },
  ])
})

test('main reports skipped, OK, and non-canonical failures cleanly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'brand-assets-main-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const prevExitCode = process.exitCode

  try {
    mockState.setRepoRoot(dir)
    mockState.logs = []
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          'brand-assets-are-canonically-named: skipped (no assets/ — repo carries no brand marks).',
      },
    ])

    const assets = path.join(dir, 'assets')
    mkdirSync(assets)
    writeFileSync(path.join(assets, 'logomark.svg'), '')
    mockState.logs = []
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, undefined)
    assert.deepEqual(mockState.logs, [
      {
        level: 'log',
        message:
          'brand-assets-are-canonically-named: OK — every brand mark matches <mark>[-dark|-inverse|-light].<svg|png>.',
      },
    ])

    writeFileSync(path.join(assets, 'logomark-bad.svg'), '')
    mockState.logs = []
    process.exitCode = undefined
    main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.logs[0]!.level, 'warn')
    assert.match(mockState.logs[0]!.message, /1 non-canonical brand file/)
    assert.match(mockState.logs[1]!.message, /logomark-bad\.svg/)
    assert.match(mockState.logs[2]!.message, /Rename to/)
  } finally {
    process.exitCode = prevExitCode
  }
})
