import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

const tmpMainRepo = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-commits-signed-suite-'),
)

const MOCK_KEY = Symbol.for('vowen.test.commitsSignedMocks')
const mockState = {
  fails: [] as string[],
  repoRoot: tmpMainRepo,
  runMainCalls: [] as Array<{
    fn: () => Promise<void>
    meta: { describe: string; help: string; json: string }
  }>,
  spawnHandler: (async () => ({ code: 1, stdout: '' })) as (
    cmd: string,
    args: string[],
    opts: { cwd: string; stdioString: boolean },
  ) => Promise<{ code: number; stdout: string | undefined }>,
}
;(globalThis as Record<symbol, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:commits-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.commitsSignedMocks')].repoRoot`,
      }
    }
    if (url === 'mock:commits-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `export function isMainModule() { return true }`,
      }
    }
    if (url === 'mock:commits-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsSignedMocks')]
          export function runMain(fn, meta) { state.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    if (url === 'mock:commits-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsSignedMocks')]
          export function getScriptLogger() {
            return { fail: message => state.fails.push(message) }
          }
        `,
      }
    }
    if (url === 'mock:commits-child-process') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.commitsSignedMocks')]
          export function spawn(cmd, args, opts) {
            return state.spawnHandler(cmd, args, opts)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/check/commits-are-signed.mts',
      )
    ) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:commits-paths' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:commits-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:commits-run-main' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:commits-logger' }
      }
      if (specifier === '../process/child-process.mts') {
        return { shortCircuit: true, url: 'mock:commits-child-process' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { findUnsignedCommits, main, runCheck } =
  await import('../../../../.vowen/scripts/check/commits-are-signed.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tmpMainRepo, { recursive: true, force: true })
})

describe('commits-are-signed', () => {
  it('parses git log lines and returns only N and B commits', () => {
    const log = [
      '',
      'not-a-sha-line',
      '1111111111111111111111111111111111111111 G signed commit\r',
      '2222222222222222222222222222222222222222 U untrusted but signed',
      '3333333333333333333333333333333333333333 N unsigned commit',
      '4444444444444444444444444444444444444444 B bad signature',
      'abcdef1 N',
    ].join('\n')

    assert.deepEqual(findUnsignedCommits(log), [
      {
        sha: '3333333333333333333333333333333333333333',
        status: 'N',
        subject: 'unsigned commit',
      },
      {
        sha: '4444444444444444444444444444444444444444',
        status: 'B',
        subject: 'bad signature',
      },
      {
        sha: 'abcdef1',
        status: 'N',
        subject: '',
      },
    ])
  })

  it('resolves base refs across upstream, origin/HEAD, origin/main, origin/master, and fail-open paths', async () => {
    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async () => ({ ok: false, stdout: '' }),
      }),
      0,
    )

    const seenRanges: string[] = []
    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async args => {
          if (args[0] === 'rev-parse' && args[3] === '@{upstream}') {
            return { ok: true, stdout: 'origin/feature\n' }
          }
          if (args[0] === 'log') {
            seenRanges.push(args[3]!)
            return { ok: false, stdout: '' }
          }
          return { ok: false, stdout: '' }
        },
      }),
      0,
    )

    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async args => {
          if (args[0] === 'symbolic-ref') {
            return { ok: true, stdout: 'origin/trunk\n' }
          }
          if (args[0] === 'log') {
            seenRanges.push(args[3]!)
            return { ok: true, stdout: '' }
          }
          return { ok: false, stdout: '' }
        },
      }),
      0,
    )

    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async args => {
          if (args[0] === 'rev-parse' && args[3] === 'origin/main') {
            return { ok: true, stdout: 'deadbeef\n' }
          }
          if (args[0] === 'log') {
            seenRanges.push(args[3]!)
            return { ok: true, stdout: '' }
          }
          return { ok: false, stdout: '' }
        },
      }),
      0,
    )

    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async args => {
          if (args[0] === 'rev-parse' && args[3] === 'origin/master') {
            return { ok: true, stdout: 'deadbeef\n' }
          }
          if (args[0] === 'log') {
            seenRanges.push(args[3]!)
            return { ok: true, stdout: '' }
          }
          return { ok: false, stdout: '' }
        },
      }),
      0,
    )

    assert.deepEqual(seenRanges, [
      'origin/feature..HEAD',
      'origin/trunk..HEAD',
      'origin/main..HEAD',
      'origin/master..HEAD',
    ])
  })

  it('accepts SSH-signed commits that git log reports as N and rejects truly unsigned or bad commits', async t => {
    t.after(() => {
      mockState.fails.length = 0
    })

    const shaValidSsh = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    const shaNoHeader = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
    const shaInvalidSsh = 'cccccccccccccccccccccccccccccccccccccccc'
    const shaBad = 'dddddddddddddddddddddddddddddddddddddddd'

    assert.equal(
      await runCheck(tmpMainRepo, {
        git: async args => {
          if (args[0] === 'rev-parse' && args[3] === '@{upstream}') {
            return { ok: true, stdout: 'origin/main\n' }
          }
          if (args[0] === 'log') {
            return { ok: true, stdout: `${shaValidSsh} N signed with ssh\n` }
          }
          if (args[0] === 'cat-file') {
            return {
              ok: true,
              stdout: 'tree 123\ngpgsig -----BEGIN SSH SIGNATURE-----\n',
            }
          }
          if (args[0] === '-c') {
            return { ok: true, stdout: 'U\n' }
          }
          return { ok: false, stdout: '' }
        },
      }),
      0,
    )
    assert.deepEqual(mockState.fails, [])

    const exitCode = await runCheck(tmpMainRepo, {
      git: async args => {
        if (args[0] === 'rev-parse' && args[3] === '@{upstream}') {
          return { ok: true, stdout: 'origin/main\n' }
        }
        if (args[0] === 'log') {
          return {
            ok: true,
            stdout: [
              `${shaValidSsh} N ok ssh`,
              `${shaNoHeader} N plain unsigned`,
              `${shaInvalidSsh} N bogus ssh sig`,
              `${shaBad} B corrupted gpg`,
            ].join('\n'),
          }
        }
        if (args[0] === 'cat-file') {
          if (args[2] === shaNoHeader) {
            return { ok: true, stdout: 'tree 123\nauthor me\n' }
          }
          return {
            ok: true,
            stdout: 'tree 123\ngpgsig -----BEGIN SSH SIGNATURE-----\n',
          }
        }
        if (args[0] === '-c') {
          return {
            ok: true,
            stdout: args.at(-1) === shaValidSsh ? 'U\n' : 'N\n',
          }
        }
        return { ok: false, stdout: '' }
      },
    })

    assert.equal(exitCode, 1)
    assert.equal(mockState.fails.length, 1)
    assert.match(mockState.fails[0]!, /Base: origin\/main/)
    assert.match(mockState.fails[0]!, /bbbbbbbbb \[N\] plain unsigned/)
    assert.match(mockState.fails[0]!, /ccccccccc \[N\] bogus ssh sig/)
    assert.match(mockState.fails[0]!, /ddddddddd \[B\] corrupted gpg/)
    assert.equal(mockState.fails[0]!.includes('aaaaaaaaa'), false)
  })

  it('wires default gitRunner via spawn and executes main() via runMain', async t => {
    const previousExitCode = process.exitCode
    t.after(() => {
      process.exitCode = previousExitCode
      mockState.fails.length = 0
      mockState.spawnHandler = async () => ({ code: 1, stdout: '' })
    })

    assert.equal(mockState.runMainCalls.length, 1)
    assert.equal(mockState.runMainCalls[0]?.meta.json, 'result')

    mockState.spawnHandler = async () => {
      throw new Error('git missing')
    }
    process.exitCode = undefined
    await mockState.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)

    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[3] === '@{upstream}') {
        return { code: 0, stdout: 'origin/main\n' }
      }
      if (args[0] === 'log') {
        return { code: 0, stdout: undefined }
      }
      return { code: 1, stdout: '' }
    }
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 0)

    mockState.spawnHandler = async (_cmd, args) => {
      if (args[0] === 'rev-parse' && args[3] === '@{upstream}') {
        return { code: 0, stdout: 'origin/main\n' }
      }
      if (args[0] === 'log') {
        return {
          code: 0,
          stdout: 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee N unsigned\n',
        }
      }
      return { code: 1, stdout: '' }
    }
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.equal(mockState.fails.length, 1)
  })
})
