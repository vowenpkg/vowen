import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  describe,
  assertVerifierPin,
  checkOras,
  downloadAsset,
  fetchBytes,
  help,
  mediaType,
  parseCli,
  readJson,
  safeOutputFile,
  sha256,
  pushWithOras,
  run,
  verifyBundle,
  main,
} from '../../../scripts/publish/jouet-bundle.mts'

test('Jouet bundle command runner reports spawn and command failures without hiding output', () => {
  assert.equal(
    run(process.execPath, ['-e', 'process.stdout.write("ready")']),
    'ready',
  )
  assert.throws(
    () => run('vowen-command-that-does-not-exist', []),
    /vowen-command-that-does-not-exist:/,
  )
  assert.throws(
    () =>
      run(process.execPath, [
        '-e',
        'process.stderr.write("denied");process.exit(7)',
      ]),
    /failed \(7\): denied/,
  )
  assert.throws(
    () =>
      run(process.execPath, [
        '-e',
        'process.stdout.write("fallback");process.exit(2)',
      ]),
    /failed \(2\): fallback/,
  )
})

const script = fileURLToPath(
  new URL('../../../scripts/publish/jouet-bundle.mts', import.meta.url),
)

test('Jouet bundle publish command supports help, description, preview, and validation', async () => {
  assert.match(help(), /--dry-run/)
  assert.equal(describe().name, 'publish/jouet-bundle')
  assert.deepEqual(parseCli(['--help']), { help: true, describe: false })
  assert.equal(parseCli(['--describe']).describe, true)
  assert.equal(parseCli(['--dry-run', '--push']).push, true)
  assert.throws(
    () => parseCli(['--repository', 'example.test/name']),
    /Repository must be a GHCR name/,
  )
  assert.throws(
    () => parseCli(['--unknown']),
    /Usage: node scripts\/publish\/jouet-bundle/u,
  )
  const preview = spawnSync(process.execPath, [script, '--dry-run', '--json'], {
    encoding: 'utf8',
  })
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).type, 'preview')
  const helpResult = spawnSync(process.execPath, [script, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpResult.status, 0, helpResult.stderr)
  // Entrypoint guard must work when invoked through a symlinked path (e.g. /var -> /private/var)
  const linkRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-link-'))
  try {
    const scriptLink = path.join(linkRoot, 'jouet-bundle-link.mts')
    symlinkSync(script, scriptLink)
    const viaLink = spawnSync(
      process.execPath,
      [scriptLink, '--dry-run', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(viaLink.status, 0, viaLink.stderr)
    assert.equal(JSON.parse(viaLink.stdout).type, 'preview')
  } finally {
    rmSync(linkRoot, { recursive: true, force: true })
  }
  const output: string[] = []
  const write = (value: string) => output.push(value)
  await main(['--help'], { write })
  await main(['--describe'], { write })
  await main(['--dry-run', '--json'], {
    write,
    runtime: {
      source: { release: 'https://example.test/release' },
      version: '1.2.3',
      artifacts: {
        linux: {
          url: 'https://example.test/jouet-linux.tar.gz',
          sha256: 'a'.repeat(64),
          format: 'tar.gz',
          binaries: ['jouet'],
        },
      },
    },
  })
  assert.match(output[0], /Usage: node scripts\/publish\/jouet-bundle\.mts/)
  assert.equal(JSON.parse(output[1]).name, 'publish/jouet-bundle')
  assert.equal(JSON.parse(output[2]).type, 'preview')
})

test('Jouet bundle CLI reports a failed build with a nonzero status', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-cli-error-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const output = path.join(root, 'file')
  writeFileSync(output, 'preserve')
  const result = spawnSync(
    process.execPath,
    [script, '--repository', 'ghcr.io/example/jouet', '--output', output],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 1)
  assert.match(
    result.stderr,
    /Jouet bundle publish paused: Output path must be a real directory/,
  )
  assert.equal(readFileSync(output, 'utf8'), 'preserve')
})

test('Jouet bundle helpers enforce local output paths and map asset media types', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-output-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(path.join(root, 'nested'))
  assert.equal(
    safeOutputFile(root, 'new/deep/output.json'),
    path.join(root, 'new/deep/output.json'),
  )
  const regular = path.join(root, 'nested/data.json')
  writeFileSync(regular, '{}')
  assert.equal(safeOutputFile(root, 'nested/data.json'), regular)
  assert.throws(
    () => safeOutputFile(root, '../escape'),
    /Unsafe bundle output path/,
  )
  assert.throws(
    () => safeOutputFile(root, path.resolve(root, 'absolute')),
    /Unsafe bundle output path/,
  )
  assert.throws(() => safeOutputFile(root, '.'), /escapes its directory/u)
  assert.throws(() => readJson(path.join(root, 'missing.json')), /missing.json/)
  const link = path.join(root, 'link')
  symlinkSync(regular, link)
  assert.throws(() => safeOutputFile(root, 'link'), /symlink or non-regular/)
  const linkedDirectory = path.join(root, 'linked-directory')
  symlinkSync(path.join(root, 'nested'), linkedDirectory, 'dir')
  assert.throws(
    () => safeOutputFile(root, 'linked-directory/output.json'),
    /symlink or non-directory/,
  )
  assert.equal(sha256('vowen').length, 64)
  assert.equal(
    mediaType('runtime.tar.gz'),
    'application/vnd.vowen.jouet.archive.v1+gzip',
  )
  assert.equal(
    mediaType('runtime.zip'),
    'application/vnd.vowen.jouet.archive.v1+zip',
  )
  assert.equal(mediaType('manifest.json'), 'application/json')
  assert.equal(mediaType('script.mjs'), 'text/javascript')
  assert.equal(mediaType('README.md'), 'text/markdown')
  assert.equal(mediaType('NOTICE'), 'text/plain')
  assert.throws(
    () => assertVerifierPin(Buffer.from('changed'), 'expected'),
    /hash does not match its reviewed pin/,
  )
})

test('Jouet bundle downloads enforce HTTPS, size, resume, and digest pins', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-download-'))
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
    rmSync(root, { recursive: true, force: true })
  })
  const bytes = Buffer.from('asset')
  const url = 'https://example.test/asset.tar'
  const response = (payload, status = 200, headers = {}) => {
    const result = new Response(payload, {
      status,
      headers: {
        'content-length': String(payload.byteLength),
        ...headers,
      },
    })
    Object.defineProperty(result, 'url', { value: url, configurable: true })
    return result
  }
  globalThis.fetch = async () => response(bytes)
  assert.deepEqual(await fetchBytes(url, bytes.length), bytes)
  await assert.rejects(fetchBytes('http://example.test/asset', 10), /non-HTTPS/)
  await assert.rejects(fetchBytes(url, bytes.length - 1), /exceeds/)
  globalThis.fetch = async () => response(bytes, 404)
  await assert.rejects(fetchBytes(url, bytes.length), /Download failed \(404\)/)
  globalThis.fetch = async () => {
    const redirected = response(bytes)
    Object.defineProperty(redirected, 'url', {
      value: 'http://example.test/asset',
    })
    return redirected
  }
  await assert.rejects(fetchBytes(url, bytes.length), /non-HTTPS redirect/)
  globalThis.fetch = async () => response(bytes, 200, { 'content-length': '1' })
  await assert.rejects(fetchBytes(url, bytes.length - 1), /exceeds/)
  let retries = 0
  globalThis.fetch = async () =>
    ++retries === 1 ? response(bytes, 503) : response(bytes)
  assert.deepEqual(await fetchBytes(url, bytes.length), bytes)
  assert.equal(retries, 2)

  const destination = path.join(root, 'asset.tar')
  const digest = sha256(bytes)
  const completePartial = path.join(root, 'complete.tar')
  writeFileSync(`${completePartial}.part`, bytes)
  globalThis.fetch = async () => {
    throw new Error('complete partial should not be fetched')
  }
  await downloadAsset(url, completePartial, bytes.length, digest)
  assert.deepEqual(readFileSync(completePartial), bytes)

  const invalidCompletePartial = path.join(root, 'invalid-complete.tar')
  writeFileSync(`${invalidCompletePartial}.part`, Buffer.from('wrong'))
  globalThis.fetch = async () => response(bytes)
  await downloadAsset(url, invalidCompletePartial, bytes.length, digest)
  assert.deepEqual(readFileSync(invalidCompletePartial), bytes)

  const mismatchedExisting = path.join(root, 'existing-mismatch.tar')
  writeFileSync(mismatchedExisting, Buffer.from('wrong'))
  await assert.rejects(
    downloadAsset(url, mismatchedExisting, bytes.length, digest),
    /Existing bundle output does not match its pin/,
  )

  const resumed = path.join(root, 'resumed.tar')
  writeFileSync(`${resumed}.part`, bytes.subarray(0, 2))
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.range, 'bytes=2-')
    return response(bytes.subarray(2), 206, {
      'content-range': `bytes 2-${bytes.length - 1}/${bytes.length}`,
    })
  }
  await downloadAsset(url, resumed, bytes.length, digest)
  assert.deepEqual(readFileSync(resumed), bytes)

  const rejectedRange = path.join(root, 'bad-range.tar')
  writeFileSync(`${rejectedRange}.part`, bytes.subarray(0, 2))
  globalThis.fetch = async () =>
    response(bytes.subarray(2), 206, {
      'content-range': `bytes 0-${bytes.length - 3}/${bytes.length}`,
    })
  await assert.rejects(
    downloadAsset(url, rejectedRange, bytes.length, digest),
    /Invalid range response/,
  )

  const oversizedHeader = path.join(root, 'oversized-header.tar')
  globalThis.fetch = async () =>
    response(bytes, 200, { 'content-length': String(bytes.length + 1) })
  await assert.rejects(
    downloadAsset(url, oversizedHeader, bytes.length, digest),
    /Download exceeds signed size/,
  )

  const oversizedChunk = path.join(root, 'oversized-chunk.tar')
  globalThis.fetch = async () =>
    response(Buffer.alloc(bytes.length + 1), 200, { 'content-length': '1' })
  await assert.rejects(
    downloadAsset(url, oversizedChunk, bytes.length, digest),
    /Download exceeds signed size/,
  )

  const truncated = path.join(root, 'truncated.tar')
  globalThis.fetch = async () => response(bytes.subarray(0, 2))
  await assert.rejects(
    downloadAsset(url, truncated, bytes.length, digest),
    /truncated response/,
  )

  const redirectedResume = path.join(root, 'redirected-resume.tar')
  writeFileSync(`${redirectedResume}.part`, bytes.subarray(0, 2))
  globalThis.fetch = async () => {
    const redirected = response(bytes.subarray(2), 206, {
      'content-range': `bytes 2-${bytes.length - 1}/${bytes.length}`,
    })
    Object.defineProperty(redirected, 'url', {
      value: 'http://example.test/asset',
    })
    return redirected
  }
  await assert.rejects(
    downloadAsset(url, redirectedResume, bytes.length, digest),
    /non-HTTPS redirect/,
  )

  const restartedResponse = path.join(root, 'restarted-response.tar')
  writeFileSync(`${restartedResponse}.part`, bytes.subarray(0, 2))
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.headers.range, 'bytes=2-')
    return response(bytes)
  }
  await downloadAsset(url, restartedResponse, bytes.length, digest)
  assert.deepEqual(readFileSync(restartedResponse), bytes)

  const restarted = path.join(root, 'restarted.tar')
  writeFileSync(`${restarted}.part`, bytes.subarray(0, 2))
  let attempts = 0
  globalThis.fetch = async () =>
    ++attempts === 1 ? response('', 416) : response(bytes)
  await downloadAsset(url, restarted, bytes.length, digest)
  assert.deepEqual(readFileSync(restarted), bytes)

  let retryFailures = 0
  globalThis.fetch = async () => {
    retryFailures++
    return response(bytes, 503)
  }
  await assert.rejects(
    downloadAsset(
      url,
      path.join(root, 'unavailable.tar'),
      bytes.length,
      digest,
    ),
    /after 5 attempts/,
  )
  assert.equal(retryFailures, 5)

  globalThis.fetch = async () => response(bytes)
  await downloadAsset(url, destination, bytes.length, digest)
  await downloadAsset(url, destination, bytes.length, digest)
  await assert.rejects(
    downloadAsset(url, path.join(root, 'wrong.tar'), bytes.length, 'wrong'),
    /SHA-256 mismatch/,
  )
  const partial = path.join(root, 'oversize.tar.part')
  writeFileSync(partial, Buffer.alloc(bytes.length + 1))
  await assert.rejects(
    downloadAsset(url, path.join(root, 'oversize.tar'), bytes.length, digest),
    /Partial download exceeds signed size/,
  )
})

test('Jouet bundle command assembles a verified local bundle and honors explicit push', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-build-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bytes = Buffer.from('signed archive')
  const policy = {
    expectedIssuer: 'https://issuer.example',
    expectedCertificateIdentity: 'https://example.test/workflow',
    expectedProject: 'owner/jouet',
    expectedSourceTag: 'v1.2.3',
    expectedSourceCommit: 'abc123',
  }
  const runtime = {
    version: '1.2.3',
    source: {
      release: 'https://example.test/releases/v1.2.3',
      signatureBundle: 'https://example.test/signature.json',
      verificationPolicy: policy,
    },
    artifacts: {
      linux: {
        url: 'https://example.test/jouet.tar',
        format: 'tar',
        sha256: sha256(bytes),
      },
      macos: {
        url: 'https://example.test/jouet-macos.tar',
        format: 'tar',
        sha256: sha256(bytes),
      },
    },
  }
  const statement = { predicateType: 'https://packslip.dev/release/v1' }
  const predicateArtifacts = new Map([
    ['jouet.tar', { size: bytes.length }],
    ['jouet-macos.tar', { size: bytes.length }],
  ])
  const invoke = async (
    output?: string,
    pushEnabled = false,
    jsonOutput = true,
  ) => {
    const chunks: string[] = []
    let orasChecks = 0
    let pushed = 0
    await main(
      [
        '--repository',
        'ghcr.io/example/jouet',
        ...(output ? ['--output', output] : []),
        ...(jsonOutput ? ['--json'] : []),
        ...(pushEnabled ? ['--push'] : []),
      ],
      {
        runtime,
        write: value => chunks.push(value),
        fetchBytes: async url => {
          assert.equal(url, runtime.source.signatureBundle)
          return Buffer.from('signed metadata')
        },
        verifyBundle: (file, selectedRuntime) => {
          assert.equal(selectedRuntime, runtime)
          assert.equal(existsSync(file), true)
          return { statement, predicateArtifacts }
        },
        downloadAsset: async (url, destination, size, digest) => {
          assert.ok(
            Object.values(runtime.artifacts).some(item => item.url === url),
          )
          assert.equal(size, bytes.length)
          assert.equal(digest, sha256(bytes))
          writeFileSync(destination, bytes)
        },
        run: (_command, args) => {
          assert.ok(args.includes('--artifact'))
          return ''
        },
        checkOras: () => orasChecks++,
        pushWithOras: (...args) => {
          pushed++
          assert.equal(args[0], 'ghcr.io/example/jouet')
          return {
            digest: 'sha256:' + 'a'.repeat(64),
            reference: 'ghcr.io/example/jouet@sha256:' + 'a'.repeat(64),
            tag: args[1],
            contentIndexSha256: args[2],
          }
        },
      },
    )
    const outputText = chunks.join('')
    return {
      result: jsonOutput ? JSON.parse(outputText) : undefined,
      output: outputText,
      orasChecks,
      pushed,
    }
  }

  const localOutput = path.join(root, 'local')
  const local = await invoke(localOutput)
  assert.equal(local.result.status, 'built')
  assert.equal(local.result.verified, true)
  assert.equal(local.orasChecks, 0)
  assert.equal(local.pushed, 0)
  assert.equal(
    existsSync(path.join(localOutput, '.vowen-publish-state.json')),
    false,
  )
  assert.equal(
    JSON.parse(readFileSync(path.join(localOutput, 'bundle.json'), 'utf8'))
      .artifacts.length,
    2,
  )
  assert.ok(
    JSON.parse(readFileSync(path.join(localOutput, 'index.json'), 'utf8')).files
      .length >= 7,
  )

  const defaultOutput = await invoke()
  assert.equal(defaultOutput.result.status, 'built')
  assert.match(defaultOutput.result.output, /vowen-jouet-publish-.*\/bundle$/)
  rmSync(path.dirname(defaultOutput.result.output), {
    recursive: true,
    force: true,
  })

  const pushed = await invoke(path.join(root, 'pushed'), true)
  assert.equal(pushed.result.digest, 'sha256:' + 'a'.repeat(64))
  assert.equal(pushed.orasChecks, 1)
  assert.equal(pushed.pushed, 1)

  const textBuilt = await invoke(path.join(root, 'text-built'), false, false)
  assert.match(textBuilt.output, /Built verified Jouet bundle at/u)
  const textPushed = await invoke(path.join(root, 'text-pushed'), true, false)
  assert.match(textPushed.output, /Published verified Jouet bundle:/u)

  const unexpectedOutput = path.join(root, 'unexpected')
  mkdirSync(unexpectedOutput)
  writeFileSync(path.join(unexpectedOutput, 'keep.txt'), 'keep')
  await assert.rejects(
    main(
      ['--repository', 'ghcr.io/example/jouet', '--output', unexpectedOutput],
      { runtime, write: () => {} },
    ),
    /Unexpected file in publish output/,
  )
  assert.equal(
    readFileSync(path.join(unexpectedOutput, 'keep.txt'), 'utf8'),
    'keep',
  )

  const fileOutput = path.join(root, 'not-a-directory')
  writeFileSync(fileOutput, 'file')
  await assert.rejects(
    main(['--repository', 'ghcr.io/example/jouet', '--output', fileOutput], {
      runtime,
      write: () => {},
    }),
    /Output path must be a real directory/,
  )

  const mismatchedState = path.join(root, 'mismatched-state')
  mkdirSync(mismatchedState)
  writeFileSync(path.join(mismatchedState, '.vowen-publish-state.json'), '{}')
  await assert.rejects(
    main(
      ['--repository', 'ghcr.io/example/jouet', '--output', mismatchedState],
      { runtime, write: () => {} },
    ),
    /belongs to a different Jouet bundle/,
  )

  const missingSize = path.join(root, 'missing-size')
  await assert.rejects(
    main(['--repository', 'ghcr.io/example/jouet', '--output', missingSize], {
      runtime,
      write: () => {},
      fetchBytes: async () => Buffer.from('signature'),
      verifyBundle: () => ({ statement, predicateArtifacts: new Map() }),
    }),
    /no valid size/,
  )
})

test('Jouet bundle verification rejects an unpinned runtime version before invoking tools', () => {
  assert.throws(
    () =>
      verifyBundle('missing.json', {
        version: '2.0.0',
        source: { verificationPolicy: { expectedVersion: '1.0.0' } },
      }),
    /does not match its pinned verification policy/,
  )
})

test('Jouet bundle verification enforces the signed source and artifact metadata', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-statement-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const policy = {
    expectedPredicateType: 'https://example.test/release',
    expectedProject: 'project',
    expectedVersion: '1.0.0',
    expectedSourceRepo: 'owner/repo',
    expectedSourceTag: 'v1.0.0',
    expectedSourceCommit: 'abc123',
    expectedIssuer: 'issuer',
    expectedCertificateIdentity: 'signer',
  }
  const artifact = {
    url: 'https://example.test/jouet.tar',
    format: 'tar',
    sha256: 'digest',
    binaries: ['jouet'],
  }
  const runtime = {
    version: '1.0.0',
    source: { verificationPolicy: policy },
    artifacts: {
      linux: artifact,
      macos: { ...artifact, url: 'https://example.test/jouet-macos.tar' },
    },
    runtimeRequirements: {
      linux: { libraries: ['libc'] },
      macos: { libraries: ['libc'] },
    },
  }
  const statement = {
    predicateType: policy.expectedPredicateType,
    subject: [
      { name: 'jouet.tar', digest: { sha256: artifact.sha256 } },
      { name: 'jouet-macos.tar', digest: { sha256: artifact.sha256 } },
    ],
    predicate: {
      project: policy.expectedProject,
      version: policy.expectedVersion,
      source: {
        repo: policy.expectedSourceRepo,
        tag: policy.expectedSourceTag,
        commit: policy.expectedSourceCommit,
      },
      artifacts: [
        {
          name: 'jouet.tar',
          url: artifact.url,
          format: artifact.format,
          bin: artifact.binaries,
          requires: { libs: ['libc'] },
        },
        {
          name: 'jouet-macos.tar',
          url: 'https://example.test/jouet-macos.tar',
          format: artifact.format,
          bin: artifact.binaries,
          requires: { libs: ['libc'] },
        },
      ],
    },
  }
  const bundle = path.join(root, 'bundle.json')
  const writeStatement = value =>
    writeFileSync(
      bundle,
      JSON.stringify({
        dsseEnvelope: {
          payload: Buffer.from(JSON.stringify(value)).toString('base64'),
        },
      }),
    )
  writeStatement(statement)
  const execute = () => ''
  const verified = verifyBundle(bundle, runtime, execute)
  assert.equal(verified.statement.predicateType, policy.expectedPredicateType)
  assert.equal(verified.predicateArtifacts.get('jouet.tar').size, undefined)
  writeFileSync(bundle, JSON.stringify({ dsseEnvelope: {} }))
  assert.throws(() => verifyBundle(bundle, runtime, execute), SyntaxError)
  writeStatement({
    ...statement,
    predicate: {
      ...statement.predicate,
      source: { ...statement.predicate.source, commit: 'different-commit' },
    },
  })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /does not match the pinned Jouet project/u,
  )
  writeStatement({ ...statement, subject: [] })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /subject digest mismatch/,
  )
  writeStatement({ ...statement, subject: undefined })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /subject digest mismatch/,
  )
  writeStatement({
    ...statement,
    predicate: {
      ...statement.predicate,
      artifacts: [
        { ...statement.predicate.artifacts[0], url: 'https://other.test/file' },
      ],
    },
  })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /artifact metadata mismatch/,
  )
  writeStatement({
    ...statement,
    predicate: { ...statement.predicate, artifacts: undefined },
  })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /artifact metadata mismatch/,
  )
  writeStatement({
    ...statement,
    predicate: {
      ...statement.predicate,
      artifacts: [
        { ...statement.predicate.artifacts[0], requires: { libs: [] } },
      ],
    },
  })
  assert.throws(
    () => verifyBundle(bundle, runtime, execute),
    /host requirements mismatch/,
  )
  writeStatement({
    ...statement,
    predicate: {
      ...statement.predicate,
      artifacts: statement.predicate.artifacts.map(item => ({
        ...item,
        requires: undefined,
      })),
    },
  })
  assert.doesNotThrow(() =>
    verifyBundle(
      bundle,
      { ...runtime, runtimeRequirements: undefined },
      execute,
    ),
  )
})

test('Jouet bundle checks ORAS versions and validates content-addressed push results', () => {
  const executeVersion = version => (command, args) => {
    assert.equal(command, 'oras')
    assert.deepEqual(args, ['version'])
    return `Version: ${version}`
  }
  assert.equal(checkOras(executeVersion('1.3.0')), undefined)
  assert.throws(
    () => checkOras(executeVersion('1.2.9')),
    /ORAS 1\.3\.0 or newer/,
  )
  assert.throws(
    () => checkOras(executeVersion('unknown')),
    /ORAS 1\.3\.0 or newer/,
  )

  const calls = []
  const execute = (command, args, options) => {
    calls.push({ command, args, options })
    return args[0] === 'version'
      ? 'Version: 1.3.0'
      : JSON.stringify({ digest: 'sha256:abc123' })
  }
  const result = pushWithOras(
    'ghcr.io/example/vowen',
    'jouet-sha256-abc',
    'sha256:abc',
    ['/bundle/README.md'],
    '/bundle',
    execute,
  )
  assert.equal(result.reference, 'ghcr.io/example/vowen@sha256:abc123')
  assert.equal(calls.length, 2)
  assert.ok(calls[1].args.includes('README.md:text/markdown'))
  assert.equal(calls[1].options.cwd, '/bundle')
  assert.throws(
    () =>
      pushWithOras(
        'ghcr.io/example/vowen',
        'tag',
        'hash',
        [],
        '/bundle',
        (command, args) => (args[0] === 'version' ? 'Version: 1.3.0' : '{}'),
      ),
    /did not return the published OCI manifest digest/,
  )
})
