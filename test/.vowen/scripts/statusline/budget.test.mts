import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { DatabaseSync } from 'node:sqlite'
import { describe, it, mock } from 'node:test'

import {
  clearPath,
  setPath,
} from '../../../../.vowen/scripts/paths/runtime.mts'
import { readNativeStatuslineBudget } from '../../../../.vowen/scripts/statusline/budget.mts'

function createBudgetDatabase(
  dbPath: string,
  entries: ReadonlyArray<readonly [string, unknown]>,
): void {
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(
      'CREATE TABLE usage_budget (key TEXT PRIMARY KEY, value_json TEXT NOT NULL)',
    )
    const stmt = db.prepare(
      'INSERT INTO usage_budget (key, value_json) VALUES (?, ?)',
    )
    for (const [key, value] of entries) {
      stmt.run(key, typeof value === 'string' ? value : JSON.stringify(value))
    }
  } finally {
    db.close()
  }
}

describe('statusline/budget', () => {
  it('reads budget configuration from sqlite usage_budget table', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-budget-'),
    )
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const dbPath = path.join(tmpDir, 'vowen.sqlite')
    createBudgetDatabase(dbPath, [
      ['target', JSON.stringify({ monthly: 100, daily: 5 })],
      ['stretch', JSON.stringify({ monthly: 150 })],
      ['ceiling', JSON.stringify({ monthly: 200, daily: 10 })],
      ['emergencyReserve', JSON.stringify(50)],
      ['emergencyPerGrant', JSON.stringify(15)],
      ['emergencyTtlMinutes', JSON.stringify(60)],
      ['printAbsoluteFigures', JSON.stringify(true)],
      ['warnEveryPct', JSON.stringify(10)],
    ])

    const config = readNativeStatuslineBudget({
      candidates: [],
      databasePath: dbPath,
    })

    assert.deepEqual(config, {
      ceiling: { daily: 10, monthly: 200 },
      emergencyPerGrant: 15,
      emergencyReserve: 50,
      emergencyTtlMinutes: 60,
      printAbsoluteFigures: true,
      stretch: { daily: undefined, monthly: 150 },
      target: { daily: 5, monthly: 100 },
      warnEveryPct: 10,
    })
  })

  it('uses default databasePath and candidates when options are omitted', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-budget-default-'),
    )
    const prevEnv = process.env['VOWEN_USAGE_BUDGET']
    t.after(() => {
      clearPath('socket-state-dir')
      if (prevEnv === undefined) {
        delete process.env['VOWEN_USAGE_BUDGET']
      } else {
        process.env['VOWEN_USAGE_BUDGET'] = prevEnv
      }
      rmSync(tmpDir, { recursive: true, force: true })
    })

    setPath('socket-state-dir', tmpDir)
    const fallbackPath = path.join(tmpDir, 'budget.json')
    writeFileSync(
      fallbackPath,
      JSON.stringify({
        tiers: {
          stretch: { monthly: 240 },
          target: { monthly: 120 },
        },
      }),
    )
    process.env['VOWEN_USAGE_BUDGET'] = fallbackPath

    const config = readNativeStatuslineBudget()
    assert.deepEqual(config, {
      ceiling: undefined,
      emergencyPerGrant: 0,
      emergencyReserve: 0,
      emergencyTtlMinutes: 0,
      printAbsoluteFigures: false,
      stretch: { daily: undefined, monthly: 240 },
      target: { daily: undefined, monthly: 120 },
      warnEveryPct: 5,
    })
  })

  it('falls back to candidate files when sqlite table is empty or invalid', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-budget-fallback-'),
    )
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const emptyDbPath = path.join(tmpDir, 'empty.sqlite')
    createBudgetDatabase(emptyDbPath, [])

    const invalidCandidate = path.join(tmpDir, 'invalid.json')
    writeFileSync(invalidCandidate, '{bad json')

    const validCandidate = path.join(tmpDir, 'valid.json')
    writeFileSync(
      validCandidate,
      JSON.stringify({
        tiers: {
          stretch: { monthly: 90 },
          target: { monthly: 60 },
        },
      }),
    )

    const fromEmpty = readNativeStatuslineBudget({
      candidates: [
        path.join(tmpDir, 'missing.json'),
        invalidCandidate,
        validCandidate,
      ],
      databasePath: emptyDbPath,
    })
    assert.equal(fromEmpty?.target.monthly, 60)

    const malformedDbPath = path.join(tmpDir, 'malformed.sqlite')
    createBudgetDatabase(malformedDbPath, [['target', 'not-valid-json']])

    const fromMalformed = readNativeStatuslineBudget({
      candidates: [validCandidate],
      databasePath: malformedDbPath,
    })
    assert.equal(fromMalformed?.stretch.monthly, 90)
  })

  it('clears sqlite result if closing the database throws and returns undefined when all sources fail', t => {
    const tmpDir = mkdtempSync(
      path.join(os.tmpdir(), 'vowen-statusline-budget-close-'),
    )
    t.after(() => rmSync(tmpDir, { recursive: true, force: true }))

    const dbPath = path.join(tmpDir, 'close-err.sqlite')
    createBudgetDatabase(dbPath, [
      ['target', JSON.stringify({ monthly: 100 })],
      ['stretch', JSON.stringify({ monthly: 200 })],
    ])

    const originalClose = DatabaseSync.prototype.close
    mock.method(DatabaseSync.prototype, 'close', function (this: DatabaseSync) {
      originalClose.call(this)
      throw new Error('close failure')
    })
    t.after(() => mock.restoreAll())

    const config = readNativeStatuslineBudget({
      candidates: [path.join(tmpDir, 'nonexistent.json')],
      databasePath: dbPath,
    })
    assert.equal(config, undefined)
  })
})
