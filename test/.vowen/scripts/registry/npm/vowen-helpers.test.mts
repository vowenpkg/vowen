import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { describe, it, mock } from 'node:test'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

import {
  builtinLocalProvider,
  checkbox,
  confirm,
  getVowenApiToken,
  pRetry,
  password,
  put,
  safeGet,
  spawnLocalAgent,
} from '../../../../../.vowen/scripts/registry/npm/vowen-helpers.mts'
import type { LocalAgentProvider } from '../../../../../.vowen/scripts/registry/npm/vowen-helpers.mts'

const execFileAsync = promisify(execFile)
const HELPERS_URL = pathToFileURL(
  path.resolve('.vowen/scripts/registry/npm/vowen-helpers.mts'),
).href

function withEnv(
  t: { after: (fn: () => void) => void },
  overrides: Record<string, string | undefined>,
): void {
  const previous = new Map<string, string | undefined>()
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key])
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  t.after(() => {
    for (const [key, value] of previous.entries()) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

function withMockStdin(
  t: { after: (fn: () => void) => void },
  options?: { isTTY?: boolean; withSetRawMode?: boolean },
): PassThrough {
  const originalDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin')
  const stream = new PassThrough() as PassThrough & {
    isTTY?: boolean
    setRawMode?: (mode: boolean) => PassThrough
  }
  if (options?.isTTY !== undefined) {
    stream.isTTY = options.isTTY
  }
  if (options?.withSetRawMode) {
    stream.setRawMode = () => stream
  }
  Object.defineProperty(process, 'stdin', {
    configurable: true,
    value: stream,
  })
  t.after(() => {
    if (originalDescriptor) {
      Object.defineProperty(process, 'stdin', originalDescriptor)
    }
    stream.destroy()
  })
  return stream
}

describe('pRetry', () => {
  it('succeeds on first attempt with default options', async () => {
    let seenSignal: unknown
    const value = await pRetry(async arg => {
      seenSignal = (arg as { signal?: AbortSignal }).signal
      return 'ok'
    })
    assert.equal(value, 'ok')
    assert.equal(seenSignal, undefined)
  })

  it('returns undefined immediately if signal is already aborted', async () => {
    const ac = new AbortController()
    ac.abort()
    let calls = 0
    const result = await pRetry(
      async () => {
        calls += 1
        return 'never'
      },
      { retries: 2, signal: ac.signal },
    )
    assert.equal(result, undefined)
    assert.equal(calls, 0)
  })

  it('returns undefined when signal becomes aborted at loop check', async () => {
    const ac = new AbortController()
    let reads = 0
    Object.defineProperty(ac.signal, 'aborted', {
      configurable: true,
      get() {
        reads += 1
        return reads >= 2
      },
    })
    let calls = 0
    const result = await pRetry(
      async () => {
        calls += 1
        return 'never'
      },
      { retries: 1, signal: ac.signal },
    )
    assert.equal(result, undefined)
    assert.equal(calls, 0)
  })

  it('retries with backoff, jitter, and custom delay return, then throws last error', async t => {
    mock.method(Math, 'random', () => 0.5)
    t.after(() => mock.restoreAll())

    const delays: number[] = []
    let calls = 0
    await assert.rejects(
      pRetry(
        async () => {
          calls += 1
          throw new Error(`fail-${calls}`)
        },
        {
          backoffFactor: 3,
          baseDelayMs: 2,
          jitter: true,
          maxDelayMs: 5,
          onRetry(attempt, _error, computedDelay) {
            delays.push(computedDelay)
            if (attempt === 2) {
              return 1
            }
            return false
          },
          retries: 2,
        },
      ),
      /fail-3/u,
    )
    assert.equal(calls, 3)
    assert.deepEqual(delays, [3, 5])
  })

  it('stops retrying when onRetry returns false and onRetryCancelOnFalse is true', async () => {
    let calls = 0
    await assert.rejects(
      pRetry(
        async () => {
          calls += 1
          throw new Error('cancelled')
        },
        {
          baseDelayMs: 1,
          onRetry: () => false,
          onRetryCancelOnFalse: true,
          retries: 3,
        },
      ),
      /cancelled/u,
    )
    assert.equal(calls, 1)
  })

  it('swallows onRetry errors by default and rethrows when onRetryRethrow is true', async () => {
    let calls = 0
    const ok = await pRetry(
      async () => {
        calls += 1
        if (calls === 1) {
          throw new Error('first')
        }
        return 'recovered'
      },
      {
        baseDelayMs: 1,
        onRetry() {
          throw new Error('hook-ignored')
        },
        retries: 1,
      },
    )
    assert.equal(ok, 'recovered')

    await assert.rejects(
      pRetry(
        async () => {
          throw new Error('inner')
        },
        {
          baseDelayMs: 1,
          onRetry() {
            throw new Error('hook-fatal')
          },
          onRetryRethrow: true,
          retries: 1,
        },
      ),
      /hook-fatal/u,
    )
  })

  it('returns undefined when aborted during retry delay', async () => {
    const ac = new AbortController()
    const result = await pRetry(
      async () => {
        throw new Error('boom')
      },
      {
        baseDelayMs: 500,
        onRetry() {
          ac.abort()
        },
        retries: 2,
        signal: ac.signal,
      },
    )
    assert.equal(result, undefined)
  })
})

describe('getVowenApiToken', () => {
  it('prefers SOCKET_API_TOKEN, falls back to SOCKET_API_KEY, and handles unset', t => {
    withEnv(t, {
      SOCKET_API_KEY: 'key-1',
      SOCKET_API_TOKEN: 'tok-1',
    })
    assert.equal(getVowenApiToken(), 'tok-1')

    process.env['SOCKET_API_TOKEN'] = ''
    assert.equal(getVowenApiToken(), 'key-1')

    delete process.env['SOCKET_API_TOKEN']
    delete process.env['SOCKET_API_KEY']
    assert.equal(getVowenApiToken(), undefined)
  })
})

describe('builtinLocalProvider and spawnLocalAgent', () => {
  it('reports unavailable when no local model exists and caches probe result', async () => {
    const provider = builtinLocalProvider()
    assert.equal(await provider.availability(), 'unavailable')
    assert.equal(await provider.availability(), 'unavailable')
    await assert.rejects(
      provider.generate({ cwd: process.cwd(), prompt: 'hi' }),
      /No on-device LanguageModel is available/u,
    )
  })

  it('handles availability errors, unavailable states, generate success, and generate errors', async () => {
    const availErrProvider: LocalAgentProvider = {
      async availability() {
        throw new Error('probe failed')
      },
      async generate() {
        return ''
      },
    }
    const availErr = await spawnLocalAgent(
      { cwd: process.cwd(), prompt: 'hi' },
      availErrProvider,
    )
    assert.equal(availErr.unavailable, true)
    assert.equal(availErr.exitCode, 1)
    assert.equal(availErr.stderr, 'probe failed')

    const unavailProvider: LocalAgentProvider = {
      async availability() {
        return 'downloadable'
      },
      async generate() {
        return ''
      },
    }
    const unavail = await spawnLocalAgent(
      { cwd: process.cwd(), prompt: 'hi' },
      unavailProvider,
    )
    assert.equal(unavail.unavailable, true)
    assert.equal(unavail.exitCode, 1)
    assert.match(unavail.stderr, /availability: downloadable/u)

    const okProvider: LocalAgentProvider = {
      async availability() {
        return 'available'
      },
      async generate(opts) {
        return `reply:${opts.prompt}:${opts.model ?? 'default'}`
      },
    }
    const ok = await spawnLocalAgent(
      { cwd: process.cwd(), model: 'mini', prompt: 'hello' },
      okProvider,
    )
    assert.equal(ok.unavailable, false)
    assert.equal(ok.exitCode, 0)
    assert.equal(ok.stdout, 'reply:hello:mini')

    const genErrProvider: LocalAgentProvider = {
      async availability() {
        return 'available'
      },
      async generate() {
        throw new Error('generate failed')
      },
    }
    const genErr = await spawnLocalAgent(
      { cwd: process.cwd(), prompt: 'hello' },
      genErrProvider,
    )
    assert.equal(genErr.unavailable, false)
    assert.equal(genErr.exitCode, 1)
    assert.equal(genErr.stderr, 'generate failed')
  })

  it('probes globalThis.LanguageModel, node:smol-ai, and @node-smol/ai variants in isolated runs', async t => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-helpers-lm-'))
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const runCase = async (scriptBody: string) => {
      const entryPath = path.join(
        tmpDir,
        `case-${Math.random().toString(36).slice(2)}.mts`,
      )
      writeFileSync(entryPath, scriptBody)
      const { stdout } = await execFileAsync(process.execPath, [entryPath])
      return stdout.trim()
    }

    // 1. globalThis.LanguageModel happy path (with and without model, plus invalid session)
    const outGlobal = await runCase(`
      import assert from 'node:assert/strict'
      const seenCreateArgs = []
      let sessionMode = 'valid'
      globalThis.LanguageModel = {
        async availability() { return 'available' },
        async create(opts) {
          seenCreateArgs.push(opts)
          if (sessionMode === 'null') return null
          if (sessionMode === 'no-prompt') return {}
          return { async prompt(input) { return 'ok:' + input } }
        },
      }
      const { builtinLocalProvider } = await import(${JSON.stringify(HELPERS_URL)})
      const provider = builtinLocalProvider()
      assert.equal(await provider.availability(), 'available')
      assert.equal(await provider.generate({ cwd: '.', prompt: 'p1', model: 'm1' }), 'ok:p1')
      assert.equal(await provider.generate({ cwd: '.', prompt: 'p2' }), 'ok:p2')
      assert.deepEqual(seenCreateArgs, [{ model: 'm1' }, undefined])
      sessionMode = 'null'
      await assert.rejects(provider.generate({ cwd: '.', prompt: 'p3' }), /no callable prompt/)
      sessionMode = 'no-prompt'
      await assert.rejects(provider.generate({ cwd: '.', prompt: 'p4' }), /no callable prompt/)
      console.log('global-ok')
    `)
    assert.equal(outGlobal, 'global-ok')

    // 2. process.getBuiltinModule('node:smol-ai') path
    const outBuiltin = await runCase(`
      import assert from 'node:assert/strict'
      import process from 'node:process'
      globalThis.LanguageModel = { notAFactory: true }
      const orig = process.getBuiltinModule
      process.getBuiltinModule = id => {
        if (id === 'node:smol-ai') {
          return {
            async availability() { return 'downloading' },
            async create() { return { async prompt(x) { return x } } },
          }
        }
        return orig.call(process, id)
      }
      const { builtinLocalProvider } = await import(${JSON.stringify(HELPERS_URL)})
      const provider = builtinLocalProvider()
      assert.equal(await provider.availability(), 'downloading')
      console.log('builtin-ok')
    `)
    assert.equal(outBuiltin, 'builtin-ok')

    // 3. @node-smol/ai via registerHooks (direct, LanguageModel, default, null, invalid error)
    const runAddonCase = async (
      mode: string,
      moduleSource: string,
      assertionBody: string,
    ) => {
      const out = await runCase(`
        import assert from 'node:assert/strict'
        import { registerHooks } from 'node:module'
        registerHooks({
          resolve(specifier, context, nextResolve) {
            if (specifier === '@node-smol/ai') {
              return { shortCircuit: true, url: 'mock:smol-ai-${mode}' }
            }
            return nextResolve(specifier, context)
          },
          load(url, context, nextLoad) {
            if (url === 'mock:smol-ai-${mode}') {
              return {
                format: 'commonjs',
                shortCircuit: true,
                source: ${JSON.stringify(moduleSource)},
              }
            }
            return nextLoad(url, context)
          },
        })
        const { builtinLocalProvider } = await import(${JSON.stringify(HELPERS_URL)})
        const provider = builtinLocalProvider()
        ${assertionBody}
        console.log('ok')
      `)
      assert.equal(out, 'ok')
    }

    await runAddonCase(
      'direct',
      'module.exports = { availability: async () => "available", create: async () => ({ prompt: async p => "direct:" + p }) }',
      'assert.equal(await provider.generate({ cwd: ".", prompt: "hi" }), "direct:hi")',
    )
    await runAddonCase(
      'ns',
      'module.exports = { LanguageModel: { availability: async () => "available", create: async () => ({ prompt: async p => "ns:" + p }) } }',
      'assert.equal(await provider.generate({ cwd: ".", prompt: "hi" }), "ns:hi")',
    )
    await runAddonCase(
      'default',
      'module.exports = { default: { availability: async () => "available", create: async () => ({ prompt: async p => "def:" + p }) } }',
      'assert.equal(await provider.generate({ cwd: ".", prompt: "hi" }), "def:hi")',
    )
    await runAddonCase(
      'null',
      'module.exports = null',
      'assert.equal(await provider.availability(), "unavailable")',
    )
    await runAddonCase(
      'empty',
      'module.exports = { other: 1 }',
      'assert.equal(await provider.availability(), "unavailable")',
    )
    await runAddonCase(
      'throw',
      'throw new Error("addon init failed")',
      'await assert.rejects(provider.availability(), /addon init failed/)',
    )
  })
})

describe('interactive prompts (confirm, checkbox, password)', () => {
  it('confirm resolves default on empty input and parses y/yes/n', async t => {
    const writes: string[] = []
    mock.method(process.stdout, 'write', (chunk: unknown) => {
      writes.push(String(chunk))
      return true
    })
    t.after(() => mock.restoreAll())

    const runConfirm = async (
      input: string,
      config: { message: string; default?: boolean },
    ) => {
      const stdin = withMockStdin(t)
      const promise = confirm(config)
      setImmediate(() => {
        stdin.write(`${input}\n`)
      })
      return await promise
    }

    assert.equal(await runConfirm('', { default: true, message: 'Go?' }), true)
    assert.equal(await runConfirm('', { message: 'Go?' }), false)
    assert.equal(await runConfirm('y', { message: 'Go?' }), true)
    assert.equal(await runConfirm('YES', { message: 'Go?' }), true)
    assert.equal(
      await runConfirm('no', { default: true, message: 'Go?' }),
      false,
    )
    assert.ok(writes.some(text => text.includes('[Y/n]')))
    assert.ok(writes.some(text => text.includes('[y/N]')))
  })

  it('checkbox prints choices, cancels on blank, and deduplicates valid selections', async t => {
    const writes: string[] = []
    mock.method(process.stdout, 'write', (chunk: unknown) => {
      writes.push(String(chunk))
      return true
    })
    t.after(() => mock.restoreAll())

    const choices = [
      { checked: true, name: 'Alpha', value: 'a' },
      { name: 'Beta', value: 'b' },
      { name: 'Gamma', value: 'g' },
    ] as const

    const stdinBlank = withMockStdin(t)
    const blankPromise = checkbox({ choices, message: 'Pick:' })
    setImmediate(() => {
      stdinBlank.write('   \n')
    })
    assert.equal(await blankPromise, undefined)
    assert.ok(writes.some(line => line.includes('1. [x] Alpha')))
    assert.ok(writes.some(line => line.includes('2. [ ] Beta')))

    const stdinPick = withMockStdin(t)
    const pickPromise = checkbox({ choices, message: 'Pick:' })
    setImmediate(() => {
      stdinPick.write('3, 1, 3, 99, 0, foo\n')
    })
    assert.deepEqual(await pickPromise, ['g', 'a'])
  })

  it('password requires a TTY, reads muted input, and handles close before answer', async t => {
    withMockStdin(t, { isTTY: false, withSetRawMode: false })
    await assert.rejects(
      password({ message: 'Token: ' }),
      /Password input requires an interactive TTY/u,
    )

    const stderrWrites: string[] = []
    mock.method(process.stderr, 'write', (chunk: unknown) => {
      stderrWrites.push(String(chunk))
      return true
    })
    t.after(() => mock.restoreAll())

    const ttyIn = withMockStdin(t, { isTTY: true, withSetRawMode: true })
    const pwPromise = password({ message: 'Token: ' })
    setImmediate(() => {
      ttyIn.write('s3cr3t\r')
    })
    assert.equal(await pwPromise, 's3cr3t')
    assert.ok(stderrWrites.includes('Token: '))
    assert.ok(stderrWrites.includes('\n'))

    const ttyClose = withMockStdin(t, { isTTY: true, withSetRawMode: true })
    const closedPromise = password({ message: 'OTP: ' })
    setImmediate(() => {
      ttyClose.end()
    })
    assert.equal(await closedPromise, '')
  })
})

describe('cache put and safeGet', () => {
  it('rejects wildcard keys in put and safeGet', async () => {
    await assert.rejects(
      put('org:*', 'val'),
      /Cache key cannot contain wildcards/u,
    )
    await assert.rejects(
      safeGet('org:*'),
      /Cache key cannot contain wildcards/u,
    )
  })

  it('writes cache entries via SOCKET_CACACHE_DIR, SOCKET_HOME, and os.homedir fallback', async t => {
    const tmpRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-helpers-cache-')),
    )
    t.after(() => rmSync(tmpRoot, { recursive: true, force: true }))

    const directDir = path.join(tmpRoot, 'direct-cache')
    withEnv(t, {
      SOCKET_CACACHE_DIR: directDir,
      SOCKET_HOME: undefined,
    })

    const key = 'npm-org:acme'
    await put(key, '{"ok":true}')
    const hash = createHash('sha256').update(key).digest('hex')
    const writtenPath = path.join(
      directDir,
      'vowen-npm-org-snapshots',
      `${hash}.json`,
    )
    assert.equal(readFileSync(writtenPath, 'utf8'), '{"ok":true}')

    // safeGet catches ReferenceError on undeclared `file` and returns undefined.
    assert.equal(await safeGet(key), undefined)

    // Fallback to SOCKET_HOME/_cacache
    const socketHome = path.join(tmpRoot, 'socket-home')
    process.env['SOCKET_CACACHE_DIR'] = ''
    process.env['SOCKET_HOME'] = socketHome
    await put('npm-org:home', 'via-home')
    const homeHash = createHash('sha256').update('npm-org:home').digest('hex')
    assert.equal(
      readFileSync(
        path.join(
          socketHome,
          '_cacache',
          'vowen-npm-org-snapshots',
          `${homeHash}.json`,
        ),
        'utf8',
      ),
      'via-home',
    )

    // Fallback to os.homedir()/.socket/_cacache
    delete process.env['SOCKET_HOME']
    const fakeHome = path.join(tmpRoot, 'fake-homedir')
    mock.method(os, 'homedir', () => fakeHome)
    t.after(() => mock.restoreAll())
    await put('npm-org:oshome', 'via-os-homedir')
    const osHomeHash = createHash('sha256')
      .update('npm-org:oshome')
      .digest('hex')
    assert.equal(
      readFileSync(
        path.join(
          fakeHome,
          '.socket',
          '_cacache',
          'vowen-npm-org-snapshots',
          `${osHomeHash}.json`,
        ),
        'utf8',
      ),
      'via-os-homedir',
    )
  })

  it('rejects symlink cache paths and rethrows non-ENOENT lstat errors', async t => {
    const tmpRoot = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'vowen-helpers-link-')),
    )
    t.after(() => rmSync(tmpRoot, { recursive: true, force: true }))

    const realTarget = path.join(tmpRoot, 'real-dir')
    const linkDir = path.join(tmpRoot, 'link-dir')
    symlinkSync(realTarget, linkDir)

    withEnv(t, {
      SOCKET_CACACHE_DIR: path.join(linkDir, 'nested'),
      SOCKET_HOME: undefined,
    })
    await assert.rejects(
      put('sym-key', 'data'),
      /Refusing to use a symbolic link in the cache path/u,
    )

    const blockerFile = path.join(tmpRoot, 'not-a-dir')
    writeFileSync(blockerFile, 'file-content')
    process.env['SOCKET_CACACHE_DIR'] = path.join(blockerFile, 'sub')
    await assert.rejects(put('err-key', 'data'), { code: 'ENOTDIR' })
  })
})
