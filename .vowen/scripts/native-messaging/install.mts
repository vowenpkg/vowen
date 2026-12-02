import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { getUserHomeDir } from '../paths/runtime.mts'

export const HOST_NAME = 'dev.socket.trusted_publisher_host'
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url))
const hostScript = path.join(
  moduleDirectory,
  import.meta.url.endsWith('.mjs') ? 'run.mjs' : 'run.mts',
)

export interface InstallOptions {
  allowedOrigins: string[]
  production?: boolean | undefined
  wrapperDir?: string | undefined
}

export interface InstallResult {
  manifestPaths: string[]
  wrapperPath: string
}

export function buildManifest(
  wrapperPath: string,
  allowedOrigins: string[],
): object {
  return {
    name: HOST_NAME,
    description:
      'Socket Security API token bridge for the Trusted Publisher extension',
    path: wrapperPath,
    type: 'stdio',
    allowed_origins: allowedOrigins,
  }
}

export function chromeManifestDirs(): string[] {
  const home = getUserHomeDir()
  if (process.platform === 'darwin') {
    const support = path.join(home, 'Library', 'Application Support')
    return [
      path.join(support, 'Google', 'Chrome', 'NativeMessagingHosts'),
      path.join(support, 'Chromium', 'NativeMessagingHosts'),
    ]
  }
  if (process.platform === 'win32') {
    const appData =
      process.env['APPDATA'] ?? path.join(home, 'AppData', 'Roaming')
    return [
      path.join(
        appData,
        'Google',
        'Chrome',
        'User Data',
        'NativeMessagingHosts',
      ),
    ]
  }
  const config = process.env['XDG_CONFIG_HOME'] ?? path.join(home, '.config')
  return [
    path.join(config, 'google-chrome', 'NativeMessagingHosts'),
    path.join(config, 'chromium', 'NativeMessagingHosts'),
  ]
}

export function installNativeHost(options: InstallOptions): InstallResult {
  const {
    allowedOrigins,
    production = false,
    wrapperDir = moduleDirectory,
  } = options
  if (production && allowedOrigins.includes('*')) {
    throw new Error(
      "production mode rejects allowedOrigins '*' — pin extension origins",
    )
  }
  if (allowedOrigins.length === 0) {
    throw new Error('allowedOrigins must contain at least one origin')
  }
  if (!existsSync(hostScript)) {
    throw new Error(
      `Native messaging host entry point is missing: ${hostScript}`,
    )
  }
  const windows = process.platform === 'win32'
  const wrapperPath = path.join(
    wrapperDir,
    windows ? `${HOST_NAME}.cmd` : `${HOST_NAME}.sh`,
  )
  mkdirSync(wrapperDir, { recursive: true })
  const quotedNode = process.execPath.replaceAll('"', '\\"')
  const quotedScript = hostScript.replaceAll('"', '\\"')
  if (windows) {
    writeFileSync(
      wrapperPath,
      `@echo off\r\n"${quotedNode}" "${quotedScript}" %*\r\n`,
      'utf8',
    )
  } else {
    writeFileSync(
      wrapperPath,
      `#!/bin/sh\nexec "${quotedNode}" "${quotedScript}" "$@"\n`,
      'utf8',
    )
    chmodSync(wrapperPath, 0o755)
  }
  const manifest = buildManifest(wrapperPath, allowedOrigins)
  const manifestPaths = chromeManifestDirs().map(dir => {
    mkdirSync(dir, { recursive: true })
    const manifestPath = path.join(dir, `${HOST_NAME}.json`)
    writeFileSync(
      manifestPath,
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8',
    )
    return manifestPath
  })
  if (windows && manifestPaths[0]) {
    const key = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`
    spawnSync(
      'reg',
      ['add', key, '/ve', '/t', 'REG_SZ', '/d', manifestPaths[0], '/f'],
      { stdio: 'ignore' },
    )
  }
  return { manifestPaths, wrapperPath }
}
