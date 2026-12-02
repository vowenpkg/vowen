import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'

import {
  withEnv,
  withEnvSync,
} from '../../../../../.vowen/scripts/env/rewire.mts'
import {
  clearPath,
  setPath,
} from '../../../../../.vowen/scripts/paths/runtime.mts'

const AUTH_MOCK_KEY = Symbol.for('vowen.test.utilsAuthMock')
const authState = {
  mode: 'ok' as 'ok' | 'throw',
}
;(globalThis as Record<symbol, unknown>)[AUTH_MOCK_KEY] = authState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:utils-auth-resolve') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.utilsAuthMock')]
          export async function readCatalogCredential() {
            if (state.mode === 'throw') {
              throw new Error('credential unavailable')
            }
            return 'catalog-token'
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/check/_shared/utils.mts') &&
      specifier === '../../auth/resolve.mts'
    ) {
      return { shortCircuit: true, url: 'mock:utils-auth-resolve' }
    }
    return nextResolve(specifier, context)
  },
})

const {
  MILLISECONDS_PER_SECOND,
  compare,
  coerceVersion,
  envAsString,
  errorMessage,
  escapeRegExp,
  getDefaultFormatting,
  getDefaultLogger,
  getEnvValue,
  getOsTmpDir,
  getVowenToolCacheBinDir,
  globSync,
  gt,
  gte,
  isCI,
  isInEnv,
  isPathWithinRoot,
  isValidVersion,
  isWin32,
  joinAnd,
  lt,
  lte,
  pEach,
  parseJsonStrict,
  processEnv,
  readVowenApiToken,
  readVowenApiTokenSync,
  safeDelete,
  safeDeleteSync,
  safeProcessEnv,
  stringifyWithFormatting,
} = await import('../../../../../.vowen/scripts/check/_shared/utils.mts')

after(() => {
  delete (globalThis as Record<symbol, unknown>)[AUTH_MOCK_KEY]
  hooks.deregister()
})

describe('check _shared utils', () => {
  it('re-exports shared helpers and constants', () => {
    assert.equal(MILLISECONDS_PER_SECOND, 1000)
    assert.equal(typeof errorMessage, 'function')
    assert.equal(typeof getDefaultFormatting, 'function')
    assert.equal(typeof getEnvValue, 'function')
    assert.equal(typeof getOsTmpDir, 'function')
    assert.equal(typeof isWin32, 'function')
    assert.equal(typeof joinAnd, 'function')
    assert.equal(typeof safeDelete, 'function')
    assert.equal(typeof safeDeleteSync, 'function')
    assert.equal(typeof safeProcessEnv, 'function')
    assert.equal(typeof stringifyWithFormatting, 'function')
  })

  it('builds a default logger with step and indented substep methods', t => {
    const stdoutChunks: string[] = []
    const stderrChunks: string[] = []
    const stdoutMock = t.mock.method(
      process.stdout,
      'write',
      (chunk: string | Uint8Array) => {
        stdoutChunks.push(String(chunk))
        return true
      },
    )
    const stderrMock = t.mock.method(
      process.stderr,
      'write',
      (chunk: string | Uint8Array) => {
        stderrChunks.push(String(chunk))
        return true
      },
    )

    try {
      const logger = getDefaultLogger()
      logger.log('hello')
      logger.step('step one')
      logger.error('err')
      logger.fail('fail')
      logger.warn('warn')
      logger.substep('detail')
    } finally {
      stdoutMock.mock.restore()
      stderrMock.mock.restore()
    }

    assert.deepEqual(stdoutChunks, ['hello\n', 'step one\n'])
    assert.deepEqual(stderrChunks, ['err\n', 'fail\n', 'warn\n', '  detail\n'])
  })

  it('resolves getVowenToolCacheBinDir under getVowenDir()', t => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-utils-bin-'))
    t.after(() => {
      clearPath('socket-tool-cache-dir')
      rmSync(tmpRoot, { recursive: true, force: true })
    })
    setPath('socket-tool-cache-dir', tmpRoot)
    assert.equal(getVowenToolCacheBinDir(), path.join(tmpRoot, 'bin'))
  })

  it('formats environment values with envAsString', () => {
    assert.equal(envAsString(undefined), '')
    assert.equal(envAsString(null, { defaultValue: ' fallback ' }), 'fallback')
    assert.equal(
      envAsString(undefined, { defaultValue: ' fallback ', trim: false }),
      ' fallback ',
    )
    assert.equal(envAsString('  value  '), 'value')
    assert.equal(envAsString('  value  ', { trim: false }), '  value  ')
    assert.equal(envAsString(42), '42')
  })

  it('detects CI, environment presence, and processEnv', () => {
    withEnvSync({ CI: 'true', VOWEN_CHECK_ENV_TEST: '1' }, () => {
      assert.equal(isCI(), true)
      assert.equal(isInEnv('VOWEN_CHECK_ENV_TEST'), true)
    })
    withEnvSync({ CI: '1', VOWEN_CHECK_ENV_TEST: undefined }, () => {
      assert.equal(isCI(), true)
      assert.equal(isInEnv('VOWEN_CHECK_ENV_TEST'), false)
    })
    withEnvSync({ CI: 'false' }, () => {
      assert.equal(isCI(), false)
    })
    withEnvSync({ CI: undefined }, () => {
      assert.equal(isCI(), false)
    })
    assert.equal(processEnv(), process.env)
  })

  it('checks whether paths stay within root', () => {
    const root = path.join(os.tmpdir(), 'vowen-root')
    assert.equal(isPathWithinRoot(root, root), true)
    assert.equal(isPathWithinRoot(path.join(root, 'a', 'b.txt'), root), true)
    assert.equal(isPathWithinRoot(path.dirname(root), root), false)
    assert.equal(
      isPathWithinRoot(path.join(root, '..', 'outside'), root),
      false,
    )
    assert.equal(isPathWithinRoot(`${root}-sibling`, root), false)
  })

  it('escapes RegExp special characters and parses JSON strictly', () => {
    const escaped = escapeRegExp('a.b+c*?^${}()|[]\\')
    assert.equal(new RegExp(`^${escaped}$`).test('a.b+c*?^${}()|[]\\'), true)
    assert.deepEqual(parseJsonStrict<{ ok: boolean }>('{"ok":true}'), {
      ok: true,
    })
    assert.throws(() => parseJsonStrict('{bad'), SyntaxError)
  })

  it('reads API tokens synchronously and asynchronously from env or catalog', async () => {
    await withEnv(
      { SOCKET_API_TOKEN: 'env-token', SOCKET_API_KEY: 'env-key' },
      async () => {
        assert.equal(readVowenApiTokenSync(), 'env-token')
        assert.equal(readVowenApiTokenSync({ allowEnvOnly: true }), 'env-token')
        assert.equal(await readVowenApiToken(), 'env-token')
      },
    )

    await withEnv(
      { SOCKET_API_TOKEN: undefined, SOCKET_API_KEY: 'env-key' },
      async () => {
        assert.equal(readVowenApiTokenSync(), 'env-key')
        assert.equal(await readVowenApiToken(), 'env-key')
      },
    )

    withEnvSync(
      { SOCKET_API_TOKEN: undefined, SOCKET_API_KEY: undefined },
      () => {
        assert.equal(readVowenApiTokenSync(), undefined)
        assert.equal(readVowenApiTokenSync({ allowEnvOnly: true }), undefined)
      },
    )

    await withEnv(
      { SOCKET_API_TOKEN: undefined, SOCKET_API_KEY: undefined },
      async () => {
        authState.mode = 'ok'
        assert.equal(await readVowenApiToken(), 'catalog-token')
        authState.mode = 'throw'
        assert.equal(await readVowenApiToken(), undefined)
      },
    )
  })

  it('globs files and directories with dot, ignore, absolute, and broken-symlink handling', t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-utils-glob-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    mkdirSync(path.join(tmpDir, 'src', 'nested'), { recursive: true })
    mkdirSync(path.join(tmpDir, '.hidden', 'sub'), { recursive: true })
    mkdirSync(path.join(tmpDir, 'ignored'), { recursive: true })

    writeFileSync(path.join(tmpDir, 'src', 'a.txt'), 'a', 'utf8')
    writeFileSync(path.join(tmpDir, 'src', 'nested', 'b.txt'), 'b', 'utf8')
    writeFileSync(path.join(tmpDir, '.hidden', 'sub', 'c.txt'), 'c', 'utf8')
    writeFileSync(path.join(tmpDir, 'ignored', 'skip.txt'), 'skip', 'utf8')
    symlinkSync(
      path.join(tmpDir, 'does-not-exist'),
      path.join(tmpDir, 'broken.txt'),
    )

    assert.deepEqual(
      globSync('**/*.txt', { cwd: tmpDir, ignore: ['ignored/**'] }),
      ['src/a.txt', 'src/nested/b.txt'],
    )

    assert.deepEqual(
      globSync(['**/*'], {
        cwd: tmpDir,
        dot: true,
        ignore: ['ignored', 'ignored/**'],
        onlyFiles: true,
      }),
      ['.hidden/sub/c.txt', 'src/a.txt', 'src/nested/b.txt'],
    )

    assert.deepEqual(
      globSync('**/*', {
        cwd: tmpDir,
        ignore: ['ignored', 'ignored/**'],
        onlyDirectories: true,
      }),
      ['src', 'src/nested'],
    )

    assert.deepEqual(globSync('src/*.txt', { cwd: tmpDir, absolute: true }), [
      path.join(tmpDir, 'src', 'a.txt'),
    ])

    t.mock.method(process, 'cwd', () => tmpDir)
    assert.deepEqual(globSync('src/*.txt'), ['src/a.txt'])
  })

  it('compares, validates, and coerces semver strings', () => {
    assert.equal(compare('1.2.3', 'v1.2.3'), 0)
    assert.equal(compare('= 1.2.3+build.1', '1.2.3+build.2'), 0)
    assert.equal(compare('bad', '1.2.3'), undefined)
    assert.equal(compare('1.2.3', 'bad'), undefined)

    assert.ok((compare('2.0.0', '1.9.9') ?? 0) > 0)
    assert.ok((compare('1.2.0', '1.3.0') ?? 0) < 0)
    assert.ok((compare('1.2.4', '1.2.3') ?? 0) > 0)

    assert.equal(compare('1.0.0-alpha', '1.0.0-alpha'), 0)
    assert.equal(compare('1.0.0-alpha', '1.0.0'), -1)
    assert.equal(compare('1.0.0', '1.0.0-alpha'), 1)
    assert.ok((compare('1.0.0-1', '1.0.0-2') ?? 0) < 0)
    assert.equal(compare('1.0.0-1', '1.0.0-alpha'), -1)
    assert.equal(compare('1.0.0-alpha', '1.0.0-1'), 1)
    assert.equal(compare('1.0.0-alpha', '1.0.0-beta'), -1)
    assert.equal(compare('1.0.0-beta', '1.0.0-alpha'), 1)
    assert.ok((compare('1.0.0-alpha', '1.0.0-alpha.1') ?? 0) < 0)

    assert.equal(gt('2.0.0', '1.0.0'), true)
    assert.equal(gt('1.0.0', '2.0.0'), false)
    assert.equal(gt('bad', '1.0.0'), false)

    assert.equal(gte('1.0.0', '1.0.0'), true)
    assert.equal(gte('1.0.0', '2.0.0'), false)
    assert.equal(gte('bad', '1.0.0'), false)

    assert.equal(lt('1.0.0', '2.0.0'), true)
    assert.equal(lt('2.0.0', '1.0.0'), false)
    assert.equal(lt('bad', '1.0.0'), false)

    assert.equal(lte('1.0.0', '1.0.0'), true)
    assert.equal(lte('2.0.0', '1.0.0'), false)
    assert.equal(lte('bad', '1.0.0'), false)

    assert.equal(isValidVersion('1.2.3'), true)
    assert.equal(isValidVersion('0.0.1-rc.1+build.4'), true)
    assert.equal(isValidVersion('v1.2.3'), false)
    assert.equal(isValidVersion('01.2.3'), false)
    assert.equal(isValidVersion('1.2'), false)

    assert.equal(coerceVersion('v1.2.3'), '1.2.3')
    assert.equal(coerceVersion('node >= 22.1.0-rc.1+123'), '22.1.0-rc.1+123')
    assert.equal(coerceVersion('no-version-here'), undefined)
  })

  it('iterates asynchronously with pEach across empty, sequential, and concurrent runs', async () => {
    const emptySeen: number[] = []
    await pEach([], async value => {
      emptySeen.push(value)
    })
    assert.deepEqual(emptySeen, [])

    const sequential: Array<[string, number]> = []
    await pEach(['a', 'b', 'c'], async (value, index) => {
      sequential.push([value, index])
    })
    assert.deepEqual(sequential, [
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ])

    let active = 0
    let maxActive = 0
    const results: number[] = []
    await pEach(
      [10, 20, 30, 40],
      async (value, index) => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await Promise.resolve()
        results[index] = value * 2
        active -= 1
      },
      2,
    )
    assert.deepEqual(results, [20, 40, 60, 80])
    assert.ok(maxActive <= 2)

    const clamped: number[] = []
    await pEach(
      [1, 2],
      async value => {
        clamped.push(value)
      },
      0,
    )
    assert.deepEqual(clamped, [1, 2])
  })
})
