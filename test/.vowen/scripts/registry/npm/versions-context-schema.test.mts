import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Value } from '@sinclair/typebox/value'

import {
  NPM_VERSION_LIFECYCLES,
  VERSIONS_CONTEXT_OBSERVATION,
  VersionsContextSchema,
  VersionsPackumentSchema,
  VersionsRowSchema,
  collectVersionsRows,
  hasStagedCopy,
  mergeVersionStatuses,
  normalizeVersionStatus,
  parseStagedVersionLinks,
  pendingVersions,
  stagedPackagesFilterUrl,
  versionStatusesFromContext,
  versionsTabUrl,
} from '../../../../../.vowen/scripts/registry/npm/versions-context-schema.mts'
import type {
  VersionStatusRow,
  VersionsContext,
} from '../../../../../.vowen/scripts/registry/npm/versions-context-schema.mts'

describe('versions-context-schema constants and schemas', () => {
  it('exposes observation metadata and lifecycle vocabulary', () => {
    assert.match(VERSIONS_CONTEXT_OBSERVATION, /^unobserved:/u)
    assert.deepEqual(NPM_VERSION_LIFECYCLES, [
      'blocked',
      'deleted',
      'published',
      'staged',
      'validating',
    ])
  })

  it('validates VersionsRowSchema with minimal, full, and invalid payloads', () => {
    assert.equal(Value.Check(VersionsRowSchema, {}), true)
    assert.equal(
      Value.Check(VersionsRowSchema, {
        date: null,
        downloads: '1,234',
        extra: true,
        stageId: 'stg-1',
        status: 'staged',
        version: '1.0.0',
        versionStatus: 'Staged',
      }),
      true,
    )
    assert.equal(
      Value.Check(VersionsRowSchema, {
        date: '2026-01-01T00:00:00Z',
        downloads: 42,
      }),
      true,
    )
    assert.equal(Value.Check(VersionsRowSchema, { version: 123 }), false)
  })

  it('validates VersionsPackumentSchema and VersionsContextSchema', () => {
    assert.equal(Value.Check(VersionsPackumentSchema, {}), true)
    assert.equal(
      Value.Check(VersionsPackumentSchema, {
        distTags: { latest: '1.0.0', staged: '1.1.0' },
        extraField: 'kept',
        name: '@scope/pkg',
        time: { '1.0.0': '2026-01-01T00:00:00Z' },
        versions: [{ status: 'published', version: '1.0.0' }],
      }),
      true,
    )
    assert.equal(
      Value.Check(VersionsPackumentSchema, {
        versions: { '1.0.0': { status: 'published' } },
      }),
      true,
    )
    assert.equal(
      Value.Check(VersionsPackumentSchema, { distTags: { latest: 100 } }),
      false,
    )

    assert.equal(Value.Check(VersionsContextSchema, {}), true)
    assert.equal(
      Value.Check(VersionsContextSchema, {
        'dist-tags': { latest: '1.0.0' },
        extra: 1,
        package: '@scope/pkg',
        packageVersion: { version: '1.0.0' },
        packument: {
          name: '@scope/pkg',
          versions: [{ version: '1.0.0' }],
        },
        stagedPublishingEnabled: true,
        versions: { '1.1.0': { status: 'staged' } },
      }),
      true,
    )
    assert.equal(
      Value.Check(VersionsContextSchema, { stagedPublishingEnabled: 'yes' }),
      false,
    )
  })
})

describe('versions-context-schema URL builders and normalization', () => {
  it('builds versionsTabUrl and stagedPackagesFilterUrl with proper encoding', () => {
    assert.equal(
      versionsTabUrl('vowen'),
      'https://www.npmjs.com/package/vowen?activeTab=versions',
    )
    assert.equal(
      versionsTabUrl('@scope/my pkg'),
      'https://www.npmjs.com/package/@scope/my%20pkg?activeTab=versions',
    )

    assert.equal(
      stagedPackagesFilterUrl({
        packageName: '@scope/my-pkg',
        scope: 'my org',
        version: '1.2.3-beta.1+build',
      }),
      'https://www.npmjs.com/settings/my%20org/staged-packages?filterPackage=%40scope%2Fmy-pkg&filterVersion=1.2.3-beta.1%2Bbuild',
    )
  })

  it('normalizes known lifecycle statuses and returns undefined for empty or unknown values', () => {
    assert.equal(normalizeVersionStatus(undefined), undefined)
    assert.equal(normalizeVersionStatus(''), undefined)
    assert.equal(normalizeVersionStatus('Staged'), 'staged')
    assert.equal(normalizeVersionStatus(' STAGED! '), 'staged')
    assert.equal(normalizeVersionStatus('Validating...'), 'validating')
    assert.equal(normalizeVersionStatus('BLOCKED'), 'blocked')
    assert.equal(normalizeVersionStatus('deleted'), 'deleted')
    assert.equal(normalizeVersionStatus('Published'), 'published')
    assert.equal(normalizeVersionStatus('pending-review'), undefined)
    assert.equal(normalizeVersionStatus('12345'), undefined)
  })
})

describe('versions-context-schema row collection and extraction', () => {
  it('collects rows from array and record shapes, letting top-level versions win', () => {
    const context = {
      packument: {
        versions: [
          null,
          'invalid',
          { version: '' },
          { status: 'published', version: '1.0.0' },
          { status: 'validating', version: '1.1.0' },
        ],
      },
      versions: {
        '': { status: 'ignored' },
        '1.1.0': { status: 'staged', stageId: 'top-110' },
        '1.2.0': 'non-object-value',
      },
    } as unknown as VersionsContext

    assert.deepEqual(collectVersionsRows(context), [
      { status: 'published', version: '1.0.0' },
      { stageId: 'top-110', status: 'staged', version: '1.1.0' },
      { version: '1.2.0' },
    ])
  })

  it('handles array top-level versions, record packument versions, and non-object inputs', () => {
    const context = {
      packument: {
        versions: {
          '0.9.0': null,
        },
      },
      versions: [{ version: '1.0.0' }, { noVersion: true }],
    } as unknown as VersionsContext

    assert.deepEqual(collectVersionsRows(context), [
      { version: '0.9.0' },
      { version: '1.0.0' },
    ])

    assert.deepEqual(
      collectVersionsRows({
        packument: { versions: 42 as unknown as Record<string, unknown> },
        versions: 'nope' as unknown as Record<string, unknown>,
      }),
      [],
    )
  })

  it('extracts versionStatusesFromContext with status, versionStatus, and staged dist-tag fallback', () => {
    assert.deepEqual(versionStatusesFromContext({}), [])

    const fromPackumentTag = versionStatusesFromContext({
      packument: {
        distTags: { staged: '2.0.0' },
        versions: [
          {
            stageId: 'stg-1',
            status: 'Published',
            version: '1.0.0',
          },
          {
            version: '1.5.0',
            versionStatus: 'Validating',
          },
          {
            status: 'Queued-Custom',
            version: '2.0.0',
          },
          {
            status: 'Unknown-State',
            version: '3.0.0',
          },
        ],
      },
    })

    assert.deepEqual(fromPackumentTag, [
      {
        source: 'payload',
        stageId: 'stg-1',
        status: 'published',
        statusText: 'Published',
        version: '1.0.0',
      },
      {
        source: 'payload',
        stageId: undefined,
        status: 'validating',
        statusText: 'Validating',
        version: '1.5.0',
      },
      {
        source: 'payload',
        stageId: undefined,
        status: 'staged',
        statusText: 'Queued-Custom',
        version: '2.0.0',
      },
      {
        source: 'payload',
        stageId: undefined,
        status: undefined,
        statusText: 'Unknown-State',
        version: '3.0.0',
      },
    ])

    const fromRootDistTag = versionStatusesFromContext({
      'dist-tags': { staged: '2.1.0' },
      versions: [{ version: '2.1.0' }],
    })
    assert.deepEqual(fromRootDistTag, [
      {
        source: 'payload',
        stageId: undefined,
        status: 'staged',
        statusText: undefined,
        version: '2.1.0',
      },
    ])
  })
})

describe('versions-context-schema markup parsing, merging, and filtering', () => {
  it('parses staged version links in both query orders with decoding and deduplication', () => {
    assert.deepEqual(parseStagedVersionLinks(''), [])

    const html = [
      '<a href="/settings/org/staged-packages?filterPackage=%40org%2Fpkg&filterVersion=1.0.0-alpha%2B1">Staged</a>',
      '<a href="/settings/org/staged-packages?filterPackage=%40org%2Fpkg&amp;filterVersion=1.0.0-alpha%2B1">Dup</a>',
      '<a href="/settings/org/staged-packages?FILTERVERSION=2.0.0&amp;FILTERPACKAGE=%40org%2Fpkg">Reversed</a>',
      '<a href="/settings/org/staged-packages?filterVersion=%E0%A4%A&filterPackage=pkg">BadEncode</a>',
    ].join('\n')

    assert.deepEqual(parseStagedVersionLinks(html), [
      { source: 'markup', status: 'staged', version: '1.0.0-alpha+1' },
      { source: 'markup', status: 'staged', version: '2.0.0' },
      { source: 'markup', status: 'staged', version: '%E0%A4%A' },
    ])
  })

  it('detects staged explanatory copy markers', () => {
    assert.equal(hasStagedCopy(''), false)
    assert.equal(hasStagedCopy('<p>Nothing special here</p>'), false)
    assert.equal(
      hasStagedCopy(
        '<div>Maintainer approval is required before publish</div>',
      ),
      true,
    )
    assert.equal(hasStagedCopy('<a>Review it in Staged Packages</a>'), true)
  })

  it('merges payload and markup rows with markup winning and sorts by version', () => {
    const payloadRows: VersionStatusRow[] = [
      {
        source: 'payload',
        stageId: 'stg-2',
        status: 'validating',
        statusText: 'Validating',
        version: '2.0.0',
      },
      {
        source: 'payload',
        status: 'published',
        version: '1.0.0',
      },
      {
        source: 'payload',
        stageId: 'stg-3',
        status: 'blocked',
        statusText: 'Blocked',
        version: '3.0.0',
      },
    ]
    const markupRows: VersionStatusRow[] = [
      {
        source: 'markup',
        stageId: 'markup-stg-3',
        status: 'staged',
        statusText: 'Staged pill',
        version: '3.0.0',
      },
      {
        source: 'markup',
        status: 'staged',
        version: '2.0.0',
      },
      {
        source: 'markup',
        status: 'staged',
        version: '0.5.0',
      },
    ]

    assert.deepEqual(mergeVersionStatuses(payloadRows, markupRows), [
      {
        source: 'markup',
        stageId: undefined,
        status: 'staged',
        statusText: undefined,
        version: '0.5.0',
      },
      {
        source: 'payload',
        status: 'published',
        version: '1.0.0',
      },
      {
        source: 'markup',
        stageId: 'stg-2',
        status: 'staged',
        statusText: 'Validating',
        version: '2.0.0',
      },
      {
        source: 'markup',
        stageId: 'markup-stg-3',
        status: 'staged',
        statusText: 'Staged pill',
        version: '3.0.0',
      },
    ])
  })

  it('filters pendingVersions to staged and validating only', () => {
    const rows: VersionStatusRow[] = [
      { source: 'payload', status: 'published', version: '1.0.0' },
      { source: 'payload', status: 'blocked', version: '1.1.0' },
      { source: 'payload', status: 'deleted', version: '1.2.0' },
      { source: 'payload', status: undefined, version: '1.3.0' },
      { source: 'payload', status: 'validating', version: '1.4.0' },
      { source: 'markup', status: 'staged', version: '1.5.0' },
    ]

    assert.deepEqual(
      pendingVersions(rows).map(row => row.version),
      ['1.4.0', '1.5.0'],
    )
  })
})
