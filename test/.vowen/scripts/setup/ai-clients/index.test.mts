import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { clearPath, setPath } from '../../../../../.vowen/scripts/paths.mts'
import {
  AI_CLIENT_SHIM_MARKER,
  planAiClient,
} from '../../../../../.vowen/scripts/setup/ai-clients/tools.mts'
import {
  aiClientInstalled,
  installAiClient,
  main,
  reconcileManagedAiClients,
} from '../../../../../.vowen/scripts/setup/ai-clients/index.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../.vowen/scripts/setup/ai-clients/index.mts',
    import.meta.url,
  ),
)

function createTempPlan(
  t: { after: (fn: () => void) => void },
  platform = 'darwin-arm64',
) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-clients-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const vowenHome = path.join(dir, 'vowen-home')
  setPath('socket-user-dir', vowenHome)
  t.after(() => clearPath('socket-user-dir'))
  const root = path.join(vowenHome, '_vowen', 'ai-clients')
  const plan = planAiClient('codex', platform, { root })
  return { dir, plan, root, vowenHome }
}

function runCliWithMockSpawn(
  dir: string,
  args: readonly string[],
  envOverrides: Record<string, string>,
): { status: number | null; stderr: string; stdout: string } {
  const childProcessMock = path.join(dir, 'mock-child-process.mjs')
  const preload = path.join(dir, 'preload.mjs')

  writeFileSync(
    childProcessMock,
    `import { EventEmitter } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function spawn(command, args) {
  const child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  child.stdout.setEncoding = () => {}
  child.stderr.setEncoding = () => {}

  const script = args[0] ?? ''
  queueMicrotask(() => {
    if (script.endsWith('platform.mjs')) {
      const mode = process.env.MOCK_PLATFORM_MODE ?? 'ok'
      if (mode === 'error') {
        child.emit('error', new Error('platform spawn failed'))
        return
      }
      if (mode === 'nonzero') {
        child.stderr.emit('data', 'bad platform')
        child.emit('close', 1, null)
        return
      }
      child.stdout.emit('data', (process.env.MOCK_PLATFORM_VALUE ?? 'darwin-arm64') + '\\n')
      child.emit('close', 0, null)
      return
    }

    if (script.endsWith('install-tool.mjs')) {
      const mode = process.env.MOCK_INSTALLER_MODE ?? 'ok'
      if (mode === 'error') {
        child.emit('error', new Error('installer spawn failed'))
        return
      }
      if (mode === 'nonzero') {
        child.emit('close', 1, null)
        return
      }
      const stageDir = args[3]
      const binary = args[4]
      const dest = path.join(stageDir, binary)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(dest, '#!/bin/sh\\necho mock\\n', 'utf8')
      child.emit('close', 0, null)
      return
    }

    child.emit('close', 1, null)
  })
  return child
}
`,
  )

  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/ai-clients/index.mts') && specifier === 'node:child_process') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(childProcessMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, ...envOverrides },
    },
  )
  return {
    status: res.status,
    stderr: res.stderr,
    stdout: res.stdout,
  }
}

describe('ai-clients.mts', () => {
  it('checks receipt and binary presence for aiClientInstalled', t => {
    const { plan } = createTempPlan(t)
    assert.equal(aiClientInstalled(plan), false)

    const binaryPath = path.join(plan.destination, plan.binary)
    mkdirSync(path.dirname(binaryPath), { recursive: true })
    writeFileSync(binaryPath, 'bin', 'utf8')
    assert.equal(aiClientInstalled(plan), false)

    const receiptPath = path.join(plan.destination, 'receipt.json')
    writeFileSync(receiptPath, '{bad json', 'utf8')
    assert.equal(aiClientInstalled(plan), false)

    writeFileSync(
      receiptPath,
      JSON.stringify({
        url: 'https://wrong.example',
        integrity: plan.integrity,
      }),
      'utf8',
    )
    assert.equal(aiClientInstalled(plan), false)

    writeFileSync(
      receiptPath,
      JSON.stringify({ url: plan.url, integrity: plan.integrity }),
      'utf8',
    )
    assert.equal(aiClientInstalled(plan), true)
  })

  it('installs verified binary + shim, handles idempotency, and creates Windows .cmd shims', async t => {
    const { plan } = createTempPlan(t)
    let runs = 0
    await installAiClient(plan, {
      run: async (_command, args) => {
        runs += 1
        const [, , , stage, binary] = args
        const bin = path.join(stage!, binary!)
        mkdirSync(path.dirname(bin), { recursive: true })
        writeFileSync(bin, '#!/bin/sh\necho codex\n', 'utf8')
      },
    })
    assert.equal(runs, 1)
    assert.equal(aiClientInstalled(plan), true)
    const shimBody = readFileSync(plan.shim, 'utf8')
    assert.match(shimBody, new RegExp(AI_CLIENT_SHIM_MARKER, 'u'))
    assert.equal(
      statSync(path.join(plan.destination, plan.binary)).mode & 0o111,
      0o111,
    )

    // Re-install when already installed skips deps.run and refreshes shim.
    await installAiClient(plan, {
      run: async () => {
        runs += 1
      },
    })
    assert.equal(runs, 1)

    // Windows .cmd plan generates @echo off shim.
    const winDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-win-'))
    t.after(() => rmSync(winDir, { recursive: true, force: true }))
    const winVowenHome = path.join(winDir, 'vowen-home')
    setPath('socket-user-dir', winVowenHome)
    const winRoot = path.join(winVowenHome, '_vowen', 'ai-clients')
    const winPlan = planAiClient('codex', 'win32-x64', { root: winRoot })
    await installAiClient(winPlan, {
      run: async (_command, args) => {
        const [, , , stage, binary] = args
        const bin = path.join(stage!, binary!)
        mkdirSync(path.dirname(bin), { recursive: true })
        writeFileSync(bin, 'MZ', 'utf8')
      },
    })
    assert.match(readFileSync(winPlan.shim, 'utf8'), /^@echo off\r\n/u)
  })

  it('rejects lock contention, non-EEXIST lock errors, foreign shims, mismatched rack dirs, and missing/failing installs', async t => {
    const { plan } = createTempPlan(t)

    // Existing lock -> EEXIST error.
    const lock = path.join(
      path.dirname(plan.shim),
      `.${plan.name}.install-lock`,
    )
    mkdirSync(lock, { recursive: true })
    await assert.rejects(
      () => installAiClient(plan, { run: async () => {} }),
      /another installation owns/u,
    )
    rmSync(lock, { recursive: true, force: true })

    // Non-EEXIST lock error (parent bin dir read-only).
    const binDir = path.dirname(plan.shim)
    chmodSync(binDir, 0o555)
    t.after(() => {
      if (existsSync(binDir)) {
        chmodSync(binDir, 0o755)
      }
    })
    await assert.rejects(
      () => installAiClient(plan, { run: async () => {} }),
      (err: NodeJS.ErrnoException) => err.code === 'EACCES',
    )
    chmodSync(binDir, 0o755)

    // Foreign shim without marker.
    writeFileSync(plan.shim, '#!/bin/sh\necho user-owned\n', 'utf8')
    await assert.rejects(
      () => installAiClient(plan, { run: async () => {} }),
      /is not a vowen-owned launcher/u,
    )
    rmSync(plan.shim, { force: true })

    // Existing rack directory that fails aiClientInstalled check.
    mkdirSync(plan.destination, { recursive: true })
    await assert.rejects(
      () => installAiClient(plan, { run: async () => {} }),
      /existing rack directory does not match the approved pin/u,
    )
    rmSync(plan.destination, { recursive: true, force: true })

    // Installer finishes without creating executable; stage is cleaned up.
    await assert.rejects(
      () => installAiClient(plan, { run: async () => {} }),
      /verified archive lacks/u,
    )

    // Installer rejects; stage and lock are cleaned up.
    await assert.rejects(
      () =>
        installAiClient(plan, {
          run: async () => {
            throw new Error('download boom')
          },
        }),
      /download boom/u,
    )
    assert.equal(existsSync(lock), false)
  })

  it('validates CLI arguments in main and returns 0 in reconcileManagedAiClients when none managed', async t => {
    createTempPlan(t)
    assert.equal(await main({ argv: ['invalid-mode'] }), 2)
    assert.equal(await main({ argv: ['check', 'unknown-client'] }), 2)
    assert.equal(await reconcileManagedAiClients(), 0)
  })

  it('runs CLI entrypoint and covers platform probe, install, check, and reconcile flows', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /integrity-verified native AI clients/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const vowenHome = path.join(dir, 'vowen-home')

    // Default argv -> check all 3 clients (none installed -> exit 1).
    const checkNone = runCliWithMockSpawn(dir, [], {
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'darwin-arm64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(checkNone.status, 1)
    assert.match(checkNone.stdout, /codex@.*not installed/u)
    assert.match(checkNone.stdout, /Managed client PATH:/u)

    // Unsupported platform -> planAiClient throws -> caught and logged -> exit 1.
    const badPlat = runCliWithMockSpawn(dir, ['check', 'codex'], {
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'freebsd-x64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(badPlat.status, 1)
    assert.match(badPlat.stderr, /no catalog binary for freebsd-x64/u)

    // platform.mjs errors (non-zero exit and error event).
    const platNonzero = runCliWithMockSpawn(dir, ['check', 'codex'], {
      MOCK_PLATFORM_MODE: 'nonzero',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(platNonzero.status, 1)
    const platError = runCliWithMockSpawn(dir, ['check', 'codex'], {
      MOCK_PLATFORM_MODE: 'error',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(platError.status, 1)

    // Install fails when install-tool.mjs exits non-zero or emits error.
    const installNonzero = runCliWithMockSpawn(dir, ['install', 'codex'], {
      MOCK_INSTALLER_MODE: 'nonzero',
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'darwin-arm64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(installNonzero.status, 1)
    assert.match(installNonzero.stderr, /Command failed:/u)

    const installError = runCliWithMockSpawn(dir, ['install', 'codex'], {
      MOCK_INSTALLER_MODE: 'error',
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'darwin-arm64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(installError.status, 1)
    assert.match(installError.stderr, /installer spawn failed/u)

    // Install succeeds -> ready, then check succeeds -> exit 0.
    const installOk = runCliWithMockSpawn(dir, ['install', 'codex'], {
      MOCK_INSTALLER_MODE: 'ok',
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'darwin-arm64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(installOk.status, 0, installOk.stderr)
    assert.match(installOk.stdout, /codex@.*: ready \(darwin-arm64\)/u)

    const checkCodexOk = runCliWithMockSpawn(dir, ['check', 'codex'], {
      MOCK_PLATFORM_MODE: 'ok',
      MOCK_PLATFORM_VALUE: 'darwin-arm64',
      VOWEN_HOME: vowenHome,
    })
    assert.equal(checkCodexOk.status, 0, checkCodexOk.stderr)
    assert.match(checkCodexOk.stdout, /codex@.*: ready/u)

    // Reconcile managed AI clients in a child process with mocked child_process.
    const preload = path.join(dir, 'preload.mjs')
    const aiClientsUrl = pathToFileURL(scriptPath).href
    const reconcileRes = spawnSync(
      process.execPath,
      [
        '--import',
        preload,
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         import { reconcileManagedAiClients } from ${JSON.stringify(aiClientsUrl)};
         assert.equal(await reconcileManagedAiClients(), 0);`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          MOCK_INSTALLER_MODE: 'ok',
          MOCK_PLATFORM_MODE: 'ok',
          MOCK_PLATFORM_VALUE: 'darwin-arm64',
          VOWEN_HOME: vowenHome,
        },
      },
    )
    assert.equal(reconcileRes.status, 0, reconcileRes.stderr)
    assert.match(reconcileRes.stdout, /codex@.*: ready/u)
  })
})
