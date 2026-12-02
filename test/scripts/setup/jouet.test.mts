import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { symlinkSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  compareVersions,
  assertVerifierPin,
  checkPlatformRequirements,
  assertArchiveMembers,
  atomicWrite,
  describeSetup,
  download,
  existingTrustState,
  installWrapper,
  main,
  normalizeVowenHookCommands,
  parseCli,
  plan,
  platformKey,
  readJson,
  rewriteHookCommands,
  run as runCommand,
  safeDirectory,
  safeLocalFile,
  safeTarget,
  signedStatement,
  validateRoot,
  versionAtLeast,
} from '../../../scripts/setup/jouet.mts'

const script = fileURLToPath(
  new URL('../../../scripts/setup/jouet.mts', import.meta.url),
)

function run(args: string[]) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: path.dirname(script),
    encoding: 'utf8',
    timeout: 10_000,
  })
}

test('Jouet setup describes and documents its command without side effects', () => {
  const help = run(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /Usage: node scripts\/setup\/jouet\.mts/)
  const described = run(['--describe'])
  assert.equal(described.status, 0, described.stderr)
  const command = JSON.parse(described.stdout)
  assert.equal(command.name, 'setup/jouet')
  assert.equal(command.mutates, true)
  assert.equal(command.globalEffects, false)
})

test('Jouet setup rejects missing and unsupported harness options', () => {
  const missing = run([])
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /Choose one --agent/)
  const invalid = run(['--agent', 'unknown', '--dry-run'])
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /Invalid value.*agent|agent.*unknown/i)
})

test('Jouet command runner reports spawn and nonzero exit failures', () => {
  assert.throws(
    () => runCommand('/missing/vowen-test-command', []),
    /missing\/vowen-test-command:.*ENOENT/,
  )
  assert.throws(
    () =>
      runCommand(process.execPath, [
        '-e',
        "process.stderr.write('expected failure'); process.exit(2)",
      ]),
    /failed \(2\): expected failure/,
  )
  assert.throws(
    () =>
      runCommand(process.execPath, [
        '-e',
        "process.stdout.write('stdout failure'); process.exit(3)",
      ]),
    /failed \(3\): stdout failure/,
  )
})

test('Jouet verifier pin rejects bytes that differ from the reviewed digest', () => {
  assert.throws(
    () => assertVerifierPin(Buffer.from('changed'), 'expected'),
    /hash does not match/,
  )
})

test('Jouet setup requires the repository root and rejects nested directories', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-root-'))
  const nested = path.join(root, 'nested')
  mkdirSync(nested)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const result = run(['--agent', 'codex', '--root', nested, '--dry-run'])
  assert.equal(result.status, 1)
  assert.match(
    result.stderr,
    /not a git repository|Run setup at the repository root/,
  )
  const initialized = spawnSync('git', ['init', '--quiet', root], {
    encoding: 'utf8',
  })
  assert.equal(initialized.status, 0, initialized.stderr)
  assert.equal(validateRoot(root), realpathSync(root))
  assert.throws(() => validateRoot(nested), /Run setup at the repository root/)
  const preview = run([
    '--agent',
    'codex',
    '--root',
    root,
    '--dry-run',
    '--json',
  ])
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).type, 'preview')
  assert.equal(existsSync(path.join(root, '.vowen')), false)
})

test('Jouet setup exposes stable CLI and planning behavior', () => {
  assert.deepEqual(parseCli(['--help']), { help: true, describe: false })
  assert.equal(parseCli(['--describe']).describe, true)
  assert.equal(parseCli(['--agent', 'codex', '--dry-run']).dryRun, true)
  assert.equal(describeSetup().globalEffects, false)
  const preview = plan('/repo', 'codex', { version: '1.2.3' }, 'linux')
  assert.equal(preview.version, '1.2.3')
  assert.ok(preview.targets.includes('.codex/hooks.json'))
  assert.throws(() => plan('/repo', 'unknown', {}, 'linux'), TypeError)
})

test('Jouet setup validates versions, JSON, allowlisted paths, and filesystem types', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-safe-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(versionAtLeast('2.1', '2.0.9'), true)
  assert.equal(versionAtLeast('1.9', '2.0'), false)
  assert.equal(versionAtLeast('1.2.3', '1.2.3'), true)
  assert.equal(compareVersions('1.0.0-rc.2', '1.0.0-rc.10'), -1)
  assert.equal(compareVersions('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.2'), -1)
  assert.equal(compareVersions('1.0.0-rc.alpha', '1.0.0-rc.1'), 1)
  assert.equal(compareVersions('1.0.0-rc', '1.0.0-rc.1'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc'), 1)
  assert.equal(compareVersions('1.0.0-alpha', '1.0.0-beta'), -1)
  assert.equal(compareVersions('1.0.0-1', '1.0.0-alpha'), -1)
  assert.equal(compareVersions('1.0.0-rc.1', '1.0.0-rc.1'), 0)
  assert.equal(compareVersions('1.0.0-rc.alpha', '1.0.0-rc.alpha'), 0)
  assert.throws(
    () => compareVersions('v1', '1.0.0'),
    /Unsupported semantic version/,
  )
  assert.equal(
    safeTarget(root, '.codex/hooks.json'),
    path.join(root, '.codex/hooks.json'),
  )
  assert.throws(() => safeTarget(root, '../escape'), /unexpected target/)
  assert.throws(
    () => safeTarget(path.parse(root).root, '.codex/hooks.json'),
    /Target escapes repository/,
  )
  const nonDirectoryRoot = path.join(root, 'not-a-directory')
  writeFileSync(nonDirectoryRoot, 'file')
  assert.throws(() => safeTarget(nonDirectoryRoot, '.codex/hooks.json'), {
    code: 'ENOTDIR',
  })
  assert.throws(
    () => safeTarget(root, '.codex/hooks.json', false),
    /Expected file is missing/,
  )
  const dir = safeDirectory(root, '.vowen/cache')
  assert.equal(dir, path.join(root, '.vowen/cache'))
  const regular = path.join(root, 'regular')
  writeFileSync(regular, '{}')
  safeLocalFile(regular)
  assert.deepEqual(readJson(regular, 'fixture'), {})
  assert.throws(
    () => readJson(path.join(root, 'missing'), 'fixture'),
    /fixture/,
  )
  const link = path.join(root, '.vowen/tools.lock.json')
  symlinkSync(regular, link)
  assert.throws(() => safeTarget(root, '.vowen/tools.lock.json'), /non-regular/)
  assert.throws(() => safeLocalFile(link), /non-regular/)
  const parentLink = path.join(root, '.codex')
  symlinkSync(path.dirname(regular), parentLink)
  assert.throws(
    () => safeTarget(root, '.codex/hooks.json'),
    /symlink or non-directory parent/,
  )
  assert.throws(
    () => safeDirectory(root, '.codex/cache'),
    /symlink or non-directory/,
  )
})

test('Jouet setup rejects unsupported Node versions before parsing options', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process.versions, 'node')
  Object.defineProperty(process.versions, 'node', {
    ...descriptor,
    value: '25.9.0',
  })
  try {
    await assert.rejects(main(['--help']), /Node.js 26 or newer is required/)
  } finally {
    Object.defineProperty(process.versions, 'node', descriptor!)
  }
})

test('Jouet platform selection maps supported release targets and rejects unpublished targets', () => {
  assert.equal(
    platformKey({ platform: 'darwin', arch: 'arm64' }),
    'aarch64-apple-darwin',
  )
  assert.equal(
    platformKey({ platform: 'win32', arch: 'x64' }),
    'x86_64-pc-windows-msvc',
  )
  assert.equal(
    platformKey({
      platform: 'linux',
      arch: 'arm64',
      glibcVersionRuntime: '2.35',
    }),
    'aarch64-unknown-linux-gnu',
  )
  assert.equal(
    platformKey({ platform: 'linux', arch: 'x64', glibcVersionRuntime: null }),
    'x86_64-unknown-linux-musl',
  )
  const hostGlibc = process.report?.getReport()?.header?.glibcVersionRuntime
  assert.equal(
    platformKey({ platform: 'linux', arch: 'arm64' }),
    `aarch64-unknown-linux-${hostGlibc ? 'gnu' : 'musl'}`,
  )
  assert.throws(
    () => platformKey({ platform: 'darwin', arch: 'x64' }),
    /does not publish an x86_64 macOS binary/,
  )
  assert.throws(
    () => platformKey({ platform: 'linux', arch: 'riscv64' }),
    /Unsupported CPU architecture: riscv64/,
  )
  assert.throws(
    () => platformKey({ platform: 'freebsd', arch: 'x64' }),
    /Unsupported operating system: freebsd/,
  )
})

test('Jouet glibc requirements accept supported hosts and explain older hosts', () => {
  const descriptor = {
    runtimeRequirements: { linux: { glibcMin: '2.28' } },
  }
  assert.doesNotThrow(() =>
    checkPlatformRequirements('linux', descriptor, {
      glibcVersionRuntime: '2.38',
    }),
  )
  assert.throws(
    () =>
      checkPlatformRequirements('linux', descriptor, {
        glibcVersionRuntime: '2.17',
      }),
    /requires glibc 2\.28 or newer; detected 2\.17/,
  )
  assert.throws(
    () =>
      checkPlatformRequirements('linux', descriptor, {
        glibcVersionRuntime: null,
      }),
    /no glibc runtime/,
  )
  if (process.report?.getReport()?.header?.glibcVersionRuntime) {
    assert.doesNotThrow(() => checkPlatformRequirements('linux', descriptor))
  } else {
    assert.throws(
      () => checkPlatformRequirements('linux', descriptor),
      /no glibc runtime/,
    )
  }
})

test('Jouet setup protects pinned trust and checks platform runtime requirements', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-trust-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const policy = {
    expectedCertificateIdentity: 'signer',
    expectedIssuer: 'issuer',
    expectedProject: 'project',
  }
  const descriptor = {
    version: '2.0.0',
    source: { verificationPolicy: policy },
  }
  mkdirSync(path.join(root, '.vowen'))
  writeFileSync(
    path.join(root, '.vowen/tools.lock.json'),
    JSON.stringify({
      schemaVersion: 1,
      bundles: {
        'agent-workflow/jouet/repo': {
          version: '2.1.0',
          signer: 'signer',
          issuer: 'issuer',
          project: 'project',
        },
      },
    }),
  )
  assert.throws(() => existingTrustState(root, descriptor), /downgrade/)
  assert.throws(
    () =>
      existingTrustState(root, {
        ...descriptor,
        version: '2.2.0',
        source: {
          verificationPolicy: { ...policy, expectedIssuer: 'changed' },
        },
      }),
    /trust migration/,
  )
  writeFileSync(
    path.join(root, '.vowen/tools.lock.json'),
    JSON.stringify({ schemaVersion: 9, bundles: {} }),
  )
  assert.throws(
    () => existingTrustState(root, descriptor),
    /unsupported schema/,
  )

  assert.doesNotThrow(() => checkPlatformRequirements('linux', {}))
  assert.throws(
    () =>
      checkPlatformRequirements('linux', {
        runtimeRequirements: { linux: { glibcMin: '999.0' } },
      }),
    /requires glibc 999\.0 or newer/,
  )
  assert.match(platformKey(), /apple-darwin|unknown-linux|windows-msvc/)
  const moduleUrl = new URL('../../../scripts/setup/jouet.mts', import.meta.url)
    .href
  const unsupported = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `Object.defineProperty(process, 'platform', { value: 'freebsd' }); const { platformKey } = await import(${JSON.stringify(moduleUrl)}); try { platformKey() } catch (error) { console.log(error.message) }`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(unsupported.status, 0, unsupported.stderr)
  assert.match(unsupported.stdout, /Unsupported operating system: freebsd/)
  const unsupportedArch = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `Object.defineProperty(process, 'arch', { value: 'riscv64' }); const { platformKey } = await import(${JSON.stringify(moduleUrl)}); try { platformKey() } catch (error) { console.log(error.message) }`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(unsupportedArch.status, 0, unsupportedArch.stderr)
  assert.match(unsupportedArch.stdout, /Unsupported CPU architecture: riscv64/)
})

test('Jouet setup rewrites hook commands and creates executable wrappers', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-wrapper-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const original = {
    hooks: [{ command: 'exec "$root/.vowen/bin/jouet" hook before tool' }],
  }
  const normalized = normalizeVowenHookCommands(structuredClone(original))
  assert.match(normalized.hooks[0].command, /command -v jouet/)
  const normalizedFallback = normalizeVowenHookCommands({
    command: 'exec "$root/.vowen/bin/jouet" hook after write; echo {}',
    powershell: "if (Get-Command 'jouet.cmd') hook after write; else { '{}' }",
  })
  assert.match(normalizedFallback.command, /echo \{\}/)
  assert.match(normalizedFallback.powershell, /else \{ '\{\}' \}/)
  const normalizedNoFallback = normalizeVowenHookCommands({
    powershell: "if (Get-Command 'jouet.cmd') hook before tool",
  })
  assert.doesNotMatch(normalizedNoFallback.powershell, /else/)
  const rewritten = rewriteHookCommands(normalized)
  assert.match(rewritten.hooks[0].command, /\.vowen\/bin\/jouet/)
  const rewrittenWindows = rewriteHookCommands({
    command:
      "sh -c 'command -v jouet >/dev/null 2>&1 || exit 0; exec jouet hook before tool'",
    powershell:
      "if (Get-Command jouet) { jouet hook before tool } else { '{}' }",
  })
  assert.match(rewrittenWindows.command, /git rev-parse --show-toplevel/)
  assert.match(rewrittenWindows.powershell, /\.vowen\\bin\\jouet\.cmd/)
  const rewrittenNoFallback = rewriteHookCommands({
    powershell: 'if (Get-Command jouet) { jouet hook before tool }',
  })
  assert.doesNotMatch(rewrittenNoFallback.powershell, /else/)
  assert.equal(normalizeVowenHookCommands(null), null)
  assert.equal(rewriteHookCommands(false), false)
  installWrapper(
    root,
    'linux',
    '/repo/.vowen/runtime/tools/jouet/1.2.3/linux/jouet',
  )
  assert.match(
    readFileSync(path.join(root, '.vowen/bin/jouet'), 'utf8'),
    /exec .*runtime\/tools\/jouet/,
  )
  installWrapper(
    root,
    'win32',
    '/repo/.vowen/runtime/tools/jouet/1.2.3/win32/jouet.exe',
  )
  assert.match(
    readFileSync(path.join(root, '.vowen/bin/jouet.cmd'), 'utf8'),
    /jouet\.exe/,
  )
})

test('Jouet setup preserves trusted lock state and writes targets atomically', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-lock-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const policy = {
    expectedCertificateIdentity: 'signer',
    expectedIssuer: 'issuer',
    expectedProject: 'project',
  }
  const descriptor = {
    version: '1.0.0',
    source: { verificationPolicy: policy },
  }
  assert.deepEqual(existingTrustState(root, descriptor), {
    lock: { schemaVersion: 1, bundles: {} },
    hash: null,
    jouet: {},
  })
  const lockText = '{"schemaVersion":1,"bundles":{}}'
  atomicWrite(root, '.vowen/tools.lock.json', Buffer.from(lockText), null)
  const trusted = existingTrustState(root, descriptor)
  assert.equal(trusted.lock.schemaVersion, 1)
  assert.equal(
    trusted.hash,
    createHash('sha256').update(lockText).digest('hex'),
  )
  assert.throws(
    () => atomicWrite(root, '.vowen/tools.lock.json', Buffer.from('{}'), null),
    /Target changed during setup/,
  )
})

test('Jouet setup verifies signed release metadata and archive members', t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-verify-'))
  const source = path.join(root, 'source')
  const staging = path.join(root, 'staging')
  mkdirSync(source)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const policy = {
    expectedPredicateType: 'https://example.test/release',
    expectedProject: 'project',
    expectedVersion: '1.0.0',
    expectedSourceRepo: 'owner/repo',
    expectedSourceTag: 'v1.0.0',
    expectedSourceCommit: 'abc123',
  }
  const archive = {
    url: 'https://example.test/jouet.tar',
    format: 'tar',
    sha256: 'digest',
    binaries: ['jouet'],
  }
  const descriptor = {
    artifacts: { linux: archive },
    runtimeRequirements: { linux: { libraries: [] } },
    source: { verificationPolicy: policy },
  }
  const artifactName = 'jouet.tar'
  const statement = {
    predicateType: policy.expectedPredicateType,
    subject: [{ name: artifactName, digest: { sha256: archive.sha256 } }],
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
          name: artifactName,
          url: archive.url,
          format: archive.format,
          bin: archive.binaries,
          requires: { libs: [] },
        },
      ],
    },
  }
  const bundle = path.join(root, 'bundle.json')
  writeFileSync(
    bundle,
    JSON.stringify({
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
      },
    }),
  )
  assert.deepEqual(signedStatement(bundle, descriptor), statement)
  writeFileSync(bundle, JSON.stringify({ dsseEnvelope: {} }))
  assert.throws(
    () => signedStatement(bundle, descriptor),
    /no DSSE release statement/,
  )
  writeFileSync(
    bundle,
    JSON.stringify({
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
      },
    }),
  )
  assert.throws(
    () =>
      signedStatement(bundle, {
        ...descriptor,
        source: {
          verificationPolicy: { ...policy, expectedSourceCommit: 'other' },
        },
      }),
    /does not match/,
  )
  const rejectStatement = (candidate: unknown, pattern: RegExp) => {
    writeFileSync(
      bundle,
      JSON.stringify({
        dsseEnvelope: {
          payload: Buffer.from(JSON.stringify(candidate)).toString('base64'),
        },
      }),
    )
    assert.throws(() => signedStatement(bundle, descriptor), pattern)
  }
  rejectStatement(
    {
      ...statement,
      subject: [{ name: artifactName, digest: { sha256: 'wrong' } }],
    },
    /subject mismatch/,
  )
  rejectStatement(
    { ...statement, predicate: { ...statement.predicate, artifacts: [] } },
    /omits archive/,
  )
  rejectStatement(
    {
      ...statement,
      predicate: {
        ...statement.predicate,
        artifacts: [
          {
            ...statement.predicate.artifacts[0],
            url: 'https://other.test/archive',
          },
        ],
      },
    },
    /metadata does not match/,
  )
  rejectStatement(
    {
      ...statement,
      predicate: {
        ...statement.predicate,
        artifacts: [
          {
            ...statement.predicate.artifacts[0],
            requires: { libs: ['libc.so'] },
          },
        ],
      },
    },
    /host requirements do not match/,
  )
  writeFileSync(
    bundle,
    JSON.stringify({
      dsseEnvelope: {
        payload: Buffer.from(JSON.stringify(statement)).toString('base64'),
      },
    }),
  )
  for (const file of ['jouet', 'LICENSE', 'NOTICE'])
    writeFileSync(path.join(source, file), file)
  const archivePath = path.join(root, 'archive.tar')
  const tar = spawnSync(
    'tar',
    ['-cf', archivePath, '-C', source, 'jouet', 'LICENSE', 'NOTICE'],
    { encoding: 'utf8' },
  )
  assert.equal(tar.status, 0, tar.stderr)
  assertArchiveMembers(archivePath, 'tar', staging, ['jouet'])
  const compressedArchive = path.join(root, 'archive.tar.gz')
  const compressed = spawnSync(
    'tar',
    ['-czf', compressedArchive, '-C', source, 'jouet', 'LICENSE', 'NOTICE'],
    { encoding: 'utf8' },
  )
  assert.equal(compressed.status, 0, compressed.stderr)
  assertArchiveMembers(
    compressedArchive,
    'tar.gz',
    path.join(root, 'compressed-staging'),
    ['jouet'],
  )
  if (process.platform !== 'win32') {
    symlinkSync('jouet', path.join(source, 'linked-jouet'))
    const linkedArchive = path.join(root, 'linked.tar')
    const linkedTar = spawnSync(
      'tar',
      ['-cf', linkedArchive, '-C', source, 'linked-jouet', 'LICENSE', 'NOTICE'],
      { encoding: 'utf8' },
    )
    assert.equal(linkedTar.status, 0, linkedTar.stderr)
    assert.throws(
      () =>
        assertArchiveMembers(
          linkedArchive,
          'tar',
          path.join(root, 'linked-stage'),
          ['linked-jouet'],
        ),
      /non-regular member/u,
    )
  }
  assert.throws(
    () =>
      assertArchiveMembers(archivePath, 'tar', path.join(root, 'bad'), [
        'other',
      ]),
    /Unexpected archive members/,
  )
})

test('Jouet downloader enforces HTTPS, response limits, and bounded retries', async () => {
  let fetchCalls = 0
  let cancelled = false
  const response = (
    options: {
      url?: string
      status?: number
      length?: string | null
      chunks?: Buffer[]
    } = {},
  ) => ({
    url: options.url ?? 'https://example.test/archive',
    status: options.status ?? 200,
    ok: (options.status ?? 200) >= 200 && (options.status ?? 200) < 300,
    headers: { get: () => options.length ?? null },
    body: {
      getReader: () => {
        let index = 0
        return {
          read: async () =>
            index < (options.chunks ?? [Buffer.from('ok')]).length
              ? { done: false, value: options.chunks![index++] }
              : { done: true },
          cancel: async () => {
            cancelled = true
          },
        }
      },
    },
  })
  const fetchOk = async () => {
    fetchCalls++
    return response({ chunks: [Buffer.from('a'), Buffer.from('b')] })
  }
  assert.equal(
    (await download('https://example.test/archive', 2, fetchOk)).toString(),
    'ab',
  )
  assert.equal(fetchCalls, 1)
  await assert.rejects(download('http://example.test/archive', 10), /non-HTTPS/)

  await assert.rejects(
    download('https://example.test/archive', 10, async () =>
      response({ url: 'http://example.test/archive' }),
    ),
    /non-HTTPS download redirect/,
  )
  await assert.rejects(
    download('https://example.test/archive', 10, async () =>
      response({ length: '11' }),
    ),
    /exceeds the 10-byte limit/,
  )
  await assert.rejects(
    download('https://example.test/archive', 10, async () =>
      response({ chunks: [Buffer.alloc(11)] }),
    ),
    /exceeds the 10-byte limit/,
  )
  assert.equal(cancelled, true)
  fetchCalls = 0
  const fetchUnavailable = async () => {
    fetchCalls++
    return response({ status: 503 })
  }
  await assert.rejects(
    download('https://example.test/archive', 10, fetchUnavailable),
    /after 3 attempts/,
  )
  assert.equal(fetchCalls, 3)
  await assert.rejects(
    download('https://example.test/archive', 10, async () =>
      response({ status: 404 }),
    ),
    /Download failed \(404\)/,
  )
})

test('Jouet setup installs a verified archive and applies only previewed repo files', async t => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-jouet-main-'))
  const source = path.join(root, 'archive')
  mkdirSync(source)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [name, content] of [
    ['jouet', 'fake executable'],
    ['joue', 'fake companion'],
    ['LICENSE', 'license'],
    ['NOTICE', 'notice'],
  ])
    writeFileSync(path.join(source, name), content)
  const archivePath = path.join(root, 'jouet.tar')
  const packed = spawnSync(
    'tar',
    ['-cf', archivePath, '-C', source, 'jouet', 'joue', 'LICENSE', 'NOTICE'],
    { encoding: 'utf8' },
  )
  assert.equal(packed.status, 0, packed.stderr)
  const archiveBytes = readFileSync(archivePath)
  const archiveName = 'jouet-test.tar'
  const archiveUrl = `https://example.test/${archiveName}`
  const policy = {
    expectedIssuer: 'issuer',
    expectedCertificateIdentity: 'identity',
    expectedProject: 'project',
  }
  const statement = {
    predicateType: 'https://packslip.dev/release/v1',
    predicate: {
      artifacts: [{ name: archiveName, size: archiveBytes.length }],
    },
  }
  const descriptor = {
    version: '0.0.3',
    source: {
      signatureBundle: 'https://example.test/signature',
      verificationPolicy: policy,
    },
    artifacts: {
      fixture: {
        url: archiveUrl,
        sha256: createHash('sha256').update(archiveBytes).digest('hex'),
        format: 'tar',
        binaries: ['jouet', 'joue'],
      },
    },
    runtimeRequirements: { fixture: {} },
  }
  const relativeTargets = [
    '.codex/hooks.json',
    '.agents/skills/jouet-init/SKILL.md',
    '.agents/skills/jouet/SKILL.md',
  ]
  mkdirSync(path.join(root, '.codex'), { recursive: true })
  mkdirSync(path.join(root, '.agents/skills/jouet'), { recursive: true })
  writeFileSync(
    path.join(root, '.codex/hooks.json'),
    JSON.stringify({
      command: 'exec "$root/.vowen/bin/jouet" hook before tool',
    }),
  )
  writeFileSync(
    path.join(root, '.agents/skills/jouet/SKILL.md'),
    'existing skill\n',
  )
  mkdirSync(path.join(root, '.vowen'), { recursive: true })
  writeFileSync(path.join(root, '.vowen/.gitignore'), '/bin/')
  writeFileSync(
    path.join(root, '.vowen/tools.lock.json'),
    JSON.stringify({
      schemaVersion: 1,
      bundles: { unrelated: { version: '1' } },
    }),
  )
  const calls: string[] = []
  const execute = (
    file: string,
    args: string[],
    options: { cwd?: string } = {},
  ) => {
    calls.push(`${path.basename(file)} ${args.join(' ')}`)
    if (file.endsWith('/jouet') && args[0] === '--version')
      return 'jouet 0.0.3\n'
    if (file.endsWith('/jouet') && args[0] === 'setup') {
      const files = relativeTargets.map(relative => ({
        action: args.includes('--dry-run') ? 'create' : 'update',
        path: path.join(realpathSync(options.cwd!), relative),
      }))
      if (!args.includes('--dry-run')) {
        for (const relative of relativeTargets) {
          const target = path.join(options.cwd!, relative)
          mkdirSync(path.dirname(target), { recursive: true })
          writeFileSync(
            target,
            relative.endsWith('.json')
              ? JSON.stringify({
                  command:
                    "sh -c 'command -v jouet >/dev/null 2>&1 || exit 0; exec jouet hook before tool'",
                })
              : `fixture ${relative}\n`,
          )
        }
      }
      return `${JSON.stringify({ files })}\n`
    }
    const result = spawnSync(file, args, { cwd: options.cwd, encoding: 'utf8' })
    if (result.status !== 0) throw new Error(result.stderr || `failed: ${file}`)
    return result.stdout
  }
  const output: string[] = []
  const args = ['--agent', 'codex', '--root', root, '--json']
  const dependencies = {
    root,
    key: 'fixture',
    descriptor,
    download: async (url: string) =>
      url === archiveUrl ? archiveBytes : Buffer.from('signature'),
    signedStatement: () => statement,
    verifyArtifact: () => {},
    run: execute,
    write: (text: string) => output.push(text),
  }
  await main(['--help'], dependencies)
  await main(['--describe'], dependencies)
  await main(['--agent', 'codex', '--root', root, '--dry-run'], dependencies)
  await main([...args, '--dry-run'], dependencies)
  await main(args, dependencies)
  assert.match(output[0], /Usage: node scripts\/setup\/jouet\.mts/)
  assert.equal(JSON.parse(output[1]).name, 'setup/jouet')
  assert.match(output[2], /Plan: install Jouet 0\.0\.3/)
  assert.equal(JSON.parse(output[3]).type, 'preview')
  const result = JSON.parse(output[4])
  assert.equal(result.status, 'installed')
  assert.equal(result.verified, true)
  assert.match(
    readFileSync(path.join(root, '.codex/hooks.json'), 'utf8'),
    /\.vowen\\bin\\jouet|\.vowen\/bin\/jouet/,
  )
  assert.equal(
    readFileSync(path.join(root, '.agents/skills/jouet/SKILL.md'), 'utf8'),
    'fixture .agents/skills/jouet/SKILL.md\n',
  )
  assert.deepEqual(
    JSON.parse(readFileSync(path.join(root, '.vowen/tools.lock.json'), 'utf8'))
      .bundles['agent-workflow/jouet/repo'].agents,
    ['codex'],
  )
  assert.equal(
    readFileSync(path.join(root, '.vowen/.gitignore'), 'utf8'),
    '/bin/\n/runtime/\n/cache/\n',
  )
  assert.ok(
    JSON.parse(readFileSync(path.join(root, '.vowen/tools.lock.json'), 'utf8'))
      .bundles.unrelated,
  )
  assert.ok(calls.some(call => call.includes('setup codex --shared')))

  await assert.rejects(
    main(args, {
      ...dependencies,
      descriptor: { ...descriptor, artifacts: {} },
    }),
    /No pinned Jouet artifact/,
  )

  await assert.rejects(
    main(args, {
      ...dependencies,
      signedStatement: () => ({ predicate: { artifacts: [] } }),
    }),
    /does not specify an asset size/,
  )
  const badAction = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) =>
    file.endsWith('/jouet') &&
    callArgs[0] === 'setup' &&
    callArgs.includes('--dry-run')
      ? JSON.stringify({
          files: [
            {
              action: 'delete',
              path: path.join(realpathSync(options.cwd!), '.codex/hooks.json'),
            },
          ],
        })
      : execute(file, callArgs, options)
  await assert.rejects(
    main(args, { ...dependencies, run: badAction }),
    /Unsupported Jouet setup action/,
  )
  const missingPreviewFiles = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) =>
    file.endsWith('/jouet') &&
    callArgs[0] === 'setup' &&
    callArgs.includes('--dry-run')
      ? JSON.stringify({ status: 'preview' })
      : execute(file, callArgs, options)
  await assert.rejects(
    main(args, { ...dependencies, run: missingPreviewFiles }),
    /preview did not return a files list/,
  )
  let postSetupPreviewCalls = 0
  const missingPostSetupFiles = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (
      file.endsWith('/jouet') &&
      callArgs[0] === 'setup' &&
      callArgs.includes('--dry-run') &&
      ++postSetupPreviewCalls === 2
    ) {
      return JSON.stringify({ status: 'preview' })
    }
    return execute(file, callArgs, options)
  }
  await assert.rejects(
    main(args, { ...dependencies, run: missingPostSetupFiles }),
    /post-setup preview did not return a files list/,
  )
  const outsidePreviewPath = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) =>
    file.endsWith('/jouet') &&
    callArgs[0] === 'setup' &&
    callArgs.includes('--dry-run')
      ? JSON.stringify({
          files: [
            {
              action: 'update',
              path: path.join(
                realpathSync(options.cwd!),
                '.codex/unlisted.json',
              ),
            },
          ],
        })
      : execute(file, callArgs, options)
  await assert.rejects(
    main(args, { ...dependencies, run: outsidePreviewPath }),
    /path outside its repo allowlist/,
  )
  let dryRuns = 0
  const duplicatePath = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (
      file.endsWith('/jouet') &&
      callArgs[0] === 'setup' &&
      callArgs.includes('--dry-run')
    ) {
      dryRuns++
      const target = path.join(realpathSync(options.cwd!), '.codex/hooks.json')
      return JSON.stringify({
        files: Array.from({ length: dryRuns === 1 ? 2 : 1 }, () => ({
          action: 'update',
          path: target,
        })),
      })
    }
    return execute(file, callArgs, options)
  }
  await assert.rejects(
    main(args, { ...dependencies, run: duplicatePath }),
    /contains duplicate paths/,
  )
  let previews = 0
  const unexpectedPostSetup = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (
      file.endsWith('/jouet') &&
      callArgs[0] === 'setup' &&
      callArgs.includes('--dry-run')
    ) {
      previews++
      if (previews === 2) {
        return JSON.stringify({
          files: [
            {
              action: 'update',
              path: path.join(realpathSync(options.cwd!), '.codex/extra.json'),
            },
          ],
        })
      }
    }
    return execute(file, callArgs, options)
  }
  await assert.rejects(
    main(args, { ...dependencies, run: unexpectedPostSetup }),
    /changed an unpreviewed path/,
  )
  let postSetupPreviews = 0
  const unsupportedPostSetupAction = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (
      file.endsWith('/jouet') &&
      callArgs[0] === 'setup' &&
      callArgs.includes('--dry-run')
    ) {
      postSetupPreviews++
      if (postSetupPreviews === 2) {
        return JSON.stringify({
          files: [
            {
              action: 'delete',
              path: path.join(realpathSync(options.cwd!), relativeTargets[0]),
            },
          ],
        })
      }
    }
    return execute(file, callArgs, options)
  }
  await assert.rejects(
    main(args, { ...dependencies, run: unsupportedPostSetupAction }),
    /Unsupported post-setup Jouet action/,
  )

  const noVerifierRoot = path.join(root, 'no-verifier')
  mkdirSync(noVerifierRoot)
  const verifierCommands: string[][] = []
  const runWithoutVerifier = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (file === process.execPath) {
      verifierCommands.push(callArgs)
      return ''
    }
    return execute(file, callArgs, options)
  }
  await main(args, {
    ...dependencies,
    root: noVerifierRoot,
    verifyArtifact: undefined,
    run: runWithoutVerifier,
  })
  assert.ok(verifierCommands.some(callArgs => callArgs.includes('--issuer')))

  const badArchiveRoot = path.join(root, 'bad-archive')
  mkdirSync(badArchiveRoot)
  await assert.rejects(
    main(args, {
      ...dependencies,
      root: badArchiveRoot,
      download: async (url: string) =>
        url === archiveUrl ? Buffer.from('wrong') : Buffer.from('signature'),
    }),
    /Downloaded archive SHA-256 does not match/,
  )

  const wrongVersionRoot = path.join(root, 'wrong-version')
  mkdirSync(wrongVersionRoot)
  const runWrongVersion = (
    file: string,
    callArgs: string[],
    options: { cwd?: string } = {},
  ) => {
    if (file === process.execPath) return ''
    if (file.endsWith('/jouet') && callArgs[0] === '--version')
      return 'jouet 9.9.9\n'
    return execute(file, callArgs, options)
  }
  await assert.rejects(
    main(args, {
      ...dependencies,
      root: wrongVersionRoot,
      verifyArtifact: undefined,
      run: runWrongVersion,
    }),
    /reported unexpected version: jouet 9\.9\.9/,
  )
})
