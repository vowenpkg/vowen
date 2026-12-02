import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildOptionalDepsMap,
  buildPublishPlan,
  injectOptionalDependencies,
  NATIVE_PLATFORM_SPECS,
  NATIVE_PRODUCT_SPECS,
  stageNativePackages,
} from '../../../scripts/publish/native-packages.mts'
import {
  detectScanPlatformSlug,
  resolveCheckCtlBinary,
  resolveScanBinary,
  scanBinaryName,
  scanPlatformPackageName,
} from '../../../packages/check/native/resolve.mts'

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)

function makeTempDir(prefix: string): string {
  return mkdtempSync(path.join(os.tmpdir(), prefix))
}

function populateArtifacts(inputDir: string, omitSlug?: string): void {
  for (const platform of NATIVE_PLATFORM_SPECS) {
    if (platform.slug === omitSlug) {
      continue
    }
    const dir = path.join(inputDir, platform.slug)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      path.join(dir, `vowen-purl-guard${platform.ext}`),
      `guard-binary-${platform.slug}`,
    )
    writeFileSync(
      path.join(dir, `vowen-scan${platform.ext}`),
      `scan-binary-${platform.slug}`,
    )
    writeFileSync(
      path.join(dir, `vowen-check-ctl${platform.ext}`),
      `ctl-binary-${platform.slug}`,
    )
  }
}

test('stageNativePackages stages all 16 leaf packages across 8 platforms without bin collisions', () => {
  const tempRoot = makeTempDir('vowen-native-stage-')
  try {
    const inputDir = path.join(tempRoot, 'artifacts')
    const outDir = path.join(tempRoot, 'staged')
    populateArtifacts(inputDir)

    const staged = stageNativePackages({
      repoRoot: REPO_ROOT,
      inputDir,
      outDir,
      requireAll: true,
    })

    assert.equal(
      staged.length,
      NATIVE_PRODUCT_SPECS.length * NATIVE_PLATFORM_SPECS.length,
    )
    assert.equal(staged.length, 16)

    for (const dir of staged) {
      const manifest = JSON.parse(
        readFileSync(path.join(dir, 'package.json'), 'utf8'),
      ) as Record<string, unknown>
      assert.equal(manifest['version'], '0.1.0')
      assert.equal(manifest['license'], 'MIT')
      assert.deepEqual(manifest['publishConfig'], {
        access: 'public',
        provenance: true,
        registry: 'https://registry.npmjs.org/',
      })
      assert.deepEqual(manifest['exports'], {
        './package.json': './package.json',
      })
      assert.equal(manifest['bin'], undefined)
      assert.equal(manifest['dependencies'], undefined)
      assert.equal(manifest['scripts'], undefined)
      assert.ok(Array.isArray(manifest['os']))
      assert.ok(Array.isArray(manifest['cpu']))
      assert.ok(Array.isArray(manifest['files']))
      const files = manifest['files'] as string[]
      assert.ok(files.length > 0)
      assert.ok(existsSync(path.join(dir, 'README.md')))
      assert.ok(statSync(path.join(dir, 'README.md')).size > 0)
      assert.ok(existsSync(path.join(dir, 'LICENSE')))
      assert.ok(statSync(path.join(dir, 'LICENSE')).size > 0)
      for (const file of files) {
        const filePath = path.join(dir, file)
        assert.ok(existsSync(filePath), `missing staged file ${filePath}`)
        assert.ok(statSync(filePath).size > 0)
        if (!file.endsWith('.exe') && process.platform !== 'win32') {
          assert.notEqual(statSync(filePath).mode & 0o111, 0)
        }
      }
      const name = String(manifest['name'])
      if (name.includes('-linux-')) {
        assert.deepEqual(
          manifest['libc'],
          name.endsWith('-musl') ? ['musl'] : ['glibc'],
        )
      } else {
        assert.equal(manifest['libc'], undefined)
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('stageNativePackages rejects 0-byte binaries and fails closed under requireAll', () => {
  const tempRoot = makeTempDir('vowen-native-hollow-')
  try {
    const inputDir = path.join(tempRoot, 'artifacts')
    const outDir = path.join(tempRoot, 'staged')
    populateArtifacts(inputDir, 'win32-arm64')
    // Write a 0-byte hollow binary for darwin-x64 guard.
    writeFileSync(path.join(inputDir, 'darwin-x64', 'vowen-purl-guard'), '')

    assert.throws(
      () =>
        stageNativePackages({
          repoRoot: REPO_ROOT,
          inputDir,
          outDir,
          requireAll: true,
        }),
      /@vowen\/guard-darwin-x64.*@vowen\/guard-win32-arm64/u,
    )

    const partial = stageNativePackages({
      repoRoot: REPO_ROOT,
      inputDir,
      outDir: path.join(tempRoot, 'partial'),
      products: ['guard'],
    })
    assert.equal(partial.length, 6)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('injectOptionalDependencies pins all 8 platform leaves on @vowen/guard and @vowen/check', () => {
  const tempRoot = makeTempDir('vowen-inject-optdeps-')
  try {
    for (const product of NATIVE_PRODUCT_SPECS) {
      const dest = path.join(tempRoot, product.parentManifestRel)
      mkdirSync(path.dirname(dest), { recursive: true })
      writeFileSync(
        dest,
        readFileSync(path.join(REPO_ROOT, product.parentManifestRel), 'utf8'),
      )
    }
    const guardPath = path.join(
      tempRoot,
      'packages/vowen-purl-guard/package.json',
    )
    const guardBefore = JSON.parse(readFileSync(guardPath, 'utf8')) as Record<
      string,
      unknown
    >
    guardBefore['optionalDependencies'] = { 'unrelated-opt-dep': '1.2.3' }
    writeFileSync(guardPath, `${JSON.stringify(guardBefore, null, 2)}\n`)

    const updated = injectOptionalDependencies(tempRoot)
    assert.deepEqual(updated, [
      'packages/vowen-purl-guard/package.json',
      'packages/check/package.json',
    ])

    const guardManifest = JSON.parse(readFileSync(guardPath, 'utf8')) as {
      optionalDependencies: Record<string, string>
      version: string
    }
    assert.deepEqual(guardManifest.optionalDependencies, {
      'unrelated-opt-dep': '1.2.3',
      ...buildOptionalDepsMap('@vowen/guard', guardManifest.version),
    })
    assert.equal(Object.keys(guardManifest.optionalDependencies).length, 9)

    const checkManifest = JSON.parse(
      readFileSync(path.join(tempRoot, 'packages/check/package.json'), 'utf8'),
    ) as { optionalDependencies: Record<string, string>; version: string }
    assert.deepEqual(
      checkManifest.optionalDependencies,
      buildOptionalDepsMap('@vowen/scan', checkManifest.version),
    )
    assert.equal(Object.keys(checkManifest.optionalDependencies).length, 8)

    // Missing version fails closed instead of silently pinning 0.1.0.
    const brokenManifest = { ...guardBefore }
    delete brokenManifest['version']
    writeFileSync(guardPath, `${JSON.stringify(brokenManifest, null, 2)}\n`)
    assert.throws(
      () => injectOptionalDependencies(tempRoot),
      /Missing valid version/u,
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('buildPublishPlan orders workspace dependencies topologically across all 35 packages', () => {
  const plan = buildPublishPlan(REPO_ROOT)
  assert.equal(plan.phase1NativeLeaves.length, 16)
  assert.equal(plan.phase2WorkspacePackages.length, 18)
  assert.equal(plan.phase3RootCli, '@vowen/cli@0.1.0')
  assert.ok(
    plan.phase2WorkspacePackages.some(entry =>
      entry.startsWith('@vowen/security-patches@'),
    ),
  )

  const idx = (name: string) =>
    plan.phase2WorkspacePackages.findIndex(entry =>
      entry.startsWith(`${name}@`),
    )
  assert.ok(idx('@vowen/purl') < idx('@vowen/bom'))
  assert.ok(
    idx('@vowen/core-security-scanner') < idx('@vowen/bun-security-scanner'),
  )
  assert.ok(
    idx('@vowen/core-security-scanner') < idx('@vowen/aube-security-scanner'),
  )
  assert.ok(
    idx('@vowen/core-security-scanner') <
      idx('@vowen/opencode-security-plugin'),
  )
  assert.ok(idx('@vowen/guard') < idx('@vowen/sec'))
  assert.ok(idx('@vowen/core-security-scanner') < idx('@vowen/sec'))
  assert.ok(idx('@vowen/claude-security-plugin') < idx('@vowen/ai'))
  assert.ok(idx('@vowen/opencode-security-plugin') < idx('@vowen/ai'))
})

function extractMatrixPairs(yamlText: string): string[] {
  const pairs: string[] = []
  const lines = yamlText.split(/\r?\n/u)
  let currentPlatform: string | undefined
  for (const line of lines) {
    const pMatch = /^\s*-\s+platform:\s*([a-z0-9-]+)\s*$/u.exec(line)
    if (pMatch) {
      currentPlatform = pMatch[1]
      continue
    }
    const tMatch = /^\s*rust_target:\s*([a-z0-9_-]+)\s*$/u.exec(line)
    if (tMatch && currentPlatform) {
      pairs.push(`${currentPlatform}:${tMatch[1]}`)
      currentPlatform = undefined
    }
  }
  return pairs
}

function collectWorkflowBashBlocks(yamlText: string): Array<{
  readonly line: number
  readonly script: string
}> {
  const lines = yamlText.split(/\r?\n/u)
  const blocks: Array<{ readonly line: number; readonly script: string }> = []
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^(\s*)run:\s*\|\s*$/u.exec(lines[i]!)
    if (!match) {
      continue
    }
    const baseIndent = match[1]!.length
    const body: string[] = []
    for (let j = i + 1; j < lines.length; j += 1) {
      const line = lines[j]!
      if (line.trim() === '') {
        body.push('')
        continue
      }
      const indent = line.length - line.trimStart().length
      if (indent <= baseIndent) {
        break
      }
      body.push(line.slice(baseIndent + 2))
    }
    blocks.push({ line: i + 1, script: `${body.join('\n')}\n` })
  }
  return blocks
}

test('all publishable workspace manifests stay lockstep with root @vowen/cli', () => {
  const rootPkg = JSON.parse(
    readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'),
  ) as Record<string, unknown>
  assert.equal(rootPkg['name'], '@vowen/cli')
  assert.deepEqual(rootPkg['publishConfig'], {
    access: 'public',
    provenance: true,
  })
  assert.deepEqual(rootPkg['exports'], { './package.json': './package.json' })
  const rootPrepublish = String(
    (rootPkg['scripts'] as Record<string, unknown>)['prepublishOnly'],
  )
  assert.equal(rootPrepublish, 'node scripts/publish/assert-ci.mts')
  assert.match(
    readFileSync(path.join(REPO_ROOT, 'scripts/publish/assert-ci.mts'), 'utf8'),
    /GITHUB_ACTIONS['"]?\]\s*===\s*'true'/u,
  )

  const packagesDir = path.join(REPO_ROOT, 'packages')
  for (const dir of readdirSync(packagesDir).toSorted()) {
    const pkgDir = path.join(packagesDir, dir)
    const manifestPath = path.join(pkgDir, 'package.json')
    if (!existsSync(manifestPath)) {
      continue
    }
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      name: string
      version: string
      license?: string
      publishConfig?: { access?: string; provenance?: boolean }
      repository?: { directory?: string; url?: string }
      exports?: Record<string, unknown>
      scripts?: Record<string, string>
      files?: string[]
      bin?: Record<string, string>
    }
    assert.equal(manifest.version, rootPkg['version'], manifest.name)
    assert.equal(manifest.license, 'MIT', manifest.name)
    assert.equal(manifest.publishConfig?.access, 'public', manifest.name)
    assert.equal(manifest.publishConfig?.provenance, true, manifest.name)
    assert.equal(
      manifest.exports?.['./package.json'],
      './package.json',
      manifest.name,
    )
    assert.match(
      manifest.scripts?.['prepublishOnly'] ?? '',
      /GITHUB_ACTIONS !== 'true'/u,
      manifest.name,
    )
    assert.equal(
      manifest.repository?.directory,
      `packages/${dir}`,
      manifest.name,
    )
    for (const fileEntry of manifest.files ?? []) {
      assert.ok(
        existsSync(path.join(pkgDir, fileEntry)),
        `${manifest.name} files entry missing on disk: ${fileEntry}`,
      )
    }
    for (const binTarget of Object.values(manifest.bin ?? {})) {
      assert.ok(
        binTarget.endsWith('.cjs'),
        `${manifest.name} bin target must be compiled .cjs: ${binTarget}`,
      )
      assert.ok(
        existsSync(path.join(pkgDir, binTarget)),
        `${manifest.name} bin target missing on disk: ${binTarget}`,
      )
    }
  }
})

test('publish-vowen.yml stays matrix-aligned, avoids third-party checkout/setup-node, uses release-tools + staged publish, and passes bash -n', () => {
  const vpgWorkflowText = readFileSync(
    path.join(REPO_ROOT, '.github/workflows/vpg-binaries.yml'),
    'utf8',
  )
  const publishWorkflowText = readFileSync(
    path.join(REPO_ROOT, '.github/workflows/publish-vowen.yml'),
    'utf8',
  )

  const vpgPlatforms = extractMatrixPairs(vpgWorkflowText)
  const publishPlatforms = extractMatrixPairs(publishWorkflowText)
  const scriptPlatforms = NATIVE_PLATFORM_SPECS.map(
    item => `${item.slug}:${item.rustTarget}`,
  )
  assert.equal(vpgPlatforms.length, 8)
  assert.deepEqual(publishPlatforms, vpgPlatforms)
  assert.deepEqual(scriptPlatforms, vpgPlatforms)
  assert.equal(
    (publishWorkflowText.match(/^\s*environment:\s*publish-npm\s*$/gmu) ?? [])
      .length,
    2,
  )
  assert.equal(
    (publishWorkflowText.match(/^\s*id-token:\s*write\s*$/gmu) ?? []).length,
    2,
  )
  assert.doesNotMatch(publishWorkflowText, /uses:\s*actions\/checkout@/u)
  assert.doesNotMatch(publishWorkflowText, /uses:\s*actions\/setup-node@/u)
  assert.doesNotMatch(publishWorkflowText, /npm install --global/u)
  assert.doesNotMatch(publishWorkflowText, /\bpnpm with\b/u)
  assert.doesNotMatch(publishWorkflowText, /\bpnpm\b.*-r\s+publish\b/u)
  assert.doesNotMatch(publishWorkflowText, /^\s*NPM_CONFIG_PROVENANCE:/mu)
  assert.equal(
    (
      publishWorkflowText.match(/http\.extraHeader=AUTHORIZATION: basic/gu) ??
      []
    ).length,
    3,
  )
  assert.equal(
    (
      publishWorkflowText.match(/bash scripts\/setup\/release-tools\.sh/gu) ??
      []
    ).length,
    2,
  )
  assert.equal((publishWorkflowText.match(/RUN_ATTEMPT/gu) ?? []).length, 4)
  assert.match(publishWorkflowText, /--require-all/u)
  assert.match(
    publishWorkflowText,
    /node scripts\/publish\/publish\.mts --phase=native/u,
  )
  assert.match(
    publishWorkflowText,
    /node scripts\/publish\/publish\.mts --phase=workspace/u,
  )
  const buildIdx = publishWorkflowText.indexOf('pnpm run build')
  const injectIdx = publishWorkflowText.indexOf('--inject-optional-deps')
  assert.ok(
    buildIdx > 0 && injectIdx > buildIdx,
    'Build distribution must run before --inject-optional-deps',
  )

  const blocks = collectWorkflowBashBlocks(publishWorkflowText)
  assert.ok(
    blocks.length >= 8,
    `expected >= 8 bash blocks, got ${blocks.length}`,
  )
  for (const block of blocks) {
    const check = spawnSync('bash', ['-n'], {
      input: block.script,
      encoding: 'utf8',
    })
    assert.equal(
      check.status,
      0,
      `bash -n failed near line ${block.line}: ${check.stderr}`,
    )
  }

  const releaseToolsCheck = spawnSync(
    'bash',
    ['-n', path.join(REPO_ROOT, 'scripts/setup/release-tools.sh')],
    { encoding: 'utf8' },
  )
  assert.equal(
    releaseToolsCheck.status,
    0,
    `bash -n failed for scripts/setup/release-tools.sh: ${releaseToolsCheck.stderr}`,
  )
})

test('publish-vowen.yml inline git fetch checkout steps retry transient failures and fail closed', () => {
  const publishWorkflowText = readFileSync(
    path.join(REPO_ROOT, '.github/workflows/publish-vowen.yml'),
    'utf8',
  )
  const checkoutBlocks = collectWorkflowBashBlocks(publishWorkflowText).filter(
    block => block.script.includes('http.extraHeader=AUTHORIZATION: basic'),
  )
  assert.equal(checkoutBlocks.length, 3)
  const firstScript = checkoutBlocks[0]!.script
  for (const block of checkoutBlocks) {
    assert.equal(
      block.script,
      firstScript,
      `checkout block near line ${block.line} diverged from first checkout block`,
    )
    assert.match(block.script, /for attempt in 1 2 3 4;/u)
  }

  const secretToken = 'secret-test-token-value'
  const expectedAuthB64 = Buffer.from(
    `x-access-token:${secretToken}`,
    'utf8',
  ).toString('base64')
  const checkoutRef = '0123456789abcdef0123456789abcdef01234567'
  const repoUrl = 'https://github.com/vowenpkg/vowen'

  // Override git and sleep as bash functions so the exact extracted workflow
  // script runs cross-platform (macOS, Linux, Windows Git Bash) without relying
  // on extensionless POSIX shims on PATH, while still executing real base64/tr.
  const harnessPrelude = [
    'git() {',
    '  if [[ "$1" == "-c" ]]; then',
    '    printf "header=%s\\n" "$2" >> "$FAKE_HEADER_FILE"',
    '    shift 2',
    '  fi',
    '  cmd="$1"',
    '  shift',
    '  printf "git %s %s\\n" "$cmd" "$*" >> "$FAKE_LOG_FILE"',
    '  if [[ "$cmd" == "fetch" ]]; then',
    '    count=0',
    '    if [[ -f "$FAKE_COUNT_FILE" ]]; then',
    '      count=$(cat "$FAKE_COUNT_FILE")',
    '    fi',
    '    count=$((count + 1))',
    '    printf "%s" "$count" > "$FAKE_COUNT_FILE"',
    '    if [[ "$count" -le "$FAKE_FAIL_COUNT" ]]; then',
    '      echo "fatal: unable to access origin: Could not resolve host: github.com" >&2',
    '      return 128',
    '    fi',
    '  fi',
    '  return 0',
    '}',
    'sleep() {',
    '  printf "sleep %s\\n" "$1" >> "$FAKE_LOG_FILE"',
    '  return 0',
    '}',
    '',
  ].join('\n')

  const runScenario = (failCount: number) => {
    const tempRoot = makeTempDir('vowen-checkout-retry-')
    try {
      const workDir = path.join(tempRoot, 'work')
      const logFile = path.join(tempRoot, 'calls.log')
      const headerFile = path.join(tempRoot, 'headers.log')
      const countFile = path.join(tempRoot, 'fetch-count')
      mkdirSync(workDir, { recursive: true })

      const result = spawnSync('bash', [], {
        cwd: workDir,
        input: `${harnessPrelude}${firstScript}`,
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'] ?? '',
          CHECKOUT_REF: checkoutRef,
          DEFAULT_BRANCH: 'main',
          REPOSITORY_URL: repoUrl,
          GH_TOKEN: secretToken,
          FAKE_LOG_FILE: logFile,
          FAKE_HEADER_FILE: headerFile,
          FAKE_COUNT_FILE: countFile,
          FAKE_FAIL_COUNT: String(failCount),
        },
      })
      const logLines = existsSync(logFile)
        ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean)
        : []
      const headers = existsSync(headerFile)
        ? readFileSync(headerFile, 'utf8').trim().split('\n').filter(Boolean)
        : []
      return {
        status: result.status,
        stdout: result.stdout,
        stderr: result.stderr,
        logLines,
        headers,
      }
    } finally {
      rmSync(tempRoot, { recursive: true, force: true })
    }
  }

  const expectedFetchLine = `git fetch --tags origin +refs/heads/main:refs/remotes/origin/main ${checkoutRef}`
  const expectedCheckoutLine = `git checkout --quiet --detach ${checkoutRef}`
  const expectedHeaderLine = `header=http.extraHeader=AUTHORIZATION: basic ${expectedAuthB64}`

  const assertNoSecretLeak = (res: { stdout: string; stderr: string }) => {
    assert.equal(res.stdout.includes(secretToken), false)
    assert.equal(res.stderr.includes(secretToken), false)
    assert.equal(res.stdout.includes(expectedAuthB64), false)
    assert.equal(res.stderr.includes(expectedAuthB64), false)
  }

  // Immediate success on attempt 1: no sleeps, checkout proceeds.
  const okFirstTry = runScenario(0)
  assert.equal(okFirstTry.status, 0, okFirstTry.stderr)
  assert.deepEqual(okFirstTry.logLines, [
    'git init -q',
    `git remote add origin ${repoUrl}`,
    expectedFetchLine,
    expectedCheckoutLine,
  ])
  assert.deepEqual(okFirstTry.headers, [expectedHeaderLine])
  assert.doesNotMatch(okFirstTry.stderr, /::warning::|::error::/u)
  assertNoSecretLeak(okFirstTry)

  // Transient DNS failure twice, then succeeds on attempt 3.
  const transientRecovery = runScenario(2)
  assert.equal(transientRecovery.status, 0, transientRecovery.stderr)
  assert.deepEqual(transientRecovery.logLines, [
    'git init -q',
    `git remote add origin ${repoUrl}`,
    expectedFetchLine,
    'sleep 5',
    expectedFetchLine,
    'sleep 10',
    expectedFetchLine,
    expectedCheckoutLine,
  ])
  assert.deepEqual(transientRecovery.headers, [
    expectedHeaderLine,
    expectedHeaderLine,
    expectedHeaderLine,
  ])
  assert.match(
    transientRecovery.stderr,
    /::warning::git fetch failed \(attempt 1\/4, exit 128\)/u,
  )
  assert.match(
    transientRecovery.stderr,
    /::warning::git fetch failed \(attempt 2\/4, exit 128\)/u,
  )
  assert.doesNotMatch(transientRecovery.stderr, /::error::/u)
  assertNoSecretLeak(transientRecovery)

  // Boundary case: fails 3 times and recovers on final attempt 4.
  const finalAttemptRecovery = runScenario(3)
  assert.equal(finalAttemptRecovery.status, 0, finalAttemptRecovery.stderr)
  assert.deepEqual(finalAttemptRecovery.logLines, [
    'git init -q',
    `git remote add origin ${repoUrl}`,
    expectedFetchLine,
    'sleep 5',
    expectedFetchLine,
    'sleep 10',
    expectedFetchLine,
    'sleep 15',
    expectedFetchLine,
    expectedCheckoutLine,
  ])
  assert.deepEqual(finalAttemptRecovery.headers, [
    expectedHeaderLine,
    expectedHeaderLine,
    expectedHeaderLine,
    expectedHeaderLine,
  ])
  assert.doesNotMatch(finalAttemptRecovery.stderr, /::error::/u)
  assertNoSecretLeak(finalAttemptRecovery)

  // Persistent failure across all 4 attempts preserves exit code 128 and skips checkout.
  const persistentFailure = runScenario(4)
  assert.equal(persistentFailure.status, 128)
  assert.deepEqual(persistentFailure.logLines, [
    'git init -q',
    `git remote add origin ${repoUrl}`,
    expectedFetchLine,
    'sleep 5',
    expectedFetchLine,
    'sleep 10',
    expectedFetchLine,
    'sleep 15',
    expectedFetchLine,
  ])
  assert.deepEqual(persistentFailure.headers, [
    expectedHeaderLine,
    expectedHeaderLine,
    expectedHeaderLine,
    expectedHeaderLine,
  ])
  assert.match(
    persistentFailure.stderr,
    /::error::git fetch failed after 4 attempts \(exit 128\)\./u,
  )
  assertNoSecretLeak(persistentFailure)
})

test('CLI bin wrappers execute resolved binaries and report actionable errors when missing', () => {
  const tempRoot = makeTempDir('vowen-bin-wrappers-')
  try {
    const fakeBin = path.join(tempRoot, 'fake-bin.sh')
    writeFileSync(fakeBin, '#!/bin/sh\necho "ok:$*"\nexit 0\n', 'utf8')
    chmodSync(fakeBin, 0o755)

    const cases = [
      {
        binPath: path.join(
          REPO_ROOT,
          'packages/vowen-purl-guard/bin/vowen-guard.mts',
        ),
        envKey: 'VOWEN_GUARD_BIN',
        label: 'vowen-guard',
      },
      {
        binPath: path.join(REPO_ROOT, 'packages/check/bin/vowen-scan.mts'),
        envKey: 'VOWEN_SCAN_BIN',
        label: 'vowen-scan',
      },
      {
        binPath: path.join(REPO_ROOT, 'packages/check/bin/vowen-check-ctl.mts'),
        envKey: 'VOWEN_CHECK_CTL_BIN',
        label: 'vowen-check-ctl',
      },
    ]

    for (const item of cases) {
      const okRun = spawnSync(process.execPath, [item.binPath, '--probe'], {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '', [item.envKey]: fakeBin },
      })
      assert.equal(okRun.status, 0, `${item.label}: ${okRun.stderr}`)
      assert.equal(okRun.stdout.trim(), 'ok:--probe')
    }

    // Verify missing binary reports actionable guidance and exits non-zero.
    // Stage an isolated copy of the wrapper without any local Cargo target binary.
    const isolatedPkg = path.join(tempRoot, 'isolated-check')
    mkdirSync(path.join(isolatedPkg, 'bin'), { recursive: true })
    mkdirSync(path.join(isolatedPkg, 'native'), { recursive: true })
    writeFileSync(
      path.join(isolatedPkg, 'package.json'),
      JSON.stringify({ name: '@vowen/check-isolated', type: 'module' }),
      'utf8',
    )
    copyFileSync(
      path.join(REPO_ROOT, 'packages/check/bin/vowen-scan.mts'),
      path.join(isolatedPkg, 'bin/vowen-scan.mts'),
    )
    copyFileSync(
      path.join(REPO_ROOT, 'packages/check/native/resolve.mts'),
      path.join(isolatedPkg, 'native/resolve.mts'),
    )
    const missingRun = spawnSync(
      process.execPath,
      [path.join(isolatedPkg, 'bin/vowen-scan.mts')],
      {
        encoding: 'utf8',
        env: { PATH: process.env['PATH'] ?? '' },
      },
    )
    assert.equal(missingRun.status, 1)
    assert.match(missingRun.stderr, /VOWEN_SCAN_BIN/u)
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})

test('@vowen/check resolve-native resolves all 8 @vowen/scan-* platforms and 3-tier fallback chain', () => {
  assert.equal(detectScanPlatformSlug('darwin', 'arm64'), 'darwin-arm64')
  assert.equal(detectScanPlatformSlug('darwin', 'x64'), 'darwin-x64')
  assert.equal(detectScanPlatformSlug('linux', 'arm64', false), 'linux-arm64')
  assert.equal(
    detectScanPlatformSlug('linux', 'arm64', true),
    'linux-arm64-musl',
  )
  assert.equal(detectScanPlatformSlug('linux', 'x64', false), 'linux-x64')
  assert.equal(detectScanPlatformSlug('linux', 'x64', true), 'linux-x64-musl')
  assert.equal(detectScanPlatformSlug('win32', 'arm64'), 'win32-arm64')
  assert.equal(detectScanPlatformSlug('win32', 'x64'), 'win32-x64')
  assert.equal(detectScanPlatformSlug('freebsd', 'x64'), undefined)
  assert.equal(detectScanPlatformSlug('linux', 'ia32'), undefined)
  assert.equal(
    scanPlatformPackageName('darwin-arm64'),
    '@vowen/scan-darwin-arm64',
  )
  assert.equal(scanBinaryName('vowen-scan', 'win32'), 'vowen-scan.exe')
  assert.equal(scanBinaryName('vowen-check-ctl', 'linux'), 'vowen-check-ctl')

  const tempRoot = makeTempDir('vowen-scan-resolve-')
  try {
    const envBin = path.join(tempRoot, 'custom-scan')
    writeFileSync(envBin, 'x')
    assert.equal(resolveScanBinary({ env: { VOWEN_SCAN_BIN: envBin } }), envBin)

    const optDir = path.join(tempRoot, 'opt-win32')
    mkdirSync(optDir, { recursive: true })
    const optPkgJson = path.join(optDir, 'package.json')
    const optScan = path.join(optDir, 'vowen-scan.exe')
    const optCtl = path.join(optDir, 'vowen-check-ctl.exe')
    writeFileSync(optPkgJson, '{}')
    writeFileSync(optScan, 'mz')
    writeFileSync(optCtl, 'mz')

    assert.equal(
      resolveScanBinary({
        env: {},
        platform: 'win32',
        arch: 'x64',
        packageDir: tempRoot,
        resolvePackageJson: spec => {
          assert.equal(spec, '@vowen/scan-win32-x64/package.json')
          return optPkgJson
        },
      }),
      optScan,
    )
    assert.equal(
      resolveCheckCtlBinary({
        env: {},
        platform: 'win32',
        arch: 'x64',
        packageDir: tempRoot,
        resolvePackageJson: spec => {
          assert.equal(spec, '@vowen/scan-win32-x64/package.json')
          return optPkgJson
        },
      }),
      optCtl,
    )

    const cargoDir = path.join(tempRoot, 'native', 'target', 'release')
    mkdirSync(cargoDir, { recursive: true })
    const cargoCtl = path.join(cargoDir, 'vowen-check-ctl')
    writeFileSync(cargoCtl, 'elf')
    assert.equal(
      resolveCheckCtlBinary({
        env: {},
        platform: 'linux',
        arch: 'x64',
        isMusl: false,
        packageDir: tempRoot,
        resolvePackageJson: () => {
          throw new Error('not installed')
        },
      }),
      cargoCtl,
    )
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
})
