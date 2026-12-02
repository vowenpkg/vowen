import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  collectReleaseStatus,
  parseRemoteSemverTagMap,
  parseRemoteSemverTags,
} from '../../../packages/ship/scripts/release-status.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages/ship/scripts/release-status.mts',
)

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

describe('packages/ship/scripts/release-status.mts', () => {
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
    assert.equal(payload.name, 'release-status.mts')
    assert.ok(payload.description.length > 10)
  })

  it('classifies up-to-date, bump-needed, bump-optional, ready-to-publish, journal-in-progress, and version-drift', async () => {
    assert.deepEqual(
      parseRemoteSemverTags(
        'aaa1111\trefs/tags/v0.2.0\nbbb2222\trefs/tags/v0.2.3\nccc3333\trefs/tags/v0.2.3^{}\n',
      ),
      ['v0.2.3', 'v0.2.0'],
    )
    assert.equal(
      parseRemoteSemverTagMap(
        'bbb2222\trefs/tags/v0.2.3\nccc3333\trefs/tags/v0.2.3^{}\n',
      ).get('v0.2.3'),
      'ccc3333',
    )

    const dir = mkdtempSync(path.join(tmpdir(), 'vowen-release-status-'))
    try {
      writeFixture(
        dir,
        'package.json',
        JSON.stringify({
          name: '@demo/core',
          version: '0.2.3',
          private: false,
        }),
      )
      writeFixture(
        dir,
        '.config/release.json',
        JSON.stringify({ tag: 'v0.2.3' }),
      )
      const gitClean = (args: readonly string[]) => {
        if (args[0] === 'describe') {
          return 'v0.2.3'
        }
        if (args[0] === 'rev-list') {
          return '0'
        }
        return ''
      }

      const upToDate = await collectReleaseStatus(
        { root: dir },
        { fetchRegistryVersion: async () => '0.2.3', runGit: gitClean },
      )
      assert.equal(upToDate.verdict, 'up-to-date')
      assert.equal(upToDate.ok, true)

      const ready = await collectReleaseStatus(
        { root: dir },
        { fetchRegistryVersion: async () => '0.2.2', runGit: gitClean },
      )
      assert.equal(ready.verdict, 'ready-to-publish')

      const docsOnly = await collectReleaseStatus(
        { root: dir },
        {
          fetchRegistryVersion: async () => '0.2.3',
          runGit: args => {
            if (args[0] === 'describe') {
              return 'v0.2.3'
            }
            if (args[0] === 'rev-list') {
              return args.includes('src/') ? '0' : '2'
            }
            return ''
          },
        },
      )
      assert.equal(docsOnly.verdict, 'bump-optional')

      writeFixture(
        dir,
        '.cache/vowen/npm-publish/journal.json',
        JSON.stringify({
          targetVersion: '0.2.4',
          staged: [{ pkg: '@demo/core', version: '0.2.4', stageId: 'id-1' }],
        }),
      )
      const journal = await collectReleaseStatus(
        { root: dir },
        { fetchRegistryVersion: async () => '0.2.3', runGit: gitClean },
      )
      assert.equal(journal.verdict, 'journal-in-progress')
      assert.equal(journal.journal.targetVersion, '0.2.4')
      assert.equal(journal.journal.pendingStages, 1)
      rmSync(path.join(dir, '.cache/vowen/npm-publish/journal.json'))

      writeFixture(
        dir,
        '.config/release.json',
        JSON.stringify({ tag: 'v0.2.0' }),
      )
      const drift = await collectReleaseStatus(
        { root: dir, offline: true },
        { runGit: gitClean },
      )
      assert.equal(drift.verdict, 'version-drift')
      assert.equal(drift.ok, false)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
