import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import {
  buildNpmPurl,
  compareTrustedPublishers,
  extractProvenance,
  parseTrustDowngradeSpecs,
  runTrustDowngradeCli,
  triageTrustDowngrade,
} from '../../../../packages/check/code-is-law/check-trust-downgrade.mts'
import type { FetchLike } from '../../../../packages/check/code-is-law/check-trust-downgrade.mts'

function makeFetch(handlers: {
  malwareStatus?: number
  malwareBody?: unknown
  npmByVersion?: Record<string, { ok: boolean; body?: unknown }>
}): FetchLike {
  return async input => {
    const url = String(input)
    if (url.includes('purl-api.socket.dev')) {
      const status = handlers.malwareStatus ?? 200
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => handlers.malwareBody,
      }
    }
    const version = decodeURIComponent(url.split('/').at(-1) ?? '')
    const entry = handlers.npmByVersion?.[version]
    if (!entry || !entry.ok) {
      return { ok: false, status: 404, json: async () => ({}) }
    }
    return { ok: true, status: 200, json: async () => entry.body }
  }
}

test('parseTrustDowngradeSpecs and buildNpmPurl handle scoped and unscoped packages', () => {
  const sample = [
    'High-risk trust downgrade for "oxlint-plugin-slimdeer@0.6.8" (possible package takeover)',
    'High-risk trust downgrade for "@scope/pkg@1.2.3+build.1" (possible package takeover)',
    'High-risk trust downgrade for "oxlint-plugin-slimdeer@0.6.8"',
  ].join('\n')
  assert.deepEqual(parseTrustDowngradeSpecs(sample), [
    { name: 'oxlint-plugin-slimdeer', version: '0.6.8' },
    { name: '@scope/pkg', version: '1.2.3+build.1' },
  ])
  assert.equal(
    buildNpmPurl('@scope/pkg', '1.2.3+build.1'),
    'pkg:npm/%40scope/pkg@1.2.3%2Bbuild.1',
  )
})

test('extractProvenance and compareTrustedPublishers distinguish matching, changed, and missing OIDC', () => {
  assert.deepEqual(extractProvenance(null), {})
  const oidcA = extractProvenance({
    _npmUser: {
      name: 'bot',
      trustedPublisher: { id: 'github', oidcConfigId: 'cfg-1' },
    },
    dist: {
      attestations: {
        provenance: { predicateType: 'https://slsa.dev/provenance/v1' },
      },
    },
  })
  const oidcB = extractProvenance({
    _npmUser: {
      trustedPublisher: { id: 'github', oidcConfigId: 'cfg-2' },
    },
  })
  assert.equal(
    compareTrustedPublishers(oidcA, oidcA).sameTrustedPublisher,
    true,
  )
  assert.equal(
    compareTrustedPublishers(oidcA, oidcB).sameTrustedPublisher,
    false,
  )
  assert.equal(compareTrustedPublishers({}, oidcA).sameTrustedPublisher, false)
})

test('triageTrustDowngrade classifies safe, malware, publisher-changed, and unverified cases', async () => {
  const sameOidcMeta = {
    _npmUser: { trustedPublisher: { id: 'github', oidcConfigId: 'cfg-1' } },
  }
  const otherOidcMeta = {
    _npmUser: { trustedPublisher: { id: 'github', oidcConfigId: 'cfg-2' } },
  }

  const safe = await triageTrustDowngrade({
    name: 'oxlint-plugin-slimdeer',
    targetVersion: '0.6.8',
    baselineVersion: '0.6.2',
    fetchImpl: makeFetch({
      malwareBody: {
        results: [
          { status: 'no_known_malware', findings: [], reasonCodes: [] },
        ],
      },
      npmByVersion: {
        '0.6.8': { ok: true, body: sameOidcMeta },
        '0.6.2': { ok: true, body: sameOidcMeta },
      },
    }),
  })
  assert.equal(safe.verdict, 'safe-same-trusted-publisher')

  const safeNoBaseline = await triageTrustDowngrade({
    name: 'oxlint-plugin-slimdeer',
    targetVersion: '0.6.8',
    fetchImpl: makeFetch({
      malwareBody: {
        results: [
          { status: 'no_known_malware', findings: [], reasonCodes: [] },
        ],
      },
      npmByVersion: {
        '0.6.8': { ok: true, body: sameOidcMeta },
      },
    }),
  })
  assert.equal(safeNoBaseline.verdict, 'safe-same-trusted-publisher')

  const changed = await triageTrustDowngrade({
    name: 'oxlint-plugin-slimdeer',
    targetVersion: '0.6.8',
    baselineVersion: '0.6.2',
    fetchImpl: makeFetch({
      malwareBody: {
        results: [
          { status: 'no_known_malware', findings: [], reasonCodes: [] },
        ],
      },
      npmByVersion: {
        '0.6.8': { ok: true, body: otherOidcMeta },
        '0.6.2': { ok: true, body: sameOidcMeta },
      },
    }),
  })
  assert.equal(changed.verdict, 'publisher-changed')

  const malware = await triageTrustDowngrade({
    name: 'evil-pkg',
    targetVersion: '1.0.0',
    fetchImpl: makeFetch({
      malwareBody: {
        results: [
          {
            status: 'confirmed_malware',
            findings: [{ code: 'reviewed_malware' }],
            reasonCodes: [],
          },
        ],
      },
      npmByVersion: { '1.0.0': { ok: true, body: sameOidcMeta } },
    }),
  })
  assert.equal(malware.verdict, 'malware-detected')

  const httpErr = await triageTrustDowngrade({
    name: 'err-pkg',
    targetVersion: '1.0.0',
    fetchImpl: makeFetch({ malwareStatus: 503 }),
  })
  assert.equal(httpErr.verdict, 'unverified')
  assert.deepEqual(httpErr.malware.reasonCodes, ['http_503'])

  const malformed = await triageTrustDowngrade({
    name: 'bad-json',
    targetVersion: '1.0.0',
    fetchImpl: makeFetch({ malwareBody: {} }),
  })
  assert.equal(malformed.verdict, 'unverified')
  assert.deepEqual(malformed.malware.reasonCodes, ['malformed_response'])

  const malformedV1 = await triageTrustDowngrade({
    name: 'bad-v1',
    targetVersion: '1.0.0',
    malwareUrl: 'https://purl-api.socket.dev/v1/packages/malware/checks',
    fetchImpl: makeFetch({ malwareBody: { results: [{}] } }),
  })
  assert.equal(malformedV1.verdict, 'unverified')

  const batchClean = await triageTrustDowngrade({
    name: 'oxlint-plugin-slimdeer',
    targetVersion: '0.6.8',
    fetchImpl: async input => {
      if (String(input).includes('purl-api.socket.dev')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          text: async () =>
            `${JSON.stringify({ alerts: [{ type: 'envVars', action: 'ignore' }] })}\n`,
        }
      }
      return { ok: true, status: 200, json: async () => sameOidcMeta }
    },
  })
  assert.equal(batchClean.verdict, 'safe-same-trusted-publisher')

  const batchBlocked = await triageTrustDowngrade({
    name: 'evil-batch',
    targetVersion: '1.0.0',
    fetchImpl: async input => {
      if (String(input).includes('purl-api.socket.dev')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          text: async () =>
            JSON.stringify({ alerts: [{ type: 'malware', action: 'error' }] }),
        }
      }
      return { ok: true, status: 200, json: async () => sameOidcMeta }
    },
  })
  assert.equal(batchBlocked.verdict, 'malware-detected')

  for (const rawText of ['not-json', 'null']) {
    const badText = await triageTrustDowngrade({
      name: 'bad-raw',
      targetVersion: '1.0.0',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => rawText,
      }),
    })
    assert.equal(badText.verdict, 'unverified')
  }

  const cliDescribe = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-trust-downgrade.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(cliDescribe.status, 0)

  assert.equal(await runTrustDowngradeCli([]), 1)
  assert.equal(
    await runTrustDowngradeCli(
      [
        '--package',
        'oxlint-plugin-slimdeer',
        '--version',
        '0.6.8',
        '--baseline',
        '0.6.7',
        '--json',
      ],
      makeFetch({
        malwareBody: {
          results: [{ status: 'no_known_malware' }],
        },
        npmByVersion: {
          '0.6.8': { ok: true, body: sameOidcMeta },
          '0.6.7': { ok: true, body: sameOidcMeta },
        },
      }),
    ),
    0,
  )
  assert.equal(
    await runTrustDowngradeCli(
      ['--package', 'evil-pkg', '--version', '1.0.0'],
      makeFetch({
        malwareBody: {
          results: [
            {
              status: 'confirmed_malware',
              findings: [{ code: 'reviewed_malware' }],
              reasonCodes: [],
            },
          ],
        },
      }),
    ),
    1,
  )
})
