import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface ExternalRefsMockState {
  debugCalls: Array<{ args: unknown[]; namespaces: string }>
  loggerErrors: string[]
  loggerFails: string[]
  loggerLogs: string[]
  loggerSubsteps: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => number; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
  spawnCalls: Array<{ args: string[]; command: string }>
  spawnResult: { status: number | null; stdout: string | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.externalRefsCarryShaAndLabel')
const state: ExternalRefsMockState = {
  debugCalls: [],
  loggerErrors: [],
  loggerFails: [],
  loggerLogs: [],
  loggerSubsteps: [],
  repoRoot: '',
  runMainCalls: [],
  spawnCalls: [],
  spawnResult: { status: 0, stdout: '' },
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/external-refs-carry-sha-and-label.mts'),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:extrefs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalRefsCarryShaAndLabel')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:extrefs-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalRefsCarryShaAndLabel')]
          export function getScriptLogger() {
            return {
              error: msg => s.loggerErrors.push(String(msg)),
              fail: msg => s.loggerFails.push(String(msg)),
              log: msg => s.loggerLogs.push(String(msg)),
              substep: msg => s.loggerSubsteps.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:extrefs-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalRefsCarryShaAndLabel')]
          export function debugNs(namespaces, ...args) {
            s.debugCalls.push({ args, namespaces })
          }
        `,
      }
    }
    if (url === 'mock:extrefs-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalRefsCarryShaAndLabel')]
          export function spawnSync(command, args) {
            s.spawnCalls.push({ args, command })
            return s.spawnResult
          }
        `,
      }
    }
    if (url === 'mock:extrefs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() { return true }
        `,
      }
    }
    if (url === 'mock:extrefs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.externalRefsCarryShaAndLabel')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-script-output' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-debug' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-child-process' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:extrefs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  countGithubRefs,
  findGithubRefsInLine,
  findRefFindings,
  hasTrailingLabel,
  isContentAddressedName,
  isFullCommitSha,
  isGeneratedSource,
  listExternalRefSources,
  main,
} =
  await import('../../../../.vowen/scripts/check/external-refs-carry-sha-and-label.mts')

const VALID_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-extrefs-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeRepoFile(
  repoRoot: string,
  relPath: string,
  content: string,
): void {
  const fullPath = path.join(repoRoot, relPath)
  mkdirSync(path.dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, 'utf8')
}

after(() => {
  hooks.deregister()
})

beforeEach(() => {
  state.debugCalls = []
  state.loggerErrors = []
  state.loggerFails = []
  state.loggerLogs = []
  state.loggerSubsteps = []
  state.spawnCalls = []
  state.spawnResult = { status: 0, stdout: '' }
})

describe('external-refs-carry-sha-and-label', () => {
  it('registers runMain entrypoint metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    assert.equal(state.runMainCalls[0]!.fn(), 0)
  })

  it('isFullCommitSha validates 40 lowercase hex characters', () => {
    assert.equal(isFullCommitSha(VALID_SHA), true)
    assert.equal(isFullCommitSha(VALID_SHA.slice(0, 39)), false)
    assert.equal(isFullCommitSha(`${VALID_SHA}a`), false)
    assert.equal(isFullCommitSha(VALID_SHA.toUpperCase()), false)
    assert.equal(isFullCommitSha(`${'0'.repeat(39)}g`), false)
    assert.equal(isFullCommitSha(`${'0'.repeat(39)}/`), false)
    assert.equal(isFullCommitSha(`${'0'.repeat(39)}:`), false)
  })

  it('isContentAddressedName recognizes trailing 7+ hex segments', () => {
    assert.equal(isContentAddressedName('bundle-7db5bc4592dda'), true)
    assert.equal(isContentAddressedName('asset_abcdef0'), true)
    assert.equal(isContentAddressedName('tool.1234567'), true)
    assert.equal(isContentAddressedName('abcdef0'), true)
    assert.equal(isContentAddressedName('bundle-abcdef'), false)
    assert.equal(isContentAddressedName('v1.2.3'), false)
    assert.equal(isContentAddressedName('latest'), false)
    assert.equal(isContentAddressedName(''), false)
  })

  it('hasTrailingLabel requires a non-empty comment after #', () => {
    assert.equal(hasTrailingLabel('/tool.tgz # v1.2.3'), true)
    assert.equal(hasTrailingLabel('/tool.tgz #   '), false)
    assert.equal(hasTrailingLabel('/tool.tgz'), false)
  })

  it('findGithubRefsInLine parses releases/download, gh release download, and github.com archive/raw URLs', () => {
    assert.deepEqual(
      findGithubRefsInLine(
        'curl -fsSL https://github.com/org/repo/releases/download/v1.0.0/app.tgz',
      ).map(r => r.ref),
      ['v1.0.0'],
    )
    assert.deepEqual(
      findGithubRefsInLine('https://github.com/org/repo/releases/download//a'),
      [],
    )
    assert.deepEqual(
      findGithubRefsInLine(
        'gh release download   pkg/v2.0.0 --repo org/repo',
      ).map(r => r.ref),
      ['pkg/v2.0.0'],
    )
    assert.deepEqual(
      findGithubRefsInLine('gh release download --repo org/repo'),
      [],
    )
    assert.deepEqual(findGithubRefsInLine('gh release download   '), [])

    assert.deepEqual(
      findGithubRefsInLine(
        `https://github.com/org/repo/archive/${VALID_SHA}.tar.gz`,
      ).map(r => r.ref),
      [VALID_SHA],
    )
    assert.deepEqual(
      findGithubRefsInLine(
        'https://github.com/org/repo/archive/refs/tags/v1.2.3.zip',
      ).map(r => r.ref),
      ['v1.2.3'],
    )
    assert.deepEqual(
      findGithubRefsInLine(
        'https://github.com/org/repo/archive/refs/heads/main.tgz',
      ).map(r => r.ref),
      ['main'],
    )
    assert.deepEqual(
      findGithubRefsInLine(
        `https://github.com/org/repo/raw/${VALID_SHA}/script.sh`,
      ).map(r => r.ref),
      [VALID_SHA],
    )

    const nonMatchingLines = [
      'github.com/org',
      'github.com//repo/raw/main',
      'github.com/org/',
      'github.com/org/repo',
      'github.com/org/repo/issues/123',
      'github.com/org/repo/raw',
      'github.com/org/repo/raw/',
      'github.com/org/repo/archive/refs/',
      'github.com/org/repo/archive/refs/tags',
      'github.com/org/repo/archive/refs/tags/',
    ]
    for (const line of nonMatchingLines) {
      assert.deepEqual(findGithubRefsInLine(line), [], line)
    }
  })

  it('findRefFindings and countGithubRefs classify compliant, unlabeled, and mutable refs', () => {
    const text = [
      `https://github.com/o/r/releases/download/${VALID_SHA}/tool.tgz # v1.0.0`,
      `https://github.com/o/r/releases/download/${VALID_SHA}/tool.tgz`,
      'https://github.com/o/r/releases/download/bundle-1234567/tool.tgz',
      'gh release download v2.1.0',
    ].join('\r\n')

    assert.equal(countGithubRefs(text), 4)
    assert.deepEqual(findRefFindings(text, '.github/workflows/ci.yml'), [
      {
        file: '.github/workflows/ci.yml',
        kind: 'unlabeled',
        line: 2,
        ref: VALID_SHA,
      },
      {
        file: '.github/workflows/ci.yml',
        kind: 'mutable',
        line: 4,
        ref: 'v2.1.0',
      },
    ])
  })

  it('isGeneratedSource and listExternalRefSources filter git ls-files output', () => {
    assert.equal(isGeneratedSource('.github/workflows/ci.lock.yml'), true)
    assert.equal(isGeneratedSource('.github/workflows/ci.yml'), false)

    state.spawnResult = { status: 1, stdout: '.github/workflows/ci.yml\n' }
    assert.deepEqual(listExternalRefSources('/tmp/repo'), [])

    state.spawnResult = { status: 0, stdout: undefined }
    assert.deepEqual(listExternalRefSources('/tmp/repo'), [])

    state.spawnResult = {
      status: 0,
      stdout: [
        '',
        ' .github/workflows/ci.yml ',
        '.github/workflows/ci.lock.yml',
        'Dockerfile',
      ].join('\r\n'),
    }
    assert.deepEqual(listExternalRefSources('/tmp/repo'), [
      '.github/workflows/ci.yml',
      'Dockerfile',
    ])
  })

  it('main handles clean repos in normal and --quiet modes', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot!(dir)
    writeRepoFile(
      dir,
      '.github/workflows/clean.yml',
      `url: https://github.com/o/r/raw/${VALID_SHA}/a.sh # v1.0.0\n`,
    )
    state.spawnResult = {
      status: 0,
      stdout: '.github/workflows/clean.yml\n',
    }

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })

    process.argv = ['node', 'external-refs-carry-sha-and-label.mts']
    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 1)

    state.debugCalls = []
    process.argv = ['node', 'external-refs-carry-sha-and-label.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(state.debugCalls.length, 0)
  })

  it('main logs findings in report-only mode and skips unreadable files', t => {
    const dir = makeTempDir(t)
    state.setRepoRoot!(dir)
    writeRepoFile(
      dir,
      'Dockerfile',
      'RUN curl -fsSL https://github.com/o/r/releases/download/v1.0.0/bin\n',
    )
    state.spawnResult = {
      status: 0,
      stdout: 'Dockerfile\nmissing.yml\n',
    }

    const prevArgv = process.argv
    t.after(() => {
      process.argv = prevArgv
    })
    process.argv = ['node', 'external-refs-carry-sha-and-label.mts']

    assert.equal(main(), 0)
    assert.equal(state.loggerFails.length, 1)
    assert.ok(state.loggerFails[0]!.includes('(report-only)'))
    assert.equal(state.loggerSubsteps.length, 1)
    assert.ok(
      state.loggerSubsteps[0]!.includes('Dockerfile:1  [mutable]  v1.0.0'),
    )
    assert.equal(state.loggerLogs.length, 1)
    assert.ok(state.loggerLogs[0]!.includes('report-only mode: exiting 0'))
  })
})
