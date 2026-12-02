import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

type SpawnCall = {
  command: string
  args: readonly string[]
  options: Record<string, unknown> | undefined
}

type SpawnMock = (
  command: string,
  args: readonly string[],
  options?: Record<string, unknown>,
) => Promise<{
  code?: number | null
  exitCode?: number | null
  signal?: NodeJS.Signals | null
  stdout?: unknown
  stderr?: unknown
}>

const MOCK_KEY = Symbol.for('vowen.test.deliveryPolicy.mocks')
const globals = globalThis as Record<PropertyKey, unknown>

const state: { spawn: SpawnMock } = {
  spawn: async () => ({
    code: 0,
    exitCode: 0,
    signal: null,
    stdout: '',
    stderr: '',
  }),
}
globals[MOCK_KEY] = state

const mockUrl = 'mock:dp-process'
const mockSource = `
  const s = globalThis[Symbol.for('vowen.test.deliveryPolicy.mocks')]
  export async function spawn(command, args = [], options = {}) {
    return await s.spawn(command, args, options)
  }
`

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === mockUrl) {
      return { format: 'module', shortCircuit: true, source: mockSource }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/weekly-update/delivery-policy.mts',
      ) &&
      specifier === './process.mts'
    ) {
      return { shortCircuit: true, url: mockUrl }
    }
    return nextResolve(specifier, context)
  },
})

test.after(() => {
  hooks.deregister()
  delete globals[MOCK_KEY]
})

const {
  WEEKLY_UPDATE_BRANCH,
  assertWeeklyUpdateBranchDelete,
  assertWeeklyUpdateBranchWrite,
  weeklyUpdateChangedFiles,
  weeklyUpdateCurrentBranch,
} = await import('../../../../.vowen/scripts/weekly-update/delivery-policy.mts')

const { REPO_ROOT } = await import('../../../../.vowen/scripts/paths.mts')

test('assertWeeklyUpdateBranchWrite validates refs, branch ownership, and workflow changes', async () => {
  const calls: SpawnCall[] = []
  state.spawn = async (command, args, options) => {
    calls.push({ command, args, options })
    return { code: 0 }
  }

  await assertWeeklyUpdateBranchWrite({
    branch: WEEKLY_UPDATE_BRANCH,
    changedFiles: ['package.json', '.github/CODEOWNERS'],
    currentBranch: WEEKLY_UPDATE_BRANCH,
    defaultBranch: 'main',
  })

  assert.deepEqual(calls, [
    {
      args: ['check-ref-format', '--branch', WEEKLY_UPDATE_BRANCH],
      command: 'git',
      options: { cwd: REPO_ROOT, stdio: 'ignore', throws: false },
    },
    {
      args: ['check-ref-format', '--branch', 'main'],
      command: 'git',
      options: { cwd: REPO_ROOT, stdio: 'ignore', throws: false },
    },
  ])

  state.spawn = async (_cmd, args) => ({
    code: args[2] === '' ? 1 : 0,
  })
  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: '',
      changedFiles: [],
      currentBranch: '',
      defaultBranch: 'main',
    }),
    /Saw: <empty>; wanted a valid branch name/,
  )

  state.spawn = async (_cmd, args) => ({
    code: args[2] === 'bad..ref' ? 1 : 0,
  })
  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: WEEKLY_UPDATE_BRANCH,
      changedFiles: [],
      currentBranch: WEEKLY_UPDATE_BRANCH,
      defaultBranch: 'bad..ref',
    }),
    /Saw: bad\.\.ref; wanted a valid branch name/,
  )

  state.spawn = async () => ({ code: 0 })
  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: 'other-branch',
      changedFiles: [],
      currentBranch: 'other-branch',
      defaultBranch: 'main',
    }),
    /Where: PR App branch write\. Saw: other-branch/,
  )

  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: WEEKLY_UPDATE_BRANCH,
      changedFiles: [],
      currentBranch: 'main',
      defaultBranch: 'main',
    }),
    /Where: PR App branch write\. Saw: weekly-update/,
  )

  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: WEEKLY_UPDATE_BRANCH,
      changedFiles: [],
      currentBranch: WEEKLY_UPDATE_BRANCH,
      defaultBranch: WEEKLY_UPDATE_BRANCH,
    }),
    /Where: PR App branch write\. Saw: weekly-update/,
  )

  await assert.rejects(
    assertWeeklyUpdateBranchWrite({
      branch: WEEKLY_UPDATE_BRANCH,
      changedFiles: [
        'package.json',
        '.github/workflows',
        '.github\\workflows\\ci.yml',
      ],
      currentBranch: WEEKLY_UPDATE_BRANCH,
      defaultBranch: 'main',
    }),
    /workflow-file changes \(\.github\/workflows, \.github\\workflows\\ci\.yml\)/,
  )
})

test('weeklyUpdateCurrentBranch returns trimmed branch or throws on detached/unreadable HEAD', async () => {
  state.spawn = async (command, args, options) => {
    assert.equal(command, 'git')
    assert.deepEqual(args, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    assert.deepEqual(options, {
      cwd: REPO_ROOT,
      stdioString: true,
      throws: false,
    })
    return { code: 0, stdout: '  weekly-update\n' }
  }
  assert.equal(await weeklyUpdateCurrentBranch(), 'weekly-update')

  state.spawn = async () => ({ code: 1, stdout: 'weekly-update' })
  await assert.rejects(
    weeklyUpdateCurrentBranch(),
    /Where: current branch\. Saw: detached or unreadable HEAD/,
  )

  state.spawn = async () => ({ code: 0, stdout: undefined })
  await assert.rejects(
    weeklyUpdateCurrentBranch(),
    /Where: current branch\. Saw: detached or unreadable HEAD/,
  )

  state.spawn = async () => ({ code: 0, stdout: '   \n' })
  await assert.rejects(
    weeklyUpdateCurrentBranch(),
    /Where: current branch\. Saw: detached or unreadable HEAD/,
  )
})

test('assertWeeklyUpdateBranchDelete checks ref validity, ownership, and non-default branch', async () => {
  state.spawn = async () => ({ code: 0 })

  await assertWeeklyUpdateBranchDelete({
    branch: WEEKLY_UPDATE_BRANCH,
    defaultBranch: 'main',
    owned: true,
  })

  await assert.rejects(
    assertWeeklyUpdateBranchDelete({
      branch: WEEKLY_UPDATE_BRANCH,
      defaultBranch: 'main',
      owned: false,
    }),
    /Where: PR App branch delete\. Saw: weekly-update/,
  )

  await assert.rejects(
    assertWeeklyUpdateBranchDelete({
      branch: 'main',
      defaultBranch: 'main',
      owned: true,
    }),
    /Where: PR App branch delete\. Saw: main/,
  )

  state.spawn = async (_cmd, args) => ({
    code: args[2] === 'bad..branch' ? 1 : 0,
  })
  await assert.rejects(
    assertWeeklyUpdateBranchDelete({
      branch: 'bad..branch',
      defaultBranch: 'main',
      owned: true,
    }),
    /Where: branch ref\. Saw: bad\.\.branch/,
  )
})

test('weeklyUpdateChangedFiles deduplicates, filters empty NUL chunks, and sorts paths', async () => {
  const calls: SpawnCall[] = []
  state.spawn = async (command, args, options) => {
    calls.push({ command, args, options })
    if (args[0] === 'diff') {
      return { stdout: 'z.txt\0\0a.txt\0' }
    }
    return { stdout: 'm.txt\0a.txt\0\0' }
  }

  const changed = await weeklyUpdateChangedFiles('origin/main')
  assert.deepEqual(changed, ['a.txt', 'm.txt', 'z.txt'])
  assert.deepEqual(calls, [
    {
      args: ['diff', '--name-only', '-z', 'origin/main', '--'],
      command: 'git',
      options: { cwd: REPO_ROOT, stdioString: true },
    },
    {
      args: ['ls-files', '--others', '--exclude-standard', '-z'],
      command: 'git',
      options: { cwd: REPO_ROOT, stdioString: true },
    },
  ])

  state.spawn = async () => ({ stdout: undefined })
  assert.deepEqual(await weeklyUpdateChangedFiles('HEAD'), [])
})
