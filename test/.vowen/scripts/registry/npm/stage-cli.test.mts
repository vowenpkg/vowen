import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'

interface ExecFileCall {
  args: string[]
  cwd: string
  file: string
}

interface ChildProcessMockState {
  calls: ExecFileCall[]
  handler: (
    file: string,
    args: string[],
    options: { cwd?: string | undefined },
  ) => { stderr?: string | undefined; stdout?: string | undefined }
}

const MOCK_KEY = Symbol.for('vowen.test.stageCliMocks')
const mockState: ChildProcessMockState = {
  calls: [],
  handler: () => ({ stderr: '', stdout: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:stage-cli-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.stageCliMocks')]
          export function execFile(file, args, options, callback) {
            state.calls.push({ file, args: [...args], cwd: options.cwd })
            try {
              const result = state.handler(file, args, options)
              callback(null, result)
            } catch (error) {
              callback(error)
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
        '/.vowen/scripts/registry/npm/stage-cli.mts',
      ) &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:stage-cli-child-process' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  STAGE_READ_SUBCOMMANDS,
  STAGE_SUBCOMMANDS,
  formatStageSurface,
  isStageId,
  isStageReadSubcommand,
  parseStageDownloadJson,
  parseStageDownloadStderr,
  readStageCliDigest,
  stageCliDeps,
} = await import('../../../../../.vowen/scripts/registry/npm/stage-cli.mts')

test.after(() => {
  hooks.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
})

const VALID_STAGE_ID = '11111111-2222-4333-8444-555555555555'
const SAMPLE_SHA1 = 'a'.repeat(40)

test('STAGE_SUBCOMMANDS and isStageReadSubcommand separate read and write commands', () => {
  assert.deepEqual(STAGE_READ_SUBCOMMANDS, ['download', 'list', 'view'])
  assert.equal(isStageReadSubcommand('download'), true)
  assert.equal(isStageReadSubcommand('list'), true)
  assert.equal(isStageReadSubcommand('view'), true)
  assert.equal(isStageReadSubcommand('approve'), false)
  assert.equal(isStageReadSubcommand('publish'), false)
  assert.equal(isStageReadSubcommand('reject'), false)
  assert.equal(isStageReadSubcommand('unknown'), false)
  assert.ok(
    STAGE_SUBCOMMANDS.some(
      sub => sub.name === 'view' && sub.aliases?.includes('info'),
    ),
  )
})

test('isStageId validates UUID strings and rejects invalid inputs', () => {
  assert.equal(isStageId(VALID_STAGE_ID), true)
  assert.equal(isStageId(VALID_STAGE_ID.toUpperCase()), true)
  assert.equal(isStageId(undefined), false)
  assert.equal(isStageId(''), false)
  assert.equal(isStageId('not-a-uuid'), false)
  assert.equal(isStageId(`${VALID_STAGE_ID}-extra`), false)
})

test('parseStageDownloadJson handles empty, invalid, primitive, bare, wrapped, and missing-value JSON', () => {
  assert.deepEqual(parseStageDownloadJson(''), { reachable: true })
  assert.deepEqual(parseStageDownloadJson('   \n '), { reachable: true })
  assert.deepEqual(parseStageDownloadJson(undefined as unknown as string), {
    reachable: true,
  })
  assert.deepEqual(parseStageDownloadJson('{invalid'), { reachable: true })
  assert.deepEqual(parseStageDownloadJson('null'), { reachable: true })
  assert.deepEqual(parseStageDownloadJson('"text"'), { reachable: true })
  assert.deepEqual(parseStageDownloadJson('42'), { reachable: true })

  // Wrapped summary keyed by scoped package name.
  assert.deepEqual(
    parseStageDownloadJson(
      JSON.stringify({
        '@vowen/pkg': {
          integrity: 'sha512-abc',
          name: '@vowen/pkg',
          shasum: SAMPLE_SHA1,
          version: '1.2.3',
        },
      }),
    ),
    {
      integrity: 'sha512-abc',
      packageName: '@vowen/pkg',
      reachable: true,
      shasum: SAMPLE_SHA1,
      version: '1.2.3',
    },
  )

  // Bare summary object directly carrying shasum.
  assert.deepEqual(
    parseStageDownloadJson(
      JSON.stringify({
        integrity: 'sha512-def',
        name: 'bare-pkg',
        shasum: SAMPLE_SHA1,
        version: '0.1.0',
      }),
    ),
    {
      integrity: 'sha512-def',
      packageName: 'bare-pkg',
      reachable: true,
      shasum: SAMPLE_SHA1,
      version: '0.1.0',
    },
  )

  // Object with no nested object values and empty/non-string fields.
  assert.deepEqual(
    parseStageDownloadJson(JSON.stringify({ count: 1, empty: null })),
    {
      integrity: undefined,
      packageName: undefined,
      reachable: true,
      shasum: undefined,
      version: undefined,
    },
  )
  assert.deepEqual(
    parseStageDownloadJson(
      JSON.stringify({
        pkg: { integrity: 123, name: '', shasum: '', version: false },
      }),
    ),
    {
      integrity: undefined,
      packageName: undefined,
      reachable: true,
      shasum: undefined,
      version: undefined,
    },
  )
})

test('parseStageDownloadStderr extracts and lowercases 40-hex shasum lines', () => {
  assert.equal(
    parseStageDownloadStderr(
      `npm notice\n  shasum: ${SAMPLE_SHA1.toUpperCase()}  \nmore output`,
    ),
    SAMPLE_SHA1,
  )
  assert.equal(parseStageDownloadStderr('shasum: short'), undefined)
  assert.equal(parseStageDownloadStderr(''), undefined)
  assert.equal(
    parseStageDownloadStderr(undefined as unknown as string),
    undefined,
  )
})

test('readStageCliDigest rejects invalid stage IDs without spawning', async t => {
  let called = false
  const originalRun = stageCliDeps.run
  stageCliDeps.run = async () => {
    called = true
    return {}
  }
  t.after(() => {
    stageCliDeps.run = originalRun
  })

  const result = await readStageCliDigest('invalid-stage-id')
  assert.deepEqual(result, { reachable: false })
  assert.equal(called, false)
})

test('readStageCliDigest parses json shasum, falls back to stderr, handles errors, and cleans temp dir', async t => {
  const seenCwds: string[] = []
  const originalRun = stageCliDeps.run
  t.after(() => {
    stageCliDeps.run = originalRun
  })

  // 1. JSON shasum present (stderr ignored even if present).
  stageCliDeps.run = async (args, cwd) => {
    seenCwds.push(cwd)
    assert.deepEqual(args, ['stage', 'download', VALID_STAGE_ID, '--json'])
    assert.equal(existsSync(cwd), true)
    return {
      stderr: `shasum: ${'b'.repeat(40)}`,
      stdout: JSON.stringify({
        '@vowen/lib': {
          integrity: 'sha512-xyz',
          name: '@vowen/lib',
          shasum: SAMPLE_SHA1,
          version: '2.0.0',
        },
      }),
    }
  }
  const fromJson = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(fromJson, {
    integrity: 'sha512-xyz',
    packageName: '@vowen/lib',
    reachable: true,
    shasum: SAMPLE_SHA1,
    version: '2.0.0',
  })
  assert.equal(existsSync(seenCwds[0]!), false)

  // 2. JSON lacks shasum, falls back to stderr digest.
  const stderrSha = 'c'.repeat(40)
  stageCliDeps.run = async (_args, cwd) => {
    seenCwds.push(cwd)
    return {
      stderr: `shasum: ${stderrSha.toUpperCase()}`,
      stdout: JSON.stringify({ pkg: { name: 'pkg', version: '1.0.0' } }),
    }
  }
  const fromStderr = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(fromStderr, {
    integrity: undefined,
    packageName: 'pkg',
    reachable: true,
    shasum: stderrSha,
    version: '1.0.0',
  })
  assert.equal(existsSync(seenCwds[1]!), false)

  // 3. Neither stdout nor stderr provides a shasum (covers undefined fields).
  stageCliDeps.run = async (_args, cwd) => {
    seenCwds.push(cwd)
    return {}
  }
  const noDigest = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(noDigest, { reachable: true })
  assert.equal(existsSync(seenCwds[2]!), false)

  // 4. Runner throws: returns reachable: false and still deletes temp dir.
  stageCliDeps.run = async (_args, cwd) => {
    seenCwds.push(cwd)
    throw new Error('spawn failed')
  }
  const failed = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(failed, { reachable: false })
  assert.equal(existsSync(seenCwds[3]!), false)
})

test('readStageCliDigest exercises default runNpm implementation via mocked execFile', async () => {
  mockState.calls = []
  mockState.handler = () => ({
    stderr: '',
    stdout: JSON.stringify({
      pkg: {
        integrity: 'sha512-runnpm',
        name: 'pkg',
        shasum: SAMPLE_SHA1,
        version: '3.0.0',
      },
    }),
  })

  const ok = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(ok, {
    integrity: 'sha512-runnpm',
    packageName: 'pkg',
    reachable: true,
    shasum: SAMPLE_SHA1,
    version: '3.0.0',
  })
  assert.equal(mockState.calls.length, 1)
  assert.equal(mockState.calls[0]!.file, 'npm')
  assert.deepEqual(mockState.calls[0]!.args, [
    'stage',
    'download',
    VALID_STAGE_ID,
    '--json',
  ])

  // Nullish stdout/stderr from execFile are coerced safely.
  mockState.handler = () => ({ stderr: undefined, stdout: undefined })
  const empty = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(empty, { reachable: true })

  // execFile error results in reachable: false.
  mockState.handler = () => {
    throw new Error('ENOENT')
  }
  const errored = await readStageCliDigest(VALID_STAGE_ID)
  assert.deepEqual(errored, { reachable: false })
})

test('formatStageSurface lists read/WRITE tags, aliases, and flags', () => {
  const lines = formatStageSurface()
  assert.ok(lines.includes('WRITE  npm stage approve <stage-id>'))
  assert.ok(lines.includes('       flags: --otp --registry'))
  assert.ok(lines.includes('read   npm stage download <stage-id>'))
  assert.ok(
    lines.includes('read   npm stage view <stage-id> (aliases: info, show, v)'),
  )
  assert.equal(lines.length, STAGE_SUBCOMMANDS.length * 2)
})
