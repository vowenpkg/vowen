import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL(
    '../../../../.vowen/scripts/patching-findings/cli.mts',
    import.meta.url,
  ),
)

interface CliMockState {
  failLogs: string[]
  stdoutChunks: string[]
  writes: Array<{ data: string; filePath: string }>
}

const MOCK_KEY = Symbol.for('vowen.test.patchingFindingsCliMocks')
const mockState: CliMockState = {
  failLogs: [],
  stdoutChunks: [],
  writes: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:pf-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.patchingFindingsCliMocks')]
          export function getScriptArgs() {
            return []
          }
          export function writeScriptStdout(chunk) {
            state.stdoutChunks.push(String(chunk))
            return true
          }
          export function getScriptLogger() {
            return {
              fail: message => state.failLogs.push(String(message)),
            }
          }
        `,
      }
    }
    if (url === 'mock:pf-mirror-lock') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.patchingFindingsCliMocks')]
          export function writeThroughMirrorLock(filePath, data) {
            state.writes.push({ filePath: String(filePath), data: String(data) })
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/patching-findings/cli.mts')
    ) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:pf-script-output' }
      }
      if (specifier === '../fs/mirror-lock.mts') {
        return { shortCircuit: true, url: 'mock:pf-mirror-lock' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { main } =
  await import('../../../../.vowen/scripts/patching-findings/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.failLogs = []
  mockState.stdoutChunks = []
  mockState.writes = []
}

test('main handles parse-patch and parse-review subcommands', t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pf-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const patchReply = path.join(dir, 'patch.txt')
  writeFileSync(
    patchReply,
    '<patch_diff>--- a/x\n+++ b/x</patch_diff><rationale>fix</rationale>',
  )
  assert.equal(main(['parse-patch', '--from', patchReply]), 0)
  const parsedPatch = JSON.parse(mockState.stdoutChunks.join('')) as {
    rationale: string
    status: string
  }
  assert.equal(parsedPatch.status, 'patched')
  assert.equal(parsedPatch.rationale, 'fix')

  resetMocks()
  const reviewReply = path.join(dir, 'review.txt')
  writeFileSync(
    reviewReply,
    'REVIEW: ACCEPT\nSTYLE_SCORE: 3\nOUT_OF_SCOPE_HUNKS: none\nREASON: ok',
  )
  assert.equal(main(['parse-review', '--from', reviewReply]), 0)
  const parsedReview = JSON.parse(mockState.stdoutChunks.join('')) as {
    review: string
    style_contradiction: boolean
  }
  assert.equal(parsedReview.review, 'ACCEPT')
  assert.equal(parsedReview.style_contradiction, true)
})

test('main handles report subcommand with explicit flags and default flags', t => {
  resetMocks()
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pf-report-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const outcomesPath = path.join(dir, 'outcomes.json')
  writeFileSync(
    outcomesPath,
    JSON.stringify([
      {
        applied: true,
        commit_sha: 'deadbeef',
        file: 'src/a.ts',
        id: 'F-1',
        line: 10,
        rationale: 'fixed',
        review: 'ACCEPT',
        severity: 'HIGH',
        status: 'patched',
        title: 'Bug',
        variants_checked: 'none',
      },
      {
        applied: false,
        id: 'F-2',
        review: 'REJECT',
        review_reason: 'no',
        status: 'patched',
      },
      {
        applied: false,
        id: 'F-3',
        status: 'no_patch',
      },
    ]),
  )

  const outPath = path.join(dir, 'OUT.md')
  assert.equal(
    main([
      'report',
      '--from',
      outcomesPath,
      '--findings',
      'sec/findings.json',
      '--repo',
      '/tmp/repo',
      '--out',
      outPath,
    ]),
    0,
  )
  assert.equal(mockState.writes.length, 1)
  assert.equal(mockState.writes[0]?.filePath, outPath)
  assert.match(
    mockState.writes[0]?.data ?? '',
    /\*\*Input:\*\* sec\/findings\.json · \*\*Repo:\*\* \/tmp\/repo/,
  )
  assert.equal(
    mockState.stdoutChunks.join(''),
    '3 findings → 1 applied, 1 rejected, 1 skipped. Run fix --all / check --all / test before opening the PR.\n',
  )

  resetMocks()
  assert.equal(main(['report', '--from', outcomesPath]), 0)
  assert.equal(mockState.writes[0]?.filePath, './PATCHES.md')
  assert.match(
    mockState.writes[0]?.data ?? '',
    /\*\*Input:\*\* \(unknown\) · \*\*Repo:\*\* \./,
  )
})

test('main fails cleanly on unknown subcommand, missing --from, unreadable file, and bad JSON', t => {
  resetMocks()
  assert.equal(main([]), 1)
  assert.match(mockState.failLogs[0] ?? '', /unknown subcommand \(none\)/)

  resetMocks()
  assert.equal(main(['bogus']), 1)
  assert.match(mockState.failLogs[0] ?? '', /unknown subcommand bogus/)

  resetMocks()
  assert.equal(main(['parse-patch']), 1)
  assert.match(
    mockState.failLogs[0] ?? '',
    /patching-findings engine failed: --from <file> is required/,
  )

  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pf-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetMocks()
  assert.equal(
    main(['parse-review', '--from', path.join(dir, 'missing.txt')]),
    1,
  )
  assert.match(mockState.failLogs[0] ?? '', /patching-findings engine failed:/)

  const badJson = path.join(dir, 'bad.json')
  writeFileSync(badJson, '{not json')
  resetMocks()
  assert.equal(main(['report', '--from', badJson]), 1)
  assert.match(mockState.failLogs[0] ?? '', /patching-findings engine failed:/)
})

test('CLI entrypoint executes --describe --json, --help, and report in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-pf-subproc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const described = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(described.name, 'cli.mts')
  assert.match(described.description, /patching-findings/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/patching-findings\/cli\.mts/,
  )

  const outcomesPath = path.join(dir, 'outcomes.json')
  writeFileSync(
    outcomesPath,
    JSON.stringify([{ applied: true, id: 'F-1', status: 'patched' }]),
  )
  const reportRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, 'report', '--from', outcomesPath],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(reportRun.status, 0, reportRun.stderr)
  assert.match(
    reportRun.stdout,
    /1 findings → 1 applied, 0 rejected, 0 skipped/,
  )
  assert.match(
    readFileSync(path.join(dir, 'PATCHES.md'), 'utf8'),
    /# Security Patches/,
  )
})
