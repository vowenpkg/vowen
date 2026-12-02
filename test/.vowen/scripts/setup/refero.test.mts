import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  classifyMcpServerState,
  referoStateGuidance,
  setupRefero,
} from '../../../../.vowen/scripts/setup/refero.mts'

import type { Logger } from '../../../../.vowen/scripts/logger/logger.mts'
import type { ReferoMcpState } from '../../../../.vowen/scripts/setup/refero.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/refero.mts', import.meta.url),
)

interface RecordedLogs {
  readonly groups: string[]
  groupEnds: number
  readonly logger: Logger
  readonly substeps: string[]
  readonly successes: string[]
  readonly warns: string[]
  readonly logs: string[]
}

function createMockLogger(): RecordedLogs {
  const state: RecordedLogs = {
    groups: [],
    groupEnds: 0,
    logs: [],
    substeps: [],
    successes: [],
    warns: [],
    logger: {
      group(label = '') {
        state.groups.push(String(label))
      },
      groupEnd() {
        state.groupEnds += 1
      },
      log(message: string) {
        state.logs.push(message)
      },
      substep(message: string) {
        state.substeps.push(message)
      },
      success(message: string) {
        state.successes.push(message)
      },
      warn(message: string) {
        state.warns.push(message)
      },
    } as unknown as Logger,
  }
  return state
}

describe('refero.mts', () => {
  it('classifies claude mcp list lines across all connector states', () => {
    assert.equal(classifyMcpServerState('', 'vowen-refero'), 'absent')
    assert.equal(
      classifyMcpServerState(
        'other-server: https://example.com - Connected',
        'vowen-refero',
      ),
      'absent',
    )
    assert.equal(
      classifyMcpServerState(
        '  vowen-refero: https://refero.design/mcp - Pending approval',
        'vowen-refero',
      ),
      'pending-approval',
    )
    assert.equal(
      classifyMcpServerState(
        'vowen-refero: https://refero.design/mcp - Needs authentication',
        'vowen-refero',
      ),
      'needs-auth',
    )
    assert.equal(
      classifyMcpServerState(
        'vowen-refero: https://refero.design/mcp - Failed to connect',
        'vowen-refero',
      ),
      'needs-auth',
    )
    assert.equal(
      classifyMcpServerState(
        'vowen-refero: https://refero.design/mcp - Error: timeout',
        'vowen-refero',
      ),
      'needs-auth',
    )
    assert.equal(
      classifyMcpServerState(
        'vowen-refero: https://refero.design/mcp - ✓ Connected',
        'vowen-refero',
      ),
      'connected',
    )
    assert.equal(
      classifyMcpServerState(
        'vowen-refero: https://refero.design/mcp - unrecognized status',
        'vowen-refero',
      ),
      'needs-auth',
    )
  })

  it('returns operator guidance lines for every state and empty for unknown', () => {
    assert.match(referoStateGuidance('absent').join('\n'), /not configured/u)
    assert.match(
      referoStateGuidance('pending-approval').join('\n'),
      /Pending approval/u,
    )
    assert.match(
      referoStateGuidance('needs-auth').join('\n'),
      /not authenticated/u,
    )
    assert.match(
      referoStateGuidance('connected').join('\n'),
      /NO_SUBSCRIPTION/u,
    )
    assert.deepEqual(referoStateGuidance('unknown' as ReferoMcpState), [])
  })

  it('skips when claude is absent or mcp list fails, and reports connected/warn states', async () => {
    const absentLogger = createMockLogger()
    const absentRes = await setupRefero({
      commandExists: () => false,
      logger: absentLogger.logger,
    })
    assert.deepEqual(absentRes, {
      ok: true,
      reason: 'claude CLI not on PATH',
      skipped: true,
    })

    const failProbeLogger = createMockLogger()
    const failProbeRes = await setupRefero({
      commandExists: () => true,
      logger: failProbeLogger.logger,
      runCommand: async () => ({ exitCode: 1, stderr: 'boom', stdout: '' }),
    })
    assert.deepEqual(failProbeRes, {
      ok: true,
      reason: 'mcp list failed',
      skipped: true,
    })
    assert.equal(failProbeLogger.warns.length, 1)

    const connectedLogger = createMockLogger()
    const recordedArgs: string[][] = []
    const connectedRes = await setupRefero({
      commandExists: () => true,
      logger: connectedLogger.logger,
      runCommand: async (_cmd, args) => {
        recordedArgs.push([...args])
        return {
          exitCode: 0,
          stderr: '',
          stdout: 'vowen-refero: https://refero.design/mcp - Connected\n',
        }
      },
    })
    assert.deepEqual(connectedRes, { ok: true, skipped: false })
    assert.deepEqual(recordedArgs, [['mcp', 'list']])
    assert.equal(connectedLogger.successes.length, 1)
    assert.equal(connectedLogger.groups.length, 1)
    assert.equal(connectedLogger.groupEnds, 1)
    assert.ok(connectedLogger.substeps.length > 0)

    const warnLogger = createMockLogger()
    const warnRes = await setupRefero({
      commandExists: () => true,
      logger: warnLogger.logger,
      runCommand: async () => ({
        exitCode: 0,
        stderr: '',
        stdout: 'vowen-refero: https://refero.design/mcp - Pending approval\n',
      }),
    })
    assert.deepEqual(warnRes, { ok: true, skipped: false })
    assert.deepEqual(warnLogger.warns, ['setup:refero — pending-approval.'])
    assert.equal(warnLogger.groups.length, 1)
    assert.equal(warnLogger.groupEnds, 1)
    assert.ok(warnLogger.substeps.length > 0)
  })

  it('executes CLI entrypoint for --describe and mocked runMain', t => {
    const desc = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(desc.status, 0, desc.stderr)
    assert.match(desc.stdout, /Refero/u)

    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refero-cli-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const ecoMock = path.join(dir, 'mock-ecosystems.mjs')
    const preload = path.join(dir, 'preload.mjs')
    const realEcoUrl = pathToFileURL(
      fileURLToPath(
        new URL(
          '../../../../.vowen/scripts/setup/ecosystems.mts',
          import.meta.url,
        ),
      ),
    ).href

    writeFileSync(
      ecoMock,
      `import { skipResult } from ${JSON.stringify(realEcoUrl)}
export { skipResult }
export function resolveEcosystemOptions() {
  return {
    commandExists: async () => true,
    logger: {
      group() {},
      groupEnd() {},
      log(msg) { process.stdout.write(msg + '\\n') },
      substep(msg) { process.stdout.write('  ' + msg + '\\n') },
      success(msg) { process.stdout.write(msg + '\\n') },
      warn(msg) { process.stderr.write(msg + '\\n') },
    },
    platform: process.platform,
    repoRoot: ${JSON.stringify(dir)},
    runCommand: async () => ({
      exitCode: 0,
      stdout: 'vowen-refero: https://refero.design/mcp - Connected\\n',
      stderr: '',
    }),
  }
}
`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/refero.mts') && specifier === './ecosystems.mts') {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(ecoMock).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      { encoding: 'utf8' },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    assert.match(okRun.stdout, /connector connected/u)
  })
})
