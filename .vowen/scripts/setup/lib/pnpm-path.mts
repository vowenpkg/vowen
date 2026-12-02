/**
 * Activate the verified, PURL-Proxy-wrapped pnpm for this process and zsh.
 */

// This module also runs before node_modules exists.
// oxlint-disable-next-line vowen/prefer-async-spawn -- pre-pnpm bootstrap
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { BIN_DIR, PNPM_DIR, TOOLS_FILE } from './bootstrap-common.mts'
import {
  managedZshStartupContent,
  planManagedPnpmProbes,
} from './pnpm-path-policy.mts'

export function prioritizeManagedBin(currentPath, options = {}) {
  const config = { __proto__: null, ...options }
  const binDir = config.binDir ?? BIN_DIR
  return [
    binDir,
    ...currentPath
      .split(path.delimiter)
      .filter(entry => entry && entry !== binDir),
  ].join(path.delimiter)
}

export function activateManagedPnpm(options = {}) {
  const config = { __proto__: null, ...options }
  if (config.ci) {
    return undefined
  }
  const platform = config.platform ?? process.platform
  const environment = config.environment ?? process.env
  const binDir = config.binDir ?? BIN_DIR
  const expected = verifyManagedPnpm(config, platform, environment, binDir)
  environment.PATH = prioritizeManagedBin(environment.PATH ?? '', { binDir })
  if (
    platform !== 'win32' &&
    path.basename(environment.SHELL ?? '') === 'zsh'
  ) {
    persistZshActivation(config, environment)
  }
  return { __proto__: null, binDir, version: expected }
}

export function verifyManagedPnpm(config, platform, environment, binDir) {
  const rackDir = config.rackDir ?? PNPM_DIR
  const manifest = config.manifest ?? TOOLS_FILE
  const expected = readCanonicalPin(manifest)
  const { 0: binaryProbe, 1: shimProbe } = planManagedPnpmProbes(
    platform,
    rackDir,
    binDir,
  )
  const actual = probePnpmVersion(binaryProbe, environment)
  if (actual !== expected) {
    throw recoverableError(
      `Managed pnpm activation failed. Where: ${binaryProbe.file}. Saw: ${actual || 'missing or unreadable'}; wanted: ${expected}. Fix: run node .vowen/scripts/setup/tools.mts.`,
    )
  }
  const wrapped = probePnpmVersion(shimProbe, environment)
  if (wrapped !== expected) {
    throw recoverableError(
      `Managed pnpm activation failed. Where: ${shimProbe.file}. Saw: ${wrapped || 'missing or unusable'}; wanted: ${expected} through the managed wrapper. Fix: run node .vowen/scripts/setup/tools.mts.`,
    )
  }
  return expected
}

export function readCanonicalPin(manifest) {
  const expected = JSON.parse(readFileSync(manifest, 'utf8')).tools?.pnpm
    ?.version
  if (
    typeof expected !== 'string' ||
    !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(expected)
  ) {
    throw new Error(
      `Managed pnpm activation failed. Where: ${manifest}. Saw: no exact pnpm pin; wanted: a pinned version. Fix: restore the vowen tool manifest.`,
    )
  }
  return expected
}

export function probePnpmVersion(probe, environment) {
  if (!existsSync(probe.file)) {
    return undefined
  }
  const result = spawnSync(probe.file, probe.args, {
    encoding: 'utf8',
    env: { ...environment, pnpm_config_pm_on_fail: 'ignore' },
    shell: probe.shell,
    timeout: probe.timeout,
  })
  return result.status === 0 ? result.stdout?.trim() : undefined
}

export function persistZshActivation(config, environment) {
  const home = config.home ?? os.homedir()
  const dotDir = environment.ZDOTDIR || home
  for (const name of ['.zshenv', '.zprofile', '.zshrc']) {
    const file = path.join(dotDir, name)
    const current = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const updated = managedZshStartupContent(file, current)
    if (updated === current) {
      continue
    }
    writeFileSync(file, updated)
  }
}

export function recoverableError(message) {
  const error = new Error(message)
  error.code = 'ERR_MANAGED_PNPM_SETUP_REQUIRED'
  return error
}
