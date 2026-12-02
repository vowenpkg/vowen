import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import {
  getDefaultFormatting,
  stringifyWithFormatting,
} from '../../../../.vowen/scripts/check/_shared/utils.mts'

const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-config-refs-'))

const MOCK_KEY = Symbol.for('vowen.test.configRefsMocks')
const mockState = {
  getDefaultFormatting,
  stringifyWithFormatting,
  gitResult: {
    status: 0,
    stdout: '',
  } as { status: number | null; stdout: string | Buffer | undefined },
  logs: {
    log: [] as string[],
    fail: [] as string[],
    error: [] as string[],
    groups: 0,
    groupEnds: 0,
  },
  repoRoot: tmpRoot,
  runMainCalls: [] as Array<{
    fn: () => number
    meta: { describe: string; help: string; json: string }
  }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:config-refs-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.configRefsMocks')].repoRoot`,
      }
    }
    if (url === 'mock:config-refs-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configRefsMocks')]
          export function gitSync() { return state.gitResult }
        `,
      }
    }
    if (url === 'mock:config-refs-utils') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configRefsMocks')]
          export const getDefaultFormatting = state.getDefaultFormatting
          export const stringifyWithFormatting = state.stringifyWithFormatting
          export function getDefaultLogger() {
            return {
              log: msg => state.logs.log.push(msg),
              fail: msg => state.logs.fail.push(msg),
              error: msg => state.logs.error.push(msg),
              group: () => { state.logs.groups += 1 },
              groupEnd: () => { state.logs.groupEnds += 1 },
            }
          }
        `,
      }
    }
    if (url === 'mock:config-refs-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:config-refs-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.configRefsMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/config-refs-are-segregated-at-commit.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:config-refs-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:config-refs-git' }
      }
      if (specifier === './_shared/utils.mts') {
        return { shortCircuit: true, url: 'mock:config-refs-utils' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:config-refs-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:config-refs-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { isScannedFile, isTestPath, scanRepo, scanText } =
  await import('../../../../.vowen/scripts/check/config-refs-are-segregated-at-commit.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpRoot, { recursive: true, force: true })
})

function resetLogs(): void {
  mockState.logs.log.length = 0
  mockState.logs.fail.length = 0
  mockState.logs.error.length = 0
  mockState.logs.groups = 0
  mockState.logs.groupEnds = 0
}

describe('config-refs-are-segregated-at-commit', () => {
  it('registers entrypoint with runMain when invoked as main module', () => {
    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'native')
  })

  it('identifies test paths across prefixes, nested directories, and suffixes', () => {
    assert.equal(isTestPath('test/foo.mts'), true)
    assert.equal(isTestPath('packages\\pkg\\test\\bar.ts'), true)
    assert.equal(isTestPath('src/foo.test.mts'), true)
    assert.equal(isTestPath('src/foo.mts'), false)
  })

  it('filters scanned files to non-test, non-seed, non-self-referential source extensions', () => {
    assert.equal(isScannedFile('test/foo.mts'), false)
    assert.equal(isScannedFile('scripts/repo/bootstrap/vowen.mjs'), false)
    assert.equal(
      isScannedFile('.claude/hooks/vowen/_dist/vowen-pack.generated.cjs'),
      false,
    )
    assert.equal(
      isScannedFile(
        '.vowen/scripts/check/config-refs-are-segregated-at-commit.mts',
      ),
      false,
    )
    assert.equal(isScannedFile('src/loose-config-ref-burn-down.mts'), false)
    assert.equal(
      isScannedFile('packages/check/git/hooks/config-refs-are-segregated-at-edit.ts'),
      false,
    )
    assert.equal(isScannedFile('docs/guide.md'), false)
    assert.equal(isScannedFile('.config/repo/settings.json'), false)
    assert.equal(isScannedFile('src/index.mts'), true)
    assert.equal(isScannedFile('src/index.ts'), true)
    assert.equal(isScannedFile('src/index.mjs'), true)
    assert.equal(isScannedFile('src/index.cjs'), true)
  })

  it('scans text for loose .config references while honoring allow markers and segregated paths', () => {
    const sample = [
      "const okRepo = '.config/repo/lockstep.json'",
      "const okVowen = '.config/vowen/lockstep.json'",
      "const allowed = '.config/legacy.json' // loose-config-ref: allow",
      "const looseLit = '.config/lockstep.json'\r",
      "const looseJoin = path.join(root, '.config', 'settings.yaml')",
      `const longLine = '${'x'.repeat(130)} .config/long.toml'`,
    ].join('\n')

    const findings = scanText(sample, 'src/example.mts')
    assert.equal(findings.length, 3)
    assert.deepEqual(findings[0], {
      file: 'src/example.mts',
      line: 4,
      text: "const looseLit = '.config/lockstep.json'",
    })
    assert.deepEqual(findings[1], {
      file: 'src/example.mts',
      line: 5,
      text: "const looseJoin = path.join(root, '.config', 'settings.yaml')",
    })
    assert.equal(findings[2]?.line, 6)
    assert.equal(findings[2]?.text.length, 120)
  })

  it('scans tracked files under a repo root and skips missing or exempt files', t => {
    const repo = mkdtempSync(path.join(os.tmpdir(), 'vowen-config-repo-'))
    t.after(() => rmSync(repo, { recursive: true, force: true }))
    mkdirSync(path.join(repo, 'src'), { recursive: true })
    writeFileSync(
      path.join(repo, 'src', 'bad.mts'),
      "export const p = '.config/bad.json'\n",
      'utf8',
    )
    writeFileSync(
      path.join(repo, 'src', 'good.mts'),
      "export const p = '.config/repo/good.json'\n",
      'utf8',
    )

    mockState.gitResult = {
      status: 0,
      stdout: Buffer.from(
        'src/bad.mts\r\nsrc/good.mts\r\nsrc/missing.mts\r\ndocs/readme.md\r\n',
      ),
    }

    const findings = scanRepo({ root: repo })
    assert.deepEqual(findings, [
      {
        file: 'src/bad.mts',
        line: 1,
        text: "export const p = '.config/bad.json'",
      },
    ])

    mockState.gitResult = { status: 0, stdout: undefined }
    assert.deepEqual(scanRepo({ root: repo }), [])
  })

  it('runs main() cleanly and outputs JSON or human-readable reports', t => {
    const originalArgv = process.argv
    const chunks: string[] = []
    const writeMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        chunks.push(String(chunk))
        return true
      },
    )
    t.after(() => {
      process.argv = originalArgv
      writeMock.mock.restore()
    })

    const srcDir = path.join(tmpRoot, 'src')
    mkdirSync(srcDir, { recursive: true })
    t.after(() => rmSync(srcDir, { recursive: true, force: true }))
    writeFileSync(
      path.join(srcDir, 'clean.mts'),
      "export const ok = '.config/repo/ok.json'\n",
      'utf8',
    )
    writeFileSync(
      path.join(srcDir, 'dirty.mts'),
      "export const bad = '.config/bad.json'\n",
      'utf8',
    )

    // Clean human mode
    resetLogs()
    process.argv = ['node', 'script.mts']
    mockState.gitResult = { status: 0, stdout: 'src/clean.mts\n' }
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(mockState.logs.log, [
      'every .config reference is segregated',
    ])

    // Clean JSON mode
    chunks.length = 0
    process.argv = ['node', 'script.mts', '--json']
    assert.equal(mockState.runMainCalls[0]!.fn(), 0)
    assert.deepEqual(JSON.parse(chunks.join('')), { findings: [] })

    // Dirty JSON mode
    chunks.length = 0
    mockState.gitResult = { status: 0, stdout: 'src/dirty.mts\n' }
    assert.equal(mockState.runMainCalls[0]!.fn(), 1)
    assert.deepEqual(JSON.parse(chunks.join('')), {
      findings: [
        {
          file: 'src/dirty.mts',
          line: 1,
          text: "export const bad = '.config/bad.json'",
        },
      ],
    })

    // Dirty human mode
    resetLogs()
    process.argv = ['node', 'script.mts']
    assert.equal(mockState.runMainCalls[0]!.fn(), 1)
    assert.equal(mockState.logs.fail.length, 1)
    assert.equal(mockState.logs.groups, 1)
    assert.equal(mockState.logs.groupEnds, 1)
    assert.equal(mockState.logs.error.length, 2)
    assert.match(mockState.logs.error[0]!, /^src\/dirty\.mts:1:/)
    assert.match(mockState.logs.error[1]!, /Fix: point at/)
  })
})
