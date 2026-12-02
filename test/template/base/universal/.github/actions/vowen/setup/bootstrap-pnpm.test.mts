import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  compareSemverTriples,
  extractNpmDist,
  npmPackumentUrl,
  npmVersionManifestUrl,
  parseSemverComparator,
  parseSemverRange,
  parseSemverTriple,
  readPnpmDevEngine,
  resolveHighestSatisfying,
  satisfiesSemverRange,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/bootstrap-pnpm.mts',
    import.meta.url,
  ),
)

test('npmVersionManifestUrl and npmPackumentUrl format npm registry URLs', () => {
  assert.equal(
    npmVersionManifestUrl('pnpm', '11.25.0'),
    'https://registry.npmjs.org/pnpm/11.25.0',
  )
  assert.equal(npmPackumentUrl('pnpm'), 'https://registry.npmjs.org/pnpm')
})

test('parseSemverTriple and compareSemverTriples handle clean triples and invalid inputs', () => {
  assert.deepEqual(parseSemverTriple('11.25.0'), [11, 25, 0])
  assert.deepEqual(parseSemverTriple(' 1.2.3 '), [1, 2, 3])
  assert.equal(parseSemverTriple(undefined), undefined)
  assert.equal(parseSemverTriple(''), undefined)
  assert.equal(parseSemverTriple('11.25'), undefined)
  assert.equal(parseSemverTriple('11.25.0-rc.1'), undefined)
  assert.equal(parseSemverTriple('latest'), undefined)

  assert.ok(compareSemverTriples([12, 0, 0], [11, 9, 9]) > 0)
  assert.ok(compareSemverTriples([11, 2, 0], [11, 3, 0]) < 0)
  assert.ok(compareSemverTriples([11, 2, 5], [11, 2, 4]) > 0)
  assert.equal(compareSemverTriples([11, 2, 4], [11, 2, 4]), 0)
})

test('parseSemverComparator, parseSemverRange, and satisfiesSemverRange cover operators and carets', () => {
  assert.deepEqual(parseSemverComparator('11.0.5'), {
    op: '=',
    triple: [11, 0, 5],
  })
  assert.deepEqual(parseSemverComparator('>=11.0.0'), {
    op: '>=',
    triple: [11, 0, 0],
  })
  assert.deepEqual(parseSemverComparator('<=12.0.0'), {
    op: '<=',
    triple: [12, 0, 0],
  })
  assert.deepEqual(parseSemverComparator('>11.0.0'), {
    op: '>',
    triple: [11, 0, 0],
  })
  assert.deepEqual(parseSemverComparator('<12.0.0'), {
    op: '<',
    triple: [12, 0, 0],
  })
  assert.deepEqual(parseSemverComparator('=11.0.0'), {
    op: '=',
    triple: [11, 0, 0],
  })
  assert.equal(parseSemverComparator(undefined), undefined)
  assert.equal(parseSemverComparator('~11.0.0'), undefined)
  assert.equal(parseSemverComparator('11.0'), undefined)

  assert.equal(parseSemverRange(undefined), undefined)
  assert.equal(parseSemverRange('   '), undefined)
  assert.equal(parseSemverRange('^11.0.0 || ^12.0.0'), undefined)
  assert.equal(parseSemverRange('^11.0'), undefined)
  assert.equal(parseSemverRange('>=11.0.0 ~12.0.0'), undefined)

  const majorCaret = parseSemverRange('^11.2.3')
  assert.deepEqual(majorCaret, [
    { op: '>=', triple: [11, 2, 3] },
    { op: '<', triple: [12, 0, 0] },
  ])
  assert.equal(satisfiesSemverRange([11, 2, 3], majorCaret), true)
  assert.equal(satisfiesSemverRange([11, 9, 0], majorCaret), true)
  assert.equal(satisfiesSemverRange([12, 0, 0], majorCaret), false)
  assert.equal(satisfiesSemverRange([11, 2, 2], majorCaret), false)

  const minorCaret = parseSemverRange('^0.2.3')
  assert.deepEqual(minorCaret, [
    { op: '>=', triple: [0, 2, 3] },
    { op: '<', triple: [0, 3, 0] },
  ])
  assert.equal(satisfiesSemverRange([0, 2, 9], minorCaret), true)
  assert.equal(satisfiesSemverRange([0, 3, 0], minorCaret), false)

  const patchCaret = parseSemverRange('^0.0.3')
  assert.deepEqual(patchCaret, [
    { op: '>=', triple: [0, 0, 3] },
    { op: '<', triple: [0, 0, 4] },
  ])
  assert.equal(satisfiesSemverRange([0, 0, 3], patchCaret), true)
  assert.equal(satisfiesSemverRange([0, 0, 4], patchCaret), false)

  const compound = parseSemverRange('>11.0.0 <=11.5.0')
  assert.equal(satisfiesSemverRange([11, 0, 0], compound), false)
  assert.equal(satisfiesSemverRange([11, 5, 0], compound), true)
  assert.equal(satisfiesSemverRange([11, 5, 1], compound), false)

  const exact = parseSemverRange('11.2.0')
  assert.equal(satisfiesSemverRange([11, 2, 0], exact), true)
  assert.equal(satisfiesSemverRange([11, 2, 1], exact), false)
})

test('resolveHighestSatisfying handles OR alternatives, non-clean tags, and misses', () => {
  assert.equal(resolveHighestSatisfying(undefined, ['11.0.0']), undefined)
  assert.equal(
    resolveHighestSatisfying('^11.0.0 || bad', ['11.0.0']),
    undefined,
  )
  assert.equal(
    resolveHighestSatisfying('^11.0.0 || >=12.1.0 <13.0.0', [
      '11.0.0',
      '12.5.0-alpha.1',
      '12.2.0',
      '12.4.1',
      '13.0.0',
      '12.1.0',
    ]),
    '12.4.1',
  )
  assert.equal(
    resolveHighestSatisfying('^11.0.0', ['10.9.0', '12.0.0']),
    undefined,
  )
})

test('extractNpmDist and readPnpmDevEngine validate shapes safely', () => {
  assert.deepEqual(
    extractNpmDist({
      dist: {
        integrity: 'sha512-abc==',
        tarball: 'https://registry.npmjs.org/pnpm/-/pnpm-11.0.0.tgz',
      },
    }),
    {
      integrity: 'sha512-abc==',
      tarball: 'https://registry.npmjs.org/pnpm/-/pnpm-11.0.0.tgz',
    },
  )
  assert.equal(extractNpmDist(null), undefined)
  assert.equal(
    extractNpmDist({ dist: { tarball: 'https://x/a.tgz' } }),
    undefined,
  )
  assert.equal(
    extractNpmDist({ dist: { integrity: 'sha512-abc==' } }),
    undefined,
  )

  assert.deepEqual(
    {
      ...readPnpmDevEngine({
        devEngines: { packageManager: { name: 'pnpm', version: '^11.0.0' } },
      }),
    },
    { name: 'pnpm', version: '^11.0.0' },
  )
  assert.deepEqual(
    {
      ...readPnpmDevEngine({
        devEngines: {
          packageManager: [
            { name: 'npm', version: '^10.0.0' },
            { name: 'pnpm', version: '^11.0.0 || ^12.0.0' },
          ],
        },
      }),
    },
    { name: 'pnpm', version: '^11.0.0 || ^12.0.0' },
  )
  assert.equal(readPnpmDevEngine(undefined), undefined)
  assert.equal(
    readPnpmDevEngine({
      devEngines: { packageManager: [{ name: 'npm', version: '10.0.0' }] },
    }),
    undefined,
  )
  assert.equal(
    readPnpmDevEngine({
      devEngines: {
        packageManager: [
          { name: 'pnpm', version: '^11.0.0' },
          { name: 'pnpm', version: '^12.0.0' },
        ],
      },
    }),
    undefined,
  )
  assert.equal(
    readPnpmDevEngine({
      devEngines: { packageManager: { name: 'pnpm', version: 11 } },
    }),
    undefined,
  )
  assert.equal(
    readPnpmDevEngine({
      devEngines: { packageManager: { name: 'pnpm', version: '~11.0.0' } },
    }),
    undefined,
  )
})

test('CLI subcommands, mocked registry fetches, rejection path, and entrypoint checks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bootstrap-pnpm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'mock-fetch-preload.mjs')
  writeFileSync(
    preloadPath,
    `
globalThis.fetch = async (url, init) => {
  if (process.env.MOCK_FETCH_THROW === '1') {
    throw new Error('simulated network error')
  }
  const status = Number(process.env.MOCK_FETCH_STATUS || '200')
  const body = process.env.MOCK_FETCH_BODY ?? '{}'
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: process.env.MOCK_FETCH_STATUS_TEXT || 'OK',
    async json() {
      return JSON.parse(body)
    },
  }
}
`,
  )

  function runCli(args: string[], envOverrides: Record<string, string> = {}) {
    return spawnSync(
      process.execPath,
      ['--import', preloadPath, scriptPath, ...args],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          ...envOverrides,
        },
      },
    )
  }

  const pkgPath = path.join(dir, 'package.json')
  writeFileSync(
    pkgPath,
    JSON.stringify({
      devEngines: { packageManager: { name: 'pnpm', version: '^11.0.0' } },
    }),
  )
  const emptyPkgPath = path.join(dir, 'empty-package.json')
  writeFileSync(emptyPkgPath, JSON.stringify({ name: 'no-engines' }))

  const pinName = runCli(['devengines-pin', pkgPath, 'name'])
  assert.equal(pinName.status, 0, pinName.stderr)
  assert.equal(pinName.stdout, 'pnpm\n')

  const pinVersion = runCli(['devengines-pin', pkgPath, 'version'])
  assert.equal(pinVersion.status, 0, pinVersion.stderr)
  assert.equal(pinVersion.stdout, '^11.0.0\n')

  const pinBadField = runCli(['devengines-pin', pkgPath, 'other'])
  assert.equal(pinBadField.status, 1)

  const pinMissing = runCli(['devengines-pin', emptyPkgPath, 'version'])
  assert.equal(pinMissing.status, 1)

  const pinMissingFile = runCli([
    'devengines-pin',
    path.join(dir, 'does-not-exist.json'),
    'name',
  ])
  assert.equal(pinMissingFile.status, 1)
  assert.match(pinMissingFile.stderr, /ENOENT/)

  // Symlink invocation exercises realpathSync entrypoint matching
  const symlinkPath = path.join(dir, 'bootstrap-link.mjs')
  symlinkSync(scriptPath, symlinkPath)
  const viaSymlink = spawnSync(
    process.execPath,
    [symlinkPath, 'devengines-pin', pkgPath, 'name'],
    { encoding: 'utf8' },
  )
  assert.equal(viaSymlink.status, 0, viaSymlink.stderr)
  assert.equal(viaSymlink.stdout, 'pnpm\n')

  // devengines-version subcommand
  const badName = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'npm',
    DEVENGINES_VERSION_RANGE: '^10.0.0',
  })
  assert.equal(badName.status, 1)

  const missingRange = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'pnpm',
    DEVENGINES_VERSION_RANGE: '',
  })
  assert.equal(missingRange.status, 1)

  const packumentErr = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'pnpm',
    DEVENGINES_VERSION_RANGE: '^11.0.0',
    MOCK_FETCH_STATUS: '503',
    MOCK_FETCH_STATUS_TEXT: 'Service Unavailable',
  })
  assert.equal(packumentErr.status, 1)
  assert.match(
    packumentErr.stderr,
    /npm registry packument lookup failed: HTTP 503 Service Unavailable/,
  )

  const packumentNoMatch = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'pnpm',
    DEVENGINES_VERSION_RANGE: '^11.0.0',
    MOCK_FETCH_BODY: JSON.stringify({ versions: { '10.0.0': {} } }),
  })
  assert.equal(packumentNoMatch.status, 1)
  assert.match(packumentNoMatch.stderr, /no published pnpm version satisfies/)

  const packumentMissingVersions = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'pnpm',
    DEVENGINES_VERSION_RANGE: '^11.0.0',
    MOCK_FETCH_BODY: JSON.stringify({}),
  })
  assert.equal(packumentMissingVersions.status, 1)

  const packumentOk = runCli(['devengines-version'], {
    DEVENGINES_NAME: 'pnpm',
    DEVENGINES_VERSION_RANGE: '^11.0.0',
    MOCK_FETCH_BODY: JSON.stringify({
      versions: { '11.1.0': {}, '11.9.2': {}, '12.0.0': {} },
    }),
  })
  assert.equal(packumentOk.status, 0, packumentOk.stderr)
  assert.equal(packumentOk.stdout, '11.9.2\n')

  // dist subcommand
  const distHttpErr = runCli(['dist'], {
    MOCK_FETCH_STATUS: '404',
    MOCK_FETCH_STATUS_TEXT: 'Not Found',
    PNPM_VERSION: '11.9.2',
  })
  assert.equal(distHttpErr.status, 1)
  assert.match(
    distHttpErr.stderr,
    /npm registry lookup failed: HTTP 404 Not Found/,
  )

  const distMissingShape = runCli(['dist'], {
    MOCK_FETCH_BODY: JSON.stringify({ dist: { tarball: 'https://x/p.tgz' } }),
    PNPM_VERSION: '11.9.2',
  })
  assert.equal(distMissingShape.status, 1)
  assert.match(
    distMissingShape.stderr,
    /has no dist\.tarball \/ dist\.integrity/,
  )

  const distOk = runCli(['dist'], {
    MOCK_FETCH_BODY: JSON.stringify({
      dist: {
        integrity: 'sha512-xyz==',
        tarball: 'https://registry.npmjs.org/pnpm/-/pnpm-11.9.2.tgz',
      },
    }),
    PNPM_VERSION: '11.9.2',
  })
  assert.equal(distOk.status, 0, distOk.stderr)
  assert.equal(
    distOk.stdout,
    'https://registry.npmjs.org/pnpm/-/pnpm-11.9.2.tgz\nsha512-xyz==\n',
  )

  const distThrow = runCli(['dist'], {
    MOCK_FETCH_THROW: '1',
    PNPM_VERSION: '11.9.2',
  })
  assert.equal(distThrow.status, 1)
  assert.match(distThrow.stderr, /simulated network error/)

  // unknown & missing subcommand
  const unknownCmd = runCli(['wat'])
  assert.equal(unknownCmd.status, 1)
  assert.match(unknownCmd.stderr, /unknown subcommand "wat"/)

  const missingCmd = runCli([])
  assert.equal(missingCmd.status, 1)
  assert.match(missingCmd.stderr, /unknown subcommand ""/)

  // isEntrypoint false branches
  const noArgv = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(scriptPath).href)}); console.log(m.npmPackumentUrl('pnpm'));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(noArgv.status, 0, noArgv.stderr)
  assert.equal(noArgv.stdout, 'https://registry.npmjs.org/pnpm\n')

  const missingArgv = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'nonexistent.mjs'))}; const m = await import(${JSON.stringify(pathToFileURL(scriptPath).href)}); console.log(m.npmPackumentUrl('pnpm'));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingArgv.status, 0, missingArgv.stderr)
  assert.equal(missingArgv.stdout, 'https://registry.npmjs.org/pnpm\n')
})
