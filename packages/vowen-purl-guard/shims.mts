import path from 'node:path'
import process from 'node:process'

// Covers supported package-manager ecosystems with the PURL Guard's shared
// request path; `bundle` and `dotnet` are the native CLI aliases for bundler
// and NuGet workflows.
export const PURL_GUARD_SHIM_COMMANDS = Object.freeze([
  'npm',
  'pnpm',
  'yarn',
  'zpm',
  'vlt',
  'aube',
  'mise',
  'pip',
  'pip3',
  'uv',
  'cargo',
  'go',
  'mvn',
  'gradle',
  'gem',
  'bundle',
  'bundler',
  'nuget',
  'dotnet',
])

export function purlGuardBinaryPath(
  runtimeRoot: string,
  windows = process.platform === 'win32',
): string {
  return path.join(
    runtimeRoot,
    'bin',
    windows ? 'vowen-purl-guard.exe' : 'vowen-purl-guard',
  )
}

export function purlGuardSentinel(command: string): string {
  return (
    'VOWEN_PURL_GUARD_ACTIVE_' +
    command.toUpperCase().replace(/[^A-Z0-9]/gu, '_')
  )
}

export function posixPurlGuardShimLines(
  command: string,
  real: string,
  proxy: string,
): string[] {
  const sentinel = purlGuardSentinel(command)
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
  return [
    '#!/bin/bash',
    'if [ -n "${' + sentinel + ':-}" ]; then',
    '  exec ' + quote(real) + ' "$@"',
    'fi',
    'export ' + sentinel + '=1',
    'exec ' + quote(proxy) + ' -- ' + quote(real) + ' "$@"',
  ]
}

export function windowsPurlGuardShimLines(
  command: string,
  real: string,
  proxy: string,
): string[] {
  const sentinel = purlGuardSentinel(command)
  return [
    '@echo off',
    'if defined ' + sentinel + ' goto :real',
    'set "' + sentinel + '=1"',
    '"' + proxy + '" -- "' + real + '" %*',
    'exit /b %errorlevel%',
    ':real',
    '"' + real + '" %*',
    'exit /b %errorlevel%',
  ]
}
