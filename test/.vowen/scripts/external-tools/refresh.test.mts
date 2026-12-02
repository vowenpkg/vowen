import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import type * as RefreshModule from '../../../../.vowen/scripts/external-tools/refresh.mts'
import type { ToolsConfigType } from '../../../../.vowen/scripts/lib/external-tools-schema.mts'

const REAL_REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../..',
)
const REFRESH_SCRIPT_PATH = path.join(
  REAL_REPO_ROOT,
  '.vowen/scripts/external-tools/refresh.mts',
)
const REFRESH_SCRIPT_URL = pathToFileURL(REFRESH_SCRIPT_PATH).href
const SOAK_RULES_URL = pathToFileURL(
  path.join(REAL_REPO_ROOT, '.vowen/scripts/soak/rules.mts'),
).href
const HTTP_REQUEST_URL = pathToFileURL(
  path.join(REAL_REPO_ROOT, '.vowen/scripts/http-request.mts'),
).href
const SCRIPT_OUTPUT_URL = pathToFileURL(
  path.join(REAL_REPO_ROOT, '.vowen/scripts/process/script-output.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../soak-rules.mts') {
      return { url: SOAK_RULES_URL, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

const { latestVersionFor, refreshToolsConfig, reverifyPin } = (await import(
  REFRESH_SCRIPT_URL
)) as typeof RefreshModule

const SHA256_A = 'a'.repeat(64)
const SHA256_B = 'b'.repeat(64)
const SHA512_HEX = 'c'.repeat(128)
const SHA512_SRI = `sha512-${Buffer.from(SHA512_HEX, 'hex').toString('base64')}`

test('reverifyPin handles missing src, fetch errors, unparseable responses, matches, and mismatches', async () => {
  const noSrc = await reverifyPin(
    { value: `sha256-${SHA256_A}` },
    async () => SHA256_A,
  )
  assert.deepEqual(noSrc, {
    matches: false,
    fetched: '',
    reason: 'no src — nothing to re-verify',
  })

  const errReject = await reverifyPin(
    { value: `sha256-${SHA256_A}`, src: 'https://example.invalid/sums' },
    async () => {
      throw new Error('socket timeout')
    },
  )
  assert.equal(errReject.matches, false)
  assert.equal(errReject.fetched, '')
  assert.match(errReject.reason, /fetch failed for .*: socket timeout/)

  const strReject = await reverifyPin(
    { value: `sha256-${SHA256_A}`, src: 'https://example.invalid/sums' },
    async () => {
      throw 'raw failure'
    },
  )
  assert.equal(strReject.matches, false)
  assert.match(strReject.reason, /fetch failed for .*: raw failure/)

  const unparseableDefault = await reverifyPin(
    { value: `sha256-${SHA256_A}`, src: 'https://example.invalid/empty' },
    async () => 'not a checksum',
  )
  assert.equal(unparseableDefault.matches, false)
  assert.match(unparseableDefault.reason, /for \(asset\)$/)

  const unparseableNamed = await reverifyPin(
    { value: `sha256-${SHA256_A}`, src: 'https://example.invalid/empty' },
    async () => '',
    { assetFilename: 'tool.tgz' },
  )
  assert.equal(unparseableNamed.matches, false)
  assert.match(unparseableNamed.reason, /for tool\.tgz$/)

  const matched = await reverifyPin(
    { value: SHA512_SRI, src: 'https://example.invalid/shasums' },
    async () => `${SHA512_HEX}  tool.tgz\n${'d'.repeat(128)}  other.tgz\n`,
    { assetFilename: 'tool.tgz' },
  )
  assert.deepEqual(matched, {
    matches: true,
    fetched: SHA512_HEX,
    reason: 'pin still matches the publisher',
  })

  const mismatched = await reverifyPin(
    { value: `sha256-${SHA256_A}`, src: 'https://example.invalid/sha256' },
    async () => SHA256_B,
  )
  assert.equal(mismatched.matches, false)
  assert.equal(mismatched.fetched, SHA256_B)
  assert.match(
    mismatched.reason,
    new RegExp(`pin sha256-${SHA256_A} != publisher ${SHA256_B}`),
  )
})

test('latestVersionFor checks manager, cargo, npm, github, node-dist, chrome, system, and fallback origins', async () => {
  assert.equal(
    await latestVersionFor(
      'no-ver',
      {
        origin: 'gh-asset',
        repository: 'github:owner/repo',
        tag: 'v1.0.0',
        platforms: {},
      },
      async () => '{}',
    ),
    undefined,
  )

  assert.equal(
    await latestVersionFor(
      'git-sys',
      { origin: 'system', version: '2.40.0' },
      async () => '{}',
    ),
    undefined,
  )

  assert.equal(
    await latestVersionFor(
      'black',
      { origin: 'pypi', version: '24.1.0' },
      async () => '{}',
    ),
    undefined,
  )

  assert.equal(
    await latestVersionFor(
      'nvm',
      { origin: 'manager', manager: 'nvm', version: '0.40.0' },
      async () => '{}',
    ),
    undefined,
  )

  const goResult = await latestVersionFor(
    'go',
    { origin: 'manager', manager: 'go', version: '1.26.0' },
    async url => {
      assert.equal(url, 'https://go.dev/dl/?mode=json&include=all')
      return JSON.stringify([
        { version: 'go1.27rc1', stable: false },
        { version: 'go1.27.2', stable: true },
      ])
    },
  )
  assert.deepEqual(goResult, {
    current: '1.26.0',
    latest: '1.27.2',
    hasNewer: true,
    reason: 'go.dev release manifest',
  })

  const goMiss = await latestVersionFor(
    'go',
    { origin: 'manager', manager: 'go', version: '1.26.0' },
    async () => JSON.stringify({ unexpected: true }),
  )
  assert.equal(goMiss?.latest, '')
  assert.equal(goMiss?.hasNewer, false)
  assert.match(goMiss?.reason ?? '', /no latest resolved/)

  const goErr = await latestVersionFor(
    'go',
    { origin: 'manager', manager: 'go', version: '1.26.0' },
    async () => {
      throw new Error('go down')
    },
  )
  assert.equal(goErr?.latest, '')

  const rustupResult = await latestVersionFor(
    'rustup',
    { origin: 'manager', manager: 'rustup', version: '1.27.0' },
    async url => {
      assert.equal(
        url,
        'https://api.github.com/repos/rust-lang/rustup/releases/latest',
      )
      return JSON.stringify({ tag_name: '1.28.1' })
    },
  )
  assert.deepEqual(rustupResult, {
    current: '1.27.0',
    latest: '1.28.1',
    hasNewer: true,
    reason: 'GitHub releases (rust-lang/rustup)',
  })

  const cargoResult = await latestVersionFor(
    'ripgrep',
    { origin: 'cargo', crate: 'ripgrep', binary: 'rg', version: '14.0.0' },
    async url => {
      assert.equal(url, 'https://crates.io/api/v1/crates/ripgrep')
      return JSON.stringify({ crate: { max_stable_version: '14.1.1' } })
    },
  )
  assert.deepEqual(cargoResult, {
    current: '14.0.0',
    latest: '14.1.1',
    hasNewer: true,
    reason: 'crates.io API (ripgrep)',
  })

  const cargoMiss = await latestVersionFor(
    'ripgrep',
    { origin: 'cargo', crate: 'ripgrep', binary: 'rg', version: '14.0.0' },
    async () => 'not-json',
  )
  assert.equal(cargoMiss?.latest, '')

  const cargoBadShape = await latestVersionFor(
    'ripgrep',
    { origin: 'cargo', crate: 'ripgrep', binary: 'rg', version: '14.0.0' },
    async () => JSON.stringify({ crate: { max_stable_version: 123 } }),
  )
  assert.equal(cargoBadShape?.latest, '')

  const npmNamed = await latestVersionFor(
    'sfw-free',
    {
      origin: 'npm',
      repository: 'npm:@socket/sfw',
      version: '1.0.0',
      integrity: SHA512_SRI,
    },
    async url => {
      assert.equal(url, 'https://registry.npmjs.org/%40socket%2Fsfw')
      return JSON.stringify({ 'dist-tags': { latest: '1.0.0' } })
    },
  )
  assert.deepEqual(npmNamed, {
    current: '1.0.0',
    latest: '1.0.0',
    hasNewer: false,
    reason: 'npm registry (@socket/sfw)',
  })

  const npmFallback = await latestVersionFor(
    'oxlint',
    { origin: 'npm', version: '0.15.0', integrity: SHA512_SRI },
    async url => {
      assert.equal(url, 'https://registry.npmjs.org/oxlint')
      return JSON.stringify({ 'dist-tags': {} })
    },
  )
  assert.equal(npmFallback?.latest, '')

  const npmErr = await latestVersionFor(
    'oxlint',
    { origin: 'npm', version: '0.15.0', integrity: SHA512_SRI },
    async () => {
      throw new Error('npm fail')
    },
  )
  assert.equal(npmErr?.latest, '')

  const ghAssetBadRepo = await latestVersionFor(
    'bad-gh',
    {
      origin: 'gh-asset',
      repository: 'https://example.invalid/owner/repo',
      tag: 'v1.0.0',
      version: '1.0.0',
      platforms: {},
    },
    async () => '{}',
  )
  assert.equal(ghAssetBadRepo, undefined)

  const ghNoStringRepo = await latestVersionFor(
    'bad-repo-type',
    {
      origin: 'gh-archive',
      repository: undefined as unknown as string,
      tag: 'v1.0.0',
      version: '1.0.0',
    },
    async () => '{}',
  )
  assert.equal(ghNoStringRepo, undefined)

  const ghArchive = await latestVersionFor(
    'arch',
    {
      origin: 'gh-archive',
      repository: 'github:org/arch',
      tag: 'v1.0.0',
      version: 'v1.0.0',
    },
    async () => JSON.stringify({ tag_name: 'V2.0.0' }),
  )
  assert.deepEqual(ghArchive, {
    current: '1.0.0',
    latest: '2.0.0',
    hasNewer: true,
    reason: 'GitHub releases (org/arch)',
  })

  const gitNonSemver = await latestVersionFor(
    'pinned-git',
    {
      origin: 'git',
      repository: 'github:org/repo',
      ref: '2026-01-01',
      sha: 'deadbeef',
      version: '2026-01-01',
    },
    async () => JSON.stringify({ tag_name: '2026-02-01' }),
  )
  assert.deepEqual(gitNonSemver, {
    current: '2026-01-01',
    latest: '2026-02-01',
    hasNewer: true,
    reason: 'GitHub releases (org/repo)',
  })

  const ghBadRelease = await latestVersionFor(
    'gh-bad',
    {
      origin: 'gh-asset',
      repository: 'github:org/repo',
      tag: 'v1',
      version: '1.0.0',
      platforms: {},
    },
    async () => '[]',
  )
  assert.equal(ghBadRelease?.latest, '')

  const ghFetchErr = await latestVersionFor(
    'gh-err',
    {
      origin: 'gh-asset',
      repository: 'github:org/repo',
      tag: 'v1',
      version: '1.0.0',
      platforms: {},
    },
    async () => {
      throw new Error('gh err')
    },
  )
  assert.equal(ghFetchErr?.latest, '')

  const nodeDistOther = await latestVersionFor(
    'not-node',
    { origin: 'node-dist', version: '1.0.0', platforms: {} },
    async () => '[]',
  )
  assert.equal(nodeDistOther, undefined)

  const nodeResult = await latestVersionFor(
    'node',
    { origin: 'node-dist', version: '22.10.0', platforms: {} },
    async url => {
      assert.equal(url, 'https://nodejs.org/dist/index.json')
      return JSON.stringify([{ version: 'v22.12.0' }])
    },
  )
  assert.deepEqual(nodeResult, {
    current: '22.10.0',
    latest: '22.12.0',
    hasNewer: true,
    reason: 'nodejs.org dist index',
  })

  const nodeEmpty = await latestVersionFor(
    'node',
    { origin: 'node-dist', version: '22.10.0', platforms: {} },
    async () => JSON.stringify({}),
  )
  assert.equal(nodeEmpty?.latest, '')

  const nodeErr = await latestVersionFor(
    'node',
    { origin: 'node-dist', version: '22.10.0', platforms: {} },
    async () => {
      throw new Error('node down')
    },
  )
  assert.equal(nodeErr?.latest, '')

  const chromeFound = await latestVersionFor(
    'google-chrome-stable',
    {
      origin: 'node-dist',
      version: '130.0.6723.58-1',
      chromeVersionExclusions: [{ version: '131.0.6778.10-1', reason: 'bad' }],
      platforms: {},
    },
    async () =>
      JSON.stringify({
        releases: [
          {
            version: '131.0.6778.10',
            serving: { startTime: '2020-01-01T00:00:00Z' },
          },
          {
            version: '130.0.6723.91',
            serving: { startTime: '2020-01-01T00:00:00Z' },
          },
        ],
      }),
  )
  assert.deepEqual(chromeFound, {
    current: '130.0.6723.58-1',
    latest: '130.0.6723.91-1',
    hasNewer: true,
    reason: 'Google Chrome stable version history',
  })

  const chromeEmpty = await latestVersionFor(
    'google-chrome-beta',
    {
      origin: 'node-dist',
      version: '131.0.6778.13-1',
      platforms: {},
    },
    async () => JSON.stringify({ releases: [] }),
  )
  assert.deepEqual(chromeEmpty, {
    current: '131.0.6778.13-1',
    latest: '',
    hasNewer: false,
    reason: 'Google Chrome beta version history — no latest resolved',
  })
})

test('refreshToolsConfig bumps matched pin dates, flags stale/newer entries, and does not mutate input', async () => {
  const emptyResult = await refreshToolsConfig({ tools: {} })
  assert.deepEqual(emptyResult, {
    updated: { tools: {} },
    flagged: [],
    dateBumps: [],
    changed: false,
  })

  const config: ToolsConfigType = {
    tools: {
      go: {
        origin: 'manager',
        manager: 'go',
        version: '1.26.0',
        platforms: {
          'linux-x64': {
            asset: 'dl/go1.26.0.linux-amd64.tar.gz',
            integrity: {
              value: `sha256-${SHA256_A}`,
              src: 'https://go.dev/dl/?mode=json&include=all',
              date: '2025-01-01',
            },
          },
          'darwin-arm64': {
            asset: 'go1.26.0.darwin-arm64.tar.gz',
            integrity: `sha256-${SHA256_A}`,
          },
        },
      },
      mixed: {
        origin: 'gh-asset',
        repository: 'github:org/mixed',
        tag: 'v1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'dir\\mixed-linux.tgz',
            integrity: {
              value: `sha256-${SHA256_A}`,
              src: 'https://example.invalid/mixed-ok',
              date: '2025-01-01',
            },
          },
          'darwin-x64': {
            integrity: {
              value: `sha256-${SHA256_B}`,
              src: 'https://example.invalid/mixed-stale',
              date: '2025-01-01',
            },
          } as unknown as { asset: string; integrity: string },
        },
      },
      'no-date-pin': {
        origin: 'npm',
        version: '1.0.0',
        integrity: {
          value: SHA512_SRI,
          src: 'https://example.invalid/npm-shasums',
        },
      },
      'no-src-pin': {
        origin: 'npm',
        version: '1.0.0',
        integrity: {
          value: SHA512_SRI,
          date: '2025-02-02',
        },
      },
      'trailing-slash-asset': {
        origin: 'gh-asset',
        repository: 'github:org/slash',
        tag: 'v1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'trailing/',
            integrity: {
              value: `sha256-${SHA256_A}`,
              src: 'https://example.invalid/slash-sha',
              date: '2025-03-03',
            },
          },
          'darwin-arm64': null as unknown as {
            asset: string
            integrity: string
          },
          'win32-x64': {
            asset: 'bad.zip',
            integrity: { value: 42 },
          } as unknown as { asset: string; integrity: string },
        },
      },
    },
  }

  const snapshot = JSON.stringify(config)
  const fetchText = async (url: string): Promise<string> => {
    if (url === 'https://go.dev/dl/?mode=json&include=all') {
      return JSON.stringify([
        {
          version: 'go1.27.0',
          stable: true,
          files: [
            {
              filename: 'go1.26.0.linux-amd64.tar.gz',
              sha256: SHA256_A,
            },
          ],
        },
      ])
    }
    if (url === 'https://example.invalid/mixed-ok') {
      return `${SHA256_A}  mixed-linux.tgz\n`
    }
    if (url === 'https://example.invalid/mixed-stale') {
      return `${SHA256_A}  darwin-x64\n`
    }
    if (url === 'https://example.invalid/npm-shasums') {
      return SHA512_HEX
    }
    if (url === 'https://example.invalid/slash-sha') {
      return SHA256_A
    }
    if (url.startsWith('https://registry.npmjs.org/')) {
      return JSON.stringify({ 'dist-tags': { latest: '1.0.0' } })
    }
    return '{}'
  }

  const res = await refreshToolsConfig(config, {
    fetchText,
    now: new Date('2026-11-29T12:00:00Z'),
  })

  assert.equal(JSON.stringify(config), snapshot)
  assert.equal(res.changed, true)
  assert.deepEqual(res.dateBumps, ['go', 'no-date-pin', 'trailing-slash-asset'])

  const goPlatforms = (
    res.updated.tools['go'] as {
      platforms: Record<string, { integrity: { date?: string } | string }>
    }
  ).platforms
  assert.equal(
    (goPlatforms['linux-x64']?.integrity as { date?: string } | undefined)
      ?.date,
    '2026-11-29',
  )

  const mixedPlatforms = (
    res.updated.tools['mixed'] as {
      platforms: Record<string, { integrity: { date?: string } }>
    }
  ).platforms
  assert.equal(mixedPlatforms['linux-x64']?.integrity.date, '2025-01-01')

  const noDateIntegrity = (
    res.updated.tools['no-date-pin'] as { integrity: { date?: string } }
  ).integrity
  assert.equal('date' in noDateIntegrity, false)

  const noSrcIntegrity = (
    res.updated.tools['no-src-pin'] as { integrity: { date?: string } }
  ).integrity
  assert.equal(noSrcIntegrity.date, '2025-02-02')

  assert.deepEqual(res.flagged, [
    {
      tool: 'go',
      kind: 'newer-version',
      detail:
        'pinned at 1.26.0, but 1.27.0 is available — consider bumping (go.dev release manifest)',
    },
    {
      tool: 'mixed',
      kind: 'stale-checksum',
      detail: `pin sha256-${SHA256_B} != publisher ${SHA256_A} from https://example.invalid/mixed-stale`,
    },
  ])

  const fnClockRes = await refreshToolsConfig(
    {
      tools: {
        'no-date-pin': config.tools['no-date-pin']!,
      },
    },
    {
      fetchText,
      now: () => new Date('2026-12-01T00:00:00Z'),
    },
  )
  assert.equal(fnClockRes.changed, true)
  assert.deepEqual(fnClockRes.dateBumps, ['no-date-pin'])
})

test('CLI entrypoint runs refresh workflow, handles errors, --no-commit, and git commit via --import registerHooks', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-refresh-cli-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  const preloadPath = path.join(dir, 'preload.mjs')
  const gitLogPath = path.join(dir, 'git-calls.json')
  writeFileSync(
    preloadPath,
    `
import { appendFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

const refreshUrl = ${JSON.stringify(REFRESH_SCRIPT_URL)}
const httpUrl = ${JSON.stringify(HTTP_REQUEST_URL)}
const scriptOutputUrl = ${JSON.stringify(SCRIPT_OUTPUT_URL)}
const soakRulesUrl = ${JSON.stringify(SOAK_RULES_URL)}
const virtualHttp = 'vowen-test://cli-refresh-http.mjs'
const virtualScriptOutput = 'vowen-test://cli-refresh-script-output.mjs'
const virtualCp = 'vowen-test://cli-refresh-cp.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../soak-rules.mts') {
      return { url: soakRulesUrl, shortCircuit: true }
    }
    if (specifier === 'node:child_process' && context.parentURL === refreshUrl) {
      return { url: virtualCp, shortCircuit: true }
    }
    const resolved = nextResolve(specifier, context)
    if (context.parentURL === refreshUrl) {
      if (resolved.url === httpUrl) {
        return { url: virtualHttp, shortCircuit: true }
      }
      if (resolved.url === scriptOutputUrl) {
        return { url: virtualScriptOutput, shortCircuit: true }
      }
    }
    return resolved
  },
  load(url, context, nextLoad) {
    if (url === virtualHttp) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          const routes = JSON.parse(process.env.VOWEN_REFRESH_HTTP_ROUTES || '{}');
          export async function httpRequest(targetUrl) {
            const entry = routes[targetUrl];
            if (!entry) {
              return { ok: false, status: 404, text: async () => 'missing' };
            }
            return {
              ok: entry.status >= 200 && entry.status < 300,
              status: entry.status,
              text: async () => entry.body,
            };
          }
        \`,
      }
    }
    if (url === virtualScriptOutput) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import * as real from \${JSON.stringify(scriptOutputUrl)};
          export * from \${JSON.stringify(scriptOutputUrl)};
          export function getScriptLogger(options) {
            const base = real.getScriptLogger(options);
            return {
              ...base,
              success(msg) { base.info(msg); },
            };
          }
        \`,
      }
    }
    if (url === virtualCp) {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          import { appendFileSync } from 'node:fs';
          export function spawnSync(cmd, args) {
            const logFile = process.env.VOWEN_REFRESH_GIT_LOG;
            if (logFile) {
              appendFileSync(logFile, JSON.stringify({ cmd, args }) + '\\\\n');
            }
            const exitCode = Number(process.env.VOWEN_REFRESH_GIT_EXIT ?? '0');
            return { status: exitCode, stdout: '', stderr: '' };
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  const preloadUrl = pathToFileURL(preloadPath).href

  const describeResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, REFRESH_SCRIPT_PATH, '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(describeResult.status, 0, describeResult.stderr)
  assert.match(describeResult.stdout, /Re-verify integrity provenance/)

  const missingResult = spawnSync(
    process.execPath,
    [
      '--import',
      preloadUrl,
      REFRESH_SCRIPT_PATH,
      '--tools-file',
      path.join(dir, 'missing.json'),
    ],
    { encoding: 'utf8' },
  )
  assert.equal(missingResult.status, 1)
  assert.match(missingResult.stderr, /could not read/)

  const defaultDir = path.join(dir, 'default-cwd')
  const defaultToolsPath = path.join(
    defaultDir,
    '.vowen/scripts/setup/external-tools.json',
  )
  mkdirSync(path.dirname(defaultToolsPath), { recursive: true })
  writeFileSync(
    defaultToolsPath,
    JSON.stringify({
      tools: {
        git: { origin: 'system', version: '2.40.0' },
      },
    }),
    'utf8',
  )
  const noopResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, REFRESH_SCRIPT_PATH],
    { cwd: defaultDir, encoding: 'utf8' },
  )
  assert.equal(noopResult.status, 0, noopResult.stderr)
  assert.match(
    noopResult.stdout,
    /nothing to refresh — all pins current \+ verified/,
  )

  const toolsFile = path.join(dir, 'external-tools.json')
  const toolsConfig: ToolsConfigType = {
    tools: {
      go: {
        origin: 'manager',
        manager: 'go',
        version: '1.26.0',
        platforms: {
          'linux-x64': {
            asset: 'go1.26.0.linux-amd64.tar.gz',
            integrity: {
              value: `sha256-${SHA256_A}`,
              src: 'https://go.dev/dl/?mode=json&include=all',
              date: '2025-01-01',
            },
          },
        },
      },
      broken: {
        origin: 'gh-asset',
        repository: 'github:org/broken',
        tag: 'v1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'broken.tgz',
            integrity: {
              value: `sha256-${SHA256_A}`,
              src: 'https://example.invalid/fail-http',
              date: '2025-01-01',
            },
          },
        },
      },
    },
  }
  const routes = {
    'https://go.dev/dl/?mode=json&include=all': {
      status: 200,
      body: JSON.stringify([
        {
          version: 'go1.27.0',
          stable: true,
          files: [
            { filename: 'go1.26.0.linux-amd64.tar.gz', sha256: SHA256_A },
          ],
        },
      ]),
    },
    'https://example.invalid/fail-http': {
      status: 500,
      body: 'server error',
    },
  }

  writeFileSync(toolsFile, JSON.stringify(toolsConfig, null, 2), 'utf8')
  const noCommitResult = spawnSync(
    process.execPath,
    [
      '--import',
      preloadUrl,
      REFRESH_SCRIPT_PATH,
      '--tools-file',
      toolsFile,
      '--no-commit',
    ],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_REFRESH_HTTP_ROUTES: JSON.stringify(routes),
      },
    },
  )
  assert.equal(noCommitResult.status, 0, noCommitResult.stderr)
  assert.match(noCommitResult.stdout, /re-verified \+ date-bumped: go/)
  assert.match(
    noCommitResult.stdout,
    /Flagged items \(need manual attention\):/,
  )
  assert.match(noCommitResult.stdout, /go \[newer-version\]/)
  assert.match(noCommitResult.stdout, /broken \[stale-checksum\]: .*HTTP 500/)
  assert.match(noCommitResult.stdout, /--no-commit: left unstaged/)

  writeFileSync(toolsFile, JSON.stringify(toolsConfig, null, 2), 'utf8')
  const commitOkResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, REFRESH_SCRIPT_PATH, '--tools-file', toolsFile],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_REFRESH_HTTP_ROUTES: JSON.stringify(routes),
        VOWEN_REFRESH_GIT_LOG: gitLogPath,
        VOWEN_REFRESH_GIT_EXIT: '0',
      },
    },
  )
  assert.equal(commitOkResult.status, 0, commitOkResult.stderr)
  assert.match(
    commitOkResult.stdout,
    /committed: chore\(integrity\): refresh provenance dates \(go\)/,
  )
  const gitCalls = readFileSync(gitLogPath, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as { cmd: string; args: string[] })
  assert.deepEqual(gitCalls, [
    { cmd: 'git', args: ['add', toolsFile] },
    {
      cmd: 'git',
      args: ['commit', '-m', 'chore(integrity): refresh provenance dates (go)'],
    },
  ])

  writeFileSync(toolsFile, JSON.stringify(toolsConfig, null, 2), 'utf8')
  const commitFailResult = spawnSync(
    process.execPath,
    ['--import', preloadUrl, REFRESH_SCRIPT_PATH, '--tools-file', toolsFile],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        VOWEN_REFRESH_HTTP_ROUTES: JSON.stringify(routes),
        VOWEN_REFRESH_GIT_EXIT: '1',
      },
    },
  )
  assert.equal(commitFailResult.status, 1)
  assert.match(commitFailResult.stderr, /git commit failed \(exit 1\)/)
})
