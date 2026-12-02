import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  main,
  SCRIPT_META,
} from '../../../../../../.vowen/scripts/setup/security/lib/pnpm-with-api-token.mts'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/setup/security/lib/pnpm-with-api-token.mts',
    import.meta.url,
  ),
)

test('SCRIPT_META describes pnpm-with-api-token', () => {
  assert.equal(
    SCRIPT_META.describe,
    'runs pnpm with the Vowen API token in its child environment',
  )
  assert.match(SCRIPT_META.help, /pnpm-with-api-token\.mts/u)
  assert.equal(SCRIPT_META.json, 'result')
})

test('main throws when no API token is found', async () => {
  await assert.rejects(
    () =>
      main({
        args: ['--version'],
        dependencies: {
          findToken: async () => ({ token: undefined }),
          launch: () => {
            throw new Error('should not launch')
          },
        },
      }),
    /Credential resolution failed/u,
  )
})

test('main launches pnpm with token env and returns exitCode', async () => {
  const calls: Array<{
    args: string[]
    command: string
    options: {
      env: NodeJS.ProcessEnv
      shell: boolean
      stdio: 'inherit'
    }
  }> = []

  const res = await main({
    args: ['run', 'check'],
    dependencies: {
      findToken: async () => ({ token: 'tok-secret-123' }),
      launch: (command, args, options) => {
        calls.push({ args, command, options })
        return { status: 0 }
      },
    },
  })

  assert.deepEqual(res, { exitCode: 0 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0]?.command, 'pnpm')
  assert.deepEqual(calls[0]?.args, ['run', 'check'])
  assert.equal(calls[0]?.options.env['SOCKET_API_TOKEN'], 'tok-secret-123')
  assert.equal(calls[0]?.options.env['SOCKET_API_KEY'], 'tok-secret-123')
  assert.equal(calls[0]?.options.stdio, 'inherit')
  assert.equal(calls[0]?.options.shell, process.platform === 'win32')
})

test('main defaults exitCode to 1 when launch status is null and falls back to process.argv', async t => {
  const originalArgv = process.argv
  t.after(() => {
    process.argv = originalArgv
  })
  process.argv = ['node', 'script.mts', 'status']

  let capturedArgs: string[] = []
  const res = await main({
    dependencies: {
      findToken: async () => ({ token: 'tok-abc' }),
      launch: (_command, args) => {
        capturedArgs = args
        return { status: null }
      },
    },
  })

  assert.deepEqual(capturedArgs, ['status'])
  assert.deepEqual(res, { exitCode: 1 })
})

test('CLI entrypoint executes with default dependencies via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pnpm-token-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const apiTokenMock = path.join(dir, 'api-token-mock.mts')
  const childProcessMock = path.join(dir, 'child-process-mock.mts')
  const preload = path.join(dir, 'preload.mts')

  writeFileSync(
    apiTokenMock,
    `export async function findApiToken() {
  return { token: 'cli-tok-xyz', source: 'env' }
}\n`,
  )
  writeFileSync(
    childProcessMock,
    `export function spawnSync(command, args, options) {
  process.stdout.write(JSON.stringify({
    command,
    args,
    token: options.env.SOCKET_API_TOKEN,
    key: options.env.SOCKET_API_KEY,
  }) + '\\n')
  return { status: 7 }
}\n`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/setup/security/lib/pnpm-with-api-token.mts')) {
      if (specifier === './api-token.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(apiTokenMock).href)} }
      }
      if (specifier === './child-process.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(childProcessMock).href)} }
      }
    }
    return nextResolve(specifier, context)
  },
})\n`,
  )

  const result = spawnSync(
    process.execPath,
    ['--import', preload, SCRIPT_PATH, 'install', '--frozen-lockfile'],
    { encoding: 'utf8' },
  )

  assert.equal(result.status, 7, result.stderr)
  const payload = JSON.parse(result.stdout.trim()) as {
    args: string[]
    command: string
    key: string
    token: string
  }
  assert.equal(payload.command, 'pnpm')
  assert.deepEqual(payload.args, ['install', '--frozen-lockfile'])
  assert.equal(payload.token, 'cli-tok-xyz')
  assert.equal(payload.key, 'cli-tok-xyz')
})
