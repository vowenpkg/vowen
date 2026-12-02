import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test, { after, beforeEach } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type { ScriptResult } from '../../../../../.vowen/scripts/process/script-result.mts'

interface SetupMockState {
  mintCalls: Array<{
    role: 'pr' | 'release'
    repo: string
    output: string
    inspectPermissions?: boolean
  }>
  mintHandler: (config: {
    role: 'pr' | 'release'
    repo: string
    output: string
    inspectPermissions?: boolean
  }) => Promise<number>
  setupCalls: string[][]
  setupResult: ScriptResult
}

const STATE_SYMBOL = Symbol.for('vowen.test.githubCredentialsSetup.state')
const globals = globalThis as Record<symbol, unknown>

const state: SetupMockState = {
  mintCalls: [],
  mintHandler: async () => 0,
  setupCalls: [],
  setupResult: { exitCode: 0, data: {} },
}
globals[STATE_SYMBOL] = state

const mintMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsSetup.state')
export async function mintLocalGithubAppToken(config) {
  globalThis[sym].mintCalls.push(config)
  return await globalThis[sym].mintHandler(config)
}
`)}`

const localSetupMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.githubCredentialsSetup.state')
export async function setupLocalCiSecrets(args) {
  globalThis[sym].setupCalls.push(args)
  return globalThis[sym].setupResult
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/credentials/setup.mts',
      )
    ) {
      if (specifier === './mint.mts') {
        return { shortCircuit: true, url: mintMockUrl }
      }
      if (specifier === '../../ci/local/setup.mts') {
        return { shortCircuit: true, url: localSetupMockUrl }
      }
    }
    return nextResolve(specifier, context)
  },
})

after(() => {
  hook.deregister()
  delete globals[STATE_SYMBOL]
})

const { inspectGithubAppInstallation, setupGithubAppCredentials } =
  await import('../../../../../.vowen/scripts/github/credentials/setup.mts')

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/github/credentials/setup.mts',
    import.meta.url,
  ),
)

beforeEach(() => {
  state.mintCalls = []
  state.mintHandler = async () => 0
  state.setupCalls = []
  state.setupResult = { exitCode: 0, data: {} }
})

test('inspectGithubAppInstallation handles success, non-zero exit code, and errors', async () => {
  const success = await inspectGithubAppInstallation(
    { role: 'pr', repo: 'acme/vowen-cli' },
    async config => {
      assert.equal(config.inspectPermissions, true)
      writeFileSync(
        config.output,
        JSON.stringify({ permissions: { contents: 'write' } }),
      )
      return 0
    },
  )
  assert.deepEqual(success, {
    exitCode: 0,
    data: {
      role: 'pr',
      installation: { permissions: { contents: 'write' } },
    },
  })

  const nonZero = await inspectGithubAppInstallation(
    { role: 'release', repo: 'acme/vowen-cli' },
    async () => 4,
  )
  assert.deepEqual(nonZero, {
    exitCode: 4,
    data: { role: 'release', inspected: false },
  })

  state.mintHandler = async config => {
    writeFileSync(config.output, '{invalid-json')
    return 0
  }
  await assert.rejects(
    () => inspectGithubAppInstallation({ role: 'pr', repo: 'acme/vowen-cli' }),
    /App permission inspection failed/,
  )
  assert.equal(state.mintCalls.length, 1)
})

test('setupGithubAppCredentials validates flags and delegates to setup or inspection', async () => {
  await assert.rejects(
    () => setupGithubAppCredentials(['--role', 'other']),
    /GitHub App credential setup rejected its arguments/,
  )
  await assert.rejects(
    () => setupGithubAppCredentials(['--role', 'pr', '--source', 'bad']),
    /GitHub App credential setup rejected its arguments/,
  )
  await assert.rejects(
    () =>
      setupGithubAppCredentials([
        '--role',
        'pr',
        '--inspect-permissions',
        '--source',
        'op',
        '--repo',
        'acme/vowen-cli',
      ]),
    /Permission inspection requires --repo owner\/name and no --source/,
  )
  await assert.rejects(
    () => setupGithubAppCredentials(['--role', 'pr', '--inspect-permissions']),
    /Permission inspection requires --repo owner\/name and no --source/,
  )
  await assert.rejects(
    () =>
      setupGithubAppCredentials(['--role', 'pr', '--repo', 'acme/vowen-cli']),
    /--repo requires --inspect-permissions/,
  )

  const customInspect = await setupGithubAppCredentials(
    ['--role', 'release', '--inspect-permissions', '--repo', 'acme/vowen-cli'],
    {
      inspect: async config => ({
        exitCode: 0,
        data: { role: config.role, repo: config.repo },
      }),
    },
  )
  assert.deepEqual(customInspect, {
    exitCode: 0,
    data: { role: 'release', repo: 'acme/vowen-cli' },
  })

  state.mintHandler = async config => {
    writeFileSync(config.output, JSON.stringify({ id: 99 }))
    return 0
  }
  const defaultInspect = await setupGithubAppCredentials([
    '--role',
    'pr',
    '--inspect-permissions',
    '--repo',
    'acme/vowen-cli',
  ])
  assert.deepEqual(defaultInspect, {
    exitCode: 0,
    data: { role: 'pr', installation: { id: 99 } },
  })

  const imported = await setupGithubAppCredentials([
    '--role',
    'pr',
    '--source',
    'op',
  ])
  assert.deepEqual(state.setupCalls, [
    [
      'VOWEN_PR_CLIENT_ID',
      'VOWEN_PR_APP_PRIVATE_KEY',
      '--source',
      'one-password',
    ],
  ])
  assert.deepEqual(imported, {
    exitCode: 0,
    data: {
      role: 'pr',
      imported: ['VOWEN_PR_CLIENT_ID', 'VOWEN_PR_APP_PRIVATE_KEY'],
    },
  })

  const customSetup = await setupGithubAppCredentials(['--role', 'release'], {
    setup: async args => {
      assert.deepEqual(args, [
        'VOWEN_RELEASE_CLIENT_ID',
        'VOWEN_RELEASE_APP_PRIVATE_KEY',
      ])
      return { exitCode: undefined }
    },
  })
  assert.deepEqual(customSetup, {
    exitCode: 1,
    data: { role: 'release', imported: [] },
  })
})

test('CLI entrypoint responds to --help and executes main via registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-github-setup-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const helpRes = spawnSync(process.execPath, [scriptPath, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /pnpm run setup:github:app/)

  const setupMock = path.join(dir, 'setup-mock.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    setupMock,
    `export async function setupLocalCiSecrets(args) {
  return { exitCode: 0, data: { args } }
}
`,
  )
  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith(
        '/.vowen/scripts/github/credentials/setup.mts',
      ) &&
      specifier === '../../ci/local/setup.mts'
    ) {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(setupMock).href)} }
    }
    return nextResolve(specifier, context)
  },
})
`,
  )

  const cliRes = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, '--role', 'pr', '--json'],
    { encoding: 'utf8' },
  )
  assert.equal(cliRes.status, 0, cliRes.stderr)
  const parsed = JSON.parse(cliRes.stdout) as {
    ok: boolean
    exitCode: number
    data: {
      role: string
      imported: string[]
    }
  }
  assert.deepEqual(parsed, {
    ok: true,
    exitCode: 0,
    data: {
      role: 'pr',
      imported: ['VOWEN_PR_CLIENT_ID', 'VOWEN_PR_APP_PRIVATE_KEY'],
    },
  })
})
