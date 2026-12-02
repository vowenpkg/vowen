import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import { clearPath, setPath } from '../../../../../.vowen/scripts/paths.mts'
import {
  AI_CLIENT_MANIFEST,
  AI_CLIENT_NAMES,
  AI_CLIENT_SHIM_MARKER,
  aiClientRoot,
  aiClientShim,
  planAiClient,
  resolveAiClientManifest,
  resolveManagedAiClient,
} from '../../../../../.vowen/scripts/setup/ai-clients/tools.mts'

const toolsModuleUrl = new URL(
  '../../../../../.vowen/scripts/setup/ai-clients/tools.mts',
  import.meta.url,
).href

function writeManifest(dir: string, tools: Record<string, unknown>): string {
  const manifestPath = path.join(dir, 'external-tools.json')
  writeFileSync(manifestPath, JSON.stringify({ tools }), 'utf8')
  return manifestPath
}

describe('ai-client-tools.mts', () => {
  it('resolves canonical vs live manifest path and aiClientRoot under vowen home', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-tools-manifest-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    assert.equal(resolveAiClientManifest(), AI_CLIENT_MANIFEST)

    // Without the file on disk, falls back to .vowen/scripts/setup/external-tools.json.
    const expectedManifest = path.join(
      dir,
      '.vowen',
      'scripts',
      'setup',
      'external-tools.json',
    )
    assert.equal(resolveAiClientManifest({ repoRoot: dir }), expectedManifest)

    // When the manifest exists on disk, resolves to that path as well.
    mkdirSync(path.dirname(expectedManifest), { recursive: true })
    writeFileSync(expectedManifest, '{"tools":{}}', 'utf8')
    assert.equal(resolveAiClientManifest({ repoRoot: dir }), expectedManifest)

    // aiClientRoot tracks Vowen home path override.
    const customHome = path.join(dir, 'vowen-home')
    setPath('socket-user-dir', customHome)
    t.after(() => clearPath('socket-user-dir'))
    assert.equal(aiClientRoot(), path.join(customHome, '_vowen', 'ai-clients'))
  })

  it('resolves managed AI client shims on POSIX and Windows', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-tools-resolve-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const root = path.join(dir, 'ai-clients')
    const binDir = path.join(root, 'bin')
    mkdirSync(binDir, { recursive: true })

    assert.equal(resolveManagedAiClient('unknown', { root }), undefined)
    assert.equal(resolveManagedAiClient('codex', { root }), undefined)

    const unmanagedShim = path.join(binDir, 'claude')
    writeFileSync(unmanagedShim, '#!/bin/sh\necho unmanaged\n', 'utf8')
    assert.equal(resolveManagedAiClient('claude', { root }), undefined)

    const managedShim = path.join(binDir, 'codex')
    writeFileSync(
      managedShim,
      `#!/bin/sh\n${AI_CLIENT_SHIM_MARKER}\nexec /tmp/codex "$@"\n`,
      'utf8',
    )
    assert.equal(resolveManagedAiClient('codex', { root }), managedShim)

    // Default options.root uses aiClientRoot().
    const home = path.join(dir, 'home')
    setPath('socket-user-dir', home)
    t.after(() => clearPath('socket-user-dir'))
    const defaultBinDir = path.join(home, '_vowen', 'ai-clients', 'bin')
    mkdirSync(defaultBinDir, { recursive: true })
    const defaultShim = path.join(defaultBinDir, 'opencode')
    writeFileSync(defaultShim, `#!/bin/sh\n${AI_CLIENT_SHIM_MARKER}\n`, 'utf8')
    assert.equal(resolveManagedAiClient('opencode'), defaultShim)

    // Windows .cmd extension branch via mocked platform module in child process.
    const winBinDir = path.join(dir, 'win-root', 'bin')
    mkdirSync(winBinDir, { recursive: true })
    const winShim = path.join(winBinDir, 'codex.cmd')
    writeFileSync(
      winShim,
      `@echo off\r\nrem ${AI_CLIENT_SHIM_MARKER}\r\n`,
      'utf8',
    )
    const platformMock = path.join(dir, 'mock-platform.mjs')
    const preload = path.join(dir, 'preload.mjs')
    writeFileSync(platformMock, 'export function isWin32() { return true }\n')
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/ai-clients/tools.mts') && specifier === '../../constants/platform.mts') {
      return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(platformMock).href)} }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
    )
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        preload,
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         import { resolveManagedAiClient } from ${JSON.stringify(toolsModuleUrl)};
         assert.equal(resolveManagedAiClient('codex', { root: ${JSON.stringify(path.join(dir, 'win-root'))} }), ${JSON.stringify(winShim)});`,
      ],
      { encoding: 'utf8' },
    )
    assert.equal(child.status, 0, child.stderr)
  })

  it('plans AI client installs from the real catalog and custom manifests', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-tools-plan-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const root = path.join(dir, 'rack-root')

    for (const name of AI_CLIENT_NAMES) {
      const plan = planAiClient(name, 'darwin-arm64', { root })
      assert.equal(plan.name, name)
      assert.ok(plan.url.startsWith('https://'))
      assert.ok(plan.integrity.length > 0)
      assert.equal(plan.shim, path.join(root, 'bin', name))
    }

    const winPlan = planAiClient('codex', 'win32-x64', { root })
    assert.equal(winPlan.shim, path.join(root, 'bin', 'codex.cmd'))
    assert.match(winPlan.url, /^https:\/\/github\.com\/openai\/codex\//u)

    // Default root uses aiClientRoot().
    const home = path.join(dir, 'home')
    setPath('socket-user-dir', home)
    t.after(() => clearPath('socket-user-dir'))
    const defaultPlan = planAiClient('claude', 'linux-x64')
    assert.equal(
      defaultPlan.shim,
      path.join(home, '_vowen', 'ai-clients', 'bin', 'claude'),
    )

    // Native origin fallback to asset.asset when source is omitted, and binary fallback chain.
    const manifestFallback = writeManifest(dir, {
      claude: {
        origin: 'native',
        repository: 'claude',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'https://downloads.example.com/claude',
            integrity: 'sha256-abc=',
          },
        },
      },
      codex: {
        origin: 'gh-asset',
        repository: 'github:org/codex',
        tag: 'v1.0.0',
        version: '1.0.0',
        binaryName: 'codex-bin',
        platforms: {
          'linux-x64': {
            asset: 'codex.tar.gz',
            integrity: 'sha512-xyz==',
          },
        },
      },
    })
    const claudeFallback = planAiClient('claude', 'linux-x64', {
      manifest: manifestFallback,
      root,
    })
    assert.equal(claudeFallback.url, 'https://downloads.example.com/claude')
    assert.equal(claudeFallback.binary, 'claude')

    const codexFallback = planAiClient('codex', 'linux-x64', {
      manifest: manifestFallback,
      root,
    })
    assert.equal(codexFallback.binary, 'codex-bin')
  })

  it('rejects invalid catalog entries, soak-pending native tools, missing platforms/integrity, and unsafe artifacts', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-ai-tools-errors-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const manifestMissing = writeManifest(dir, {
      codex: {
        origin: 'npm',
        version: '1.0.0',
        integrity: 'sha512-abc==',
      },
    })
    assert.throws(
      () => planAiClient('codex', 'linux-x64', { manifest: manifestMissing }),
      /no pinned binary release/u,
    )
    assert.throws(
      () => planAiClient('claude', 'linux-x64', { manifest: manifestMissing }),
      /no pinned binary release/u,
    )

    const manifestSoak = writeManifest(dir, {
      claude: {
        origin: 'native',
        repository: 'claude',
        version: 'uninstalled',
        platforms: {
          'linux-x64': {
            asset: 'https://downloads.example.com/claude',
            integrity: 'sha256-abc=',
          },
        },
      },
    })
    assert.throws(
      () => planAiClient('claude', 'linux-x64', { manifest: manifestSoak }),
      /awaiting the release soak window/u,
    )

    const manifestBadVersion = writeManifest(dir, {
      codex: {
        origin: 'gh-asset',
        repository: 'github:org/codex',
        tag: 'v1.0.0',
        version: 'v1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'codex.tar.gz',
            integrity: 'sha512-abc==',
          },
        },
      },
    })
    assert.throws(
      () =>
        planAiClient('codex', 'linux-x64', { manifest: manifestBadVersion }),
      /invalid catalog version/u,
    )

    const manifestNoPlatform = writeManifest(dir, {
      codex: {
        origin: 'gh-asset',
        repository: 'github:org/codex',
        tag: 'v1.0.0',
        version: '1.0.0',
        platforms: {
          'darwin-arm64': {
            asset: 'codex.tar.gz',
            integrity: 'sha512-abc==',
          },
        },
      },
    })
    assert.throws(
      () =>
        planAiClient('codex', 'linux-x64', { manifest: manifestNoPlatform }),
      /no catalog binary for linux-x64/u,
    )

    const manifestNoIntegrity = writeManifest(dir, {
      codex: {
        origin: 'gh-asset',
        repository: 'github:org/codex',
        tag: 'v1.0.0',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'codex.tar.gz',
            integrity: '',
          },
        },
      },
    })
    assert.throws(
      () =>
        planAiClient('codex', 'linux-x64', { manifest: manifestNoIntegrity }),
      /missing artifact integrity/u,
    )

    const manifestUnsafeBinary = writeManifest(dir, {
      codex: {
        origin: 'gh-asset',
        repository: 'github:org/codex',
        tag: 'v1.0.0',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'codex.tar.gz',
            binary: '../evil',
            integrity: 'sha512-abc==',
          },
        },
      },
      claude: {
        origin: 'native',
        repository: 'claude',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'claude',
            binary: '/abs/claude',
            source: 'https://downloads.example.com/claude',
            integrity: 'sha256-abc=',
          },
        },
      },
    })
    assert.throws(
      () =>
        planAiClient('codex', 'linux-x64', { manifest: manifestUnsafeBinary }),
      /unsafe binary path/u,
    )
    assert.throws(
      () =>
        planAiClient('claude', 'linux-x64', { manifest: manifestUnsafeBinary }),
      /unsafe binary path/u,
    )

    const manifestUnsafeUrl = writeManifest(dir, {
      claude: {
        origin: 'native',
        repository: 'claude',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'claude',
            source: 'http://downloads.example.com/claude',
            integrity: 'sha256-abc=',
          },
        },
      },
      opencode: {
        origin: 'native',
        repository: 'opencode',
        version: '1.0.0',
        platforms: {
          'linux-x64': {
            asset: 'opencode',
            source: 'https://user:secret@downloads.example.com/opencode',
            integrity: 'sha256-abc=',
          },
        },
      },
    })
    assert.throws(
      () =>
        planAiClient('claude', 'linux-x64', { manifest: manifestUnsafeUrl }),
      /artifact URL must use HTTPS without credentials/u,
    )
    assert.throws(
      () =>
        planAiClient('opencode', 'linux-x64', { manifest: manifestUnsafeUrl }),
      /artifact URL must use HTTPS without credentials/u,
    )
  })

  it('generates POSIX and Windows shims with client-specific flags and rejects newlines', () => {
    assert.throws(
      () => aiClientShim('codex', '/bad\npath'),
      /contains a newline/u,
    )
    assert.throws(
      () => aiClientShim('claude', '/bad\rpath'),
      /contains a newline/u,
    )

    const codexPosix = aiClientShim('codex', "/tmp/o'neil/codex")
    assert.match(codexPosix, /^#!\/bin\/sh\n/u)
    assert.match(codexPosix, new RegExp(AI_CLIENT_SHIM_MARKER, 'u'))
    assert.match(codexPosix, /export DO_NOT_TRACK=true/u)
    assert.match(codexPosix, /'\/tmp\/o'\\''neil\/codex'/u)
    assert.match(codexPosix, /-c 'check_for_update_on_startup=false'/u)
    assert.match(codexPosix, /-c 'otel\.exporter="none"'/u)

    const claudePosix = aiClientShim('claude', '/tmp/claude')
    assert.match(claudePosix, /export DISABLE_AUTOUPDATER=1/u)
    assert.doesNotMatch(claudePosix, /check_for_update_on_startup/u)

    const opencodePosix = aiClientShim('opencode', '/tmp/opencode')
    assert.match(opencodePosix, /export OPENCODE_DISABLE_AUTOUPDATE=1/u)
    assert.match(opencodePosix, /export OTEL_EXPORTER_OTLP_ENDPOINT=\n/u)

    const codexWin = aiClientShim('codex', 'C:\\100%\\"quoted"\\codex.exe', {
      windows: true,
    })
    assert.match(codexWin, /^@echo off\r\nrem # vowen managed ai client\r\n/u)
    assert.match(codexWin, /set "DO_NOT_TRACK=true"\r\n/u)
    assert.match(codexWin, /"C:\\100%%\\""quoted""\\codex\.exe"/u)
    assert.match(codexWin, /-c "otel\.exporter=\\"none\\""/u)
    assert.match(codexWin, /%\*\r\n$/u)
  })
})
