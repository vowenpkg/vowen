import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  archivePublishNpmJournal,
  extractStageIds,
  isStageApprovalAuthError,
  npmPublishJournalPath,
  parsePublishNpmArgs,
  readPublishNpmJournal,
  resolveDistTag,
  resolveNextVersion,
  runPublishNpm,
  writePublishNpmJournal,
  type PublishNpmDeps,
  type PublishNpmJournal,
} from '../../../packages/ship/scripts/publish-npm.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const SCRIPT_PATH = path.join(
  REPO_ROOT,
  'packages/ship/scripts/publish-npm.mts',
)

describe('packages/ship/scripts/publish-npm.mts', () => {
  it('parses CLI flags and rejects removed flags (--dist-tag, --skip-bump, --repo, --ref)', () => {
    const parsed = parsePublishNpmArgs([
      '--release-as',
      'minor',
      '--',
      '--dry-run',
      '--json',
    ])
    assert.equal(parsed.releaseAs, 'minor')
    assert.equal(parsed.dryRun, true)
    assert.equal(parsed.json, true)
    assert.equal(parsed.ref, 'main')

    for (const removed of [
      ['--dist-tag', 'next'],
      ['--skip-bump'],
      ['--repo', 'a/b'],
      ['--ref', 'dev'],
    ]) {
      assert.throws(() => parsePublishNpmArgs(removed))
    }
  })

  it('resolves semver targets and dist-tags', () => {
    assert.equal(resolveNextVersion('0.2.3', undefined), '0.2.4')
    assert.equal(resolveNextVersion('0.2.3', 'patch'), '0.2.4')
    assert.equal(resolveNextVersion('0.2.3', 'minor'), '0.3.0')
    assert.equal(resolveNextVersion('0.2.3', 'major'), '1.0.0')
    assert.equal(resolveNextVersion('0.2.3', '0.3.0-rc.1'), '0.3.0-rc.1')
    assert.equal(resolveDistTag('0.2.4'), 'latest')
    assert.equal(resolveDistTag('0.3.0-rc.1'), 'next')
    assert.throws(() => resolveNextVersion('0.2.3', 'bad'))
  })

  it('answers --describe --json and --help cleanly via CLI', () => {
    const desc = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--describe', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(desc.status, 0, desc.stderr)
    const payload = JSON.parse(desc.stdout) as {
      name: string
      version: string
      description: string
    }
    assert.equal(payload.name, 'publish-npm.mts')
    assert.ok(payload.version.length > 0)
    assert.ok(payload.description.length > 10)

    const help = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /--release-as/)
    assert.doesNotMatch(help.stdout, /--skip-bump/)

    const badJson = spawnSync(
      process.execPath,
      [SCRIPT_PATH, '--skip-bump', '--json'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(badJson.status, 1)
    const errPayload = JSON.parse(badJson.stdout) as {
      ok: boolean
      error: string
    }
    assert.equal(errPayload.ok, false)
    assert.match(errPayload.error, /--skip-bump/)
  })

  it('keeps --dry-run completely non-mutating', async () => {
    const files = new Map<string, string>([
      [
        'package.json',
        JSON.stringify({ name: '@example/core', version: '1.2.3' }),
      ],
      ['.config/release.json', JSON.stringify({ tag: 'v1.2.3', assets: [] })],
    ])
    let writes = 0
    let commands = 0
    let journalWrites = 0
    const deps: PublishNpmDeps = {
      readText: p => files.get(p)!,
      writeText: () => {
        writes += 1
      },
      run: () => {
        commands += 1
        return ''
      },
      verifyRegistry: async () => false,
      sleep: async () => {},
      log: () => {},
      readJournal: () => undefined,
      writeJournal: () => {
        journalWrites += 1
      },
    }

    const res = await runPublishNpm(
      { dryRun: true, json: true, repo: 'org/repo', ref: 'main' },
      deps,
    )
    assert.equal(res.ok, true)
    assert.equal(res.verdict, 'dry-run')
    assert.equal(res.dryRun, true)
    assert.equal(res.version, '1.2.4')
    assert.equal(res.currentVersion, '1.2.3')
    assert.equal(res.distTag, 'latest')
    assert.equal(writes, 0)
    assert.equal(commands, 0)
    assert.equal(journalWrites, 0)
    assert.equal(JSON.parse(files.get('package.json')!).version, '1.2.3')
    assert.equal(JSON.parse(files.get('.config/release.json')!).tag, 'v1.2.3')
  })

  it('bumps .config/release.json in lockstep and handles 401/2FA pause cleanly with auto-resume', async () => {
    const files = new Map<string, string>([
      [
        'package.json',
        JSON.stringify({ name: '@example/core', version: '0.2.3' }),
      ],
      ['.config/release.json', JSON.stringify({ tag: 'v0.2.3', assets: [] })],
    ])
    let savedJournal: PublishNpmJournal | undefined
    let archivedJournal: PublishNpmJournal | undefined
    let liveOnNpm = false
    let commands: string[] = []

    const deps: PublishNpmDeps = {
      readText: p => files.get(p)!,
      writeText: (p, c) => {
        files.set(p, c)
      },
      run: (cmd, args) => {
        commands.push(`${cmd} ${args.join(' ')}`)
        if (cmd === 'git' && args[0] === 'rev-parse') {
          return 'a'.repeat(40)
        }
        if (cmd === 'git' && args[0] === 'ls-remote') {
          return `${'a'.repeat(40)}\trefs/tags/v0.2.4\n`
        }
        if (cmd === 'gh' && args[0] === 'run' && args[1] === 'list') {
          return JSON.stringify([
            {
              databaseId: 55,
              headSha: 'a'.repeat(40),
              headBranch: 'main',
              status: 'completed',
              conclusion: 'success',
            },
          ])
        }
        if (cmd === 'gh' && args[0] === 'run' && args[1] === 'view') {
          return '+ @example/core@0.2.4 (staged with id 11111111-1111-1111-1111-111111111111)\n'
        }
        if (cmd === 'pnpm' && args[0] === 'stage' && args[1] === 'approve') {
          const err = Object.assign(new Error('Command failed'), {
            stderr: 'ERR_PNPM_STAGE_REGISTRY_ERROR 401 Unauthorized',
          })
          throw err
        }
        return ''
      },
      verifyRegistry: async () => liveOnNpm,
      sleep: async () => {},
      log: () => {},
      readJournal: () => savedJournal,
      writeJournal: j => {
        savedJournal = j
      },
      archiveJournal: j => {
        archivedJournal = j
        savedJournal = undefined
      },
    }

    assert.equal(isStageApprovalAuthError(new Error('401 Unauthorized')), true)
    assert.equal(
      isStageApprovalAuthError(new Error('npm error code ENEEDAUTH')),
      true,
    )
    assert.equal(
      isStageApprovalAuthError(
        new Error('This operation requires a one-time password'),
      ),
      true,
    )
    assert.equal(isStageApprovalAuthError(new Error('ENOENT')), false)

    const paused = await runPublishNpm(
      { dryRun: false, json: true, repo: 'org/repo', ref: 'main' },
      deps,
    )
    assert.equal(paused.ok, true)
    assert.equal(paused.verdict, 'awaiting-approval')
    assert.equal(paused.version, '0.2.4')
    assert.equal(paused.approveCommand, 'pnpm run npm:approve')
    assert.equal(paused.resumeCommand, 'pnpm run publish:npm')
    assert.equal(paused.staged.length, 1)
    assert.equal(JSON.parse(files.get('.config/release.json')!).tag, 'v0.2.4')
    assert.ok(
      commands.some(
        c => c.startsWith('git add ') && c.includes('.config/release.json'),
      ),
    )
    assert.equal(savedJournal?.targetVersion, '0.2.4')
    assert.equal(archivedJournal, undefined)

    // After interactive approval, resume finishes cleanly and archives journal.
    liveOnNpm = true
    commands = []
    const resumed = await runPublishNpm(
      { dryRun: false, json: true, repo: 'org/repo', ref: 'main' },
      deps,
    )
    assert.equal(resumed.ok, true)
    assert.equal(resumed.verdict, 'published')
    assert.equal(archivedJournal?.published, true)
    assert.equal(savedJournal, undefined)
    assert.equal(
      commands.some(c => c.includes('publish-npm.yml')),
      false,
    )
  })

  it('extracts stage IDs and manages journal persistence on disk', () => {
    const stages = extractStageIds(
      '+ @a/b@1.0.0 (staged with id 11111111-1111-1111-1111-111111111111)\n',
    )
    assert.equal(stages.length, 1)

    const dir = mkdtempSync(path.join(tmpdir(), 'vowen-ship-journal-'))
    try {
      const journal: PublishNpmJournal = {
        schemaVersion: 1,
        coordinatorId: '22222222-2222-2222-2222-222222222222',
        repository: 'org/repo',
        ref: 'main',
        distTag: 'latest',
        targetVersion: '1.0.0',
        releaseSha: 'b'.repeat(40),
        published: true,
      }
      writePublishNpmJournal(journal, dir)
      assert.deepEqual(readPublishNpmJournal(dir), journal)
      const archived = archivePublishNpmJournal(journal, dir)
      assert.equal(existsSync(archived), true)
      assert.equal(readPublishNpmJournal(dir), undefined)

      writeFileSync(npmPublishJournalPath(dir), '{bad', 'utf8')
      assert.throws(() => readPublishNpmJournal(dir), /malformed/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
