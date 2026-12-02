import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { rosterDbMode } from '../../../../.vowen/scripts/setup/roster-db.mts'

const scriptPath = fileURLToPath(
  new URL('../../../../.vowen/scripts/setup/roster-db.mts', import.meta.url),
)

function createHarness(dir: string): string {
  const scriptOutputMock = path.join(dir, 'mock-script-output.mjs')
  const visibilityMock = path.join(dir, 'mock-repo-visibility.mjs')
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
    `import { getScriptArgs, getScriptLogger as realGetScriptLogger, scriptStdio, writeScriptStderr, writeScriptStdout } from ${JSON.stringify(realScriptOutputUrl)}
export { getScriptArgs, scriptStdio, writeScriptStderr, writeScriptStdout }
export function getScriptLogger(options) {
  const base = realGetScriptLogger(options)
  return {
    ...base,
    group(label = '') {
      base.log('GROUP:' + String(label))
    },
    groupEnd() {
      base.log('GROUP_END')
    },
    substep(message) {
      base.log('  ' + String(message))
    },
  }
}
`,
    'utf8',
  )

  writeFileSync(
    visibilityMock,
    `export function getRosterStats() {
  const statsMode = process.env.MOCK_STATS_MODE ?? 'populated'
  if (statsMode === 'empty') {
    return { owners: [] }
  }
  return {
    owners: [
      {
        owner: 'example-org',
        privateCount: 3,
        fetchedAt: Date.now() - 120_000,
        ageMs: 120_000,
        fresh: true,
      },
      {
        owner: 'stale-org',
        privateCount: 1,
        fetchedAt: Date.now() - 3600_000,
        ageMs: 3600_000,
        fresh: false,
      },
    ],
  }
}

export async function forceRefreshOwnerRoster(owner) {
  return process.env.MOCK_FORCE_OK !== '0'
}

export async function setupRosterDb() {
  const mode = process.env.MOCK_REFRESH_MODE ?? 'fresh'
  if (mode === 'refreshed') {
    return { success: true, refreshed: ['example-org'], failed: [] }
  }
  if (mode === 'failed') {
    return { success: false, refreshed: [], failed: ['example-org'] }
  }
  return { success: true, refreshed: [], failed: [] }
}
`,
    'utf8',
  )

  writeFileSync(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/roster-db.mts')) {
      if (specifier === '../process/script-output.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(scriptOutputMock).href)},
        }
      }
      if (specifier === '../github/repo-visibility.mts') {
        return {
          shortCircuit: true,
          url: ${JSON.stringify(pathToFileURL(visibilityMock).href)},
        }
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    'utf8',
  )

  return preload
}

describe('roster-db.mts', () => {
  it('selects mode from argv with --stats taking precedence over --force', () => {
    assert.equal(rosterDbMode([]), 'refresh')
    assert.equal(rosterDbMode(['--force']), 'force')
    assert.equal(rosterDbMode(['--stats']), 'stats')
    assert.equal(rosterDbMode(['--force', '--stats']), 'stats')
  })

  it('supports --describe without touching state', () => {
    const res = spawnSync(process.execPath, [scriptPath, '--describe'], {
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    assert.match(res.stdout, /private repo roster/u)
  })

  it('handles --stats with populated and empty rosters', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-roster-stats-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const preload = createHarness(dir)

    const populated = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--stats'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_STATS_MODE: 'populated' },
      },
    )
    assert.equal(populated.status, 0, populated.stderr)
    assert.match(
      populated.stdout,
      /example-org: 3 private repos, age 2m \(fresh\)/u,
    )
    assert.match(
      populated.stdout,
      /stale-org: 1 private repos, age 60m \(STALE\)/u,
    )

    const empty = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--stats'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_STATS_MODE: 'empty' },
      },
    )
    assert.equal(empty.status, 0, empty.stderr)
    assert.match(empty.stdout, /\(no owners in roster\)/u)
  })

  it('handles --force on success and failure', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-roster-force-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const preload = createHarness(dir)

    const okRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--force'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_FORCE_OK: '1' },
      },
    )
    assert.equal(okRun.status, 0, okRun.stderr)
    assert.match(okRun.stdout, /example-org: refreshed/u)

    const failRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath, '--force'],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_FORCE_OK: '0' },
      },
    )
    assert.equal(failRun.status, 0, failRun.stderr)
    assert.match(failRun.stdout, /example-org: FAILED \(check gh auth\)/u)
  })

  it('handles default refresh mode for already-fresh, refreshed, and failed results', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-roster-refresh-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const preload = createHarness(dir)

    const freshRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_REFRESH_MODE: 'fresh' },
      },
    )
    assert.equal(freshRun.status, 0, freshRun.stderr)
    assert.match(freshRun.stdout, /All rosters already fresh\./u)

    const refreshedRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_REFRESH_MODE: 'refreshed' },
      },
    )
    assert.equal(refreshedRun.status, 0, refreshedRun.stderr)
    assert.match(refreshedRun.stdout, /Refreshed: example-org/u)

    const failedRun = spawnSync(
      process.execPath,
      ['--import', preload, scriptPath],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_REFRESH_MODE: 'failed' },
      },
    )
    assert.equal(failedRun.status, 1)
    assert.match(failedRun.stdout, /Failed: example-org/u)

    const driver = path.join(dir, 'driver.mts')
    writeFileSync(
      driver,
      `import { setupRosterDbCli } from ${JSON.stringify(pathToFileURL(scriptPath).href)}
await setupRosterDbCli({ argv: ['--stats'] })
`,
      'utf8',
    )
    const explicitArgvRun = spawnSync(
      process.execPath,
      ['--import', preload, driver],
      {
        encoding: 'utf8',
        env: { ...process.env, MOCK_STATS_MODE: 'empty' },
      },
    )
    assert.equal(explicitArgvRun.status, 0, explicitArgvRun.stderr)
    assert.match(explicitArgvRun.stdout, /\(no owners in roster\)/u)
  })
})
