import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/worktree/land/run.mts',
    import.meta.url,
  ),
)

const MOCK_KEY = Symbol.for('vowen.test.worktreeLandRunMocks')
const mockState = {
  calls: [] as Array<{
    args?: readonly string[] | undefined
    land?: boolean | undefined
  }>,
  nextCode: 0,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:worktree-land-sweep') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.worktreeLandRunMocks')]
          export async function main(options) {
            state.calls.push(options)
            return state.nextCode
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/worktree/land/run.mts') &&
      specifier === '../../worktree-sweep.mts'
    ) {
      return { shortCircuit: true, url: 'mock:worktree-land-sweep' }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../../.vowen/scripts/worktree/land/run.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

test('main() forwards script args with land: true and returns sweepMain exit code', async t => {
  const origArgv = process.argv
  t.after(() => {
    process.argv = origArgv
  })

  mockState.calls.length = 0
  mockState.nextCode = 0
  process.argv = ['node', 'run.mts', '--target', 'main', '--json']
  assert.equal(await main(), 0)
  assert.deepEqual(mockState.calls, [
    { args: ['--target', 'main'], land: true },
  ])

  mockState.calls.length = 0
  mockState.nextCode = 1
  process.argv = ['node', 'run.mts', '--fix']
  assert.equal(await main(), 1)
  assert.deepEqual(mockState.calls, [{ args: ['--fix'], land: true }])
})

test('CLI entrypoint handles --help, --describe, preview, and error exit codes', t => {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-worktree-land-cli-')),
  )
  t.after(() => rmSync(dir, { force: true, recursive: true }))

  const repo = path.join(dir, 'repo')
  mkdirSync(repo, { recursive: true })
  const runGit = (args: string[]) => {
    const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
    assert.equal(res.status, 0, res.stderr)
  }
  runGit(['init', '-b', 'main'])
  runGit(['config', 'user.email', 'test@example.com'])
  runGit(['config', 'user.name', 'Test User'])
  runGit(['config', 'commit.gpgsign', 'false'])
  runGit(['commit', '--allow-empty', '-m', 'init'])

  const pathsMock = path.join(dir, 'paths-mock.mjs')
  writeFileSync(
    pathsMock,
    `import process from 'node:process'
export const REPO_ROOT = process.env.TEST_REPO_ROOT
export const SETTINGS_LOCAL_RELATIVE_PATH = '.claude/settings.local.json'
`,
  )
  const preload = path.join(dir, 'preload.mjs')
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
const pathsUrl = ${JSON.stringify(pathToFileURL(pathsMock).href)}
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.includes('/.vowen/scripts/worktree') &&
      specifier.endsWith('/paths.mts')
    ) {
      return { shortCircuit: true, url: pathsUrl }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const runCli = (args: string[]) =>
    spawnSync(process.execPath, ['--import', preload, SCRIPT_PATH, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, TEST_REPO_ROOT: repo },
    })

  const describeRes = runCli(['--describe'])
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(
    describeRes.stdout,
    /preview or land verified worktree changes onto a local branch/,
  )

  const helpRes = runCli(['--help'])
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /Usage: pnpm run worktree:land/)

  const okRes = runCli(['--target', 'main'])
  assert.equal(okRes.status, 0, okRes.stderr)

  const errRes = runCli(['--target', 'missing-branch'])
  assert.equal(errRes.status, 1)
  assert.match(errRes.stderr, /local target branch is unavailable/)
})
