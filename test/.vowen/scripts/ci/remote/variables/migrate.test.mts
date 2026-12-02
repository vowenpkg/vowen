import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type {
  RemoteCiVariableCommand,
  RemoteCiVariableRunner,
} from '../../../../../../.vowen/scripts/ci/remote/variables/migrate.mts'

interface SpawnCall {
  args: readonly string[]
  command: string
  options: Record<string, unknown>
}

interface MigrateMockState {
  logs: string[]
  originUrl: string | undefined
  scriptArgs: string[]
  spawnCalls: SpawnCall[]
  spawnHandler: (
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => { status: number | null; stdout: string }
}

const MOCK_KEY = Symbol.for('vowen.test.ciVariablesMigrateMocks')
const mockState: MigrateMockState = {
  logs: [],
  originUrl: 'https://github.com/example-org/vowen.git',
  scriptArgs: [],
  spawnCalls: [],
  spawnHandler: () => ({ status: 0, stdout: '[]' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:ci-migrate-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciVariablesMigrateMocks')]
          export function spawnSync(command, args = [], options = {}) {
            state.spawnCalls.push({ command, args, options })
            return state.spawnHandler(command, args, options)
          }
        `,
      }
    }
    if (url === 'mock:ci-migrate-path-to-repo') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciVariablesMigrateMocks')]
          export function getOriginRemoteUrl() {
            return state.originUrl
          }
        `,
      }
    }
    if (url === 'mock:ci-migrate-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.ciVariablesMigrateMocks')]
          export function getScriptArgs(options = {}) {
            return (options.argv ?? state.scriptArgs).filter(a => a !== '--json')
          }
          export function getScriptLogger() {
            return {
              log: msg => state.logs.push(msg),
              info: msg => state.logs.push(msg),
              warn: msg => state.logs.push(msg),
              error: msg => state.logs.push(msg),
              fail: msg => state.logs.push(msg),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/ci/remote/variables/migrate.mts',
      )
    ) {
      if (specifier === '../../../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:ci-migrate-child-process' }
      }
      if (specifier === '../../../fs/path-to-repo.mts') {
        return { shortCircuit: true, url: 'mock:ci-migrate-path-to-repo' }
      }
      if (specifier === '../../../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:ci-migrate-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  SCRIPT_META,
  main,
  migrateRemoteCiVariable,
  readRemoteCiNames,
  remoteCiVariableMigrationPlan,
  runRemoteCiVariableCommand,
} =
  await import('../../../../../../.vowen/scripts/ci/remote/variables/migrate.mts')

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ci/remote/variables/migrate.mts',
    import.meta.url,
  ),
)

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

const ORIGIN = 'https://github.com/example-org/vowen.git'

function queueRunner(
  responses: Array<
    (command: RemoteCiVariableCommand) => {
      status: number | null
      stdout: string
    }
  >,
): { calls: RemoteCiVariableCommand[]; run: RemoteCiVariableRunner } {
  const calls: RemoteCiVariableCommand[] = []
  let index = 0
  const run: RemoteCiVariableRunner = command => {
    calls.push(command)
    const handler = responses[index]
    index += 1
    assert.ok(
      handler,
      `Unexpected command #${index}: ${command.args.join(' ')}`,
    )
    return handler(command)
  }
  return { calls, run }
}

test('remoteCiVariableMigrationPlan builds plans and rejects invalid inputs', () => {
  assert.deepEqual(
    { ...remoteCiVariableMigrationPlan(['SOCKET_API_TOKEN'], ORIGIN) },
    { name: 'SOCKET_API_TOKEN', repository: 'example-org/vowen' },
  )

  assert.deepEqual(
    {
      ...remoteCiVariableMigrationPlan(
        [
          'SOCKET_API_TOKEN',
          '--repository',
          'example-org/target',
          '--source',
          'repository',
          '--source-repository',
          'example-org/source',
        ],
        ORIGIN,
      ),
    },
    {
      name: 'SOCKET_API_TOKEN',
      repository: 'example-org/target',
      sourceRepository: 'example-org/source',
    },
  )

  assert.deepEqual(
    {
      ...remoteCiVariableMigrationPlan(
        ['SOCKET_API_TOKEN', '--source', 'organization'],
        ORIGIN,
      ),
    },
    {
      name: 'SOCKET_API_TOKEN',
      repository: 'example-org/vowen',
      source: 'organization',
    },
  )

  assert.throws(
    () => remoteCiVariableMigrationPlan([], ORIGIN),
    /Invalid remote CI variable migration/,
  )
  assert.throws(
    () => remoteCiVariableMigrationPlan(['SOCKET_API_TOKEN', 'EXTRA'], ORIGIN),
    /Invalid remote CI variable migration/,
  )
  assert.throws(
    () => remoteCiVariableMigrationPlan(['UNKNOWN_VAR'], ORIGIN),
    /Invalid remote CI variable migration/,
  )
  assert.throws(
    () =>
      remoteCiVariableMigrationPlan(
        ['SOCKET_API_TOKEN', '--source', 'team'],
        ORIGIN,
      ),
    /Invalid remote CI variable migration/,
  )
  assert.throws(
    () =>
      remoteCiVariableMigrationPlan(
        [
          'SOCKET_API_TOKEN',
          '--source',
          'organization',
          '--source-repository',
          'example-org/source',
        ],
        ORIGIN,
      ),
    /Invalid remote CI variable migration/,
  )
})

test('runRemoteCiVariableCommand delegates to spawnSync with safe options', () => {
  mockState.spawnCalls.length = 0
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })

  const res = runRemoteCiVariableCommand({
    args: ['secret', 'set', 'APPLE_ID'],
    input: 'secret-value',
  })
  assert.deepEqual({ ...res }, { status: 0, stdout: '[]' })
  assert.equal(mockState.spawnCalls.length, 1)
  assert.equal(mockState.spawnCalls[0]?.command, 'gh')
  assert.deepEqual(mockState.spawnCalls[0]?.args, ['secret', 'set', 'APPLE_ID'])
  assert.equal(mockState.spawnCalls[0]?.options['input'], 'secret-value')
  assert.equal(mockState.spawnCalls[0]?.options['shell'], false)
  assert.equal(mockState.spawnCalls[0]?.options['stdioString'], true)
})

test('readRemoteCiNames validates collection and entry shapes', () => {
  assert.deepEqual(readRemoteCiNames('[{"name":"A"},{"name":"B"}]'), ['A', 'B'])
  assert.throws(
    () => readRemoteCiNames('{"name":"A"}'),
    /Invalid metadata collection/,
  )
  assert.throws(() => readRemoteCiNames('[null]'), /Invalid metadata entry/)
  assert.throws(() => readRemoteCiNames('["str"]'), /Invalid metadata entry/)
  assert.throws(() => readRemoteCiNames('[{}]'), /Invalid metadata entry/)
  assert.throws(
    () => readRemoteCiNames('[{"name":123}]'),
    /Invalid metadata entry/,
  )
})

test('migrateRemoteCiVariable handles absent, migrated, and retained repository variables', () => {
  // Absent
  const absentRunner = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"OTHER"}]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      run: absentRunner.run,
    }),
    { name: 'APPLE_ID', status: 'absent' },
  )

  // Migrated (secret absent initially, read var, set secret, verify secret, delete var, verify removal)
  const migratedRunner = queueRunner([
    cmd => {
      assert.deepEqual(cmd.args, [
        'variable',
        'list',
        '--repo',
        'github.com/example-org/vowen',
        '--json',
        'name',
      ])
      return { status: 0, stdout: '[{"name":"APPLE_ID"}]' }
    },
    () => ({ status: 0, stdout: '[]' }),
    cmd => {
      assert.deepEqual(cmd.args, [
        'api',
        '--hostname',
        'github.com',
        'repos/example-org/vowen/actions/variables/APPLE_ID',
      ])
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'APPLE_ID', value: 'dev@example.com' }),
      }
    },
    cmd => {
      assert.deepEqual(cmd.args, [
        'secret',
        'set',
        'APPLE_ID',
        '--repo',
        'github.com/example-org/vowen',
      ])
      assert.equal(cmd.input, 'dev@example.com')
      return { status: 0, stdout: '' }
    },
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    cmd => {
      assert.deepEqual(cmd.args, [
        'variable',
        'delete',
        'APPLE_ID',
        '--repo',
        'github.com/example-org/vowen',
      ])
      return { status: 0, stdout: '' }
    },
    () => ({ status: 0, stdout: '[]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      run: migratedRunner.run,
    }),
    { name: 'APPLE_ID', status: 'migrated' },
  )

  // Retained (secret already exists on target -> skip read/set, verify secret, delete variable)
  const retainedRunner = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '' }),
    () => ({ status: 0, stdout: '[]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      run: retainedRunner.run,
    }),
    { name: 'APPLE_ID', status: 'retained' },
  )
})

test('migrateRemoteCiVariable handles sourceRepository copy and duplicate cleanup', () => {
  // Different sourceRepository, target does not have duplicate variable
  const copyCleanRunner = queueRunner([
    cmd => {
      assert.ok(cmd.args.includes('github.com/example-org/src-repo'))
      return { status: 0, stdout: '[{"name":"APPLE_ID"}]' }
    },
    () => ({ status: 0, stdout: '[]' }),
    cmd => {
      assert.ok(
        cmd.args.includes(
          'repos/example-org/src-repo/actions/variables/APPLE_ID',
        ),
      )
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'APPLE_ID', value: 'v1' }),
      }
    },
    () => ({ status: 0, stdout: '' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/dst-repo',
      sourceRepository: 'example-org/src-repo',
      name: 'APPLE_ID',
      run: copyCleanRunner.run,
    }),
    { name: 'APPLE_ID', status: 'copied', sourceVariableRetained: true },
  )

  // Different sourceRepository, target ALSO has duplicate variable -> deletes target variable
  const copyCleanupRunner = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[]' }),
    () => ({
      status: 0,
      stdout: JSON.stringify({ name: 'APPLE_ID', value: 'v1' }),
    }),
    () => ({ status: 0, stdout: '' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '' }),
    () => ({ status: 0, stdout: '[]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/dst-repo',
      sourceRepository: 'example-org/src-repo',
      name: 'APPLE_ID',
      run: copyCleanupRunner.run,
    }),
    { name: 'APPLE_ID', status: 'copied', sourceVariableRetained: true },
  )

  // sourceRepository equals repository -> treated as migrated, not copied
  const sameSourceRunner = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '' }),
    () => ({ status: 0, stdout: '[]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      sourceRepository: 'example-org/vowen',
      name: 'APPLE_ID',
      run: sameSourceRunner.run,
    }),
    { name: 'APPLE_ID', status: 'retained' },
  )
})

test('migrateRemoteCiVariable handles organization variable migration branches', () => {
  // Absent in paginated org response
  const orgAbsent = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"OTHER"}]\n[]\n' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      source: 'organization',
      run: orgAbsent.run,
    }),
    { name: 'APPLE_ID', status: 'absent' },
  )

  // Retained via repo secret
  const orgRetainedRepo = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      source: 'organization',
      run: orgRetainedRepo.run,
    }),
    {
      name: 'APPLE_ID',
      status: 'retained',
      organizationVariableRetained: true,
    },
  )

  // Retained via inherited org secret
  const orgRetainedInherited = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[]' }),
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      source: 'organization',
      run: orgRetainedInherited.run,
    }),
    {
      name: 'APPLE_ID',
      status: 'retained',
      organizationVariableRetained: true,
    },
  )

  // Copied from org variable to repo secret
  const orgCopied = queueRunner([
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
    () => ({ status: 0, stdout: '[]' }),
    () => ({ status: 0, stdout: '[]' }),
    cmd => {
      assert.ok(
        cmd.args.includes(
          'repos/example-org/vowen/actions/organization-variables?per_page=100',
        ),
      )
      return {
        status: 0,
        stdout: JSON.stringify({ name: 'APPLE_ID', value: 'org-val' }),
      }
    },
    cmd => {
      assert.equal(cmd.input, 'org-val')
      return { status: 0, stdout: '' }
    },
    () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
  ])
  assert.deepEqual(
    migrateRemoteCiVariable({
      repository: 'example-org/vowen',
      name: 'APPLE_ID',
      source: 'organization',
      run: orgCopied.run,
    }),
    {
      name: 'APPLE_ID',
      status: 'copied',
      organizationVariableRetained: true,
    },
  )
})

test('migrateRemoteCiVariable validates request and wraps errors by stage', () => {
  const expectStageError = (fn: () => unknown, expectedStage: string): void => {
    assert.throws(
      fn,
      (error: Error & { code?: string; stage?: string }) =>
        error.code === 'ERR_REMOTE_CI_VARIABLE_MIGRATION' &&
        error.stage === expectedStage &&
        error.message.includes(`Where: ${expectedStage}.`),
    )
  }

  // validate request errors
  for (const badConfig of [
    { repository: 'invalid', name: 'APPLE_ID' },
    { repository: 'example-org/.', name: 'APPLE_ID' },
    { repository: 'example-org/..', name: 'APPLE_ID' },
    {
      repository: 'example-org/vowen',
      sourceRepository: 'other-org/repo',
      name: 'APPLE_ID',
    },
    {
      repository: 'example-org/vowen',
      sourceRepository: 'example-org/.',
      name: 'APPLE_ID',
    },
    {
      repository: 'example-org/vowen',
      sourceRepository: 'example-org/..',
      name: 'APPLE_ID',
    },
    {
      repository: 'example-org/vowen',
      source: 'organization' as const,
      sourceRepository: 'example-org/src',
      name: 'APPLE_ID',
    },
    {
      repository: 'example-org/vowen',
      source: 'invalid' as 'repository',
      name: 'APPLE_ID',
    },
    { repository: 'example-org/vowen', name: 'NOT_A_SECRET' },
  ]) {
    expectStageError(
      () => migrateRemoteCiVariable(badConfig),
      'validate request',
    )
  }

  // read variable names failure (also exercises default run = runRemoteCiVariableCommand)
  mockState.spawnHandler = () => ({ status: 1, stdout: '' })
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
      }),
    'read variable names',
  )

  // read secret names failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 1, stdout: '' }),
        ]).run,
      }),
    'read secret names',
  )

  // read inherited secret names failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        source: 'organization',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[]' }),
          () => ({ status: 1, stdout: '' }),
        ]).run,
      }),
    'read inherited secret names',
  )

  // read variable failures (empty value, wrong name, non-object)
  for (const badPayload of [
    'null',
    JSON.stringify({ name: 'OTHER', value: 'v' }),
    JSON.stringify({ name: 'APPLE_ID', value: '' }),
  ]) {
    expectStageError(
      () =>
        migrateRemoteCiVariable({
          repository: 'example-org/vowen',
          name: 'APPLE_ID',
          run: queueRunner([
            () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
            () => ({ status: 0, stdout: '[]' }),
            () => ({ status: 0, stdout: badPayload }),
          ]).run,
        }),
      'read variable',
    )
  }

  // store secret failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[]' }),
          () => ({
            status: 0,
            stdout: JSON.stringify({ name: 'APPLE_ID', value: 'v1' }),
          }),
          () => ({ status: 1, stdout: '' }),
        ]).run,
      }),
    'store secret',
  )

  // verify secret failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[]' }),
          () => ({
            status: 0,
            stdout: JSON.stringify({ name: 'APPLE_ID', value: 'v1' }),
          }),
          () => ({ status: 0, stdout: '' }),
          () => ({ status: 0, stdout: '[]' }),
        ]).run,
      }),
    'verify secret',
  )

  // remove target variable failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 1, stdout: '' }),
        ]).run,
      }),
    'remove target variable',
  )

  // verify target variable removal failure
  expectStageError(
    () =>
      migrateRemoteCiVariable({
        repository: 'example-org/vowen',
        name: 'APPLE_ID',
        run: queueRunner([
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
          () => ({ status: 0, stdout: '' }),
          () => ({ status: 0, stdout: '[{"name":"APPLE_ID"}]' }),
        ]).run,
      }),
    'verify target variable removal',
  )
})

test('main executes migration plan, logs status, and supports dependency defaults', () => {
  mockState.logs.length = 0
  const explicit = main({
    argv: ['SOCKET_API_TOKEN'],
    origin: () => ORIGIN,
    migrate: plan => {
      assert.equal(plan.name, 'SOCKET_API_TOKEN')
      assert.equal(plan.repository, 'example-org/vowen')
      return { name: plan.name, status: 'absent' }
    },
  })
  assert.deepEqual(explicit, {
    exitCode: 0,
    data: { name: 'SOCKET_API_TOKEN', status: 'absent' },
  })
  assert.deepEqual(mockState.logs, ['SOCKET_API_TOKEN: absent'])

  // Default origin, migrate, and argv
  mockState.logs.length = 0
  mockState.scriptArgs = ['SOCKET_API_TOKEN']
  mockState.originUrl = ORIGIN
  mockState.spawnHandler = () => ({ status: 0, stdout: '[]' })
  const defaulted = main()
  assert.deepEqual(defaulted, {
    exitCode: 0,
    data: { name: 'SOCKET_API_TOKEN', status: 'absent' },
  })
  assert.deepEqual(mockState.logs, ['SOCKET_API_TOKEN: absent'])
  assert.equal(typeof SCRIPT_META.describe, 'string')
})

test('CLI entrypoint responds to --describe and runs main under --import hooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-var-migrate-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeResult = nodeSpawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(
    describeResult.stdout,
    /Migrate a declared remote CI variable to a secret\./,
  )

  const childMock = path.join(dir, 'child.mjs')
  const repoMock = path.join(dir, 'repo.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childMock,
    `export function spawnSync() {
  return { status: 0, stdout: '[]' }
}
`,
  )
  writeFileSync(
    repoMock,
    `export function getOriginRemoteUrl() {
  return 'https://github.com/example-org/vowen.git'
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/ci/remote/variables/migrate.mts')) {
      if (specifier === '../../../process/child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childMock).href)} }
      }
      if (specifier === '../../../fs/path-to-repo.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(repoMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const cliResult = nodeSpawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'SOCKET_API_TOKEN', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliResult.status, 0, cliResult.stderr)
  const parsed = JSON.parse(cliResult.stdout) as {
    ok: boolean
    exitCode: number
    data?: { name: string; status: string }
  }
  assert.equal(parsed.ok, true)
  assert.equal(parsed.exitCode, 0)
  assert.deepEqual(parsed.data, {
    name: 'SOCKET_API_TOKEN',
    status: 'absent',
  })
})
