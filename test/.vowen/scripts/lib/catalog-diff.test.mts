import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'

import { spawn as realSpawn } from '../../../../.vowen/scripts/process/child-process.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface CatalogDiffMockState {
  spawnOverride:
    | ((call: SpawnCall) => Promise<{
        code: number | null
        stdout?: unknown
      }>)
    | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.catalogDiffMocks')
const mockState: CatalogDiffMockState = {
  spawnOverride: undefined,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState
;(globalThis as Record<PropertyKey, unknown>)[
  Symbol.for('vowen.test.catalogDiffRealSpawn')
] = realSpawn

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:catalog-diff-spawn') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.catalogDiffMocks')]
          const realSpawn = globalThis[Symbol.for('vowen.test.catalogDiffRealSpawn')]
          export function spawn(command, args = [], options = {}) {
            if (state.spawnOverride) {
              return state.spawnOverride({ command, args: [...args], options })
            }
            return realSpawn(command, args, options)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/lib/catalog-diff.mts') &&
      specifier === '../process/child-process.mts'
    ) {
      return { shortCircuit: true, url: 'mock:catalog-diff-spawn' }
    }
    return nextResolve(specifier, context)
  },
})

const { catalogsForDowngradeCheck, committedWorkspaceYaml } =
  await import('../../../../.vowen/scripts/lib/catalog-diff.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  delete (globalThis as Record<PropertyKey, unknown>)[
    Symbol.for('vowen.test.catalogDiffRealSpawn')
  ]
  hooks.deregister()
})

function makeTempDir(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-catalog-diff-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

const ISOLATED_GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_AUTHOR_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

function runGit(dir: string, args: readonly string[]): void {
  const result = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: ISOLATED_GIT_ENV,
  })
  assert.equal(result.status, 0, result.stderr)
}

function initGitRepo(dir: string): void {
  runGit(dir, ['init'])
}

test('committedWorkspaceYaml and catalogsForDowngradeCheck return undefined when workspace or HEAD is missing', async t => {
  mockState.spawnOverride = undefined
  const emptyDir = makeTempDir(t)
  assert.equal(await committedWorkspaceYaml(emptyDir), undefined)
  assert.equal(await catalogsForDowngradeCheck(emptyDir), undefined)

  // File exists in working tree, but repo has no git history.
  writeFileSync(
    path.join(emptyDir, 'pnpm-workspace.yaml'),
    "catalog:\n  'lodash': 4.17.21\n",
    'utf8',
  )
  assert.equal(await committedWorkspaceYaml(emptyDir), undefined)
  assert.equal(await catalogsForDowngradeCheck(emptyDir), undefined)
})

test('catalogsForDowngradeCheck compares HEAD catalog against modified working tree', async t => {
  mockState.spawnOverride = undefined
  const repo = makeTempDir(t)
  initGitRepo(repo)

  const workspacePath = path.join(repo, 'pnpm-workspace.yaml')
  const headYaml = "catalog:\n  'lodash': 4.17.21\n  'zod': 3.24.0\n"
  writeFileSync(workspacePath, headYaml, 'utf8')
  runGit(repo, ['add', 'pnpm-workspace.yaml'])
  runGit(repo, ['commit', '--no-gpg-sign', '-m', 'init'])

  const workingYaml = "catalog:\n  'lodash': 4.17.20\n  'zod': 3.25.0\n"
  writeFileSync(workspacePath, workingYaml, 'utf8')

  assert.equal(await committedWorkspaceYaml(repo), headYaml)
  const pair = await catalogsForDowngradeCheck(repo)
  assert.ok(pair)
  assert.deepEqual(
    [...pair.committed.entries()],
    [
      ['lodash', '4.17.21'],
      ['zod', '3.24.0'],
    ],
  )
  assert.deepEqual(
    [...pair.proposed.entries()],
    [
      ['lodash', '4.17.20'],
      ['zod', '3.25.0'],
    ],
  )
})

test('committedWorkspaceYaml returns undefined when spawn resolves non-zero or non-string stdout', async t => {
  t.after(() => {
    mockState.spawnOverride = undefined
  })

  mockState.spawnOverride = async () => ({ code: 1, stdout: '' })
  assert.equal(await committedWorkspaceYaml('/tmp/unused'), undefined)

  mockState.spawnOverride = async () => ({
    code: 0,
    stdout: Buffer.from('catalog:\n'),
  })
  assert.equal(await committedWorkspaceYaml('/tmp/unused'), undefined)
})
