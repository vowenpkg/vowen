/**
 * @file Dependency-free PURL Guard runtime and managed-pnpm shim helpers.
 *   Runs during bootstrap before the project dependency tree is available.
 */

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

import {
  purlGuardBinaryPath,
  posixPurlGuardShimLines,
  windowsPurlGuardShimLines,
} from '../../../../packages/vowen-purl-guard/shims.mts'
import { BIN_DIR, IS_WINDOWS, REPO_ROOT, jq } from '../lib/bootstrap-common.mts'

export function installPurlGuardRuntimeSync(
  repoRoot = REPO_ROOT,
  runtimeRoot = path.dirname(BIN_DIR),
  windows = IS_WINDOWS,
  options = {},
) {
  const result = (options.spawnSync ?? spawnSync)(
    process.execPath,
    [
      '--experimental-strip-types',
      purlGuardSetupPath(),
      '--install-runtime-only',
      '--runtime-root',
      runtimeRoot,
      '--platform',
      windows ? 'win32' : process.platform,
      '--architecture',
      process.arch,
      '--glibc',
      String(Boolean(process.report?.getReport().header.glibcVersionRuntime)),
      '--windows',
      String(windows),
    ],
    { cwd: repoRoot, encoding: 'utf8', stdio: 'ignore', windowsHide: true },
  )
  if (result.error || result.status !== 0) {
    throw new Error(
      'Could not download the current Vowen PURL Guard platform asset from GHCR.',
    )
  }
  return purlGuardBinaryPath(runtimeRoot, windows)
}

export function pnpmPinLines(real, version, windows) {
  if (windows) {
    return [
      `if "${version}"=="" goto :pnpm_pin_failed`,
      `if not exist "${real}" goto :pnpm_pin_failed`,
      'set "VOWEN_PNPM_VERSION="',
      `for /f "delims=" %%v in ('set "pnpm_config_pm_on_fail=ignore" ^& "${real}" --version 2^>nul ^|^| echo pnpm-version-failed') do set "VOWEN_PNPM_VERSION=%%v"`,
      `if "%VOWEN_PNPM_VERSION%"=="${version}" goto :pnpm_pin_ok`,
      ':pnpm_pin_failed',
      `echo pnpm: managed binary "${real}" does not report ${version}; run the vowen tools setup. 1>&2`,
      'exit /b 126',
      ':pnpm_pin_ok',
    ]
  }
  return [
    `if [ -z "${version}" ] || [ ! -x "${real}" ]; then`,
    '  echo "pnpm: managed binary or canonical pin missing; run the vowen tools setup." >&2',
    '  exit 126',
    'fi',
    'VOWEN_PNPM_VERSION="$(pnpm_config_pm_on_fail=ignore "' +
      real +
      '" --version 2>/dev/null)" || { echo "pnpm: managed version check failed; run the vowen tools setup." >&2; exit 126; }',
    `if [ "$VOWEN_PNPM_VERSION" != "${version}" ]; then`,
    `  echo "pnpm: managed binary ${real} reports $VOWEN_PNPM_VERSION; wanted ${version}. Run the vowen tools setup." >&2`,
    '  exit 126',
    'fi',
  ]
}

export function pnpmProxyShimLines(options) {
  const windows = options.windows ?? process.platform === 'win32'
  const base = windows
    ? windowsPurlGuardShimLines('pnpm', options.real, options.proxy)
    : posixPurlGuardShimLines('pnpm', options.real, options.proxy)
  const pin = pnpmPinLines(options.real, options.version, windows)
  return windows
    ? ['@echo off', ...pin, ...base.slice(1)]
    : [base[0], ...pin, ...base.slice(1)]
}

export function refreshPnpmShim(real, options = {}) {
  const windows = options.windows ?? IS_WINDOWS
  const shimDir = options.shimDir ?? BIN_DIR
  const runtimeRoot = options.runtimeRoot ?? path.dirname(shimDir)
  const installRuntime = options.installRuntime ?? installPurlGuardRuntimeSync
  const proxy = installRuntime(
    options.repoRoot ?? REPO_ROOT,
    runtimeRoot,
    windows,
  )
  const shim =
    options.shimPath ?? path.join(shimDir, windows ? 'pnpm.cmd' : 'pnpm')
  const version = options.pnpmVersion ?? String(jq('pnpm', 'version') ?? '')
  const lines = pnpmProxyShimLines({
    real,
    proxy,
    version,
    windows,
  })
  mkdirSync(shimDir, { recursive: true, mode: 0o700 })
  const staging = mkdtempSync(path.join(path.dirname(shim), '.pnpm-proxy-'))
  try {
    const staged = path.join(staging, path.basename(shim))
    writeFileSync(
      staged,
      lines.join(windows ? '\r\n' : '\n') + (windows ? '\r\n' : '\n'),
    )
    chmodSync(staged, 0o755)
    renameSync(staged, shim)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
  return shim
}

export function purlGuardSetupPath() {
  return fileURLToPath(new URL('./shims.mts', import.meta.url))
}
