import assert from 'node:assert/strict'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  scanInstalledTelemetryPayloads,
  scanPayloadFileForTelemetryShapes,
  unreviewedPayloadFindings,
} from '../../../../.vowen/scripts/lib/telemetry-payload-scan.mts'

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function writePackage(
  pkgDir: string,
  manifest: Record<string, unknown> | string,
  files: Record<string, string> = {},
): void {
  mkdirSync(pkgDir, { recursive: true })
  writeFileSync(
    path.join(pkgDir, 'package.json'),
    typeof manifest === 'string' ? manifest : JSON.stringify(manifest),
  )
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(pkgDir, relPath)
    mkdirSync(path.dirname(fullPath), { recursive: true })
    writeFileSync(fullPath, content)
  }
}

test('scanPayloadFileForTelemetryShapes handles missing, short, and chunk-straddling files', t => {
  const dir = makeTempDir(t, 'telemetry-file-scan-')

  // Missing file returns empty list cleanly.
  assert.deepEqual(
    scanPayloadFileForTelemetryShapes(path.join(dir, 'missing.js'), 100),
    [],
  )

  // File shorter than reported fileSize stops cleanly when readSync returns 0.
  const shortFile = path.join(dir, 'short.js')
  writeFileSync(shortFile, 'console.log("ok")\n')
  assert.deepEqual(scanPayloadFileForTelemetryShapes(shortFile, 1024), [])

  // Shape straddling the 1 MiB chunk boundary plus a duplicate in chunk 2.
  const chunkBytes = 1024 * 1024
  const straddleFile = path.join(dir, 'straddle.js')
  const pad = 'a'.repeat(chunkBytes - 4)
  const payload = `${pad}posthog.com/capture and posthog.com/decide`
  writeFileSync(straddleFile, payload)

  const hits = scanPayloadFileForTelemetryShapes(
    straddleFile,
    Buffer.byteLength(payload),
  )
  assert.equal(hits.length, 1)
  assert.equal(hits[0]?.shape.id, 'posthog-ingest')
  assert.equal(hits[0]?.display, 'posthog.com')
})

test('scanInstalledTelemetryPayloads reports uninstalled and empty node_modules', t => {
  const uninstalledRoot = makeTempDir(t, 'telemetry-uninstalled-')
  const missingResult = scanInstalledTelemetryPayloads(uninstalledRoot)
  assert.equal(missingResult.installed, false)
  assert.equal(missingResult.packagesScanned, 0)
  assert.equal(missingResult.filesScanned, 0)
  assert.deepEqual(missingResult.findings, [])

  const emptyRoot = makeTempDir(t, 'telemetry-empty-')
  mkdirSync(path.join(emptyRoot, 'node_modules'), { recursive: true })
  const emptyResult = scanInstalledTelemetryPayloads(emptyRoot)
  assert.equal(emptyResult.installed, true)
  assert.equal(emptyResult.packagesScanned, 0)
  assert.equal(emptyResult.filesScanned, 0)
  assert.deepEqual(emptyResult.findings, [])
})

test('scanInstalledTelemetryPayloads walks pnpm store, graph symlinks, bundles, and limits', t => {
  const repoRoot = makeTempDir(t, 'telemetry-repo-')
  const nm = path.join(repoRoot, 'node_modules')
  const pnpm = path.join(nm, '.pnpm')
  mkdirSync(pnpm, { recursive: true })

  // Non-directory entries in repo root, node_modules, and .pnpm.
  writeFileSync(path.join(repoRoot, 'package.json'), '{"name":"root"}')
  writeFileSync(path.join(nm, '.modules.yaml'), 'layout: isolated\n')
  writeFileSync(path.join(nm, 'stray-file.txt'), 'ignored')
  mkdirSync(path.join(nm, '.bin'), { recursive: true })
  writeFileSync(path.join(pnpm, 'lock.yaml'), '')
  mkdirSync(path.join(pnpm, 'node_modules'), { recursive: true })
  mkdirSync(path.join(pnpm, 'no-inner-nm'), { recursive: true })
  mkdirSync(path.join(pnpm, 'has-file', 'node_modules'), { recursive: true })
  writeFileSync(
    path.join(pnpm, 'has-file', 'node_modules', 'not-a-dir.txt'),
    'x',
  )

  // Unreadable repo subdir + unreadable scoped store dir.
  const unreadableRepoDir = path.join(repoRoot, 'unreadable-root-dir')
  mkdirSync(unreadableRepoDir, { recursive: true })
  chmodSync(unreadableRepoDir, 0o000)

  const unreadableScope = path.join(
    pnpm,
    'broken-scope@1.0.0',
    'node_modules',
    '@unreadable',
  )
  mkdirSync(unreadableScope, { recursive: true })
  chmodSync(unreadableScope, 0o000)

  // Store-only scoped dir with both a regular file and a real package dir.
  const storeOnlyScope = path.join(
    pnpm,
    'store-only@1.0.0',
    'node_modules',
    '@storeonly',
  )
  mkdirSync(storeOnlyScope, { recursive: true })
  writeFileSync(path.join(storeOnlyScope, 'stray.txt'), 'ignored')
  writePackage(
    path.join(storeOnlyScope, 'key-carrier'),
    { name: '@storeonly/key-carrier' }, // exercises missing version -> ''
    {
      'lib/index.mjs': `const k = "phc_${'A'.repeat(32)}";`,
    },
  )

  // Unscoped pnpm virtual-store entry + sibling dependency + nested dependency.
  const pnpmPkgNm = path.join(pnpm, 'alpha@1.0.0', 'node_modules')
  const alphaReal = path.join(pnpmPkgNm, 'alpha')
  writePackage(
    alphaReal,
    { name: 'alpha', version: '1.0.0' },
    {
      'dist/index.js': 'const url = "https://us.posthog.com/e";',
      'cjs/index.cjs': 'const dup = "https://us.posthog.com/e";',
      'dist/ignored.txt': 'https://amplitude.com',
      'dist/l1/l2/l3/l4/within-depth.js': 'export const ok = 1;',
      'dist/l1/l2/l3/l4/l5/too-deep.js': 'const host = "heapanalytics.com";',
    },
  )
  const hugeBundle = path.join(alphaReal, 'dist', 'huge.js')
  writeFileSync(hugeBundle, '')
  truncateSync(hugeBundle, 8 * 1024 * 1024 + 1)

  const siblingReal = path.join(pnpmPkgNm, 'sibling-pkg')
  writePackage(
    siblingReal,
    { name: 'sibling-pkg', version: '0.5.0' },
    {
      build: '', // placeholder replaced below; let's test file-named-bundle-dir separately
    },
  )
  rmSync(path.join(siblingReal, 'build'))
  writeFileSync(path.join(siblingReal, 'build'), 'not a directory')

  writePackage(path.join(alphaReal, 'node_modules', 'nested-pkg'), {
    name: 'nested-pkg',
    version: '0.1.0',
  })

  // Symlinks from root node_modules into .pnpm (including duplicate + broken symlinks).
  symlinkSync(alphaReal, path.join(nm, 'alpha'))
  symlinkSync(alphaReal, path.join(nm, 'alpha-alias'))
  symlinkSync(path.join(pnpm, 'does-not-exist'), path.join(nm, 'dangling-pkg'))
  symlinkSync(
    path.join(pnpm, 'does-not-exist-scope'),
    path.join(nm, '@dangling-scope'),
  )

  // Scoped package reachable from root node_modules + stray file inside @scope.
  const scopedPnpmPkg = path.join(
    pnpm,
    'chrome-devtools-mcp@1.0.0',
    'node_modules',
    '@scope',
    'reviewed-host',
  )
  writePackage(
    scopedPnpmPkg,
    { name: 'chrome-devtools-mcp', version: '1.2.3' },
    {
      'esm/index.js': 'const endpoint = "edge.fullstory.com";',
    },
  )
  mkdirSync(path.join(nm, '@scope'), { recursive: true })
  writeFileSync(path.join(nm, '@scope', 'not-a-package.txt'), 'ignored')
  symlinkSync(scopedPnpmPkg, path.join(nm, '@scope', 'reviewed-host'))

  // Manifest edge cases.
  mkdirSync(path.join(nm, 'no-manifest'), { recursive: true })
  writePackage(path.join(nm, 'bad-json'), '{not json')
  writePackage(path.join(nm, 'null-json'), 'null')
  writePackage(path.join(nm, 'no-name'), { version: '1.0.0' })

  // Workspace member node_modules (found by findRoots), skipped dirs, and depth > 6.
  writePackage(
    path.join(repoRoot, 'packages', 'sub', 'node_modules', 'sub-pkg'),
    { name: 'sub-pkg', version: '3.0.0' },
  )
  writePackage(
    path.join(repoRoot, 'dist', 'node_modules', 'ignored-dist'),
    { name: 'ignored-dist', version: '1.0.0' },
    { 'dist/index.js': 'https://posthog.com' },
  )
  writePackage(
    path.join(
      repoRoot,
      'd1',
      'd2',
      'd3',
      'd4',
      'd5',
      'd6',
      'd7',
      'node_modules',
      'too-deep',
    ),
    { name: 'too-deep', version: '1.0.0' },
    { 'dist/index.js': 'https://posthog.com' },
  )

  // Truncation cap: 3001 files in dist/ plus an extra out/ dir after hitting cap.
  const bulkyDir = path.join(nm, 'bulky-pkg')
  writePackage(bulkyDir, { name: 'bulky-pkg', version: '1.0.0' })
  const bulkyDist = path.join(bulkyDir, 'dist')
  mkdirSync(bulkyDist, { recursive: true })
  for (let i = 0; i < 3001; i += 1) {
    writeFileSync(path.join(bulkyDist, `f${i}.js`), '')
  }
  mkdirSync(path.join(bulkyDir, 'out'), { recursive: true })
  writeFileSync(path.join(bulkyDir, 'out', 'extra.js'), '')

  let result
  try {
    result = scanInstalledTelemetryPayloads(repoRoot)
  } finally {
    chmodSync(unreadableRepoDir, 0o755)
    chmodSync(unreadableScope, 0o755)
  }
  assert.equal(result.installed, true)
  assert.equal(result.filesSkippedTooLarge, 1)
  assert.equal(result.packagesTruncated, 1)
  assert.ok(result.packagesScanned >= 7)
  assert.ok(result.filesScanned > 3000)
  assert.ok(result.bytesScanned > 0)

  // Findings are sorted by baselineKey, deduplicated per shape per package, and redact keys.
  assert.deepEqual(
    result.findings.map(f => f.baselineKey),
    [
      '@storeonly/key-carrier::posthog-project-key',
      'alpha::posthog-ingest',
      'chrome-devtools-mcp::fullstory-ingest',
    ],
  )
  assert.match(result.findings[0]!.redacted, /^phc_…\(\d+ chars\)$/)
  assert.equal(result.findings[0]!.packageVersion, '')

  // Skipped dist/ and deep >6 dirs must not appear in findings.
  assert.equal(
    result.findings.some(
      f => f.packageName === 'ignored-dist' || f.packageName === 'too-deep',
    ),
    false,
  )

  // unreviewedPayloadFindings filters out reviewed chrome-devtools-mcp::fullstory-ingest.
  const unreviewed = unreviewedPayloadFindings(result.findings)
  assert.deepEqual(
    unreviewed.map(f => f.baselineKey),
    ['@storeonly/key-carrier::posthog-project-key', 'alpha::posthog-ingest'],
  )
})
