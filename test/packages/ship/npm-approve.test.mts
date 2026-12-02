import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import { runNpmApprove } from '../../../packages/ship/scripts/npm-approve.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages/ship/scripts/npm-approve.mts',
)

describe('packages/ship/scripts/npm-approve.mts', () => {
  it('supports --describe --json and --help via CLI', () => {
    const desc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--describe', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(desc.status, 0, desc.stderr)
    const payload = JSON.parse(desc.stdout) as {
      name: string
      description: string
    }
    assert.equal(payload.name, 'npm-approve.mts')
    assert.ok(payload.description.length > 10)
  })

  it('handles empty journal, dry-run, and interactive approval', () => {
    const empty = runNpmApprove(
      { root: '/tmp/repo' },
      { fileExists: () => false },
    )
    assert.equal(empty.ok, true)
    assert.equal(empty.verdict, 'nothing-to-approve')

    const journalJson = JSON.stringify({
      targetVersion: '0.2.4',
      staged: [
        {
          pkg: '@aiah/core',
          version: '0.2.4',
          stageId: '11111111-1111-1111-1111-111111111111',
        },
        {
          pkg: '@aiah/node',
          version: '0.2.4',
          stageId: '22222222-2222-2222-2222-222222222222',
        },
      ],
    })
    const calls: string[] = []

    const dry = runNpmApprove(
      { root: '/tmp/repo', dryRun: true },
      {
        fileExists: () => true,
        readText: () => journalJson,
        runInteractive: (cmd, args) => {
          calls.push(`${cmd} ${args.join(' ')}`)
          return 0
        },
      },
    )
    assert.equal(dry.verdict, 'dry-run')
    assert.equal(dry.pending.length, 2)
    assert.equal(calls.length, 0)

    const live = runNpmApprove(
      { root: '/tmp/repo', dryRun: false },
      {
        fileExists: () => true,
        readText: () => journalJson,
        runInteractive: (cmd, args) => {
          calls.push(`${cmd} ${args.join(' ')}`)
          return 0
        },
      },
    )
    assert.equal(live.verdict, 'approved')
    assert.equal(live.approved.length, 2)
    assert.deepEqual(calls, [
      'pnpm stage approve 11111111-1111-1111-1111-111111111111',
      'pnpm stage approve 22222222-2222-2222-2222-222222222222',
    ])
  })
})
