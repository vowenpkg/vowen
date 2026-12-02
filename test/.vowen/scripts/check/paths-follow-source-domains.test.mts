import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockGitResult {
  status: number | null
  stdout: string | Buffer
}

interface MockState {
  errors: string[]
  gitSyncImpl: (args: readonly string[], options?: unknown) => MockGitResult
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
}

const STATE_SYMBOL = Symbol.for('vowen.test.pathsFollowSourceDomains.state')
const tempRepoRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-paths-domains-'))

const state: MockState = {
  errors: [],
  gitSyncImpl: () => ({ status: 0, stdout: '' }),
  repoRoot: tempRepoRoot,
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = state

const TARGET_URL = pathToFileURL(
  path.resolve(
    import.meta.dirname,
    '../../../../.vowen/scripts/check/paths-follow-source-domains.mts',
  ),
).href

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:domains-git-exec' }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:domains-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:domains-script-output' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:domains-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:domains-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:domains-git-exec') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsFollowSourceDomains.state')]
          export function gitSync(args, options) {
            return s.gitSyncImpl(args, options)
          }
        `,
      }
    }
    if (url === 'mock:domains-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsFollowSourceDomains.state')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === 'mock:domains-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsFollowSourceDomains.state')]
          export function getScriptLogger() {
            return {
              error(msg) { s.errors.push(String(msg)) },
            }
          }
        `,
      }
    }
    if (url === 'mock:domains-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: 'export function isMainModule() { return true }',
      }
    }
    if (url === 'mock:domains-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.pathsFollowSourceDomains.state')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/check/paths-follow-source-domains.mts')

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  rmSync(tempRepoRoot, { recursive: true, force: true })
  mkdirSync(tempRepoRoot, { recursive: true })
  state.errors = []
  state.gitSyncImpl = () => ({ status: 0, stdout: '' })
})

function writeRepoFile(relPath: string, content: string): void {
  const abs = path.join(tempRepoRoot, relPath)
  mkdirSync(path.dirname(abs), { recursive: true })
  writeFileSync(abs, content, 'utf8')
}

describe('paths-follow-source-domains', () => {
  it('registers runMain entrypoint with expected metadata', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]?.fn, main)
    assert.equal(state.runMainCalls[0]?.meta.json, 'result')
    assert.match(
      state.runMainCalls[0]?.meta.describe ?? '',
      /domain organization/,
    )
  })

  it('throws when git ls-files returns non-zero status', () => {
    state.gitSyncImpl = (args, options) => {
      assert.deepEqual(args, [
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
      ])
      assert.deepEqual(options, { cwd: tempRepoRoot })
      return { status: 1, stdout: '' }
    }

    assert.throws(
      () => main(),
      /Path layout inventory failed at the repository\. Expected a Git file list\./,
    )
  })

  it('returns exitCode 0 when path layout is clean and ignores missing/non-script files', () => {
    writeRepoFile(
      'scripts/vowen/paths/git/exec.mts',
      "import path from 'node:path'\nexport function gitPath(root: string) { return path.join(root, '.git') }\n",
    )
    writeRepoFile('scripts/vowen/git/exec.mts', 'export const ok = true\n')
    writeRepoFile('README.md', '# Docs\n')

    state.gitSyncImpl = () => ({
      status: 0,
      stdout: [
        'scripts/vowen/paths/git/exec.mts',
        'scripts/vowen/paths/git/exec.mts',
        'scripts/vowen/git/exec.mts',
        'scripts/vowen/missing.mts',
        'README.md',
        '',
      ].join('\0'),
    })

    const result = main()
    assert.equal(result.exitCode, 0)
    assert.deepEqual(result.data, { findings: [] })
    assert.deepEqual(state.errors, [])
  })

  it('logs violations and returns exitCode 1 when path layout findings exist', () => {
    writeRepoFile(
      'scripts/vowen/git/paths/bad.mts',
      "import path from 'node:path'\nexport function badPath(root: string) { return path.join(root, 'bad') }\n",
    )
    writeRepoFile(
      'scripts/repo/paths/orphan/helper.mts',
      "import path from 'node:path'\nexport function orphanPath(root: string) { return path.join(root, 'x') }\n",
    )

    state.gitSyncImpl = () => ({
      status: 0,
      stdout: [
        'scripts/vowen/git/paths/bad.mts',
        'scripts/repo/paths/orphan/helper.mts',
      ].join('\0'),
    })

    const result = main()
    assert.equal(result.exitCode, 1)
    assert.equal(result.data.findings.length, 2)
    assert.equal(state.errors.length, 2)
    assert.match(
      state.errors[0]!,
      /Path layout violation at scripts\/vowen\/git\/paths\/bad\.mts: nested-path-directory\. Expected scripts\/vowen\/paths\/git\/bad\.mts\./,
    )
    assert.match(
      state.errors[1]!,
      /Path layout violation at scripts\/repo\/paths\/orphan\/helper\.mts: unknown-path-domain\./,
    )
  })
})
