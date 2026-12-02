import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { tarExecutable } from '../../../.vowen/scripts/archives/tar-executable.mts'
import {
  inspectPackedTarball,
  packAndVerifyWorkspaceArtifacts,
  verifyNativeLeafTarball,
} from '../../../scripts/publish/check-package-artifact.mts'
import type { PackedTarballRecord } from '../../../scripts/publish/check-package-artifact.mts'
import {
  NATIVE_PLATFORM_SPECS,
  stageNativePackages,
} from '../../../scripts/publish/native-packages.mts'
import {
  assertVersionNotPublished,
  buildDryRunPublishArgs,
  buildStagePublishArgs,
  parseNpmStageId,
  publishTarballs,
  sanitizeDryRunEnv,
  validatePublishEnv,
} from '../../../scripts/publish/publish.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const VALID_SHA = 'a'.repeat(40)
const VALID_UUID = '12345678-1234-4123-8123-123456789abc'

function validCiEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    GITHUB_ACTIONS: 'true',
    GITHUB_RUN_ID: '123456',
    GITHUB_RUN_ATTEMPT: '1',
    GITHUB_REPOSITORY: 'vowenpkg/vowen',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_SHA: VALID_SHA,
    ACTIONS_ID_TOKEN_REQUEST_URL:
      'https://token.actions.githubusercontent.com/',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc-request-token',
    ...overrides,
  }
}

test('parseNpmStageId extracts validated UUID from array and object JSON shapes and fails closed on invalid input', () => {
  const arrayJson = JSON.stringify([
    { name: '@vowen/purl', version: '0.1.0', stageId: VALID_UUID },
  ])
  assert.equal(parseNpmStageId(arrayJson, '@vowen/purl', '0.1.0'), VALID_UUID)

  const objectJson = JSON.stringify({
    '@vowen/purl': {
      name: '@vowen/purl',
      version: '0.1.0',
      stageId: VALID_UUID,
    },
  })
  assert.equal(parseNpmStageId(objectJson, '@vowen/purl', '0.1.0'), VALID_UUID)

  assert.throws(
    () => parseNpmStageId('not-json', '@vowen/purl', '0.1.0'),
    /invalid JSON/u,
  )
  assert.throws(
    () =>
      parseNpmStageId(
        JSON.stringify([
          { name: '@vowen/purl', version: '0.1.0', stageId: 'not-a-uuid' },
        ]),
        '@vowen/purl',
        '0.1.0',
      ),
    /Expected one npm stage identity/u,
  )
  assert.throws(
    () =>
      parseNpmStageId(
        JSON.stringify([
          { name: '@vowen/purl', version: '0.1.0', stageId: VALID_UUID },
          { name: '@vowen/purl', version: '0.1.0', stageId: VALID_UUID },
        ]),
        '@vowen/purl',
        '0.1.0',
      ),
    /Expected one npm stage identity/u,
  )
  assert.throws(
    () =>
      parseNpmStageId(
        JSON.stringify([
          { name: '@vowen/other', version: '0.1.0', stageId: VALID_UUID },
        ]),
        '@vowen/purl',
        '0.1.0',
      ),
    /Expected one npm stage identity/u,
  )
})

test('validatePublishEnv enforces OIDC-only posture, rerun guard, ambient token rejection, and repo/ref checks', () => {
  assert.doesNotThrow(() =>
    validatePublishEnv(validCiEnv(), { dryRun: false, distTag: 'latest' }),
  )
  assert.doesNotThrow(() =>
    validatePublishEnv({}, { dryRun: true, distTag: 'next' }),
  )

  for (const key of ['NODE_AUTH_TOKEN', 'NPM_AUTH_TOKEN', 'NPM_TOKEN']) {
    assert.throws(
      () =>
        validatePublishEnv(validCiEnv({ [key]: 'secret' }), {
          dryRun: false,
          distTag: 'latest',
        }),
      new RegExp(`${key} is set`, 'u'),
    )
    assert.throws(
      () =>
        validatePublishEnv(
          { [key]: 'secret' },
          { dryRun: true, distTag: 'latest' },
        ),
      new RegExp(`${key} is set`, 'u'),
    )
  }

  assert.throws(
    () =>
      validatePublishEnv(validCiEnv({ GITHUB_RUN_ATTEMPT: '2' }), {
        dryRun: false,
        distTag: 'latest',
      }),
    /workflow reruns cannot upload/u,
  )
  assert.throws(
    () =>
      validatePublishEnv(validCiEnv({ GITHUB_ACTIONS: undefined }), {
        dryRun: false,
        distTag: 'latest',
      }),
    /inside the npm publish workflow/u,
  )
  assert.throws(
    () =>
      validatePublishEnv(validCiEnv({ GITHUB_REF: 'refs/heads/feature' }), {
        dryRun: false,
        distTag: 'latest',
      }),
    /Refusing non-dry-run publish/u,
  )
  assert.throws(
    () =>
      validatePublishEnv(
        validCiEnv({ ACTIONS_ID_TOKEN_REQUEST_TOKEN: undefined }),
        { dryRun: false, distTag: 'latest' },
      ),
    /requires an OIDC token/u,
  )
  assert.throws(
    () =>
      validatePublishEnv(validCiEnv({ GITHUB_SHA: 'short' }), {
        dryRun: false,
        distTag: 'latest',
      }),
    /source commit/u,
  )
  assert.throws(
    () => validatePublishEnv({}, { dryRun: true, distTag: 'bad tag!' }),
    /Invalid npm dist-tag/u,
  )
})

test('assertVersionNotPublished rejects existing versions and unexpected HTTP statuses, allows 404 and new versions', async () => {
  await assert.doesNotReject(() =>
    assertVersionNotPublished(
      '@vowen/purl',
      '0.1.0',
      async () => new Response('', { status: 404 }),
    ),
  )
  await assert.doesNotReject(() =>
    assertVersionNotPublished(
      '@vowen/purl',
      '0.2.0',
      async () =>
        new Response(JSON.stringify({ versions: { '0.1.0': {} } }), {
          status: 200,
        }),
    ),
  )
  await assert.rejects(
    () =>
      assertVersionNotPublished(
        '@vowen/purl',
        '0.1.0',
        async () =>
          new Response(JSON.stringify({ versions: { '0.1.0': {} } }), {
            status: 200,
          }),
      ),
    /already public; versions are never reused/u,
  )
  await assert.rejects(
    () =>
      assertVersionNotPublished(
        '@vowen/purl',
        '0.1.0',
        async () => new Response('', { status: 503 }),
      ),
    /HTTP 503/u,
  )
})

test('publishTarballs handles dry-run sanitization, staged JSON parsing, OIDC postflight, and GITHUB_STEP_SUMMARY', async () => {
  const dummyRecord: PackedTarballRecord = {
    name: '@vowen/purl',
    version: '0.1.0',
    pkgDir: path.join(REPO_ROOT, 'packages/purl'),
    tarballPath: '/tmp/vowen-purl-0.1.0.tgz',
    manifest: { name: '@vowen/purl', version: '0.1.0' },
    entries: ['package/package.json'],
  }

  // Dry-run strips OIDC + provenance env vars.
  const dryCalls: Array<{
    args: readonly string[]
    env: NodeJS.ProcessEnv
  }> = []
  const dryResults = await publishTarballs([dummyRecord], {
    dryRun: true,
    distTag: 'latest',
    env: validCiEnv({ NPM_CONFIG_PROVENANCE: 'true' }),
    runner: (_cmd, args, env) => {
      dryCalls.push({ args, env })
      return { stdout: '', stderr: '' }
    },
  })
  assert.equal(dryResults.length, 1)
  assert.equal(dryResults[0]!.dryRun, true)
  assert.deepEqual(
    dryCalls[0]!.args,
    buildDryRunPublishArgs(dummyRecord.tarballPath, 'latest'),
  )
  assert.equal(dryCalls[0]!.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'], undefined)
  assert.equal(dryCalls[0]!.env['NPM_CONFIG_PROVENANCE'], undefined)
  assert.equal(dryCalls[0]!.env['GITHUB_ACTIONS'], undefined)
  assert.equal(
    sanitizeDryRunEnv({ GITHUB_ACTIONS: 'true', PATH: '/bin' })['PATH'],
    '/bin',
  )

  // Staged publish runs `pnpm stage publish <tarball> ... --json` and writes summary.
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-stage-summary-'))
  try {
    const summaryFile = path.join(tempDir, 'summary.md')
    const stagedCalls: Array<readonly string[]> = []
    const stagedResults = await publishTarballs([dummyRecord], {
      dryRun: false,
      distTag: 'latest',
      env: validCiEnv({ GITHUB_STEP_SUMMARY: summaryFile }),
      fetchImpl: async () => new Response('', { status: 404 }),
      runner: (_cmd, args) => {
        stagedCalls.push(args)
        return {
          stdout: JSON.stringify([
            { name: '@vowen/purl', version: '0.1.0', stageId: VALID_UUID },
          ]),
          stderr: 'non-fatal stderr notice',
        }
      },
    })
    assert.deepEqual(
      stagedCalls[0],
      buildStagePublishArgs(dummyRecord.tarballPath, 'latest'),
    )
    assert.equal(stagedResults[0]!.stageId, VALID_UUID)
    const summaryText = readFileSync(summaryFile, 'utf8')
    assert.match(summaryText, /@vowen\/purl/u)
    assert.match(summaryText, new RegExp(VALID_UUID, 'u'))

    // Postflight rejects Skipped OIDC even if exit status was 0 and JSON looked valid.
    await assert.rejects(
      () =>
        publishTarballs([dummyRecord], {
          dryRun: false,
          distTag: 'latest',
          env: validCiEnv(),
          fetchImpl: async () => new Response('', { status: 404 }),
          runner: () => ({
            stdout: JSON.stringify([
              { name: '@vowen/purl', version: '0.1.0', stageId: VALID_UUID },
            ]),
            stderr: 'WARN Skipped OIDC: ERR_PNPM_AUTH_TOKEN_EXCHANGE 404',
          }),
        }),
      /OIDC token exchange failed/u,
    )
    // Mid-batch failure still flushes already-staged IDs to GITHUB_STEP_SUMMARY.
    const partialSummaryFile = path.join(tempDir, 'partial-summary.md')
    const secondRecord: PackedTarballRecord = {
      ...dummyRecord,
      name: '@vowen/bom',
      tarballPath: '/tmp/vowen-bom-0.1.0.tgz',
      manifest: { name: '@vowen/bom', version: '0.1.0' },
    }
    let callCount = 0
    await assert.rejects(
      () =>
        publishTarballs([dummyRecord, secondRecord], {
          dryRun: false,
          distTag: 'latest',
          env: validCiEnv({ GITHUB_STEP_SUMMARY: partialSummaryFile }),
          fetchImpl: async () => new Response('', { status: 404 }),
          runner: () => {
            callCount += 1
            if (callCount === 1) {
              return {
                stdout: JSON.stringify([
                  {
                    name: '@vowen/purl',
                    version: '0.1.0',
                    stageId: VALID_UUID,
                  },
                ]),
                stderr: '',
              }
            }
            throw new Error('simulated registry failure on second package')
          },
        }),
      /simulated registry failure/u,
    )
    const partialSummary = readFileSync(partialSummaryFile, 'utf8')
    assert.match(partialSummary, /@vowen\/purl/u)
    assert.match(partialSummary, new RegExp(VALID_UUID, 'u'))
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('inspectPackedTarball rejects .mts exports, unresolved workspace:* deps, missing provenance, and CRLF bins', () => {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-bad-tgz-'))
  const tarBin = tarExecutable()
  const makeTarball = (
    slug: string,
    pkgJson: Record<string, unknown>,
    extraFiles: Record<string, string> = {},
  ): string => {
    const stageDir = path.join(tempDir, slug, 'package')
    mkdirSync(stageDir, { recursive: true })
    writeFileSync(
      path.join(stageDir, 'package.json'),
      `${JSON.stringify(pkgJson, null, 2)}\n`,
    )
    for (const [rel, content] of Object.entries(extraFiles)) {
      const target = path.join(stageDir, rel)
      mkdirSync(path.dirname(target), { recursive: true })
      writeFileSync(target, content)
    }
    const tgzPath = path.join(tempDir, `${slug}.tgz`)
    const res = spawnSync(
      tarBin,
      ['-czf', tgzPath, '-C', path.join(tempDir, slug), 'package'],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
    return tgzPath
  }

  try {
    const mtsTgz = makeTarball(
      'mts-export',
      {
        name: '@vowen/bad',
        version: '0.1.0',
        exports: { '.': './index.mts', './package.json': './package.json' },
        publishConfig: { access: 'public', provenance: true },
      },
      { 'index.mts': 'export const x = 1\n' },
    )
    assert.throws(
      () =>
        inspectPackedTarball(mtsTgz, {
          name: '@vowen/bad',
          version: '0.1.0',
          pkgDir: tempDir,
        }),
      /points to \.mts file/u,
    )

    const wsProtoTgz = makeTarball('ws-proto', {
      name: '@vowen/bad',
      version: '0.1.0',
      exports: { './package.json': './package.json' },
      dependencies: { '@vowen/purl': 'workspace:*' },
      publishConfig: { access: 'public', provenance: true },
    })
    assert.throws(
      () =>
        inspectPackedTarball(wsProtoTgz, {
          name: '@vowen/bad',
          version: '0.1.0',
          pkgDir: tempDir,
        }),
      /workspace protocol/u,
    )

    const noProvTgz = makeTarball('no-prov', {
      name: '@vowen/bad',
      version: '0.1.0',
      exports: { './package.json': './package.json' },
      publishConfig: { access: 'public' },
    })
    assert.throws(
      () =>
        inspectPackedTarball(noProvTgz, {
          name: '@vowen/bad',
          version: '0.1.0',
          pkgDir: tempDir,
        }),
      /provenance: true/u,
    )

    const crlfBinTgz = makeTarball(
      'crlf-bin',
      {
        name: '@vowen/bad',
        version: '0.1.0',
        bin: { bad: './dist/bin/bad.cjs' },
        exports: { './package.json': './package.json' },
        publishConfig: { access: 'public', provenance: true },
      },
      { 'dist/bin/bad.cjs': '#!/usr/bin/env node\r\nconsole.log(1)\r\n' },
    )
    assert.throws(
      () =>
        inspectPackedTarball(crlfBinTgz, {
          name: '@vowen/bad',
          version: '0.1.0',
          pkgDir: tempDir,
        }),
      /must start with|CRLF/u,
    )
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

test('release-tools.json pins checksum-verified pnpm@12.30.1 and npm@12.2.3 and prepublishOnly blocks local publishes', () => {
  const releaseTools = JSON.parse(
    readFileSync(path.join(REPO_ROOT, '.config/release-tools.json'), 'utf8'),
  ) as {
    pnpm: Record<string, string>
    npm: { version: string; integrity: string }
  }
  assert.equal(releaseTools.pnpm['version'], '12.30.1')
  for (const target of [
    'darwin-arm64',
    'darwin-x64',
    'linux-arm64',
    'linux-x64',
    'win32-arm64',
    'win32-x64',
  ]) {
    assert.match(
      releaseTools.pnpm[target] ?? '',
      /^[0-9a-f]{64}$/u,
      `invalid sha256 for pnpm ${target}`,
    )
  }
  assert.equal(releaseTools.npm.version, '12.2.3')
  assert.match(releaseTools.npm.integrity, /^sha512-[A-Za-z0-9+/]+=*$/u)

  const rootPkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  ) as { scripts: Record<string, string> }
  const prepublishCmd = rootPkg.scripts['prepublishOnly']!
  const localRun = spawnSync('sh', ['-c', prepublishCmd], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '' },
  })
  assert.notEqual(localRun.status, 0)
  assert.match(localRun.stderr, /Publish through the npm workflow/u)

  const ciRun = spawnSync('sh', ['-c', prepublishCmd], {
    encoding: 'utf8',
    env: { PATH: process.env['PATH'] ?? '', GITHUB_ACTIONS: 'true' },
  })
  assert.equal(ciRun.status, 0, ciRun.stderr)
})

test('packAndVerifyWorkspaceArtifacts packs and verifies all 19 Vowen tarballs inside isolated node_modules/', () => {
  const summary = packAndVerifyWorkspaceArtifacts({ repoRoot: REPO_ROOT })
  assert.equal(summary.records.length, 19)
  assert.ok(summary.records.some(r => r.name === '@vowen/security-patches'))
  assert.ok(summary.checkedImports >= 39)
  assert.equal(summary.checkedBins, 8)
})

test('publish.mts --phase=native --dry-run packs, validates, and dry-runs all 16 staged native leaves', () => {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-native-dryrun-'))
  try {
    const inputDir = path.join(tempRoot, 'artifacts')
    const outDir = path.join(tempRoot, 'staged')
    for (const platform of NATIVE_PLATFORM_SPECS) {
      const dir = path.join(inputDir, platform.slug)
      mkdirSync(dir, { recursive: true })
      for (const base of [
        'vowen-purl-guard',
        'vowen-scan',
        'vowen-check-ctl',
      ]) {
        writeFileSync(
          path.join(dir, `${base}${platform.ext}`),
          `stub-binary-${platform.slug}\n`,
        )
      }
    }
    const staged = stageNativePackages({
      repoRoot: REPO_ROOT,
      inputDir,
      outDir,
      requireAll: true,
    })
    assert.equal(staged.length, 16)

    // Simulate the CI publish-native-npm job where node_modules/ is not installed
    // by blocking all bare package specifiers (e.g. parse5, mdast, talata).
    const noNodeModulesHook = path.join(tempRoot, 'block-node-modules.mjs')
    writeFileSync(
      noNodeModulesHook,
      [
        "import { registerHooks } from 'node:module'",
        'registerHooks({',
        '  resolve(specifier, context, nextResolve) {',
        '    if (',
        "      !specifier.startsWith('node:') &&",
        "      !specifier.startsWith('.') &&",
        "      !specifier.startsWith('/') &&",
        "      !specifier.startsWith('file:')",
        '    ) {',
        '      const err = new Error(`Cannot find package ${specifier}`)',
        "      err.code = 'ERR_MODULE_NOT_FOUND'",
        '      throw err',
        '    }',
        '    return nextResolve(specifier, context)',
        '  },',
        '})',
        '',
      ].join('\n'),
      'utf8',
    )

    const result = spawnSync(
      process.execPath,
      [
        '--import',
        noNodeModulesHook,
        path.join(REPO_ROOT, 'scripts/publish/publish.mts'),
        '--phase=native',
        `--native-dir=${outDir}`,
        '--dry-run',
      ],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 60_000,
      },
    )
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /dry-run verified 16 package\(s\)/u)

    assert.throws(
      () =>
        verifyNativeLeafTarball({
          name: '@vowen/guard-linux-x64',
          version: '0.1.0',
          pkgDir: outDir,
          tarballPath: '/tmp/bad.tgz',
          manifest: {
            name: '@vowen/guard-linux-x64',
            version: '0.1.0',
            os: ['linux'],
            cpu: ['x64'],
            scripts: { postinstall: 'echo nope' },
          },
          entries: ['package/package.json', 'package/vowen-purl-guard'],
        }),
      /lifecycle scripts/u,
    )

    assert.throws(
      () =>
        verifyNativeLeafTarball({
          name: '@vowen/guard-linux-x64',
          version: '0.1.0',
          pkgDir: outDir,
          tarballPath: '/tmp/hollow.tgz',
          manifest: {
            name: '@vowen/guard-linux-x64',
            version: '0.1.0',
            os: ['linux'],
            cpu: ['x64'],
          },
          entries: [
            'package/package.json',
            'package/README.md',
            'package/LICENSE',
          ],
        }),
      /contains no binary payload/u,
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
