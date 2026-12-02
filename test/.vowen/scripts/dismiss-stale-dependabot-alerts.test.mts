import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { DependabotAlert } from '../../../.vowen/scripts/dismiss-stale-dependabot-alerts.mts'

interface SpawnAnswer {
  status: number | null
  stderr?: string | undefined
  stdout?: string | undefined
}

type SpawnHandler = (
  command: string,
  args: readonly string[],
  options?: unknown,
) => SpawnAnswer

type GateVerdict =
  | { readonly allowed: true; readonly note: string | undefined }
  | { readonly allowed: false; readonly message: string }

interface MockState {
  assertLocalSettingsUser: () => void
  gateWriteDest: (config: {
    destDir: string
    override: { allowNonMember: boolean; reason: string | undefined }
    toolName: string
  }) => GateVerdict
  spawnSync: SpawnHandler
}

const STATE_SYMBOL = Symbol.for('vowen.test.dismissStaleDependabotAlerts.state')
const REPO_ROOT_SYMBOL = Symbol.for(
  'vowen.test.dismissStaleDependabotAlerts.repoRoot',
)
const globals = globalThis as Record<symbol, unknown>

const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-dismiss-alerts-repo-'),
)
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

const state: MockState = {
  assertLocalSettingsUser: () => {},
  gateWriteDest: () => ({ allowed: true, note: undefined }),
  spawnSync: () => ({ status: 0, stderr: '', stdout: '' }),
}
globals[STATE_SYMBOL] = state

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dismissStaleDependabotAlerts.state')
export function spawnSync(command, args, options) {
  return globalThis[sym].spawnSync(command, args, options)
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dismissStaleDependabotAlerts.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const localSettingsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dismissStaleDependabotAlerts.state')
export function assertLocalSettingsUser() {
  return globalThis[sym].assertLocalSettingsUser()
}
`)}`

const membershipMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.dismissStaleDependabotAlerts.state')
export function parseNonMemberOverride(argv) {
  let allowNonMember = false
  let reason
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--allow-non-member') {
      allowNonMember = true
    } else if (arg === '--reason') {
      reason = argv[i + 1]
      i += 1
    } else if (arg.startsWith('--reason=')) {
      reason = arg.slice('--reason='.length)
    }
  }
  return { allowNonMember, reason: reason || undefined }
}
export function gateWriteDest(config) {
  return globalThis[sym].gateWriteDest(config)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/dismiss-stale-dependabot-alerts.mts',
      )
    ) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
      if (specifier === './checks/local-settings.mts') {
        return { shortCircuit: true, url: localSettingsMockUrl }
      }
      if (specifier === './member/vowen-membership.mts') {
        return { shortCircuit: true, url: membershipMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
  delete globals[REPO_ROOT_SYMBOL]
  rmSync(tempRepoRoot, { recursive: true, force: true })
})

const dismissAlerts =
  await import('../../../.vowen/scripts/dismiss-stale-dependabot-alerts.mts')

function makeAlert(
  number: number,
  manifestPath: string,
  name = 'lodash',
): DependabotAlert {
  return {
    dependency: {
      manifest_path: manifestPath,
      package: { ecosystem: 'npm', name },
    },
    number,
    security_advisory: {
      ghsa_id: `GHSA-0000-0000-${String(number).padStart(4, '0')}`,
    },
  }
}

function resetState(): void {
  state.assertLocalSettingsUser = () => {}
  state.gateWriteDest = () => ({ allowed: true, note: undefined })
  state.spawnSync = () => ({ status: 0, stderr: '', stdout: '' })
}

test('resolveOwnerRepo parses valid JSON and returns undefined on errors', t => {
  t.after(resetState)

  state.spawnSync = (command, args) => {
    assert.equal(command, 'gh')
    assert.deepEqual(args, ['repo', 'view', '--json', 'owner,name'])
    return {
      status: 0,
      stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
    }
  }
  assert.deepEqual(dismissAlerts.resolveOwnerRepo(), {
    owner: 'example',
    repo: 'vowen',
  })

  state.spawnSync = () => ({ status: 1, stderr: 'not authed' })
  assert.equal(dismissAlerts.resolveOwnerRepo(), undefined)

  state.spawnSync = () => ({ status: 0, stdout: '{invalid json' })
  assert.equal(dismissAlerts.resolveOwnerRepo(), undefined)

  state.spawnSync = () => ({
    status: 1,
    stderr: undefined,
    stdout: undefined,
  })
  assert.equal(dismissAlerts.resolveOwnerRepo(), undefined)
})

test('fetchOpenAlerts returns parsed alerts and throws contextual errors on failure', t => {
  t.after(resetState)
  const expected = [makeAlert(1, 'package.json')]

  state.spawnSync = (command, args) => {
    assert.equal(command, 'gh')
    assert.deepEqual(args, [
      'api',
      'repos/example/vowen/dependabot/alerts?state=open',
      '--paginate',
    ])
    return { status: 0, stdout: JSON.stringify(expected) }
  }
  assert.deepEqual(dismissAlerts.fetchOpenAlerts('example', 'vowen'), expected)

  state.spawnSync = () => ({ status: 1, stderr: '  HTTP 403 Forbidden  ' })
  assert.throws(
    () => dismissAlerts.fetchOpenAlerts('example', 'vowen'),
    /Saw: HTTP 403 Forbidden/u,
  )

  state.spawnSync = () => ({ status: 1, stderr: '   ' })
  assert.throws(
    () => dismissAlerts.fetchOpenAlerts('example', 'vowen'),
    /Saw: non-zero exit/u,
  )
})

test('manifestExistsOnDisk checks the filesystem under repoRoot', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-manifest-exists-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  mkdirSync(path.join(dir, 'packages', 'app'), { recursive: true })
  writeFileSync(path.join(dir, 'packages', 'app', 'package.json'), '{}')

  assert.equal(
    dismissAlerts.manifestExistsOnDisk('packages/app/package.json', dir),
    true,
  )
  assert.equal(
    dismissAlerts.manifestExistsOnDisk('packages/removed/package.json', dir),
    false,
  )
})

test('dismissComment formats message and truncates over 280 characters', () => {
  const shortAlert = makeAlert(1, 'vendor/old/package.json')
  const shortComment = dismissAlerts.dismissComment(shortAlert)
  assert.match(shortComment, /^vendor\/old\/package\.json no longer exists/u)
  assert.equal(shortComment.length <= 280, true)

  const longPath = `${'nested/'.repeat(40)}package.json`
  const longComment = dismissAlerts.dismissComment(makeAlert(2, longPath))
  assert.equal(longComment.length, 280)
  assert.equal(longComment.endsWith('...'), true)
})

test('dismissAlert sends PATCH payload and returns boolean success', t => {
  t.after(resetState)
  const calls: Array<readonly string[]> = []
  const alert = makeAlert(42, 'gone/package.json')

  state.spawnSync = (_command, args) => {
    calls.push(args)
    return { status: 0, stdout: '{}' }
  }
  assert.equal(dismissAlerts.dismissAlert('example', 'vowen', alert), true)
  assert.deepEqual(calls[0], [
    'api',
    '-X',
    'PATCH',
    'repos/example/vowen/dependabot/alerts/42',
    '-f',
    'state=dismissed',
    '-f',
    'dismissed_reason=not_used',
    '-f',
    `dismissed_comment=${dismissAlerts.dismissComment(alert)}`,
  ])

  state.spawnSync = () => ({ status: 1, stderr: 'unprocessable' })
  assert.equal(dismissAlerts.dismissAlert('example', 'vowen', alert), false)
})

test('main handles write-gate refusal, override note, missing owner/repo, zero alerts, and no stale alerts', async t => {
  t.after(resetState)
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  const stdout: string[] = []
  const stderr: string[] = []
  const writeOut = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdout.push(String(chunk))
      return true
    },
  )
  const writeErr = t.mock.method(
    process.stderr,
    'write',
    (chunk: string | Uint8Array) => {
      stderr.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    writeOut.mock.restore()
    writeErr.mock.restore()
  })

  // 1. Write gate refusal
  process.argv = ['node', 'script.mts']
  state.gateWriteDest = () => ({
    allowed: false,
    message: '[dismiss-stale-dependabot-alerts] Refused: non-member',
  })
  assert.equal(await dismissAlerts.main(), 1)
  assert.match(stderr[0] ?? '', /Refused: non-member/u)

  // 2. Write gate allowed with note, ownerRepo unavailable
  process.argv = ['node', 'script.mts', '--allow-non-member', '--reason=test']
  state.gateWriteDest = config => {
    assert.deepEqual(config.override, {
      allowNonMember: true,
      reason: 'test',
    })
    return { allowed: true, note: 'WARNING: non-member override note' }
  }
  let settingsChecked = false
  state.assertLocalSettingsUser = () => {
    settingsChecked = true
  }
  state.spawnSync = () => ({ status: 1, stderr: 'gh unavailable' })
  assert.equal(await dismissAlerts.main(), 1)
  assert.equal(settingsChecked, true)
  assert.match(stdout[0] ?? '', /WARNING: non-member override note/u)
  assert.match(stderr[1] ?? '', /Where: gh repo view --json owner,name/u)

  // 3. Zero open alerts
  process.argv = ['node', 'script.mts']
  state.gateWriteDest = () => ({ allowed: true, note: undefined })
  state.spawnSync = (_cmd, args) => {
    if (args[0] === 'repo') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
      }
    }
    return { status: 0, stdout: '[]' }
  }
  assert.equal(await dismissAlerts.main(), 0)
  assert.equal(stdout.at(-1), 'example/vowen: no open Dependabot alerts.\n')

  // 4. Open alerts exist, all manifests present on disk
  const presentRel = path.join('present', 'package.json')
  mkdirSync(path.join(tempRepoRoot, 'present'), { recursive: true })
  writeFileSync(path.join(tempRepoRoot, presentRel), '{}')
  t.after(() =>
    rmSync(path.join(tempRepoRoot, 'present'), {
      recursive: true,
      force: true,
    }),
  )

  state.spawnSync = (_cmd, args) => {
    if (args[0] === 'repo') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
      }
    }
    return { status: 0, stdout: JSON.stringify([makeAlert(7, presentRel)]) }
  }
  assert.equal(await dismissAlerts.main(), 0)
  assert.equal(
    stdout.at(-1),
    'example/vowen: 1 open alert(s), none stale. Every manifest still exists on disk.\n',
  )
})

test('main dry-run and --apply modes process stale alerts and track failures', async t => {
  t.after(resetState)
  const prevArgv = process.argv
  t.after(() => {
    process.argv = prevArgv
  })

  const presentRel = path.join('live', 'package.json')
  mkdirSync(path.join(tempRepoRoot, 'live'), { recursive: true })
  writeFileSync(path.join(tempRepoRoot, presentRel), '{}')
  t.after(() =>
    rmSync(path.join(tempRepoRoot, 'live'), { recursive: true, force: true }),
  )

  const alerts = [
    makeAlert(10, presentRel, 'kept-pkg'),
    makeAlert(11, 'deleted/a/package.json', 'stale-one'),
    makeAlert(12, 'deleted/b/package.json', 'stale-two'),
  ]

  const stdout: string[] = []
  const writeOut = t.mock.method(
    process.stdout,
    'write',
    (chunk: string | Uint8Array) => {
      stdout.push(String(chunk))
      return true
    },
  )
  t.after(() => {
    writeOut.mock.restore()
  })

  // Dry-run
  process.argv = ['node', 'script.mts']
  state.spawnSync = (_cmd, args) => {
    if (args[0] === 'repo') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
      }
    }
    return { status: 0, stdout: JSON.stringify(alerts) }
  }
  assert.equal(await dismissAlerts.main(), 0)
  assert.deepEqual(stdout, [
    '[dry-run] would dismiss #11 npm/stale-one (deleted/a/package.json)\n',
    '[dry-run] would dismiss #12 npm/stale-two (deleted/b/package.json)\n',
    'Dry run. Pass --apply to write.\n',
  ])

  // Apply: all succeed
  stdout.length = 0
  process.argv = ['node', 'script.mts', '--apply']
  state.spawnSync = (_cmd, args) => {
    if (args[0] === 'repo') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
      }
    }
    if (args[1] === '-X') {
      return { status: 0, stdout: '{}' }
    }
    return { status: 0, stdout: JSON.stringify(alerts) }
  }
  assert.equal(await dismissAlerts.main(), 0)
  assert.deepEqual(stdout, [
    'dismissed #11 npm/stale-one (deleted/a/package.json)\n',
    'dismissed #12 npm/stale-two (deleted/b/package.json)\n',
  ])

  // Apply: one fails -> exit code 1
  stdout.length = 0
  state.spawnSync = (_cmd, args) => {
    if (args[0] === 'repo') {
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }),
      }
    }
    if (args[1] === '-X') {
      return args[3]?.endsWith('/12')
        ? { status: 1, stderr: 'forbidden' }
        : { status: 0, stdout: '{}' }
    }
    return { status: 0, stdout: JSON.stringify(alerts) }
  }
  assert.equal(await dismissAlerts.main(), 1)
  assert.deepEqual(stdout, [
    'dismissed #11 npm/stale-one (deleted/a/package.json)\n',
    'FAILED to dismiss #12 npm/stale-two (deleted/b/package.json)\n',
  ])
})

test('dismiss-stale-dependabot-alerts CLI entrypoint handles --help and dry-run', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-dismiss-alerts-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const script = fileURLToPath(
    new URL(
      '../../../.vowen/scripts/dismiss-stale-dependabot-alerts.mts',
      import.meta.url,
    ),
  )

  const helpResult = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  assert.match(
    helpResult.stdout,
    /Usage: node \.vowen\/scripts\/dismiss-stale-dependabot-alerts\.mts/u,
  )

  const repoDir = path.join(dir, 'repo')
  mkdirSync(repoDir, { recursive: true })

  const childMock = path.join(dir, 'child-process.mjs')
  const pathsMock = path.join(dir, 'paths.mjs')
  const settingsMock = path.join(dir, 'local-settings.mjs')
  const membershipMock = path.join(dir, 'membership.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `export function spawnSync(_cmd, args) {
  if (args[0] === 'repo') {
    return { status: 0, stderr: '', stdout: JSON.stringify({ name: 'vowen', owner: { login: 'example' } }) }
  }
  return {
    status: 0,
    stderr: '',
    stdout: JSON.stringify([
      {
        number: 5,
        dependency: {
          manifest_path: 'missing/package.json',
          package: { ecosystem: 'npm', name: 'pkg' },
        },
        security_advisory: { ghsa_id: 'GHSA-1' },
      },
    ]),
  }
}
`,
  )
  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoDir)}\n`,
  )
  writeFileSync(settingsMock, 'export function assertLocalSettingsUser() {}\n')
  writeFileSync(
    membershipMock,
    `export function parseNonMemberOverride() { return { allowNonMember: false, reason: undefined } }
export function gateWriteDest() { return { allowed: true, note: undefined } }
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/dismiss-stale-dependabot-alerts.mts')) {
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './checks/local-settings.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(settingsMock).href)} }
      }
      if (specifier === './member/vowen-membership.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(membershipMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliResult = spawnSync(process.execPath, ['--import', preload, script], {
    encoding: 'utf8',
  })
  assert.equal(cliResult.status, 0, cliResult.stderr)
  assert.equal(
    cliResult.stdout,
    '[dry-run] would dismiss #5 npm/pkg (missing/package.json)\nDry run. Pass --apply to write.\n',
  )
})
