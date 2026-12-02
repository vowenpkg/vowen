import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'

const PRE_PUSH_PATH = path.resolve(
  import.meta.dirname,
  '../../../../../../template/base/universal/.git-hooks/vowen/pre-push.mts',
)

interface MockScenario {
  tagError?: string
  releaseTagCreationOnly?: boolean
  submoduleErrors?: number
  genesisOk?: boolean
  genesisThrows?: string
  prCommitError?: string
  computeRangeNull?: boolean
  revListStatus?: number
  commitMessageErrors?: number
  signatureErrors?: number
  fileScanErrors?: number
  soakErrors?: number
  durableBackup?: boolean
  dispatchDriftErrors?: number
  typeCheckErrors?: number
  squashHistory?: boolean
}

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pre-push-'))
after(() => rmSync(tempDir, { recursive: true, force: true }))

const loaderPath = path.join(tempDir, 'mock-loader.mjs')
writeFileSync(
  loaderPath,
  `import { registerHooks } from 'node:module'

const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')

const MOCKS = new Map([
  ['../_shared/runtime.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function spawnSync() {
      return { status: cfg.revListStatus ?? 0 }
    }
    export function errorMessage(e) {
      return e instanceof Error ? e.message : String(e)
    }
    export function getDefaultLogger() {
      return {
        fail: msg => console.error('FAIL:' + msg),
        error: msg => console.error('ERROR:' + msg),
        warn: msg => console.error('WARN:' + msg),
        info: msg => console.error('INFO:' + msg),
      }
    }
  \`],
  ['../_shared/util.mts', \`
    export function splitLines(s) {
      return s ? s.split(/\\\\r?\\\\n/) : []
    }
  \`],
  ['../_shared/check-output.mts', \`
    export function debugCheck(msg) {
      console.error('DEBUG:' + msg)
    }
  \`],
  ['../_shared/push/commit-messages.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function scanCommitMessages() {
      return cfg.commitMessageErrors ?? 0
    }
  \`],
  ['../_shared/push/file-scan.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function scanFilesInRange() {
      return cfg.fileScanErrors ?? 0
    }
  \`],
  ['../_shared/push/range.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function computeRange(_remote, _localRef, localSha, remoteSha) {
      if (cfg.computeRangeNull) return undefined
      return localSha + '..' + remoteSha
    }
  \`],
  ['../_shared/push/repo-gates.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function checkSubmodules() { return cfg.submoduleErrors ?? 0 }
    export function scanDispatchDrift() { return cfg.dispatchDriftErrors ?? 0 }
    export function scanSoakAnnotations() { return cfg.soakErrors ?? 0 }
    export function scanTypeCheck() { return cfg.typeCheckErrors ?? 0 }
  \`],
  ['../_shared/push/signatures.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function scanSignedCommits() { return cfg.signatureErrors ?? 0 }
  \`],
  ['../_shared/push/durable-ref.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function isDurableBackupPush() { return Boolean(cfg.durableBackup) }
  \`],
  ['../_shared/push/release-ledger.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export async function verifyReleaseLedgerGenesisPush() {
      if (cfg.genesisThrows) throw new Error(cfg.genesisThrows)
      return Boolean(cfg.genesisOk)
    }
  \`],
  ['../_shared/push/squash-history.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function isSquashHistoryRepo() { return Boolean(cfg.squashHistory) }
  \`],
  ['../_shared/push/pr-commit-count.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function checkPrCommitCount() { return cfg.prCommitError }
  \`],
  ['../_shared/push/release-tag-push.mts', \`
    const cfg = JSON.parse(process.env.VOWEN_PRE_PUSH_MOCK_JSON || '{}')
    export function parsePushRefUpdates(lines) { return lines }
    export function releaseTagMutationError() { return cfg.tagError }
    export function isReleaseTagCreationOnly() { return Boolean(cfg.releaseTagCreationOnly) }
  \`],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      MOCKS.has(specifier) &&
      context.parentURL?.includes('/template/base/universal/.git-hooks/vowen/pre-push.mts')
    ) {
      return { shortCircuit: true, url: 'mock:' + specifier }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith('mock:')) {
      const key = url.slice(5)
      const source = MOCKS.get(key)
      if (source !== undefined) {
        return { shortCircuit: true, format: 'module', source }
      }
    }
    return nextLoad(url, context)
  },
})
`,
)

function runPrePush(
  scenario: MockScenario,
  stdin: string,
  args: string[] = ['origin', 'https://example.invalid/repo.git'],
): { exitCode: number; logs: string[] } {
  const res = spawnSync(
    process.execPath,
    ['--import', loaderPath, PRE_PUSH_PATH, ...args],
    {
      cwd: tempDir,
      encoding: 'utf8',
      input: stdin,
      env: {
        ...process.env,
        VOWEN_PRE_PUSH_MOCK_JSON: JSON.stringify(scenario),
      },
    },
  )
  assert.equal(res.error, undefined)
  assert.equal(typeof res.status, 'number')
  const logs = (res.stderr ?? '').split(/\r?\n/).filter(line => line.length > 0)
  return { exitCode: res.status, logs }
}

describe('pre-push hook', () => {
  it('blocks release tag mutations and allows release-tag-creation-only pushes', () => {
    const blocked = runPrePush(
      { tagError: 'Cannot delete release tag' },
      'refs/tags/v1.0.0 0000 refs/tags/v1.0.0 1111\n',
    )
    assert.equal(blocked.exitCode, 1)
    assert.ok(blocked.logs.includes('FAIL:Cannot delete release tag'))

    const tagOnly = runPrePush(
      { releaseTagCreationOnly: true },
      'refs/tags/v1.0.0 1111 refs/tags/v1.0.0 0000\n',
    )
    assert.equal(tagOnly.exitCode, 0)
  })

  it('stops on submodule errors and accepts release-ledger genesis pushes', () => {
    const subErr = runPrePush({ submoduleErrors: 1 }, '')
    assert.equal(subErr.exitCode, 1)

    const genesis = runPrePush({ genesisOk: true }, '', [])
    assert.equal(genesis.exitCode, 0)
  })

  it('skips malformed lines, tag refs with empty range, and exits 1 on invalid commit range', () => {
    const skipped = runPrePush(
      { computeRangeNull: true },
      [
        'malformed-only-one-token',
        'refs/tags/v1.0.0 aaa111 refs/tags/v1.0.0 000000',
      ].join('\n'),
    )
    assert.equal(skipped.exitCode, 0)
    assert.ok(skipped.logs.includes('DEBUG:All mandatory validation passed!'))

    const badRange = runPrePush(
      { revListStatus: 128 },
      'refs/heads/feat aaa111 refs/heads/feat bbb222\n',
    )
    assert.equal(badRange.exitCode, 1)
    assert.ok(
      badRange.logs.includes('FAIL:Invalid commit range: aaa111..bbb222'),
    )
  })

  it('handles durable backup pushes with and without safety findings', () => {
    const cleanBackup = runPrePush(
      { durableBackup: true },
      'refs/heads/feat aaa111 refs/backups/wip bbb222\n',
    )
    assert.equal(cleanBackup.exitCode, 0)
    assert.ok(
      cleanBackup.logs.some(l =>
        l.includes(
          'WARN:Durable backup (refs/backups/wip): safety scans only, quality gates skipped.',
        ),
      ),
    )

    const unsafeBackup = runPrePush(
      {
        durableBackup: true,
        prCommitError: 'PR has too many commits',
        commitMessageErrors: 1,
      },
      'refs/heads/feat aaa111 refs/backups/wip bbb222\n',
    )
    assert.equal(unsafeBackup.exitCode, 1)
    assert.ok(unsafeBackup.logs.includes('FAIL:PR has too many commits'))
    assert.ok(
      unsafeBackup.logs.includes('FAIL:Backup push blocked by a SAFETY scan.'),
    )
  })

  it('blocks failing quality gates with and without squash-history guidance and passes when clean', () => {
    const standardBlocked = runPrePush(
      { typeCheckErrors: 1, squashHistory: false },
      'refs/heads/main aaa111 refs/heads/main bbb222\n',
    )
    assert.equal(standardBlocked.exitCode, 1)
    assert.ok(
      standardBlocked.logs.includes(
        'FAIL:Push blocked by mandatory validation!',
      ),
    )
    assert.equal(
      standardBlocked.logs.some(l => l.includes('squash-history repo:')),
      false,
    )

    const squashBlocked = runPrePush(
      { dispatchDriftErrors: 1, squashHistory: true },
      'refs/heads/main aaa111 refs/heads/main bbb222\n',
    )
    assert.equal(squashBlocked.exitCode, 1)
    assert.ok(squashBlocked.logs.some(l => l.includes('squash-history repo:')))

    const cleanPush = runPrePush(
      {},
      'refs/heads/main aaa111 refs/heads/main bbb222\n',
      ['upstream', 'https://example.invalid/upstream.git'],
    )
    assert.equal(cleanPush.exitCode, 0)
    assert.ok(cleanPush.logs.includes('DEBUG:All mandatory validation passed!'))
  })

  it('catches unexpected errors in main and exits 1', () => {
    const crashed = runPrePush({ genesisThrows: 'unexpected failure' }, '')
    assert.equal(crashed.exitCode, 1)
    assert.ok(crashed.logs.includes('ERROR:pre-push: unexpected failure'))
  })
})
