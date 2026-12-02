import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { isTagNewer } from '../../../../packages/check/codify/law-upstream-audit.mts'
import {
  LAW_UPSTREAM_REGISTRY,
  auditLawUpstreams,
  checkLawUpstreamRegistry,
  extractLawUpstreamAnnotations,
  runLawUpstreamRegistryCli,
} from '../../../../packages/check/codify/law-upstream-registry.mts'
import type { LawUpstreamMetadata } from '../../../../packages/check/codify/law-upstream-registry.mts'

test('checkLawUpstreamRegistry validates live repository entries and inline @law-upstream annotations', async () => {
  assert.ok(LAW_UPSTREAM_REGISTRY.length >= 4)
  const summary = checkLawUpstreamRegistry()
  assert.equal(summary.ok, true, JSON.stringify(summary.violations))
  assert.equal(summary.checkedEntries, LAW_UPSTREAM_REGISTRY.length)
  assert.ok(summary.inlineAnnotations >= 4)
  assert.equal(await runLawUpstreamRegistryCli(['--json']), 0)
})

test('extractLawUpstreamAnnotations and checkLawUpstreamRegistry detect malformed and invalid entries', () => {
  const badInline = extractLawUpstreamAnnotations(
    'packages/check/codify/fake.mts',
    [
      '// @law-upstream {not-json}',
      '// @law-upstream {"lawId":"incomplete"}',
      '// @law-upstream {"lawId":"good","repo":"org/repo","issue":42,"checkedTag":"v1.0.0","sourceUrl":"https://github.com/org/repo/issues/42"}',
    ].join('\n'),
  )
  assert.equal(badInline.entries.length, 1)
  assert.equal(badInline.violations.length, 2)

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-upstream-reg-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(path.join(root, 'src/exists.mts'), 'export const x = 1\n')
    const invalidEntries: LawUpstreamMetadata[] = [
      {
        lawId: 'bad-law',
        file: 'src/missing.mts',
        repo: 'not-a-slug',
        issue: 1,
        kind: 'issue',
        checkedTag: '',
        sourceUrl: 'http://insecure.example.com/issue/1',
        summary: 'bad',
        expiresWhen: 'never',
      },
    ]
    const res = checkLawUpstreamRegistry(root, invalidEntries)
    assert.equal(res.ok, false)
    const rules = new Set(res.violations.map(v => v.rule))
    assert.equal(rules.has('law-upstream-missing-file'), true)
    assert.equal(rules.has('law-upstream-invalid-repo'), true)
    assert.equal(rules.has('law-upstream-invalid-url'), true)
    assert.equal(rules.has('law-upstream-invalid-tag'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('auditLawUpstreams classifies active, needs-recheck, potentially-expired, and fetch-error states', async () => {
  const fixtures: LawUpstreamMetadata[] = [
    {
      lawId: 'law-active',
      file: 'a.mts',
      repo: 'org/alpha',
      issue: 10,
      kind: 'issue',
      checkedTag: 'v1.5.0',
      sourceUrl: 'https://github.com/org/alpha/issues/10',
      summary: 'active',
      expiresWhen: 'closed',
    },
    {
      lawId: 'law-recheck',
      file: 'b.mts',
      repo: 'org/beta',
      issue: 20,
      kind: 'issue',
      checkedTag: 'v1.5.0',
      sourceUrl: 'https://github.com/org/beta/issues/20',
      summary: 'recheck',
      expiresWhen: 'closed',
    },
    {
      lawId: 'law-expired',
      file: 'c.mts',
      repo: 'org/gamma',
      issue: 30,
      kind: 'issue',
      checkedTag: 'v1.5.0',
      sourceUrl: 'https://github.com/org/gamma/issues/30',
      summary: 'expired',
      expiresWhen: 'closed',
    },
    {
      lawId: 'law-offline',
      file: 'd.mts',
      repo: 'org/delta',
      issue: 40,
      kind: 'issue',
      checkedTag: 'v1.0.0',
      sourceUrl: 'https://github.com/org/delta/issues/40',
      summary: 'offline',
      expiresWhen: 'closed',
    },
  ]

  const audit = await auditLawUpstreams(process.cwd(), {
    entries: fixtures,
    fetchJson: async url => {
      if (url.includes('org/alpha/releases/latest')) {
        return { ok: true, status: 200, data: { tag_name: 'v1.5.0' } }
      }
      if (url.includes('org/alpha/issues/10')) {
        return { ok: true, status: 200, data: { state: 'open' } }
      }
      if (url.includes('org/beta/releases/latest')) {
        return { ok: true, status: 200, data: { tag_name: 'v1.6.0' } }
      }
      if (url.includes('org/beta/issues/20')) {
        return { ok: true, status: 200, data: { state: 'open' } }
      }
      if (url.includes('org/gamma/releases/latest')) {
        return { ok: true, status: 200, data: { tag_name: 'v1.6.0' } }
      }
      if (url.includes('org/gamma/issues/30')) {
        return { ok: true, status: 200, data: { state: 'closed' } }
      }
      return { ok: false, status: 503, error: 'HTTP 503' }
    },
  })

  assert.equal(audit.ok, false)
  assert.equal(audit.auditedCount, 4)
  assert.equal(audit.expiredCount, 1)
  assert.equal(audit.recheckCount, 1)
  assert.equal(audit.errorCount, 1)

  const byId = new Map(audit.results.map(r => [r.lawId, r]))
  assert.equal(byId.get('law-active')?.status, 'active')
  assert.equal(byId.get('law-recheck')?.status, 'needs-recheck')
  assert.equal(byId.get('law-expired')?.status, 'potentially-expired')
  assert.equal(byId.get('law-offline')?.status, 'fetch-error')
})

test('auditLawUpstreams falls back to /tags on 404 releases, compares prereleases, and registry catches duplicate IDs and inline drift', async () => {
  const audit = await auditLawUpstreams(process.cwd(), {
    entries: [
      {
        lawId: 'tag-only-law',
        file: 'a.mts',
        repo: 'org/tagonly',
        issue: 'advisory-1',
        kind: 'advisory',
        checkedTag: 'v1.5.0-rc.1',
        sourceUrl: 'https://github.com/org/tagonly',
        summary: 'tag only',
        expiresWhen: 'v1.5.0',
      },
    ],
    fetchJson: async url => {
      if (url.includes('/releases/latest')) {
        return { ok: false, status: 404, error: 'HTTP 404' }
      }
      if (url.includes('/tags?per_page=1')) {
        return { ok: true, status: 200, data: [{ name: 'v1.5.0' }] }
      }
      return { ok: false, status: 404, error: 'HTTP 404' }
    },
  })
  assert.equal(audit.ok, true)
  assert.equal(audit.recheckCount, 1)
  assert.equal(audit.results[0]!.latestTag, 'v1.5.0')
  assert.equal(audit.results[0]!.status, 'needs-recheck')

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-upstream-drift-'))
  try {
    mkdirSync(path.join(root, 'src'), { recursive: true })
    writeFileSync(
      path.join(root, 'src/law.mts'),
      '// @law-upstream {"lawId":"dup-law","repo":"org/repo","issue":1,"checkedTag":"v1.0.0","sourceUrl":"https://github.com/org/repo/issues/1"}\n',
    )
    const entry: LawUpstreamMetadata = {
      lawId: 'dup-law',
      file: 'src/law.mts',
      repo: 'org/repo',
      issue: 1,
      kind: 'issue',
      checkedTag: 'v2.0.0',
      sourceUrl: 'https://github.com/org/repo/issues/1',
      summary: 'drift test',
      expiresWhen: 'fixed',
    }
    const check = checkLawUpstreamRegistry(root, [entry, entry])
    assert.equal(check.ok, false)
    const rules = new Set(check.violations.map(v => v.rule))
    assert.equal(rules.has('law-upstream-duplicate-id'), true)
    assert.equal(rules.has('law-upstream-metadata-drift'), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('isTagNewer orders semver cores and prereleases and rolldown-output-hygiene tracks v8.14.1 as active', async () => {
  assert.equal(isTagNewer('v8.14.1', 'v8.14.1'), false)
  assert.equal(isTagNewer('v8.14.1', 'v7.0.0'), true)
  assert.equal(isTagNewer('v1.5.0', 'v1.5.0-rc.1'), true)
  assert.equal(isTagNewer('v1.5.0-rc.1', 'v1.5.0'), false)
  assert.equal(isTagNewer('v1.5.0-rc.2', 'v1.5.0-rc.1'), true)
  assert.equal(isTagNewer('v1.5.0-beta.10', 'v1.5.0-beta.2'), true)
  assert.equal(isTagNewer('v1.5.0-rc.1', 'v1.5.0-rc.2'), false)
  assert.equal(isTagNewer('1.5.0', 'v1.5.0'), false)

  const undiciEntry = LAW_UPSTREAM_REGISTRY.find(
    e => e.lawId === 'rolldown-output-hygiene',
  )
  assert.equal(undiciEntry?.checkedTag, 'v8.14.1')
  const audit = await auditLawUpstreams(process.cwd(), {
    entries: undiciEntry ? [undiciEntry] : [],
    fetchJson: async url => {
      if (url.includes('nodejs/undici/releases/latest')) {
        return { ok: true, status: 200, data: { tag_name: 'v8.14.1' } }
      }
      if (url.includes('nodejs/undici/issues/6366')) {
        return { ok: true, status: 200, data: { state: 'closed' } }
      }
      return { ok: false, status: 404, error: 'HTTP 404' }
    },
  })
  assert.equal(audit.ok, true)
  assert.equal(audit.recheckCount, 0)
  assert.equal(audit.results[0]?.status, 'active')
})
