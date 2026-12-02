import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const childProcessUrl = pathToFileURL(
  path.resolve(
    process.cwd(),
    '.vowen/scripts/setup/security/lib/child-process.mts',
  ),
).href

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cp-passthrough') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          import * as realCp from 'node:child_process'
          import { EventEmitter } from 'node:events'
          export function spawn(command, args, options) {
            if (command === '__vowen_bare_error__') {
              const emitter = new EventEmitter()
              queueMicrotask(() => {
                emitter.emit('error', new Error('bare spawn error'))
              })
              return emitter
            }
            return realCp.spawn(command, args, options)
          }
          export const spawnSync = realCp.spawnSync
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL === childProcessUrl &&
      specifier === 'node:child_process'
    ) {
      return { shortCircuit: true, url: 'mock:cp-passthrough' }
    }
    return nextResolve(specifier, context)
  },
})

const { spawn, spawnSync } =
  await import('../../../../../../.vowen/scripts/setup/security/lib/child-process.mts')

describe('security/lib/child-process.mts', () => {
  it('captures stdout/stderr, strips ANSI codes, and supports default options and ignore stdio', async () => {
    const result = await spawn(process.execPath, [
      '-e',
      'process.stdout.write("\\u001b[32mok\\u001b[39m"); process.stderr.write("\\u001b[31mwarn\\u001b[39m")',
    ])
    assert.deepEqual(result, {
      code: 0,
      exitCode: 0,
      stderr: 'warn',
      stdout: 'ok',
    })

    const ignored = await spawn(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
    })
    assert.deepEqual(ignored, {
      code: 0,
      exitCode: 0,
      stderr: '',
      stdout: '',
    })
  })

  it('rejects with enhanced errors for non-zero exits, long args/stderr, signals, and missing binaries', async () => {
    const longStderr = 'x'.repeat(250)
    const longArg = 'a'.repeat(120)
    await assert.rejects(
      () =>
        spawn(
          process.execPath,
          [
            '-e',
            `process.stdout.write("out"); process.stderr.write(${JSON.stringify(longStderr)}); process.exit(7)`,
            longArg,
          ],
          { stdio: 'pipe' },
        ),
      error => {
        const err = error as Error & {
          args: readonly string[]
          cmd: string
          code: number
          stderr: string
          stdout: string
        }
        assert.equal(err.code, 7)
        assert.equal(err.stdout, 'out')
        assert.equal(err.stderr, longStderr)
        assert.equal(err.cmd, process.execPath)
        assert.equal(err.args.length, 3)
        assert.match(err.message, /\(exit code 7\)/)
        assert.match(err.message, /\.\.\./)
        return true
      },
    )

    await assert.rejects(
      () =>
        spawn(
          process.execPath,
          ['-e', 'process.kill(process.pid, "SIGTERM")'],
          { stdio: 'pipe' },
        ),
      error => {
        const err = error as Error & { signal: NodeJS.Signals | null }
        assert.equal(err.signal, 'SIGTERM')
        assert.match(err.message, /\(terminated by SIGTERM\)/)
        return true
      },
    )

    await assert.rejects(
      () => spawn('vowen-missing-command-b593-xyz', []),
      error => {
        const err = error as Error & { code: string }
        assert.equal(err.code, 'ENOENT')
        assert.match(
          err.message,
          /Command failed: vowen-missing-command-b593-xyz \(exit code ENOENT\)/,
        )
        return true
      },
    )

    await assert.rejects(
      () => spawn('__vowen_bare_error__', []),
      error => {
        assert.equal(
          (error as Error).message,
          'Command failed: __vowen_bare_error__',
        )
        return true
      },
    )
  })

  it('strips ANSI codes and trims output in spawnSync, and handles non-string stdio', () => {
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        'process.stdout.write("\\u001b[31m ready \\u001b[39m"); process.stderr.write("\\u001b[33m err \\u001b[39m")',
      ],
      { stdio: 'pipe' },
    )
    assert.equal(result.status, 0)
    assert.equal(result.stdout, 'ready')
    assert.equal(result.stderr, 'err')

    const ignored = spawnSync(process.execPath, ['-e', 'process.exit(0)'])
    assert.equal(ignored.status, 0)
    assert.equal(ignored.stdout, '')
    assert.equal(ignored.stderr, '')

    const nullStdio = spawnSync(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
    })
    assert.equal(nullStdio.status, 0)
    assert.equal(nullStdio.stdout, null)
    assert.equal(nullStdio.stderr, null)

    hooks.deregister()
  })
})
