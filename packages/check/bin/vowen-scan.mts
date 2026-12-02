#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import process from 'node:process'

import {
  detectScanPlatformSlug,
  resolveScanBinary,
  scanPlatformPackageName,
} from '../native/resolve.mts'

const binary = resolveScanBinary()
if (!binary) {
  const slug = detectScanPlatformSlug()
  const pkgHint = slug
    ? `Ensure optional dependency ${scanPlatformPackageName(slug)} is installed`
    : `Platform ${process.platform}/${process.arch} has no prebuilt @vowen/scan binary`
  console.error(
    `[vowen-scan] Unable to locate native binary. ${pkgHint}, or set VOWEN_SCAN_BIN to a local build.`,
  )
  process.exitCode = 1
} else {
  const result = spawnSync(binary, process.argv.slice(2), {
    stdio: 'inherit',
  })
  if (result.error) {
    console.error(
      `[vowen-scan] Failed to execute ${binary}: ${result.error.message}`,
    )
    process.exitCode = 1
  } else if (result.signal) {
    process.kill(process.pid, result.signal)
  } else {
    process.exitCode = result.status ?? 1
  }
}
