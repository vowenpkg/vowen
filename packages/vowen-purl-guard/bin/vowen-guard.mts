#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import {
  detectGuardPlatformSlug,
  guardPlatformPackageName,
  resolveGuardBinary,
} from '../binary/resolve.mts'

const binary = resolveGuardBinary()
if (!binary) {
  const slug = detectGuardPlatformSlug()
  const pkgHint = slug
    ? `Ensure optional dependency ${guardPlatformPackageName(slug)} is installed`
    : `Platform ${process.platform}/${process.arch} has no prebuilt @vowen/guard binary`
  console.error(
    `[vowen-guard] Unable to locate native binary. ${pkgHint}, or set VOWEN_GUARD_BIN to a local build.`,
  )
  process.exitCode = 1
} else {
  const result = spawnSync(binary, process.argv.slice(2), {
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(
      `[vowen-guard] Failed to execute ${binary}: ${result.error.message}`,
    )
    process.exitCode = 1
  } else if (result.signal) {
    process.kill(process.pid, result.signal)
  } else {
    process.exitCode = result.status ?? 1
  }
}
