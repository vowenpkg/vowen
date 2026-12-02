import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, beforeEach, describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'

import { findWorkspacePackages as realFindWorkspacePackages } from '../../../../.vowen/scripts/check/package-files-are-allowlisted.mts'
import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  customPkgDirs: string[] | null
  isMain: boolean
  logs: string[]
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  stderr: string[]
}

const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-files-field-test-'))

const MOCK_KEY = Symbol.for('vowen.test.publishedPackagesHaveFilesField')
const REAL_FIND_KEY = Symbol.for(
  'vowen.test.publishedPackagesHaveFilesField.realFind',
)

const state: MockState = {
  customPkgDirs: null,
  isMain: true,
  logs: [],
  repoRoot: tempRoot,
  runMainCalls: [],
  stderr: [],
}

const globals = globalThis as Record<PropertyKey, unknown>
globals[MOCK_KEY] = state
globals[REAL_FIND_KEY] = realFindWorkspacePackages

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/published-packages-have-files-field.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/script-output.mts'),
).href
const ALLOWLISTED_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/package-files-are-allowlisted.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const IS_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/is-main-module.mts'),
).href
const RUN_MAIN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'process/main/run.mts'),
).href

const MOCK_QUERY = '?files-field-mock=1'
const MOCKED_URLS = new Set([
  SCRIPT_OUTPUT_URL,
  ALLOWLISTED_URL,
  PATHS_URL,
  IS_MAIN_URL,
  RUN_MAIN_URL,
])

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCKED_URLS.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${SCRIPT_OUTPUT_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField')]
          const logger = {
            log: msg => s.logs.push(String(msg)),
            info: () => {},
            warn: () => {},
            error: () => {},
            fail: () => {},
          }
          export function getScriptLogger() { return logger }
          export function writeScriptStderr(chunk) {
            s.stderr.push(String(chunk))
            return true
          }
        `,
      }
    }
    if (url === `${ALLOWLISTED_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField')]
          const realFind = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField.realFind')]
          export function findWorkspacePackages(repoRoot) {
            return s.customPkgDirs ?? realFind(repoRoot)
          }
        `,
      }
    }
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField')]
          export const REPO_ROOT = s.repoRoot
        `,
      }
    }
    if (url === `${IS_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField')]
          export function isMainModule() { return s.isMain }
        `,
      }
    }
    if (url === `${RUN_MAIN_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishedPackagesHaveFilesField')]
          export function runMain(fn, meta) {
            s.runMainCalls.push({ fn, meta })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const mod =
  await import('../../../../.vowen/scripts/check/published-packages-have-files-field.mts')

function makeRepo(name: string): string {
  const dir = path.join(tempRoot, name)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(dir, { recursive: true })
  return dir
}

function writeJson(filePath: string, data: unknown): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(data, undefined, 2))
}

after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
  delete globals[REAL_FIND_KEY]
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('published-packages-have-files-field', () => {
  beforeEach(() => {
    state.customPkgDirs = null
    state.logs.length = 0
    state.stderr.length = 0
    mock.restoreAll()
  })

  it('registers entrypoint via runMain when imported as main module', () => {
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')
    const prevExitCode = process.exitCode
    try {
      state.runMainCalls[0]!.fn()
      assert.equal(process.exitCode, 0)
    } finally {
      process.exitCode = prevExitCode
    }
  })

  it('readPackageJson handles missing, malformed, and valid manifests', () => {
    const dir = makeRepo('read-pkg')
    assert.equal(mod.readPackageJson(dir), undefined)

    const badDir = path.join(dir, 'bad')
    mkdirSync(badDir, { recursive: true })
    writeFileSync(path.join(badDir, 'package.json'), '{not-json')
    assert.equal(mod.readPackageJson(badDir), undefined)

    const goodDir = path.join(dir, 'good')
    writeJson(path.join(goodDir, 'package.json'), {
      name: 'good-pkg',
      files: ['dist'],
    })
    assert.deepEqual(mod.readPackageJson(goodDir), {
      name: 'good-pkg',
      files: ['dist'],
    })
  })

  it('checkFilesField skips private, nameless, allowlisted, and files-declared packages', () => {
    assert.equal(
      mod.checkFilesField({ name: 'priv', private: true }, 'package.json'),
      undefined,
    )
    assert.equal(mod.checkFilesField({}, 'package.json'), undefined)
    assert.equal(
      mod.checkFilesField(
        { name: 'with-files', files: ['dist'] },
        'package.json',
      ),
      undefined,
    )

    mock.method(mod.FILES_FIELD_ALLOWLIST, 'has', (name: string) => {
      return name === '@scope/exempt'
    })
    assert.equal(
      mod.checkFilesField({ name: '@scope/exempt' }, 'package.json'),
      undefined,
    )

    assert.deepEqual(
      mod.checkFilesField({ name: '@scope/missing' }, 'pkg/package.json'),
      { pkgName: '@scope/missing', relPath: 'pkg/package.json' },
    )
  })

  it('collectFindings discovers workspace packages, handles root relative path, and skips unreadable dirs', () => {
    const repo = makeRepo('collect-repo')
    writeFileSync(
      path.join(repo, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n',
    )
    writeJson(path.join(repo, 'package.json'), {
      name: 'root-pkg',
    })
    writeJson(path.join(repo, 'packages/ok/package.json'), {
      name: 'ok-pkg',
      files: ['dist'],
    })
    writeJson(path.join(repo, 'packages/missing/package.json'), {
      name: 'missing-pkg',
    })

    const findings = mod.collectFindings(repo)
    assert.deepEqual(findings, [
      { pkgName: 'root-pkg', relPath: 'package.json' },
      { pkgName: 'missing-pkg', relPath: 'packages/missing/package.json' },
    ])

    state.customPkgDirs = [path.join(repo, 'nonexistent')]
    assert.deepEqual(mod.collectFindings(repo), [])
  })

  it('runCheck reports clean and singular/plural missing-files findings in report mode', () => {
    const cleanRepo = makeRepo('clean-repo')
    writeJson(path.join(cleanRepo, 'package.json'), {
      name: 'clean-pkg',
      files: ['index.js'],
    })
    assert.equal(mod.runCheck(cleanRepo), 0)
    assert.equal(state.logs.length, 1)
    assert.match(state.logs[0]!, /all publishable packages declare `files`/)

    state.stderr.length = 0
    const singleRepo = makeRepo('single-repo')
    writeJson(path.join(singleRepo, 'package.json'), {
      name: 'single-pkg',
    })
    assert.equal(mod.runCheck(singleRepo), 0)
    assert.match(state.stderr.join(''), /1 publishable package missing/)
    assert.match(state.stderr.join(''), /single-pkg \(package\.json\)/)

    state.stderr.length = 0
    const multiRepo = makeRepo('multi-repo')
    writeFileSync(
      path.join(multiRepo, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n',
    )
    writeJson(path.join(multiRepo, 'package.json'), { name: 'root-pkg' })
    writeJson(path.join(multiRepo, 'packages/a/package.json'), {
      name: 'pkg-a',
    })
    assert.equal(mod.runCheck(multiRepo), 0)
    assert.match(state.stderr.join(''), /2 publishable packages missing/)
  })

  it('main sets process.exitCode from runCheck(REPO_ROOT)', () => {
    writeJson(path.join(tempRoot, 'package.json'), {
      name: 'temp-root-pkg',
      files: ['dist'],
    })
    const prevExitCode = process.exitCode
    try {
      process.exitCode = undefined
      mod.main()
      assert.equal(process.exitCode, 0)
    } finally {
      process.exitCode = prevExitCode
    }
  })
})
