import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  collectNpmStaged,
  parsePnpmStageList,
} from '../../../packages/ship/scripts/npm-staged.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const SCRIPT_PATH = path.join(REPO_ROOT, 'packages/ship/scripts/npm-staged.mts')

describe('packages/ship/scripts/npm-staged.mts', () => {
  it('supports --describe --json via CLI', () => {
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
    assert.equal(payload.name, 'npm-staged.mts')
    assert.ok(payload.description.length > 10)
  })

  it('merges local journal and live pnpm stage list and handles 401 gracefully', () => {
    const parsed = parsePnpmStageList(
      '@aiah/core@0.2.4  11111111-1111-1111-1111-111111111111\n@aiah/browser@0.2.4  33333333-3333-3333-3333-333333333333\n',
    )
    assert.equal(parsed.length, 2)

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

    const merged = collectNpmStaged(
      { root: '/tmp/repo' },
      {
        fileExists: () => true,
        readText: () => journalJson,
        run: () =>
          '@aiah/core@0.2.4  11111111-1111-1111-1111-111111111111\n@aiah/browser@0.2.4  33333333-3333-3333-3333-333333333333\n',
      },
    )
    assert.equal(merged.ok, true)
    assert.equal(merged.registryStatus, 'ok')
    assert.equal(merged.staged.length, 3)
    assert.equal(
      merged.staged.find(s => s.pkg === '@aiah/core')?.source,
      'both',
    )
    assert.equal(
      merged.staged.find(s => s.pkg === '@aiah/node')?.source,
      'journal',
    )
    assert.equal(
      merged.staged.find(s => s.pkg === '@aiah/browser')?.source,
      'registry',
    )

    const unauth = collectNpmStaged(
      { root: '/tmp/repo' },
      {
        fileExists: () => true,
        readText: () => journalJson,
        run: () => {
          throw Object.assign(new Error('Command failed'), {
            stderr: 'ERR_PNPM_STAGE_REGISTRY_ERROR 401 Unauthorized',
          })
        },
      },
    )
    assert.equal(unauth.ok, true)
    assert.equal(unauth.registryStatus, 'unauthenticated')
    assert.equal(unauth.staged.length, 2)
  })
})
