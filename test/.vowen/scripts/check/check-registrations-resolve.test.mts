import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface GitResponse {
  status: number
  stdout: string
}

interface RegistrationsMockState {
  debugs: Array<[string, string]>
  errors: string[]
  gitSync: (args: readonly string[], options?: unknown) => GitResponse
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.checkRegistrationsResolve')
const state: RegistrationsMockState = {
  debugs: [],
  errors: [],
  gitSync: () => ({ status: 1, stdout: '' }),
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/check-registrations-resolve.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-paths' }
      }
      if (specifier === '../git/exec.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-git' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-logger' }
      }
      if (specifier === './debug.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-debug' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:reg-resolve-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:reg-resolve-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:reg-resolve-git') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')]
          export function gitSync(args, options) {
            return s.gitSync(args, options)
          }
        `,
      }
    }
    if (url === 'mock:reg-resolve-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')]
          export function getScriptLogger() {
            return {
              error: msg => s.errors.push(msg),
              fail: msg => s.errors.push(msg),
              warn: msg => s.errors.push(msg),
              info: () => {},
              log: () => {},
            }
          }
        `,
      }
    }
    if (url === 'mock:reg-resolve-debug') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')]
          export function debugNs(ns, msg) { s.debugs.push([ns, msg]) }
        `,
      }
    }
    if (url === 'mock:reg-resolve-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')].isMain
          }
        `,
      }
    }
    if (url === 'mock:reg-resolve-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.checkRegistrationsResolve')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  EXEMPT_CHECKS,
  collectWiredChecks,
  extractRegisteredCheckPaths,
  findDanglingRegistrations,
  findUnregisteredChecks,
  listVowenCheckFiles,
  main,
  registrationSources,
} =
  await import('../../../../.vowen/scripts/check/check-registrations-resolve.mts')

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-reg-resolve-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

describe('check-registrations-resolve', () => {
  const originalExitCode = process.exitCode

  afterEach(() => {
    state.debugs = []
    state.errors = []
    state.gitSync = () => ({ status: 1, stdout: '' })
    process.exitCode = originalExitCode
  })

  it('extracts unique registered check paths in source order', () => {
    const source = `
      run('scripts/vowen/check/a-is-ok.mts')
      run('scripts/vowen/check/b-is-ok.mts')
      run('scripts/vowen/check/a-is-ok.mts')
      run('scripts/repo/check/c-is-ok.mts')
    `
    assert.deepEqual(extractRegisteredCheckPaths(source), [
      'scripts/vowen/check/a-is-ok.mts',
      'scripts/vowen/check/b-is-ok.mts',
    ])
  })

  it('finds dangling registrations using the provided resolver', () => {
    assert.deepEqual(
      findDanglingRegistrations(
        ['scripts/vowen/check/a.mts', 'scripts/vowen/check/b.mts'],
        p => p.endsWith('a.mts'),
      ),
      ['scripts/vowen/check/b.mts'],
    )
  })

  it('discovers registration sources across current and legacy step dirs', t => {
    const root = makeTempDir(t)
    writeFile(path.join(root, '.vowen/scripts/checks/categories.mts'))
    writeFile(path.join(root, '.vowen/scripts/checks/steps.mts'))
    writeFile(path.join(root, '.vowen/scripts/checks/steps-release.mts'))
    writeFile(path.join(root, '.vowen/scripts/checks/other.mts'))
    writeFile(path.join(root, '.vowen/scripts/checks/steps-ignored.txt'))
    writeFile(path.join(root, '.vowen/scripts/_shared/check-steps-extra.mts'))

    assert.deepEqual(registrationSources(root, '').toSorted(), [
      '.vowen/scripts/_shared/check-steps-extra.mts',
      '.vowen/scripts/check.mts',
      '.vowen/scripts/checks/categories.mts',
      '.vowen/scripts/checks/steps-release.mts',
      '.vowen/scripts/checks/steps.mts',
    ])

    assert.deepEqual(registrationSources(root, 'template/base/universal/'), [
      'template/base/universal/.vowen/scripts/check.mts',
    ])
  })

  it('lists vowen check files and finds unregistered non-exempt checks', t => {
    const emptyRoot = makeTempDir(t)
    assert.deepEqual(listVowenCheckFiles(emptyRoot, ''), [])

    const root = makeTempDir(t)
    writeFile(path.join(root, '.vowen/scripts/check/wired.mts'))
    writeFile(path.join(root, '.vowen/scripts/check/orphaned.mts'))
    writeFile(
      path.join(root, '.vowen/scripts/check/artifact-gates-are-real.mts'),
    )
    writeFile(path.join(root, '.vowen/scripts/check/readme.md'))
    writeFile(
      path.join(root, 'template/base/universal/.vowen/scripts/check/wired.mts'),
    )

    const files = listVowenCheckFiles(root, '').toSorted()
    assert.deepEqual(files, [
      '.vowen/scripts/check/artifact-gates-are-real.mts',
      '.vowen/scripts/check/orphaned.mts',
      '.vowen/scripts/check/wired.mts',
    ])

    const wired = new Set(['.vowen/scripts/check/wired.mts'])
    assert.deepEqual(findUnregisteredChecks(files, wired, EXEMPT_CHECKS), [
      '.vowen/scripts/check/orphaned.mts',
    ])
    assert.deepEqual(
      findUnregisteredChecks(
        listVowenCheckFiles(root, 'template/base/universal/'),
        wired,
        EXEMPT_CHECKS,
      ),
      [],
    )
  })

  it('collects wired checks from runners, hooks, workflows, and composed checks', t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, '.vowen/scripts/check.mts'),
      `
        run('scripts/vowen/check/from-check.mts')
        vowenCheckScript('helper-one.mts')
        vowenCheckScript('missing-helper.mts')
      `,
    )
    writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ scripts: { gate: 'node scripts/vowen/check/pkg.mts' } }),
    )
    writeFile(
      path.join(root, '.vowen/scripts/preflight.mts'),
      `vowenCheckScript('preflight-check.mts')`,
    )
    writeFile(
      path.join(root, '.git-hooks/vowen/pre-push.mts'),
      `vowenCheckScript('hook-check.mts')`,
    )
    writeFile(path.join(root, '.git-hooks/vowen/notes.txt'), 'ignored')
    writeFile(
      path.join(root, '.git-hooks/_shared/gate.mts'),
      `const x = 'scripts/vowen/check/shared-hook.mts'`,
    )
    writeFile(
      path.join(root, '.github/workflows/ci.yml'),
      `run: node scripts/vowen/check/ci-yml.mts`,
    )
    writeFile(
      path.join(root, '.github/workflows/release.yaml'),
      `run: node scripts/vowen/check/ci-yaml.mts`,
    )
    writeFile(path.join(root, '.github/workflows/README.md'), 'ignored')

    // Composed check files (with cycle + already-wired + sibling import)
    writeFile(
      path.join(root, '.vowen/scripts/check/helper-one.mts'),
      `
        import { dep } from './composed-sibling.mts'
        vowenCheckScript('composed-helper.mts')
        vowenCheckScript('helper-one.mts')
      `,
    )
    writeFile(
      path.join(root, '.vowen/scripts/check/composed-sibling.mts'),
      `import { back } from './helper-one.mts'`,
    )
    writeFile(path.join(root, '.vowen/scripts/check/composed-helper.mts'), '')

    const wired = collectWiredChecks(root, '')
    assert.equal(wired.has('scripts/vowen/check/from-check.mts'), true)
    assert.equal(wired.has('scripts/vowen/check/pkg.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/helper-one.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/missing-helper.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/preflight-check.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/hook-check.mts'), true)
    assert.equal(wired.has('scripts/vowen/check/shared-hook.mts'), true)
    assert.equal(wired.has('scripts/vowen/check/ci-yml.mts'), true)
    assert.equal(wired.has('scripts/vowen/check/ci-yaml.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/composed-sibling.mts'), true)
    assert.equal(wired.has('.vowen/scripts/check/composed-helper.mts'), true)

    // Minimal root without optional files/dirs
    const bareRoot = makeTempDir(t)
    assert.deepEqual([...collectWiredChecks(bareRoot, '')], [])
  })

  it('passes main() when worktree, staged index, and reverse wiring all resolve', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, '.vowen/scripts/check.mts'),
      `
        run('scripts/vowen/check/ok-is-valid.mts')
        vowenCheckScript('ok-is-valid.mts')
      `,
    )
    writeFile(path.join(root, 'scripts/vowen/check/ok-is-valid.mts'), '')
    writeFile(path.join(root, '.vowen/scripts/check/ok-is-valid.mts'), '')

    state.setRepoRoot!(root)
    state.gitSync = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: 'scripts/vowen/check/ok-is-valid.mts\n' }
      }
      if (args[0] === 'show' && args[1] === ':.vowen/scripts/check.mts') {
        return {
          status: 0,
          stdout: `run('scripts/vowen/check/ok-is-valid.mts')`,
        }
      }
      return { status: 1, stdout: '' }
    }

    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    await state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.errors.length, 0)
    assert.deepEqual(state.debugs, [
      [
        'vowen:check',
        'every registered check resolves in the worktree and the index.',
      ],
    ])
  })

  it('reports worktree dangling, staged dangling, and orphaned checks in main()', async t => {
    const root = makeTempDir(t)
    writeFile(
      path.join(root, '.vowen/scripts/check.mts'),
      `run('scripts/vowen/check/missing-worktree.mts')`,
    )
    writeFile(path.join(root, '.vowen/scripts/check/unwired-check.mts'), '')
    writeFile(
      path.join(root, 'template/base/universal/.vowen/scripts/check.mts'),
      `run('scripts/vowen/check/missing-template.mts')`,
    )

    state.setRepoRoot!(root)
    state.gitSync = args => {
      if (args[0] === 'ls-files') {
        return { status: 0, stdout: 'other-file.mts\n' }
      }
      if (args[0] === 'show' && args[1] === ':.vowen/scripts/check.mts') {
        return {
          status: 0,
          stdout: `run('scripts/vowen/check/missing-staged.mts')`,
        }
      }
      return { status: 1, stdout: '' }
    }

    await main()
    assert.equal(process.exitCode, 1)
    assert.match(state.errors[0]!, /4 finding\(s\)/)
    const combined = state.errors.join('\n')
    assert.match(combined, /missing-worktree\.mts/)
    assert.match(combined, /missing-template\.mts/)
    assert.match(combined, /missing-staged\.mts/)
    assert.match(combined, /unwired-check\.mts/)
  })

  it('handles missing check.mts and failed git ls-files gracefully in main()', async t => {
    const root = makeTempDir(t)
    state.setRepoRoot!(root)
    state.gitSync = () => ({ status: 1, stdout: '' })

    await main()
    assert.equal(process.exitCode, originalExitCode)
    assert.equal(state.errors.length, 0)
    assert.equal(state.debugs.length, 1)
  })
})
