import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  dispatchGitHubRelease,
  verifyRelease,
  type ReleaseApi,
} from '../../../packages/ship/scripts/release-github.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages/ship/scripts/release-github.mts',
)

describe('packages/ship/scripts/release-github.mts', () => {
  it('supports --describe --json and --help via CLI', () => {
    const desc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--describe', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(desc.status, 0, desc.stderr)
    const parsed = JSON.parse(desc.stdout) as {
      name: string
      version: string
      description: string
    }
    assert.equal(parsed.name, 'release-github.mts')
    assert.ok(parsed.description.length > 10)

    const badJson = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--bogus-flag', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(badJson.status, 1)
    const errPayload = JSON.parse(badJson.stdout) as {
      ok: boolean
      error: string
    }
    assert.equal(errPayload.ok, false)
    assert.match(errPayload.error, /--bogus-flag/)
  })

  it('dispatches release-github.yml defaulting to v<package.json.version> and honors --dry-run', () => {
    const calls: Array<{ cmd: string; args: readonly string[] }> = []
    const readText = () => JSON.stringify({ name: 'demo', version: '2.3.4' })

    const dry = dispatchGitHubRelease(
      { repo: 'org/demo', dryRun: true },
      {
        readText,
        run: (cmd, args) => {
          calls.push({ cmd, args })
          return ''
        },
      },
    )
    assert.equal(dry.ok, true)
    assert.equal(dry.verdict, 'dry-run')
    assert.equal(dry.tag, 'v2.3.4')
    assert.equal(dry.release, false)
    assert.equal(calls.length, 0)
    assert.ok(dry.plannedCommand.includes('tag=v2.3.4'))
    assert.ok(dry.plannedCommand.includes('release=false'))

    const live = dispatchGitHubRelease(
      { repo: 'org/demo', dryRun: false },
      {
        readText,
        run: (cmd, args) => {
          calls.push({ cmd, args })
          return ''
        },
      },
    )
    assert.equal(live.ok, true)
    assert.equal(live.verdict, 'dispatched')
    assert.equal(live.release, true)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]?.cmd, 'gh')
    assert.ok(calls[0]?.args.includes('release=true'))
  })

  it('preserves CI verifyRelease provenance checks', async () => {
    const sha = 'a'.repeat(40)
    const api: ReleaseApi = async <T,>(apiPath: string): Promise<T> => {
      if (apiPath.includes('/git/ref/tags/')) {
        return { object: { type: 'commit', sha } } as T
      }
      if (apiPath.includes('/branches/')) {
        return { commit: { sha } } as T
      }
      if (apiPath.includes('/compare/')) {
        return { status: 'identical' } as T
      }
      if (apiPath.endsWith('/actions/workflows/ci.yml')) {
        return { id: 1, path: '.github/workflows/ci.yml' } as T
      }
      if (apiPath.includes('/workflows/1/runs')) {
        return {
          workflow_runs: [
            {
              id: 2,
              run_attempt: 1,
              head_sha: sha,
              event: 'push',
              head_branch: 'main',
              conclusion: 'success',
            },
          ],
        } as T
      }
      if (apiPath.includes('/jobs')) {
        return { jobs: [{ name: 'Check', conclusion: 'success' }] } as T
      }
      return undefined as T
    }

    const res = await verifyRelease({
      api,
      repo: 'org/demo',
      tag: 'v1.0.0',
      sha,
      version: '1.0.0',
      defaultBranch: 'main',
      packages: ['demo'],
      verifyRegistry: async () => true,
    })
    assert.deepEqual(res, { existing: false })
  })
})
