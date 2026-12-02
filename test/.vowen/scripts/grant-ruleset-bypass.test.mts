import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { resolveManagedRulesetIdentity } from '../../../.vowen/scripts/github/managed-ruleset-identity.mts'
import type { GhFn } from '../../../.vowen/scripts/grant-ruleset-bypass/ruleset-model.mts'

type SpawnFn = (
  command: string,
  args: readonly string[],
  options: Record<string, unknown>,
) => Promise<{
  stdout?: unknown
  stderr?: unknown
}>

interface MockState {
  assertLocalSettingsUser: () => void
  errors: string[]
  logs: string[]
  scriptArgs: string[]
  spawn: SpawnFn
}

const STATE_SYMBOL = Symbol.for('vowen.test.grantRulesetBypass.state')
const REPO_ROOT_SYMBOL = Symbol.for('vowen.test.grantRulesetBypass.repoRoot')

const globals = globalThis as Record<symbol, unknown>
const tempRepoRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-ruleset-bypass-'),
)
globals[REPO_ROOT_SYMBOL] = tempRepoRoot

const state: MockState = {
  assertLocalSettingsUser: () => {},
  errors: [],
  logs: [],
  scriptArgs: [],
  spawn: async () => ({ stdout: '', stderr: '' }),
}
globals[STATE_SYMBOL] = state

const scriptOutputMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.grantRulesetBypass.state')
export function getScriptArgs() {
  return [...globalThis[sym].scriptArgs]
}
export function getScriptLogger() {
  return {
    info(m) { globalThis[sym].logs.push(String(m)) },
    log(m) { globalThis[sym].logs.push(String(m)) },
    warn(m) { globalThis[sym].errors.push(String(m)) },
    error(m) { globalThis[sym].errors.push(String(m)) },
    fail(m) { globalThis[sym].errors.push(String(m)) },
  }
}
`)}`

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.grantRulesetBypass.state')
export function spawn(command, args, options) {
  return globalThis[sym].spawn(command, args, options)
}
`)}`

const localSettingsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.grantRulesetBypass.state')
export function assertLocalSettingsUser() {
  return globalThis[sym].assertLocalSettingsUser()
}
`)}`

const pathsMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.grantRulesetBypass.repoRoot')
export const REPO_ROOT = globalThis[sym]
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/grant-ruleset-bypass.mts')
    ) {
      if (specifier === './process/script-output.mts') {
        return { shortCircuit: true, url: scriptOutputMockUrl }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: childProcessMockUrl }
      }
      if (specifier === './checks/local-settings.mts') {
        return { shortCircuit: true, url: localSettingsMockUrl }
      }
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: pathsMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  rmSync(tempRepoRoot, { recursive: true, force: true })
  delete globals[STATE_SYMBOL]
  delete globals[REPO_ROOT_SYMBOL]
})

const {
  main,
  parseRulesetBypassArgs,
  readManagedRuleset,
  runGh,
  runRulesetBypass,
} = await import('../../../.vowen/scripts/grant-ruleset-bypass.mts')

const scriptPath = fileURLToPath(
  new URL('../../../.vowen/scripts/grant-ruleset-bypass.mts', import.meta.url),
)

const ROSTER_JSON = JSON.stringify({
  repos: [{ owner: 'acme', name: 'vowen-cli' }],
})

const TARGET = { owner: 'acme', name: 'vowen-cli' }
const BRANCH_IDENTITY = resolveManagedRulesetIdentity('branch')
const TAG_IDENTITY = resolveManagedRulesetIdentity('tag')

function resetOutputs(): void {
  state.logs = []
  state.errors = []
}

function makeRulesetDetail(
  overrides: {
    id?: number
    name?: string
    target?: string
    bypass_actors?: unknown[]
    rules?: unknown[]
  } = {},
): string {
  return JSON.stringify({
    id: overrides.id ?? 42,
    name: overrides.name ?? BRANCH_IDENTITY.name,
    target: overrides.target ?? 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: ['~DEFAULT_BRANCH'], exclude: [] } },
    rules: overrides.rules ?? [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
    ],
    bypass_actors: overrides.bypass_actors ?? [],
  })
}

test('parseRulesetBypassArgs parses flags, defaults, duplicates, and conflicts', () => {
  assert.deepEqual(parseRulesetBypassArgs([]), {
    repo: undefined,
    action: 'status',
    selector: 'branch',
    confirmed: false,
    invalid: undefined,
  })

  assert.deepEqual(
    parseRulesetBypassArgs(['vowen-cli', 'ignored-second', '--status']),
    {
      repo: 'vowen-cli',
      action: 'status',
      selector: 'branch',
      confirmed: false,
      invalid: undefined,
    },
  )

  assert.deepEqual(
    parseRulesetBypassArgs([
      'vowen-cli',
      '--grant',
      '--yes',
      '--tags',
      '--tags',
    ]),
    {
      repo: 'vowen-cli',
      action: 'grant',
      selector: 'tag',
      confirmed: true,
      invalid: undefined,
    },
  )

  assert.deepEqual(
    parseRulesetBypassArgs(['vowen-cli', '--revoke', '--branch']),
    {
      repo: 'vowen-cli',
      action: 'revoke',
      selector: 'branch',
      confirmed: false,
      invalid: undefined,
    },
  )

  const grantRevokeClash = parseRulesetBypassArgs([
    'vowen-cli',
    '--grant',
    '--revoke',
    '--branch',
    '--tags',
    '--bogus',
  ])
  assert.equal(
    grantRevokeClash.invalid,
    '--grant and --revoke are mutually exclusive; pick one.',
  )

  const selectorClash = parseRulesetBypassArgs([
    'vowen-cli',
    '--branch',
    '--tags',
    '--bogus',
  ])
  assert.equal(
    selectorClash.invalid,
    '--branch and --tags are mutually exclusive; pick one.',
  )

  const unknownFlag = parseRulesetBypassArgs(['vowen-cli', '--first-bad', '-z'])
  assert.equal(unknownFlag.invalid, 'Unrecognized flag --first-bad.')
})

test('runGh handles stdout/stderr, body temp file lifecycle, and spawn failures', async () => {
  let seenArgs: readonly string[] = []
  let seenBodyPath = ''
  let seenBodyContent = ''

  state.spawn = async (_cmd, args) => {
    seenArgs = args
    return { stdout: '  ok \n', stderr: ' warn \n' }
  }
  const okRes = await runGh(['api', 'user'])
  assert.deepEqual(seenArgs, ['api', 'user'])
  assert.deepEqual(okRes, { ok: true, stdout: 'ok', stderr: 'warn' })

  state.spawn = async () => ({ stdout: undefined, stderr: undefined })
  const emptyOk = await runGh(['api', 'user'])
  assert.deepEqual(emptyOk, { ok: true, stdout: '', stderr: '' })

  state.spawn = async (_cmd, args) => {
    seenArgs = args
    seenBodyPath = args[3]!
    seenBodyContent = readFileSync(seenBodyPath, 'utf8')
    return { stdout: '{"id":1}', stderr: '' }
  }
  const withBody = await runGh(
    ['api', 'PUT', '--input', '{body}'],
    '{"hello":"world"}',
  )
  assert.equal(withBody.ok, true)
  assert.equal(seenArgs[0], 'api')
  assert.equal(seenBodyContent, '{"hello":"world"}')
  assert.equal(existsSync(seenBodyPath), false)

  state.spawn = async (_cmd, args) => {
    seenBodyPath = args[3]!
    const err = new Error('cmd failed') as Error & {
      stdout?: string
      stderr?: string
    }
    err.stdout = ' partial '
    err.stderr = ' permission denied '
    throw err
  }
  const failWithStderr = await runGh(['api', 'PUT', '--input', '{body}'], '{}')
  assert.deepEqual(failWithStderr, {
    ok: false,
    stdout: 'partial',
    stderr: 'permission denied',
  })
  assert.equal(existsSync(seenBodyPath), false)

  state.spawn = async () => {
    throw new Error('network timeout')
  }
  const failWithMessage = await runGh(['api', 'user'])
  assert.deepEqual(failWithMessage, {
    ok: false,
    stdout: '',
    stderr: 'network timeout',
  })

  state.spawn = async () => {
    throw null
  }
  const failWithNull = await runGh(['api', 'user'])
  assert.equal(failWithNull.ok, false)
  assert.equal(failWithNull.stdout, '')
  assert.equal(failWithNull.stderr, 'Unknown error')
})

test('readManagedRuleset handles listing/detail errors, absent, unparseable, and valid responses', async () => {
  const listFail: GhFn = async () => ({
    ok: false,
    stdout: '',
    stderr: 'forbidden',
  })
  assert.deepEqual(
    await readManagedRuleset({
      ghFn: listFail,
      identity: BRANCH_IDENTITY,
      target: TARGET,
    }),
    { failure: 'forbidden' },
  )

  const listBadJson: GhFn = async () => ({
    ok: true,
    stdout: 'not-json',
    stderr: '',
  })
  assert.deepEqual(
    await readManagedRuleset({
      ghFn: listBadJson,
      identity: BRANCH_IDENTITY,
      target: TARGET,
    }),
    { failure: 'ruleset list unparseable: not-json' },
  )

  const listAbsent: GhFn = async () => ({
    ok: true,
    stdout: '[]',
    stderr: '',
  })
  assert.equal(
    await readManagedRuleset({
      ghFn: listAbsent,
      identity: BRANCH_IDENTITY,
      target: TARGET,
    }),
    'absent',
  )

  const detailFail: GhFn = async args => {
    if (args[1] === 'repos/acme/vowen-cli/rulesets') {
      return {
        ok: true,
        stdout: JSON.stringify([
          { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
        ]),
        stderr: '',
      }
    }
    return { ok: false, stdout: '', stderr: 'detail 500' }
  }
  assert.deepEqual(
    await readManagedRuleset({
      ghFn: detailFail,
      identity: BRANCH_IDENTITY,
      target: TARGET,
    }),
    { failure: 'detail 500' },
  )

  const detailUnparseable: GhFn = async args => {
    if (args[1] === 'repos/acme/vowen-cli/rulesets') {
      return {
        ok: true,
        stdout: JSON.stringify([
          { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
        ]),
        stderr: '',
      }
    }
    return { ok: true, stdout: '{}', stderr: '' }
  }
  assert.deepEqual(
    await readManagedRuleset({
      ghFn: detailUnparseable,
      identity: BRANCH_IDENTITY,
      target: TARGET,
    }),
    { failure: 'ruleset 42 unparseable — refusing to write' },
  )

  const validFn: GhFn = async args => {
    if (args[1] === 'repos/acme/vowen-cli/rulesets') {
      return {
        ok: true,
        stdout: JSON.stringify([
          { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
        ]),
        stderr: '',
      }
    }
    return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
  }
  const snap = await readManagedRuleset({
    ghFn: validFn,
    identity: BRANCH_IDENTITY,
    target: TARGET,
  })
  assert.ok(typeof snap === 'object' && 'id' in snap)
  assert.equal(snap.id, 42)
})

test('runRulesetBypass rejects invalid args, missing repo, non-member, unconfirmed grant, absent, unreadable, and mismatched target', async () => {
  const unusedGh: GhFn = async () => {
    throw new Error('should not call gh')
  }

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--nope']),
      ghFn: unusedGh,
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /Unrecognized flag --nope/)
  assert.equal(state.errors[1], '')
  assert.match(state.errors[2]!, /Usage:/)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs([]),
      ghFn: unusedGh,
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /Missing <repo>\./)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['not-in-roster']),
      ghFn: unusedGh,
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /not a vowen-roster member/)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant']),
      ghFn: unusedGh,
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /--grant needs --yes/)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli']),
      ghFn: async () => ({ ok: true, stdout: '[]', stderr: '' }),
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /no vowen-main-protection ruleset/)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli']),
      ghFn: async () => ({ ok: false, stdout: '', stderr: 'api down' }),
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /could not be read/)

  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--tags']),
      ghFn: async args => {
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return {
            ok: true,
            stdout: JSON.stringify([
              { id: 99, name: TAG_IDENTITY.name, source_type: 'Repository' },
            ]),
            stderr: '',
          }
        }
        return {
          ok: true,
          stdout: makeRulesetDetail({
            id: 99,
            name: TAG_IDENTITY.name,
            target: 'branch',
          }),
          stderr: '',
        }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /does not target tag/)
})

test('runRulesetBypass status prints statusReport and returns 0', async () => {
  resetOutputs()
  const code = await runRulesetBypass({
    args: parseRulesetBypassArgs(['vowen-cli']),
    ghFn: async args => {
      if (args[1] === 'repos/acme/vowen-cli/rulesets') {
        return {
          ok: true,
          stdout: JSON.stringify([
            { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
          ]),
          stderr: '',
        }
      }
      return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
    },
    rosterJson: ROSTER_JSON,
  })
  assert.equal(code, 0)
  assert.match(state.logs[0]!, /acme\/vowen-cli — vowen-main-protection/)
})

test('runRulesetBypass handles gh user failures, idempotent grant/revoke, write/verify failures, and full grant/revoke cycles', async () => {
  const baseListing = JSON.stringify([
    { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
  ])

  // user lookup fails
  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: false, stdout: '', stderr: 'no auth' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /authenticated gh account could not be read/)

  // user lookup unparseable
  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"login":"alice"}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /no usable actor id/)

  // grant already held -> no-op 0
  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        return {
          ok: true,
          stdout: makeRulesetDetail({
            bypass_actors: [
              { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
            ],
          }),
          stderr: '',
        }
      },
      rosterJson: ROSTER_JSON,
    }),
    0,
  )
  assert.match(state.logs[0]!, /already holds a bypass/)

  // revoke not held -> no-op 0
  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--revoke']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    0,
  )
  assert.match(state.logs[0]!, /holds no bypass/)

  // PUT fails
  resetOutputs()
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          return { ok: false, stdout: '', stderr: '403 admin required' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /write to vowen-main-protection was rejected/)

  // post-write re-read returns absent
  resetOutputs()
  let readsAfterAbsent = 0
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          return { ok: true, stdout: '{}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          readsAfterAbsent += 1
          return {
            ok: true,
            stdout: readsAfterAbsent === 1 ? baseListing : '[]',
            stderr: '',
          }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /the ruleset is gone after the write/)

  // post-write re-read returns failure
  resetOutputs()
  let readsAfterFailure = 0
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          return { ok: true, stdout: '{}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          readsAfterFailure += 1
          return readsAfterFailure === 1
            ? { ok: true, stdout: baseListing, stderr: '' }
            : { ok: false, stdout: '', stderr: 'readback 502' }
        }
        return { ok: true, stdout: makeRulesetDetail(), stderr: '' }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /readback 502/)

  // post-write dropped rule
  resetOutputs()
  let detailCountDrop = 0
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async args => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          return { ok: true, stdout: '{}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        detailCountDrop += 1
        return {
          ok: true,
          stdout:
            detailCountDrop === 1
              ? makeRulesetDetail()
              : makeRulesetDetail({ rules: [{ type: 'deletion' }] }),
          stderr: '',
        }
      },
      rosterJson: ROSTER_JSON,
    }),
    1,
  )
  assert.match(state.errors[0]!, /DROPPED protection rules/)

  // successful grant
  resetOutputs()
  let grantedBody = ''
  let grantReads = 0
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--grant', '--yes']),
      ghFn: async (args, body) => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          grantedBody = body ?? ''
          return { ok: true, stdout: '{}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        grantReads += 1
        return {
          ok: true,
          stdout: makeRulesetDetail({
            bypass_actors:
              grantReads === 1
                ? [
                    {
                      actor_id: 5,
                      actor_type: 'RepositoryRole',
                      bypass_mode: 'always',
                    },
                  ]
                : [
                    {
                      actor_id: 5,
                      actor_type: 'RepositoryRole',
                      bypass_mode: 'always',
                    },
                    { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
                  ],
          }),
          stderr: '',
        }
      },
      rosterJson: ROSTER_JSON,
    }),
    0,
  )
  const parsedGrantBody = JSON.parse(grantedBody) as {
    bypass_actors: Array<{ actor_id: number; actor_type: string }>
  }
  assert.equal(parsedGrantBody.bypass_actors.length, 2)
  assert.match(state.logs[0]!, /granted alice a bypass/)
  assert.match(state.logs[0]!, /TEMPORARY and self-expiring/)

  // successful revoke
  resetOutputs()
  let revokedBody = ''
  let revokeReads = 0
  assert.equal(
    await runRulesetBypass({
      args: parseRulesetBypassArgs(['vowen-cli', '--revoke']),
      ghFn: async (args, body) => {
        if (args[1] === 'user') {
          return { ok: true, stdout: '{"id":7,"login":"alice"}', stderr: '' }
        }
        if (args[1] === '-X') {
          revokedBody = body ?? ''
          return { ok: true, stdout: '{}', stderr: '' }
        }
        if (args[1] === 'repos/acme/vowen-cli/rulesets') {
          return { ok: true, stdout: baseListing, stderr: '' }
        }
        revokeReads += 1
        return {
          ok: true,
          stdout: makeRulesetDetail({
            bypass_actors:
              revokeReads === 1
                ? [
                    {
                      actor_id: 5,
                      actor_type: 'RepositoryRole',
                      bypass_mode: 'always',
                    },
                    { actor_id: 7, actor_type: 'User', bypass_mode: 'always' },
                  ]
                : [
                    {
                      actor_id: 5,
                      actor_type: 'RepositoryRole',
                      bypass_mode: 'always',
                    },
                  ],
          }),
          stderr: '',
        }
      },
      rosterJson: ROSTER_JSON,
    }),
    0,
  )
  const parsedRevokeBody = JSON.parse(revokedBody) as {
    bypass_actors: Array<{ actor_id: number; actor_type: string }>
  }
  assert.deepEqual(parsedRevokeBody.bypass_actors, [
    { actor_id: 5, actor_type: 'RepositoryRole', bypass_mode: 'always' },
  ])
  assert.match(state.logs[0]!, /revoked alice's bypass/)
})

test('main handles missing roster and valid status execution', async () => {
  const rosterFile = path.join(
    tempRepoRoot,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
  rmSync(rosterFile, { force: true })

  let settingsChecked = 0
  state.assertLocalSettingsUser = () => {
    settingsChecked += 1
  }
  state.scriptArgs = ['vowen-cli']
  resetOutputs()

  const missingCode = await main()
  assert.equal(missingCode, 1)
  assert.equal(settingsChecked, 1)
  assert.match(state.errors[0]!, /vowen roster is missing/)

  mkdirSync(path.dirname(rosterFile), { recursive: true })
  writeFileSync(rosterFile, ROSTER_JSON)
  state.spawn = async (_cmd, args) => {
    if (args[1] === 'repos/acme/vowen-cli/rulesets') {
      return {
        stdout: JSON.stringify([
          { id: 42, name: BRANCH_IDENTITY.name, source_type: 'Repository' },
        ]),
        stderr: '',
      }
    }
    return { stdout: makeRulesetDetail(), stderr: '' }
  }
  resetOutputs()

  const okCode = await main()
  assert.equal(okCode, 0)
  assert.equal(settingsChecked, 2)
  assert.match(state.logs[0]!, /acme\/vowen-cli — vowen-main-protection/)
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ruleset-bypass-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(
    helpRes.stdout,
    /Usage: node \.vowen\/scripts\/grant-ruleset-bypass\.mts/,
  )

  const repoDir = path.join(dir, 'repo')
  const rosterFile = path.join(
    repoDir,
    '.claude',
    'skills',
    'vowen',
    '_shared',
    'vowen-repos.json',
  )
  mkdirSync(path.dirname(rosterFile), { recursive: true })
  writeFileSync(rosterFile, ROSTER_JSON)

  const pathsMock = path.join(dir, 'paths.mjs')
  const settingsMock = path.join(dir, 'local-settings.mjs')
  const childMock = path.join(dir, 'child-process.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoDir)}\n`,
  )
  writeFileSync(settingsMock, 'export function assertLocalSettingsUser() {}\n')
  writeFileSync(
    childMock,
    `export async function spawn(_cmd, args) {
  if (args[1] === 'repos/acme/vowen-cli/rulesets') {
    return {
      stdout: JSON.stringify([{ id: 42, name: ${JSON.stringify(BRANCH_IDENTITY.name)}, source_type: 'Repository' }]),
      stderr: '',
    }
  }
  return {
    stdout: ${JSON.stringify(makeRulesetDetail())},
    stderr: '',
  }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/grant-ruleset-bypass.mts')) {
      if (specifier === './paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === './checks/local-settings.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(settingsMock).href)} }
      }
      if (specifier === './process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, 'vowen-cli'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  assert.match(cliRes.stdout, /acme\/vowen-cli — vowen-main-protection/)
})
