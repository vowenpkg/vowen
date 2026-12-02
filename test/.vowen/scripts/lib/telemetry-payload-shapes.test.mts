import assert from 'node:assert/strict'
import test from 'node:test'

import {
  REVIEWED_TELEMETRY_PAYLOADS,
  TELEMETRY_HOST_SHAPES,
  TELEMETRY_KEY_SHAPES,
  TELEMETRY_PAYLOAD_SHAPES,
  TELEMETRY_SHAPE_SCREEN,
  redactTelemetrySecret,
  scanTextForTelemetryShapes,
  telemetryPayloadBaselineKey,
} from '../../../../.vowen/scripts/lib/telemetry-payload-shapes.mts'

test('TELEMETRY_PAYLOAD_SHAPES combines host and key shapes in order', () => {
  assert.equal(
    TELEMETRY_PAYLOAD_SHAPES.length,
    TELEMETRY_HOST_SHAPES.length + TELEMETRY_KEY_SHAPES.length,
  )
  assert.deepEqual(TELEMETRY_PAYLOAD_SHAPES, [
    ...TELEMETRY_HOST_SHAPES,
    ...TELEMETRY_KEY_SHAPES,
  ])
  for (const shape of TELEMETRY_HOST_SHAPES) {
    assert.equal(shape.kind, 'host')
  }
  for (const shape of TELEMETRY_KEY_SHAPES) {
    assert.equal(shape.kind, 'key')
  }
})

test('REVIEWED_TELEMETRY_PAYLOADS uses a null prototype and expected baseline keys', () => {
  assert.equal(Object.getPrototypeOf(REVIEWED_TELEMETRY_PAYLOADS), null)
  const key = telemetryPayloadBaselineKey(
    'chrome-devtools-mcp',
    'google-analytics-ingest',
  )
  assert.equal(key, 'chrome-devtools-mcp::google-analytics-ingest')
  assert.equal(typeof REVIEWED_TELEMETRY_PAYLOADS[key], 'string')
  assert.equal('toString' in REVIEWED_TELEMETRY_PAYLOADS, false)
})

test('redactTelemetrySecret preserves delimiter prefixes within 12 chars and falls back to 3 chars', () => {
  assert.equal(
    redactTelemetrySecret('phc_abcdefghijklmnopqrstuvwxyz012345'),
    'phc_…(36 chars)',
  )
  assert.equal(
    redactTelemetrySecret('NRJS-abcdef1234567890'),
    'NRJS-…(21 chars)',
  )
  assert.equal(
    redactTelemetrySecret(
      'https://0123456789abcdef0123456789abcdef@sentry.io/1',
    ),
    'https://…(52 chars)',
  )
  assert.equal(
    redactTelemetrySecret('writeKey="abcdefghij0123456789"'),
    'writeKey=…(31 chars)',
  )
  // Delimiter at index 11 (within first 12 chars) vs index 12 (outside scanTo=12).
  assert.equal(
    redactTelemetrySecret('01234567890_rest'),
    '01234567890_…(16 chars)',
  )
  assert.equal(redactTelemetrySecret('012345678901_rest'), '012…(17 chars)')

  // No delimiter in first 12 chars falls back to first 3 characters.
  assert.equal(
    redactTelemetrySecret('pub0123456789abcdef0123456789abcdef'),
    'pub…(35 chars)',
  )
  assert.equal(redactTelemetrySecret('ab'), 'ab…(2 chars)')
  assert.equal(redactTelemetrySecret(''), '…(0 chars)')
})

test('scanTextForTelemetryShapes returns empty array when screen does not match', () => {
  assert.deepEqual(scanTextForTelemetryShapes(''), [])
  assert.deepEqual(
    scanTextForTelemetryShapes(
      'plain module code with https://example.com and plausible.io docs and a 32-hex hash 0123456789abcdef0123456789abcdef',
    ),
    [],
  )
})

test('scanTextForTelemetryShapes matches every host shape verbatim', () => {
  const hostSamples: ReadonlyArray<readonly [string, string]> = [
    ['amplitude-ingest', 'https://api2.eu.amplitude.com/2/httpapi'],
    ['bugsnag-ingest', 'https://notify.bugsnag.com'],
    ['datadog-ingest', 'https://browser-intake-datadoghq.eu/api/v2/logs'],
    ['fullstory-ingest', 'https://edge.fullstory.com/s/fs.js'],
    ['google-analytics-ingest', 'https://www.google-analytics.com/g/collect'],
    ['google-tag-manager', 'https://www.googletagmanager.com/gtm.js'],
    ['heap-ingest', 'https://heapanalytics.com/js/heap.js'],
    ['langfuse-ingest', 'https://cloud.langfuse.com/api/public/ingestion'],
    ['logrocket-ingest', 'https://r.lr-ingest.io/i'],
    ['matomo-ingest', 'https://analytics.example.org/matomo.php'],
    ['mixpanel-ingest', 'https://api-eu.mixpanel.com/track'],
    ['newrelic-ingest', 'https://bam-cell.nr-data.net/1/abc'],
    ['plausible-ingest', 'https://plausible.io/api/event'],
    ['posthog-ingest', 'https://us.i.posthog.com/capture'],
    ['rollbar-ingest', 'https://api.rollbar.com/api/1/item/'],
    ['scarf-ingest', 'https://static.scarf.sh/a.png'],
    ['segment-ingest', 'https://api.segment.io/v1/t'],
    ['sentry-ingest', 'https://ingest.us.sentry.io/api/1/envelope/'],
    ['statsig-ingest', 'https://statsigapi.net/v1/log_event'],
    ['vendor-proxy-host', 'https://telemetry.internal.example.com/v1'],
  ]

  assert.equal(hostSamples.length, TELEMETRY_HOST_SHAPES.length)

  for (const [expectedId, sample] of hostSamples) {
    assert.equal(TELEMETRY_SHAPE_SCREEN.test(sample), true)
    const hits = scanTextForTelemetryShapes(sample)
    const hit = hits.find(h => h.shape.id === expectedId)
    assert.ok(hit, `expected hit for ${expectedId} in ${sample}`)
    assert.equal(hit.shape.kind, 'host')
    assert.equal(sample.includes(hit.display), true)
  }
})

test('scanTextForTelemetryShapes matches and redacts every key shape', () => {
  const keySamples: ReadonlyArray<readonly [string, string, string]> = [
    [
      'datadog-client-token',
      'const token = "pub0123456789abcdef0123456789abcdef"',
      'pub…(35 chars)',
    ],
    [
      'google-analytics-property-id',
      'const ga = "UA-123456-7"',
      'UA-123456-…(11 chars)',
    ],
    [
      'newrelic-license-key',
      'const nr = "NRAK-AbCdEfGh12345678"',
      'NRAK-…(21 chars)',
    ],
    [
      'posthog-project-key',
      'const ph = "phc_AbCdEfGh12345678AbCdEfGh12345678"',
      'phc_…(36 chars)',
    ],
    [
      'segment-write-key',
      'const cfg = { writeKey: "AbCdEfGh12345678AbCdEf" }',
      'writeKey:…(34 chars)',
    ],
    [
      'sentry-auth-token',
      'const tok = "sntrys_AbCdEfGh12345678"',
      'sntrys_…(23 chars)',
    ],
    [
      'sentry-dsn',
      'const dsn = "https://0123456789abcdef0123456789abcdef@o123.ingest.local/42"',
      'https://…(59 chars)',
    ],
    [
      'statsig-client-key',
      'const sk = "client-AbCdEfGh12345678AbCdEfGh12345678AbCdEfGh"',
      'client-…(47 chars)',
    ],
  ]

  assert.equal(keySamples.length, TELEMETRY_KEY_SHAPES.length)

  for (const [expectedId, sample, expectedDisplay] of keySamples) {
    assert.equal(TELEMETRY_SHAPE_SCREEN.test(sample), true)
    const hits = scanTextForTelemetryShapes(sample)
    const hit = hits.find(h => h.shape.id === expectedId)
    assert.ok(hit, `expected hit for ${expectedId} in ${sample}`)
    assert.equal(hit.shape.kind, 'key')
    assert.equal(hit.display, expectedDisplay)
  }
})

test('scanTextForTelemetryShapes returns multiple host and key hits in one payload', () => {
  const combined =
    'fetch("https://api.rollbar.com/api/1/item/", { key: "phc_AbCdEfGh12345678AbCdEfGh12345678" })'
  const hits = scanTextForTelemetryShapes(combined)
  assert.deepEqual(
    hits.map(h => [h.shape.id, h.display]),
    [
      ['rollbar-ingest', 'api.rollbar.com'],
      ['posthog-project-key', 'phc_…(36 chars)'],
    ],
  )
})
