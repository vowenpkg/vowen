import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { CHROME_APP_BINARY } from '../../../../../.vowen/scripts/ai/browser/chrome-binary.mts'
import {
  ALLOW_SPAWN_ENV_VAR,
  BROWSER_BINARY_ENV_VAR,
  NEW_WINDOW_BROWSERS,
  buildOpenUrlInvocation,
  openUrlInNewWindow,
  platformOpener,
  resolveNewWindowBrowser,
  shouldSkipSpawn,
} from '../../../../../.vowen/scripts/ai/browser/open-url.mts'

function restoreEnv(keys: readonly string[], t: test.TestContext): void {
  const saved = new Map<string, string | undefined>()
  for (const key of keys) {
    saved.set(key, process.env[key])
  }
  t.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = value
      }
    }
  })
}

test('shouldSkipSpawn honors test runner env vars and opt-in override', t => {
  restoreEnv(['VITEST', 'NODE_ENV', ALLOW_SPAWN_ENV_VAR], t)

  assert.equal(shouldSkipSpawn({ VITEST: 'true' }), true)
  assert.equal(shouldSkipSpawn({ NODE_ENV: 'test' }), true)
  assert.equal(
    shouldSkipSpawn({ VITEST: 'true', [ALLOW_SPAWN_ENV_VAR]: '1' }),
    false,
  )
  assert.equal(
    shouldSkipSpawn({ NODE_ENV: 'test', [ALLOW_SPAWN_ENV_VAR]: '1' }),
    false,
  )
  assert.equal(shouldSkipSpawn({}), false)

  delete process.env['VITEST']
  process.env['NODE_ENV'] = 'test'
  delete process.env[ALLOW_SPAWN_ENV_VAR]
  assert.equal(shouldSkipSpawn(), true)

  process.env[ALLOW_SPAWN_ENV_VAR] = '1'
  assert.equal(shouldSkipSpawn(), false)
})

test('platformOpener maps darwin, win32, and unix-like platforms', () => {
  assert.equal(platformOpener('darwin'), 'open')
  assert.equal(platformOpener('win32'), 'start')
  assert.equal(platformOpener('linux'), 'xdg-open')
  assert.equal(platformOpener('freebsd'), 'xdg-open')
})

test('resolveNewWindowBrowser prefers env override and falls back to platform candidates', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-open-url-'))
  restoreEnv([BROWSER_BINARY_ENV_VAR], t)
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const customBin = path.join(dir, 'custom-browser')
  writeFileSync(customBin, '')

  assert.equal(
    resolveNewWindowBrowser({
      env: { [BROWSER_BINARY_ENV_VAR]: customBin },
      platform: 'linux',
    }),
    customBin,
  )
  assert.equal(
    resolveNewWindowBrowser({
      env: { [BROWSER_BINARY_ENV_VAR]: path.join(dir, 'missing') },
      platform: 'darwin',
    }),
    undefined,
  )
  assert.equal(
    resolveNewWindowBrowser({
      env: { [BROWSER_BINARY_ENV_VAR]: '' },
      exists: candidate => candidate === '/usr/bin/chromium',
      platform: 'linux',
    }),
    '/usr/bin/chromium',
  )
  assert.equal(
    resolveNewWindowBrowser({
      env: {},
      exists: candidate => candidate === CHROME_APP_BINARY,
      platform: 'darwin',
    }),
    CHROME_APP_BINARY,
  )
  assert.equal(
    resolveNewWindowBrowser({
      env: {},
      exists: () => false,
      platform: 'win32',
    }),
    undefined,
  )
  assert.equal(
    resolveNewWindowBrowser({
      env: {},
      exists: () => true,
      platform: 'aix' as NodeJS.Platform,
    }),
    undefined,
  )

  process.env[BROWSER_BINARY_ENV_VAR] = customBin
  assert.equal(resolveNewWindowBrowser(), customBin)
  assert.ok(NEW_WINDOW_BROWSERS['win32']?.length)
})

test('buildOpenUrlInvocation selects --new-window browser or platform opener', () => {
  assert.deepEqual(
    buildOpenUrlInvocation('https://example.com', {
      env: {},
      exists: candidate => candidate === '/usr/bin/firefox',
      platform: 'linux',
    }),
    {
      args: ['--new-window', 'https://example.com'],
      command: '/usr/bin/firefox',
      newWindow: true,
    },
  )

  assert.deepEqual(
    buildOpenUrlInvocation('https://example.com', {
      env: {},
      exists: () => false,
      platform: 'win32',
    }),
    {
      args: ['https://example.com'],
      command: 'start',
      newWindow: false,
    },
  )
})

test('openUrlInNewWindow skips spawning under test runner without spawn override', t => {
  restoreEnv(['NODE_ENV', ALLOW_SPAWN_ENV_VAR, BROWSER_BINARY_ENV_VAR], t)
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-open-url-skip-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const fakeBrowser = path.join(dir, 'browser')
  writeFileSync(fakeBrowser, '')

  process.env['NODE_ENV'] = 'test'
  delete process.env[ALLOW_SPAWN_ENV_VAR]
  process.env[BROWSER_BINARY_ENV_VAR] = fakeBrowser

  assert.equal(openUrlInNewWindow('https://example.com'), true)

  process.env[BROWSER_BINARY_ENV_VAR] = path.join(dir, 'missing')
  assert.equal(openUrlInNewWindow('https://example.com'), false)
})

test('openUrlInNewWindow spawns detached child, handles child errors, and catches sync throws', () => {
  const calls: Array<{
    args: readonly string[]
    command: string
    options: Record<string, unknown>
  }> = []
  let unrefCalls = 0
  let emittedChild: EventEmitter | undefined

  const fakeSpawn = ((
    command: string,
    args: readonly string[],
    options: Record<string, unknown>,
  ) => {
    calls.push({ args, command, options })
    const child = new EventEmitter() as EventEmitter & { unref: () => void }
    child.unref = () => {
      unrefCalls += 1
    }
    emittedChild = child
    return child
  }) as unknown as NonNullable<
    Parameters<typeof openUrlInNewWindow>[1]
  >['spawn']

  const usedNewWindow = openUrlInNewWindow('https://example.com/1', {
    env: {},
    exists: candidate => candidate === '/usr/bin/google-chrome',
    platform: 'linux',
    spawn: fakeSpawn,
  })
  assert.equal(usedNewWindow, true)
  assert.equal(unrefCalls, 1)
  assert.deepEqual(calls[0], {
    args: ['--new-window', 'https://example.com/1'],
    command: '/usr/bin/google-chrome',
    options: { detached: true, shell: false, stdio: 'ignore' },
  })
  emittedChild?.emit('error', new Error('ignore me'))

  const fallbackWin = openUrlInNewWindow('https://example.com/2', {
    env: {},
    exists: () => false,
    platform: 'win32',
    spawn: fakeSpawn,
  })
  assert.equal(fallbackWin, false)
  assert.equal(unrefCalls, 2)
  assert.deepEqual(calls[1], {
    args: ['https://example.com/2'],
    command: 'start',
    options: { detached: true, shell: true, stdio: 'ignore' },
  })

  const throwingSpawn = (() => {
    throw new Error('spawn failed synchronously')
  }) as unknown as NonNullable<
    Parameters<typeof openUrlInNewWindow>[1]
  >['spawn']

  assert.equal(
    openUrlInNewWindow('https://example.com/3', {
      env: {},
      exists: () => false,
      platform: 'darwin',
      spawn: throwingSpawn,
    }),
    false,
  )
})
