import {
  accessSync,
  appendFileSync,
  constants,
  readFileSync,
  realpathSync,
} from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export function verifyInstalledAgentShield({
  expectedVersion,
  installedVersion,
  binaryPath,
}) {
  if (!expectedVersion || !installedVersion || !binaryPath) {
    throw new Error(
      'AgentShield install verification requires its pinned version and pnpm global paths',
    )
  }
  if (installedVersion !== expectedVersion) {
    throw new Error(
      `AgentShield version mismatch: saw ${installedVersion}, wanted ${expectedVersion}`,
    )
  }
  return true
}

function main() {
  const version = process.env.VOWEN_TOOL_AGENTSHIELD_VERSION
  const globalBin = process.env.PNPM_GLOBAL_BIN
  const globalRoot = process.env.PNPM_GLOBAL_ROOT
  if (!version || !globalBin || !globalRoot) {
    throw new Error(
      'AgentShield install verification requires its pinned version and pnpm global paths',
    )
  }
  const packageJsonPath = path.join(
    globalRoot,
    'ecc-agentshield',
    'package.json',
  )
  const installed = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  const binaryPath = path.join(
    globalBin,
    process.platform === 'win32' ? 'agentshield.cmd' : 'agentshield',
  )
  verifyInstalledAgentShield({
    expectedVersion: version,
    installedVersion: installed.version,
    binaryPath,
  })
  accessSync(binaryPath, constants.F_OK)
  if (process.platform !== 'win32') {
    accessSync(binaryPath, constants.X_OK)
  }
  const envFile = process.env.GITHUB_ENV
  if (!envFile) {
    throw new Error('GITHUB_ENV is not set')
  }
  if (/[\r\n]/.test(binaryPath)) {
    throw new Error('AgentShield binary path contains a line break')
  }
  appendFileSync(envFile, `VOWEN_TOOL_AGENTSHIELD_BIN=${binaryPath}\n`)
  process.stdout.write(`AgentShield ready: ${binaryPath} (v${version})\n`)
}

function isMainModule() {
  if (!process.argv[1]) {
    return false
  }
  try {
    return (
      pathToFileURL(realpathSync(process.argv[1])).href ===
      pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href
    )
  } catch {
    return false
  }
}

if (isMainModule()) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`)
    process.exitCode = 1
  }
}
