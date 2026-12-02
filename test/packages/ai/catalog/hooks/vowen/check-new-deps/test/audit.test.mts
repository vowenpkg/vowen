import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, test } from 'node:test'

import {
  appendAuditRecords,
  buildAuditRecords,
  deriveSessionId,
  recordCheckOutcome,
} from '../../../../../../../../packages/ai/catalog/hooks/vowen/check-new-deps/audit.mts'
import type { BatchOutcome, Dep } from '../../../../../../../../packages/ai/catalog/hooks/vowen/check-new-deps/types.mts'

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })),
  )
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'vowen-check-new-deps-'))
  tempDirs.push(dir)
  return dir
}

function outcome(overrides: Partial<BatchOutcome> = {}): BatchOutcome {
  return {
    blocked: [],
    ok: new Set(),
    unknown: new Set(),
    ...overrides,
  }
}

test('deriveSessionId prefers the session id and parses transcript names', () => {
  assert.equal(
    deriveSessionId({ tool_name: 'Edit', session_id: 'session-1' }),
    'session-1',
  )
  assert.equal(
    deriveSessionId({ tool_name: 'Edit', transcript_path: '/tmp/abc.jsonl' }),
    'abc',
  )
  assert.equal(
    deriveSessionId({
      tool_name: 'Edit',
      transcript_path: '/tmp/no-extension',
    }),
    'no-extension',
  )
  assert.equal(deriveSessionId({ tool_name: 'Edit' }), undefined)
})

test('buildAuditRecords separates blocked, clean, and unknown results', () => {
  const deps: Dep[] = [
    { type: 'npm', name: 'bad', version: '1.0.0' },
    { type: 'npm', name: 'good', version: '1.0.0' },
    { type: 'pypi', name: 'unavailable' },
  ]
  const records = buildAuditRecords(
    { tool_name: 'Edit', session_id: 'session-1' },
    deps,
    outcome({
      blocked: [
        {
          purl: 'pkg:npm/bad@1.0.0',
          blocked: true,
          reason: 'reviewed_malware',
        },
      ],
      ok: new Set(['pkg:npm/good@1.0.0']),
    }),
  )

  assert.deepEqual(
    records.map(record => record.verdict),
    ['block', 'allow', 'unknown'],
  )
  assert.equal(records[0]?.reason, 'reviewed_malware')
  assert.equal(records[0]?.session, 'session-1')
  assert.ok(records.every(record => record.repo.length > 0))
})

test('appendAuditRecords writes JSONL with private file permissions', async () => {
  const filePath = path.join(await tempDir(), 'audit', 'checks.jsonl')
  const record = {
    ts: 1,
    repo: 'fixture',
    type: 'npm',
    name: 'safe',
    verdict: 'allow' as const,
  }

  await appendAuditRecords([record], filePath)

  assert.deepEqual(
    JSON.parse((await readFile(filePath, 'utf8')).trim()),
    record,
  )
  assert.equal((await stat(filePath)).mode & 0o777, 0o600)
})

test('appendAuditRecords leaves the filesystem untouched for empty input', async () => {
  const filePath = path.join(await tempDir(), 'absent', 'checks.jsonl')

  await appendAuditRecords([], filePath)

  await assert.rejects(readFile(filePath), { code: 'ENOENT' })
})

test('recordCheckOutcome writes complete audit records to its requested path', async () => {
  const filePath = path.join(await tempDir(), 'audit.jsonl')
  const deps: Dep[] = [{ type: 'npm', name: 'safe', version: '2.0.0' }]

  await recordCheckOutcome(
    { tool_name: 'Write', session_id: 'session-2' },
    deps,
    outcome({ ok: new Set(['pkg:npm/safe@2.0.0']) }),
    filePath,
  )

  const [line] = (await readFile(filePath, 'utf8')).trim().split('\n')
  assert.equal(JSON.parse(line!).verdict, 'allow')
})
