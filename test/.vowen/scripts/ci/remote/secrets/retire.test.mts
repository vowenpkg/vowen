import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'

import type { RemoteCiVariableCommand } from '../../../../../../.vowen/scripts/ci/remote/variables/migrate.mts'

interface MockState {
  isMainModule: boolean
  logs: string[]
  originUrl: string | undefined
  runCommand: (command: RemoteCiVariableCommand) => {
    status: number | null
    stdout: string
  }
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
const globals = globalThis as Record<symbol, unknown>

const state: MockState = {
  isMainModule: true,
  logs: [],
  originUrl: 'https://github.com/example-org/vowen.git',
  runCommand: () => ({ status: 0, stdout: '[]' }),
  runMainCalls: [],
  scriptArgs: [],
}
globals[STATE_SYMBOL] = state

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
export function getScriptArgs(opts = {}) {
  return (opts.argv ?? globalThis[sym].scriptArgs).filter(a => a !== '--json')
}
export function getScriptLogger() {
  return {
    log(msg) { globalThis[sym].logs.push(String(msg)) },
  }
}
`)}`

const pathToRepoMockUrl = `data:text/javascript,${encodeURIComponent(`
import { parseGitRemoteUrl } from ${JSON.stringify(new URL('../../../../../../.vowen/scripts/fs/path-to-repo.mts', import.meta.url).href)}
const sym = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
export { parseGitRemoteUrl }
export function getOriginRemoteUrl() {
  return globalThis[sym].originUrl
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
export function isMainModule() {
  return globalThis[sym].isMainModule
}
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const migrateMockUrl = `data:text/javascript,${encodeURIComponent(`
import { readRemoteCiNames } from ${JSON.stringify(new URL('../../../../../../.vowen/scripts/ci/remote/variables/migrate.mts', import.meta.url).href)}
const sym = Symbol.for('vowen.test.ciRemoteSecretsRetire.state')
export { readRemoteCiNames }
export function runRemoteCiVariableCommand(command) {
  return globalThis[sym].runCommand(command)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ci/remote/secrets/retire.mts',
      )
    ) {
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../../../fs/path-to-repo.mts') {
        return { shortCircuit: true, url: pathToRepoMockUrl }
      }
      if (specifier === '../../../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../../../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
      if (specifier === '../variables/migrate.mts') {
        return { shortCircuit: true, url: migrateMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const {
  SCRIPT_META,
  main,
  remoteCiSecretRetirementPlan,
  retireRemoteCiSecret,
} =
  await import('../../../../../../.vowen/scripts/ci/remote/secrets/retire.mts')

test('SCRIPT_META and top-level entrypoint invoke runMain when main module', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /Retire/)
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]!.meta, SCRIPT_META)

  state.logs = []
  state.scriptArgs = ['VOWEN_PR_CLIENT_ID']
  state.originUrl = 'https://github.com/example-org/vowen.git'
  state.runCommand = () => ({ status: 0, stdout: '[]' })

  const entryResult = state.runMainCalls[0]!.fn()
  assert.deepEqual(entryResult, {
    exitCode: 0,
    data: { name: 'VOWEN_PR_CLIENT_ID', status: 'absent' },
  })
  assert.deepEqual(state.logs, ['VOWEN_PR_CLIENT_ID: absent'])
})

test('remoteCiSecretRetirementPlan validates positional name and optional repository', () => {
  assert.throws(
    () =>
      remoteCiSecretRetirementPlan(
        [],
        'https://github.com/example-org/vowen.git',
      ),
    /Invalid remote CI secret retirement\./,
  )
  assert.throws(
    () =>
      remoteCiSecretRetirementPlan(
        ['VOWEN_PR_CLIENT_ID', 'VOWEN_RELEASE_CLIENT_ID'],
        'https://github.com/example-org/vowen.git',
      ),
    /Invalid remote CI secret retirement\./,
  )
  assert.throws(
    () =>
      remoteCiSecretRetirementPlan(
        ['NOT_A_CLIENT_ID'],
        'https://github.com/example-org/vowen.git',
      ),
    /Invalid remote CI secret retirement\./,
  )

  assert.deepEqual(
    remoteCiSecretRetirementPlan(
      ['VOWEN_ACTIONS_CLIENT_ID'],
      'https://github.com/example-org/vowen.git',
    ),
    {
      __proto__: null,
      name: 'VOWEN_ACTIONS_CLIENT_ID',
      repository: 'example-org/vowen',
    },
  )

  assert.deepEqual(
    remoteCiSecretRetirementPlan(
      ['VOWEN_RELEASE_CLIENT_ID', '--repository', 'example-org/other'],
      'https://github.com/example-org/vowen.git',
    ),
    {
      __proto__: null,
      name: 'VOWEN_RELEASE_CLIENT_ID',
      repository: 'example-org/other',
    },
  )
})

test('retireRemoteCiSecret rejects invalid repositories and secret names at validate request stage', () => {
  for (const config of [
    { repository: 'other-org/vowen', name: 'VOWEN_PR_CLIENT_ID' },
    { repository: 'example-org/bad repo', name: 'VOWEN_PR_CLIENT_ID' },
    { repository: 'example-org/.', name: 'VOWEN_PR_CLIENT_ID' },
    { repository: 'example-org/..', name: 'VOWEN_PR_CLIENT_ID' },
    { repository: 'example-org/vowen', name: 'SOCKET_API_TOKEN' },
  ]) {
    assert.throws(
      () => retireRemoteCiSecret(config),
      err => {
        const error = err as Error & { code?: string; stage?: string }
        assert.equal(error.code, 'ERR_REMOTE_CI_SECRET_RETIREMENT')
        assert.equal(error.stage, 'validate request')
        return true
      },
    )
  }
})

test('retireRemoteCiSecret handles absent, retired, and failure stages', () => {
  const absent = retireRemoteCiSecret({
    repository: 'example-org/vowen',
    name: 'VOWEN_PR_CLIENT_ID',
    run: () => ({ status: 0, stdout: '[{"name":"OTHER"}]' }),
  })
  assert.deepEqual(absent, { name: 'VOWEN_PR_CLIENT_ID', status: 'absent' })

  const calls: RemoteCiVariableCommand[] = []
  let listCount = 0
  const retired = retireRemoteCiSecret({
    repository: 'example-org/vowen',
    name: 'VOWEN_PR_CLIENT_ID',
    run: command => {
      calls.push(command)
      if (command.args[1] === 'list') {
        listCount += 1
        return {
          status: 0,
          stdout:
            listCount === 1
              ? '[{"name":"VOWEN_PR_CLIENT_ID"}]'
              : '[{"name":"OTHER"}]',
        }
      }
      return { status: 0, stdout: '' }
    },
  })
  assert.deepEqual(retired, { name: 'VOWEN_PR_CLIENT_ID', status: 'retired' })
  assert.deepEqual(
    calls.map(c => c.args),
    [
      [
        'secret',
        'list',
        '--repo',
        'github.com/example-org/vowen',
        '--json',
        'name',
      ],
      [
        'secret',
        'delete',
        'VOWEN_PR_CLIENT_ID',
        '--repo',
        'github.com/example-org/vowen',
      ],
      [
        'secret',
        'list',
        '--repo',
        'github.com/example-org/vowen',
        '--json',
        'name',
      ],
    ],
  )

  assert.throws(
    () =>
      retireRemoteCiSecret({
        repository: 'example-org/vowen',
        name: 'VOWEN_PR_CLIENT_ID',
        run: () => ({ status: 1, stdout: '' }),
      }),
    err => (err as { stage?: string }).stage === 'read secret names',
  )

  assert.throws(
    () =>
      retireRemoteCiSecret({
        repository: 'example-org/vowen',
        name: 'VOWEN_PR_CLIENT_ID',
        run: command =>
          command.args[1] === 'list'
            ? { status: 0, stdout: '[{"name":"VOWEN_PR_CLIENT_ID"}]' }
            : { status: 1, stdout: '' },
      }),
    err => (err as { stage?: string }).stage === 'remove secret',
  )

  assert.throws(
    () =>
      retireRemoteCiSecret({
        repository: 'example-org/vowen',
        name: 'VOWEN_PR_CLIENT_ID',
        run: () => ({ status: 0, stdout: '[{"name":"VOWEN_PR_CLIENT_ID"}]' }),
      }),
    err => (err as { stage?: string }).stage === 'verify secret removal',
  )
})

test('main uses custom and default origin/retire callbacks and logs result', () => {
  state.logs = []
  const custom = main({
    argv: ['VOWEN_RELEASE_CLIENT_ID'],
    origin: () => 'git@github.com:example-org/vowen.git',
    retire: cfg => {
      assert.equal(cfg.repository, 'example-org/vowen')
      assert.equal(cfg.name, 'VOWEN_RELEASE_CLIENT_ID')
      return { name: cfg.name, status: 'retired' }
    },
  })
  assert.deepEqual(custom, {
    exitCode: 0,
    data: { name: 'VOWEN_RELEASE_CLIENT_ID', status: 'retired' },
  })
  assert.deepEqual(state.logs, ['VOWEN_RELEASE_CLIENT_ID: retired'])
})
