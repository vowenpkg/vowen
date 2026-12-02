import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  REVIEWED_TELEMETRY,
  TELEMETRY_SDKS,
  extractDepNames,
  findTelemetryDeps,
  matchesTelemetrySdk,
  namesFromExternalTools,
  namesFromPnpmLock,
  namesFromUvLock,
  scanRepoForTelemetry,
  telemetryScanSurface,
  unreviewedTelemetry,
} from '../../../../.vowen/scripts/lib/telemetry-scan.mts'

function createTempRepo(t: test.TestContext): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-telemetry-scan-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('TELEMETRY_SDKS and REVIEWED_TELEMETRY invariants', () => {
  assert.ok(TELEMETRY_SDKS.length > 0)
  assert.equal(Object.getPrototypeOf(REVIEWED_TELEMETRY), null)
  assert.equal('toString' in REVIEWED_TELEMETRY, false)
  assert.equal(typeof REVIEWED_TELEMETRY['opentelemetry-sdk'], 'string')
})

test('matchesTelemetrySdk identifies telemetry SDKs and ignores inert packages', () => {
  for (const name of [
    '@sentry/node',
    'sentry-sdk',
    '@posthog/core',
    'posthog-node',
    'mixpanel-browser',
    '@segment/analytics-node',
    'analytics-python',
    '@amplitude/analytics-browser',
    'ddtrace',
    '@datadog/browser-rum',
    'opentelemetry-sdk',
    'opentelemetry-exporter-otlp-proto-http',
    '@opentelemetry/sdk-node',
    '@scarf/scarf',
    'applicationinsights',
    '@microsoft/applicationinsights-web',
    '@bugsnag/js',
    'rollbar',
    'logrocket',
    '@fullstory/browser',
    'statsig-node',
    '@statsig/js-client',
    'heap-api',
    '@vercel/analytics',
    'hotjar-js',
    'langfuse',
    '@langfuse/core',
  ]) {
    assert.equal(matchesTelemetrySdk(name), true, `expected match for ${name}`)
  }

  for (const inert of [
    'opentelemetry-api',
    '@opentelemetry/api',
    'lodash',
    'posthog-not-real',
    'my-sentry',
  ]) {
    assert.equal(
      matchesTelemetrySdk(inert),
      false,
      `expected non-match for ${inert}`,
    )
  }
})

test('findTelemetryDeps and unreviewedTelemetry dedupe, sort, and filter reviewed SDKs', () => {
  const input = new Set([
    'lodash',
    'posthog-node',
    'opentelemetry-sdk',
    '@sentry/node',
    'opentelemetry-exporter-otlp-proto-http',
    'toString',
  ])
  assert.deepEqual(findTelemetryDeps(input), [
    '@sentry/node',
    'opentelemetry-exporter-otlp-proto-http',
    'opentelemetry-sdk',
    'posthog-node',
  ])
  assert.deepEqual(findTelemetryDeps(['rollbar', 'rollbar', 'zod']), [
    'rollbar',
  ])
  assert.deepEqual(unreviewedTelemetry(input), ['@sentry/node', 'posthog-node'])
})

test('namesFromPnpmLock parses quoted, unquoted, slash-prefixed, and scoped keys across CRLF and LF', () => {
  const lock = [
    "lockfileVersion: '9.0'",
    '',
    'packages:',
    '',
    "  'posthog-node@5.33.4':",
    '    resolution: {integrity: sha512-abc}',
    '',
    '  rollbar@2.26.4:',
    '    resolution: {integrity: sha512-def}',
    '',
    "  '@sentry/node@8.0.0(typescript@5.5.0)':",
    '    resolution: {integrity: sha512-ghi}',
    '',
    '  /@amplitude/analytics-browser@2.0.0:',
    '    resolution: {integrity: sha512-jkl}',
    '',
    "  '/mixpanel@0.18.0':",
    '    resolution: {integrity: sha512-mno}',
    '',
    "  'posthog-node@4.0.0':",
    '    resolution: {integrity: sha512-pqr}',
  ].join('\r\n')

  assert.deepEqual(namesFromPnpmLock(lock), [
    'posthog-node',
    'rollbar',
    '@sentry/node',
    '@amplitude/analytics-browser',
    'mixpanel',
  ])
  assert.deepEqual(namesFromPnpmLock('lockfileVersion: 9.0\n'), [])
})

test('namesFromUvLock extracts and dedupes package names', () => {
  const uvLock = [
    'version = 1',
    '',
    '[[package]]',
    'name = "opentelemetry-sdk"',
    'version = "1.25.0"',
    '',
    '[[package]]',
    'name = "sentry-sdk"',
    'version = "2.1.0"',
    '',
    '[[package]]',
    'name = "sentry-sdk"',
    'version = "2.2.0"',
  ].join('\r\n')

  assert.deepEqual(namesFromUvLock(uvLock), ['opentelemetry-sdk', 'sentry-sdk'])
  assert.deepEqual(namesFromUvLock('version = 1\n  name = "indented"\n'), [])
})

test('namesFromExternalTools extracts npm, pypi, and cargo purl package names', () => {
  const manifest = JSON.stringify({
    tools: [
      'pkg:npm/posthog-js@1.0.0',
      'pkg:npm/@sentry/cli@2.30.0',
      'pkg:pypi/langfuse@2.0.0',
      'pkg:cargo/sentry@0.34.0',
      'pkg:npm/posthog-js@1.1.0',
      'pkg:golang/github.com/example/mod@1.0.0',
    ],
  })

  assert.deepEqual(namesFromExternalTools(manifest), [
    'posthog-js',
    '@sentry/cli',
    'langfuse',
    'sentry',
  ])
  assert.deepEqual(namesFromExternalTools('{}'), [])
})

test('telemetryScanSurface, extractDepNames, and scanRepoForTelemetry walk dot dirs and ignore build/node_modules/.git', t => {
  const emptyRepo = createTempRepo(t)
  assert.deepEqual(telemetryScanSurface(emptyRepo), {
    externalToolsFiles: [],
    pnpmLockFiles: [],
    uvLockFiles: [],
  })
  assert.deepEqual(extractDepNames(emptyRepo), [])
  assert.deepEqual(scanRepoForTelemetry(emptyRepo), [])

  const repo = createTempRepo(t)
  writeFileSync(
    path.join(repo, 'pnpm-lock.yaml'),
    "packages:\n  'lodash@4.17.21':\n  '@sentry/node@8.0.0':\n",
    'utf8',
  )

  // Dot directories must be traversed while .git, node_modules, and build are ignored.
  const uvDir = path.join(repo, '.claude', 'hooks', 'vowen', 'tool')
  mkdirSync(uvDir, { recursive: true })
  writeFileSync(
    path.join(uvDir, 'uv.lock'),
    '[[package]]\nname = "opentelemetry-sdk"\n\n[[package]]\nname = "posthog"\n',
    'utf8',
  )

  const toolsDir = path.join(repo, '.config', 'repo')
  mkdirSync(toolsDir, { recursive: true })
  writeFileSync(
    path.join(toolsDir, 'external-tools.json'),
    JSON.stringify({ tools: ['pkg:pypi/langfuse@2.0.0'] }),
    'utf8',
  )

  for (const ignoredDir of [
    path.join(repo, '.git', 'sub'),
    path.join(repo, 'node_modules', 'pkg'),
    path.join(repo, 'packages', 'app', 'build'),
  ]) {
    mkdirSync(ignoredDir, { recursive: true })
    writeFileSync(
      path.join(ignoredDir, 'uv.lock'),
      '[[package]]\nname = "ddtrace"\n',
      'utf8',
    )
    writeFileSync(
      path.join(ignoredDir, 'external-tools.json'),
      JSON.stringify({ tools: ['pkg:npm/rollbar@1.0.0'] }),
      'utf8',
    )
  }

  const surface = telemetryScanSurface(repo)
  assert.deepEqual(surface.pnpmLockFiles, [path.join(repo, 'pnpm-lock.yaml')])
  assert.deepEqual(surface.uvLockFiles, [path.join(uvDir, 'uv.lock')])
  assert.deepEqual(surface.externalToolsFiles, [
    path.join(toolsDir, 'external-tools.json'),
  ])

  assert.deepEqual(extractDepNames(repo), [
    '@sentry/node',
    'langfuse',
    'lodash',
    'opentelemetry-sdk',
    'posthog',
  ])

  assert.deepEqual(scanRepoForTelemetry(repo), [
    '@sentry/node',
    'langfuse',
    'posthog',
  ])
})
