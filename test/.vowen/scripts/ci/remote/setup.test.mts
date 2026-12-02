import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after } from 'node:test'

interface MockState {
  isMainModule: boolean
  logs: string[]
  openedUrls: string[]
  originUrl: string | undefined
  runMainCalls: Array<{ fn: () => unknown; meta: unknown }>
  scriptArgs: string[]
}

const STATE_SYMBOL = Symbol.for('vowen.test.ciRemoteSetup.state')
const globals = globalThis as Record<symbol, unknown>

const state: MockState = {
  isMainModule: true,
  logs: [],
  openedUrls: [],
  originUrl: 'https://github.com/example-org/vowen.git',
  runMainCalls: [],
  scriptArgs: [],
}
globals[STATE_SYMBOL] = state

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSetup.state')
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
import { parseGitRemoteUrl } from ${JSON.stringify(new URL('../../../../../.vowen/scripts/fs/path-to-repo.mts', import.meta.url).href)}
const sym = Symbol.for('vowen.test.ciRemoteSetup.state')
export { parseGitRemoteUrl }
export function getOriginRemoteUrl() {
  return globalThis[sym].originUrl
}
`)}`

const openUrlMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSetup.state')
export function openUrlInNewWindow(url) {
  globalThis[sym].openedUrls.push(String(url))
  return true
}
`)}`

const isMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSetup.state')
export function isMainModule() {
  return globalThis[sym].isMainModule
}
`)}`

const runMainMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.ciRemoteSetup.state')
export function runMain(fn, meta) {
  globalThis[sym].runMainCalls.push({ fn, meta })
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/ci/remote/setup.mts')) {
      if (specifier === '../../process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === '../../fs/path-to-repo.mts') {
        return { shortCircuit: true, url: pathToRepoMockUrl }
      }
      if (specifier === '../../ai/browser/open-url.mts') {
        return { shortCircuit: true, url: openUrlMockUrl }
      }
      if (specifier === '../../process/is-main-module.mts') {
        return { shortCircuit: true, url: isMainMockUrl }
      }
      if (specifier === '../../process/main/run.mts') {
        return { shortCircuit: true, url: runMainMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const { SCRIPT_META, main, remoteCiSetupPlan } =
  await import('../../../../../.vowen/scripts/ci/remote/setup.mts')

test('SCRIPT_META and top-level entrypoint invoke runMain when main module', () => {
  assert.equal(SCRIPT_META.json, 'result')
  assert.match(SCRIPT_META.describe, /remote CI/)
  assert.equal(state.runMainCalls.length, 1)
  assert.equal(state.runMainCalls[0]!.meta, SCRIPT_META)

  state.logs = []
  state.openedUrls = []
  state.scriptArgs = ['--open', 'variables']
  state.originUrl = 'https://github.com/example-org/vowen.git'

  const res = state.runMainCalls[0]!.fn() as {
    exitCode: number
    data: { openUrl?: string }
  }
  assert.equal(res.exitCode, 0)
  assert.equal(
    res.data.openUrl,
    'https://github.com/example-org/vowen/settings/variables/actions',
  )
  assert.deepEqual(state.openedUrls, [
    'https://github.com/example-org/vowen/settings/variables/actions',
  ])
  assert.ok(state.logs.includes('GitHub Actions repository: example-org/vowen'))
})

test('remoteCiSetupPlan validates --open, origin URLs, and --repository overrides', () => {
  assert.throws(
    () =>
      remoteCiSetupPlan(
        ['--open', 'invalid'],
        'https://github.com/example-org/vowen.git',
      ),
    /Invalid remote CI setup section\./,
  )

  for (const badOrigin of [
    undefined,
    '',
    'https://gitlab.com/example-org/vowen.git',
    'https://github.com/only-owner',
  ]) {
    assert.throws(
      () => remoteCiSetupPlan([], badOrigin),
      /Remote CI setup cannot resolve this repository\./,
    )
  }

  for (const badRepo of [
    'other-org/vowen',
    'example-org/bad repo',
    'example-org/.',
    'example-org/..',
  ]) {
    assert.throws(
      () =>
        remoteCiSetupPlan(
          ['--repository', badRepo],
          'https://github.com/example-org/vowen.git',
        ),
      /Invalid remote CI repository\./,
    )
  }

  const httpsPlan = remoteCiSetupPlan(
    [],
    'https://github.com/example-org/vowen.git',
  )
  assert.equal(httpsPlan.status, 'manual-setup-required')
  assert.equal(httpsPlan.repository, 'example-org/vowen')
  assert.equal(httpsPlan.declaredOrganization, 'example-org')
  assert.equal(httpsPlan.openUrl, undefined)
  assert.equal(
    httpsPlan.settings.secrets,
    'https://github.com/example-org/vowen/settings/secrets/actions',
  )
  assert.equal(
    httpsPlan.settings.variables,
    'https://github.com/example-org/vowen/settings/variables/actions',
  )
  assert.ok(httpsPlan.secrets.length > 0)
  assert.ok(httpsPlan.variables.length > 0)

  const sshColonPlan = remoteCiSetupPlan(
    ['--open', 'secrets', '--repository', 'example-org/custom-repo'],
    'git@github.com:example-org/vowen.git',
  )
  assert.equal(sshColonPlan.repository, 'example-org/custom-repo')
  assert.equal(sshColonPlan.openUrl, sshColonPlan.settings.secrets)

  const sshSlashPlan = remoteCiSetupPlan(
    ['--open', 'variables'],
    'ssh://git@github.com/example-org/vowen',
  )
  assert.equal(sshSlashPlan.openUrl, sshSlashPlan.settings.variables)
})

test('main prints plan details and respects custom openUrl/origin options', () => {
  state.logs = []
  const opened: string[] = []

  const withoutOpen = main({
    argv: [],
    origin: () => 'https://github.com/example-org/vowen.git',
    openUrl: url => {
      opened.push(url)
    },
  })
  assert.equal(withoutOpen.exitCode, 0)
  assert.deepEqual(opened, [])
  assert.ok(
    state.logs.some(line => line.startsWith('Secrets: https://github.com/')),
  )
  assert.ok(
    state.logs.some(line => line.startsWith('Variables: https://github.com/')),
  )

  const withOpen = main({
    argv: ['--open', 'secrets'],
    origin: () => 'https://github.com/example-org/vowen.git',
    openUrl: url => {
      opened.push(url)
    },
  })
  assert.equal(withOpen.exitCode, 0)
  assert.deepEqual(opened, [
    'https://github.com/example-org/vowen/settings/secrets/actions',
  ])
})
