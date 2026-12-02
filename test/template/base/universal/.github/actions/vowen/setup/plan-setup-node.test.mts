import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  nodeDistAsset,
  parseNodeVersionSpec,
  resolveNodeVersionFrom,
  selectNodeVersion,
  sriFromShasums,
} from '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-node.mts'

const scriptPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/setup/plan-setup-node.mts',
    import.meta.url,
  ),
)

test('parseNodeVersionSpec and selectNodeVersion handle exact, prefix, and unsupported inputs', () => {
  assert.deepEqual(
    { ...parseNodeVersionSpec('26.5.0') },
    { kind: 'exact', version: '26.5.0' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec(' v26.5.0 ') },
    { kind: 'exact', version: '26.5.0' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('26.5') },
    { kind: 'prefix', prefix: 'v26.5.' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('v26.5.x') },
    { kind: 'prefix', prefix: 'v26.5.' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('26') },
    { kind: 'prefix', prefix: 'v26.' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('26.x') },
    { kind: 'prefix', prefix: 'v26.' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('26.x.x') },
    { kind: 'prefix', prefix: 'v26.' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('26.x.5') },
    { kind: 'unsupported' },
  )
  assert.deepEqual(
    { ...parseNodeVersionSpec('lts/*') },
    { kind: 'unsupported' },
  )
  assert.deepEqual({ ...parseNodeVersionSpec('') }, { kind: 'unsupported' })

  assert.equal(selectNodeVersion(' 26.5.0 ', '24.0.0'), '26.5.0')
  assert.equal(selectNodeVersion('  ', ' 24.1.0\n'), '24.1.0')
})

test('resolveNodeVersionFrom picks newest matching release and ignores non-release entries', () => {
  assert.equal(resolveNodeVersionFrom('v26.5.0', []), '26.5.0')
  assert.equal(resolveNodeVersionFrom('lts/*', ['v26.5.0']), undefined)
  assert.equal(
    resolveNodeVersionFrom('26', [
      'v24.9.0',
      'v26.1.0',
      'v26.bad.1',
      'v26.10',
      'v26.10.2',
      'v26.10.1',
      'v26.2.0',
      'v26.10.2',
    ]),
    '26.10.2',
  )
  assert.equal(resolveNodeVersionFrom('28', ['v26.5.0']), undefined)
})

test('nodeDistAsset and sriFromShasums map platforms and digests', () => {
  assert.equal(nodeDistAsset('26.5.0', 'linux-x64-musl'), undefined)
  assert.equal(nodeDistAsset('26.5.0', 'unknown-arch'), undefined)

  assert.deepEqual(nodeDistAsset('26.5.0', 'linux-x64'), {
    asset: 'node-v26.5.0-linux-x64.tar.gz',
    binRelDir: 'node-v26.5.0-linux-x64/bin',
  })
  assert.deepEqual(nodeDistAsset('26.5.0', 'darwin-arm64'), {
    asset: 'node-v26.5.0-darwin-arm64.tar.gz',
    binRelDir: 'node-v26.5.0-darwin-arm64/bin',
  })
  assert.deepEqual(nodeDistAsset('26.5.0', 'win-x64'), {
    asset: 'node-v26.5.0-win-x64.zip',
    binRelDir: 'node-v26.5.0-win-x64',
  })
  assert.deepEqual(nodeDistAsset('26.5.0', 'win-arm64'), {
    asset: 'node-v26.5.0-win-arm64.zip',
    binRelDir: 'node-v26.5.0-win-arm64',
  })

  const hex = 'ab'.repeat(32)
  const expectedSri = `sha256-${Buffer.from(hex, 'hex').toString('base64')}`
  const shasums = [
    'not-a-digest  node-v26.5.0-linux-x64.tar.gz',
    `${'cd'.repeat(32)}  node-v26.5.0-darwin-arm64.tar.gz\r`,
    `${hex}  node-v26.5.0-linux-x64.tar.gz   `,
  ].join('\n')

  assert.equal(
    sriFromShasums(shasums, 'node-v26.5.0-linux-x64.tar.gz'),
    expectedSri,
  )
  assert.equal(sriFromShasums(shasums, 'node-v26.5.0-win-x64.zip'), undefined)
})

test('CLI subcommands, mocked nodejs.org fetches, rejection path, and entrypoint checks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-plan-setup-node-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const preloadPath = path.join(dir, 'mock-fetch-preload.mjs')
  writeFileSync(
    preloadPath,
    `
globalThis.fetch = async (url, init) => {
  if (process.env.MOCK_FETCH_THROW === '1') {
    throw new Error('simulated nodejs.org network error')
  }
  const status = Number(process.env.MOCK_FETCH_STATUS || '200')
  const body = process.env.MOCK_FETCH_BODY ?? ''
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: process.env.MOCK_FETCH_STATUS_TEXT || 'OK',
    async text() {
      return body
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

  const nodeVersionFile = path.join(dir, '.node-version')
  writeFileSync(nodeVersionFile, '26.5.0\n')

  // resolve-version
  const exactFromFile = runCli(['resolve-version'], {
    NODE_VERSION_FILE: nodeVersionFile,
    NODE_WANTED: '',
  })
  assert.equal(exactFromFile.status, 0, exactFromFile.stderr)
  assert.equal(exactFromFile.stdout, '26.5.0\n')

  const unsupportedRes = runCli(['resolve-version'], {
    NODE_WANTED: 'lts/*',
  })
  assert.equal(unsupportedRes.status, 1)
  assert.match(unsupportedRes.stderr, /unsupported node-version spec "lts\/\*"/)

  const indexOk = runCli(['resolve-version'], {
    MOCK_FETCH_BODY: JSON.stringify([
      { version: 'v26.1.0' },
      { version: 'v26.4.0' },
    ]),
    NODE_WANTED: '26',
  })
  assert.equal(indexOk.status, 0, indexOk.stderr)
  assert.equal(indexOk.stdout, '26.4.0\n')

  const indexNoMatch = runCli(['resolve-version'], {
    MOCK_FETCH_BODY: JSON.stringify([{ version: 'v24.0.0' }]),
    NODE_WANTED: '26',
  })
  assert.equal(indexNoMatch.status, 1)
  assert.match(indexNoMatch.stderr, /no Node\.js release matches "26"/)

  const indexHttpErr = runCli(['resolve-version'], {
    MOCK_FETCH_STATUS: '502',
    MOCK_FETCH_STATUS_TEXT: 'Bad Gateway',
    NODE_WANTED: '26',
  })
  assert.equal(indexHttpErr.status, 1)
  assert.match(
    indexHttpErr.stderr,
    /nodejs\.org download failed: HTTP 502 Bad Gateway/,
  )

  const indexThrow = runCli(['resolve-version'], {
    MOCK_FETCH_THROW: '1',
    NODE_WANTED: '26',
  })
  assert.equal(indexThrow.status, 1)
  assert.match(indexThrow.stderr, /simulated nodejs\.org network error/)

  // dist-asset
  const distUnsupported = runCli(['dist-asset'], {
    NODE_VERSION: '26.5.0',
    PLATFORM: 'linux-x64-musl',
  })
  assert.equal(distUnsupported.status, 1)
  assert.match(
    distUnsupported.stderr,
    /nodejs\.org publishes no linux-x64-musl Node\.js build/,
  )

  const distOk = runCli(['dist-asset'], {
    NODE_VERSION: '26.5.0',
    PLATFORM: 'darwin-arm64',
  })
  assert.equal(distOk.status, 0, distOk.stderr)
  assert.equal(
    distOk.stdout,
    'node-v26.5.0-darwin-arm64.tar.gz\nnode-v26.5.0-darwin-arm64/bin\n',
  )

  // shasums-sri
  const hex = 'ef'.repeat(32)
  const expectedSri = `sha256-${Buffer.from(hex, 'hex').toString('base64')}`
  const shasumsOk = runCli(['shasums-sri'], {
    ASSET: 'node-v26.5.0-darwin-arm64.tar.gz',
    MOCK_FETCH_BODY: `${hex}  node-v26.5.0-darwin-arm64.tar.gz\n`,
    NODE_VERSION: '26.5.0',
  })
  assert.equal(shasumsOk.status, 0, shasumsOk.stderr)
  assert.equal(shasumsOk.stdout, `${expectedSri}\n`)

  const shasumsMissing = runCli(['shasums-sri'], {
    ASSET: 'node-v26.5.0-win-arm64.zip',
    MOCK_FETCH_BODY: `${hex}  node-v26.5.0-darwin-arm64.tar.gz\n`,
    NODE_VERSION: '26.5.0',
  })
  assert.equal(shasumsMissing.status, 1)
  assert.match(shasumsMissing.stderr, /SHASUMS256\.txt has no entry for/)

  // unknown & missing subcommand
  const unknownCmd = runCli(['bogus'])
  assert.equal(unknownCmd.status, 1)
  assert.match(unknownCmd.stderr, /unknown subcommand "bogus"/)

  const missingCmd = runCli([])
  assert.equal(missingCmd.status, 1)
  assert.match(missingCmd.stderr, /unknown subcommand ""/)

  // isEntrypoint false branches
  const noArgv = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(pathToFileURL(scriptPath).href)}); console.log(m.selectNodeVersion('26.5.0', ''));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(noArgv.status, 0, noArgv.stderr)
  assert.equal(noArgv.stdout, '26.5.0\n')

  const missingArgv = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `process.argv[1] = ${JSON.stringify(path.join(dir, 'missing-entry.mjs'))}; const m = await import(${JSON.stringify(pathToFileURL(scriptPath).href)}); console.log(m.selectNodeVersion('', '26.5.0'));`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingArgv.status, 0, missingArgv.stderr)
  assert.equal(missingArgv.stdout, '26.5.0\n')
})
