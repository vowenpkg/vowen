import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  baselineCommand,
  isDispatchCommand,
  miseSnapshotCommand,
  rewriteDispatchCommands,
} from '../../../../.vowen/scripts/setup/hook-snapshot.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/setup/hook-snapshot.mts',
    import.meta.url,
  ),
)

interface MockScenario {
  blobExists?: boolean
  blobPathResult?: {
    errorMessage?: string
    status: number | null
    stderr?: string
    stdout?: string
  }
  bundleStatus?: number | null
  hasHookSource?: boolean
  probeResult?: {
    errorMessage?: string
    status: number | null
    stdout?: string
  }
  reshimResult?: {
    errorMessage?: string
    status: number | null
  }
  settingsContent?: string | null
  snapshotStatus?: number | null
}

interface SpawnLogEntry {
  args: string[]
  command: string
  cwd?: string
}

function runHookSnapshotChild(
  t: { after: (fn: () => void) => void },
  args: readonly string[],
  scenario: MockScenario,
): {
  readonly calls: SpawnLogEntry[]
  readonly repoDir: string
  readonly stableBlobPath: string
  readonly settingsPath: string
  readonly status: number | null
  readonly stderr: string
  readonly stdout: string
} {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hook-snapshot-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const repoDir = path.join(dir, 'repo')
  const hooksDir = path.join(repoDir, '.claude', 'hooks', 'vowen')
  const dispatchDir = path.join(hooksDir, '_dispatch')
  const bundlePath = path.join(hooksDir, '_dist', 'vowen-pack.generated.cjs')
  const settingsPath = path.join(repoDir, '.claude', 'settings.json')
  const stableBlobPath = path.join(
    repoDir,
    '.cache',
    'vowen',
    'hook-dispatch.snapshot.blob',
  )
  const resolvedBlobPath = path.join(dir, 'resolved-dispatch.blob')

  mkdirSync(repoDir, { recursive: true })
  writeFileSync(path.join(repoDir, '.node-version'), '24.14.1\n', 'utf8')

  if (scenario.hasHookSource !== false) {
    mkdirSync(path.join(hooksDir, 'example'), { recursive: true })
    writeFileSync(
      path.join(hooksDir, 'example', 'index.mts'),
      'export {}\n',
      'utf8',
    )
  }

  if (
    scenario.settingsContent !== null &&
    scenario.settingsContent !== undefined
  ) {
    mkdirSync(path.dirname(settingsPath), { recursive: true })
    writeFileSync(settingsPath, scenario.settingsContent, 'utf8')
  }

  if (scenario.blobExists !== false) {
    writeFileSync(resolvedBlobPath, 'snapshot-blob-bytes', 'utf8')
  }

  const spawnLogPath = path.join(dir, 'spawn-log.jsonl')
  const scenarioPath = path.join(dir, 'scenario.json')
  writeFileSync(
    scenarioPath,
    JSON.stringify({
      ...scenario,
      resolvedBlobPath,
    }),
    'utf8',
  )

  const cpMock = path.join(dir, 'mock-cp.mjs')
  const pathsMock = path.join(dir, 'mock-paths.mjs')
  const scriptOutputMock = path.join(dir, 'mock-script-output.mjs')
  const preload = path.join(dir, 'preload.mjs')

  const realScriptOutputUrl = pathToFileURL(
    fileURLToPath(
      new URL(
        '../../../../.vowen/scripts/process/script-output.mts',
        import.meta.url,
      ),
    ),
  ).href

  writeFileSync(
    scriptOutputMock,
    `import {
  getScriptArgs,
  getScriptLogger as realGetScriptLogger,
  scriptStdio,
} from ${JSON.stringify(realScriptOutputUrl)}
export { getScriptArgs, scriptStdio }
export function getScriptLogger(options) {
  const base = realGetScriptLogger(options)
  return {
    ...base,
    success(message) {
      base.log(message)
    },
  }
}
`,
  )

  writeFileSync(
    pathsMock,
    `export const REPO_ROOT = ${JSON.stringify(repoDir)}
export const VOWEN_HOOKS_DIR = ${JSON.stringify(hooksDir)}
export const DISPATCH_DIR = ${JSON.stringify(dispatchDir)}
export const SNAPSHOT_BUNDLE_PATH = ${JSON.stringify(bundlePath)}
`,
  )

  writeFileSync(
    cpMock,
    `import { appendFileSync, readFileSync } from 'node:fs'
const scenario = JSON.parse(readFileSync(${JSON.stringify(scenarioPath)}, 'utf8'))

export function spawnSync(command, args, options) {
  appendFileSync(
    ${JSON.stringify(spawnLogPath)},
    JSON.stringify({ command, args, cwd: options?.cwd }) + '\\n',
  )
  if (command === 'mise' && args[0] === 'exec') {
    if (args[3] === 'node' && args[4] === '-e') {
      const res = scenario.blobPathResult ?? {
        status: 0,
        stdout: scenario.resolvedBlobPath + '\\n',
        stderr: '',
      }
      return {
        error: res.errorMessage ? new Error(res.errorMessage) : undefined,
        status: res.status,
        stdout: res.stdout ?? '',
        stderr: res.stderr ?? '',
      }
    }
    const targetScript = args[4] ?? ''
    if (targetScript.endsWith('hook-bundle.mts')) {
      return { status: scenario.bundleStatus ?? 0, stdout: '', stderr: '' }
    }
    if (targetScript.endsWith('hook-snapshot.mts')) {
      return { status: scenario.snapshotStatus ?? 0, stdout: '', stderr: '' }
    }
  }
  if (command === 'mise' && args[0] === 'reshim') {
    const res = scenario.reshimResult ?? { status: 0 }
    return {
      error: res.errorMessage ? new Error(res.errorMessage) : undefined,
      status: res.status,
      stdout: '',
      stderr: '',
    }
  }
  if (command === 'vowen-hook-snapshot') {
    const res = scenario.probeResult ?? {
      status: 0,
      stdout: 'VOWEN_SNAPSHOT_OK\\n',
    }
    return {
      error: res.errorMessage ? new Error(res.errorMessage) : undefined,
      status: res.status,
      stdout: res.stdout ?? '',
      stderr: '',
    }
  }
  return { status: 0, stdout: '', stderr: '' }
}
`,
  )

  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/.vowen/scripts/setup/hook-snapshot.mts')) {
      if (specifier === 'node:child_process') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
      }
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(pathsMock).href)} }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const run = spawnSync(
    process.execPath,
    ['--import', preload, scriptPath, ...args],
    {
      encoding: 'utf8',
    },
  )

  const calls = existsSync(spawnLogPath)
    ? readFileSync(spawnLogPath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as SpawnLogEntry)
    : []

  return {
    calls,
    repoDir,
    settingsPath,
    stableBlobPath,
    status: run.status,
    stderr: run.stderr,
    stdout: run.stdout,
  }
}

function makeSettings(command: string): string {
  return JSON.stringify(
    {
      hooks: {
        PreToolUse: [
          {
            matcher: '*',
            hooks: [{ type: 'command', command }],
          },
        ],
      },
    },
    null,
    2,
  )
}

describe('hook-snapshot.mts', () => {
  it('re-exports wiring command helpers and answers --describe', () => {
    assert.equal(
      baselineCommand('PreToolUse'),
      'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/vowen/index.cjs PreToolUse',
    )
    assert.equal(
      miseSnapshotCommand('PreToolUse'),
      'vowen-hook-snapshot PreToolUse',
    )
    assert.equal(isDispatchCommand(baselineCommand('Stop'), 'Stop'), true)
    assert.equal(isDispatchCommand(miseSnapshotCommand('Stop'), 'Stop'), true)
    const settings = JSON.parse(makeSettings(baselineCommand('PreToolUse')))
    assert.equal(rewriteDispatchCommands(settings, miseSnapshotCommand), 1)

    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /Mise hook snapshot command/u)
  })

  it('handles --unwire for missing, invalid JSON, already-baseline, and Mise-wired settings', t => {
    const missing = runHookSnapshotChild(t, ['--unwire'], {
      settingsContent: null,
    })
    assert.equal(missing.status, 0)
    assert.match(missing.stderr, /\.claude\/settings\.json absent/u)
    assert.equal(missing.calls.length, 0)

    const badJson = runHookSnapshotChild(t, ['--unwire'], {
      settingsContent: '{not valid json',
    })
    assert.equal(badJson.status, 0)
    assert.match(badJson.stderr, /is not valid JSON/u)

    const alreadyBaseline = runHookSnapshotChild(t, ['--unwire'], {
      settingsContent: makeSettings(baselineCommand('PreToolUse')),
    })
    assert.equal(alreadyBaseline.status, 0)
    assert.equal(alreadyBaseline.stdout, '')

    const wiredToMise = runHookSnapshotChild(t, ['--unwire'], {
      settingsContent: makeSettings(miseSnapshotCommand('PreToolUse')),
    })
    assert.equal(wiredToMise.status, 0, wiredToMise.stderr)
    assert.match(
      wiredToMise.stdout,
      /Wired 1 dispatch command\(s\) to the compile-cache baseline/u,
    )
    const updated = JSON.parse(readFileSync(wiredToMise.settingsPath, 'utf8'))
    assert.equal(
      updated.hooks.PreToolUse[0].hooks[0].command,
      baselineCommand('PreToolUse'),
    )
  })

  it('skips silently when no hook source exists and supports --no-wire', t => {
    const noSource = runHookSnapshotChild(t, [], {
      hasHookSource: false,
    })
    assert.equal(noSource.status, 0)
    assert.equal(noSource.calls.length, 0)

    const noWireOk = runHookSnapshotChild(t, ['--no-wire'], {
      settingsContent: makeSettings(baselineCommand('PreToolUse')),
    })
    assert.equal(noWireOk.status, 0, noWireOk.stderr)
    assert.equal(noWireOk.calls.length, 2)
    assert.equal(existsSync(noWireOk.stableBlobPath), false)
  })

  it('handles bundle failure, unsupported snapshot exit 78, and snapshot failure', t => {
    const bundleFail = runHookSnapshotChild(t, [], {
      bundleStatus: 1,
    })
    assert.equal(bundleFail.status, 1)
    assert.match(bundleFail.stderr, /Production bundle build failed/u)

    const unsupportedNoSettings = runHookSnapshotChild(t, [], {
      settingsContent: null,
      snapshotStatus: 78,
    })
    assert.equal(unsupportedNoSettings.status, 1)
    assert.match(unsupportedNoSettings.stderr, /unsupported on this host/u)

    const unsupportedNoWire = runHookSnapshotChild(t, ['--no-wire'], {
      settingsContent: null,
      snapshotStatus: 78,
    })
    assert.equal(unsupportedNoWire.status, 0)
    assert.match(unsupportedNoWire.stderr, /unsupported on this host/u)

    const snapshotFail = runHookSnapshotChild(t, [], {
      snapshotStatus: 2,
    })
    assert.equal(snapshotFail.status, 1)
    assert.match(snapshotFail.stderr, /Snapshot bundle\/blob build failed/u)
  })

  it('handles currentBlobPath error, missing blob, reshim failure, probe failure, and full success', t => {
    const blobResolveErr = runHookSnapshotChild(t, [], {
      blobPathResult: { errorMessage: 'mise missing', status: null },
    })
    assert.equal(blobResolveErr.status, 1)
    assert.match(
      blobResolveErr.stderr,
      /Could not resolve snapshot blob with Mise: mise missing/u,
    )

    const blobResolveExit = runHookSnapshotChild(t, [], {
      blobPathResult: { status: 2, stderr: 'bad node' },
    })
    assert.equal(blobResolveExit.status, 1)
    assert.match(
      blobResolveExit.stderr,
      /Could not resolve snapshot blob with Mise: bad node/u,
    )

    const blobResolveStatusOnly = runHookSnapshotChild(t, [], {
      blobPathResult: { status: 3, stderr: '' },
    })
    assert.equal(blobResolveStatusOnly.status, 1)
    assert.match(
      blobResolveStatusOnly.stderr,
      /Could not resolve snapshot blob with Mise: 3/u,
    )

    const missingBlob = runHookSnapshotChild(t, [], {
      blobExists: false,
      settingsContent: null,
    })
    assert.equal(missingBlob.status, 1)
    assert.match(missingBlob.stderr, /Snapshot blob missing at/u)

    const reshimFail = runHookSnapshotChild(t, [], {
      reshimResult: { status: 1 },
      settingsContent: null,
    })
    assert.equal(reshimFail.status, 1)
    assert.match(reshimFail.stderr, /Mise wrapper shim creation failed/u)
    assert.equal(
      readFileSync(reshimFail.stableBlobPath, 'utf8'),
      'snapshot-blob-bytes',
    )

    const probeFail = runHookSnapshotChild(t, [], {
      probeResult: { status: 0, stdout: 'BAD_OUTPUT' },
      settingsContent: null,
    })
    assert.equal(probeFail.status, 1)
    assert.match(probeFail.stderr, /Mise snapshot wrapper is unavailable/u)

    const probeError = runHookSnapshotChild(t, [], {
      probeResult: { errorMessage: 'ENOENT', status: null },
      settingsContent: makeSettings(baselineCommand('PreToolUse')),
    })
    assert.equal(probeError.status, 0)
    assert.match(probeError.stderr, /Mise snapshot wrapper is unavailable/u)

    const success = runHookSnapshotChild(t, [], {
      settingsContent: makeSettings(baselineCommand('PreToolUse')),
    })
    assert.equal(success.status, 0, success.stderr)
    assert.match(
      success.stdout,
      /Wired 1 dispatch command\(s\) to the Mise snapshot wrapper/u,
    )
    assert.equal(
      readFileSync(success.stableBlobPath, 'utf8'),
      'snapshot-blob-bytes',
    )
    const wiredSettings = JSON.parse(readFileSync(success.settingsPath, 'utf8'))
    assert.equal(
      wiredSettings.hooks.PreToolUse[0].hooks[0].command,
      miseSnapshotCommand('PreToolUse'),
    )
  })
})
