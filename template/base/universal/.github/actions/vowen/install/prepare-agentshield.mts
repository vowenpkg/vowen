import crypto from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { spawnSyncSanitized } from '../../../../../../../.vowen/scripts/process/child-process.mts'
import { resolveTrustedExecutable } from '../../../../../../../.vowen/scripts/process/executable-path.mts'
import { pathToFileURL } from 'node:url'

function runNpm(args, options = {}) {
  const spawnOptions = {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, npm_config_ignore_scripts: 'true' },
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
    ...options,
  }
  if (process.platform !== 'win32') {
    return spawnSyncSanitized('npm', args, spawnOptions)
  }

  const npmPath = resolveTrustedNpmPath()
  const npmCli = path.join(
    path.dirname(npmPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  )
  if (!existsSync(npmCli)) {
    throw new Error(`npm CLI was not found beside ${npmPath}`)
  }
  return spawnSyncSanitized(process.execPath, [npmCli, ...args], spawnOptions)
}

/**
 * Confirm npm meets the local archive and lifecycle-suppression API floor.
 */
export function verifyNpmInstallerFloor({ run = runNpm } = {}) {
  const packHelp = run(['pack', '--help'])
  if (packHelp.error) {
    throw packHelp.error
  }
  if (packHelp.status !== 0) {
    throw new Error(`npm pack help failed: ${packHelp.stderr}`)
  }
  const packOptions = String(packHelp.stdout)
  for (const option of ['--json', '--pack-destination']) {
    if (!packOptions.includes(option)) {
      throw new Error(
        `npm is below the Vowen installer floor: missing ${option}`,
      )
    }
  }

  const scriptsConfig = run(['config', 'get', 'ignore-scripts'])
  if (scriptsConfig.error) {
    throw scriptsConfig.error
  }
  if (
    scriptsConfig.status !== 0 ||
    String(scriptsConfig.stdout).trim() !== 'true'
  ) {
    throw new Error(
      'npm is below the Vowen installer floor: ignore-scripts is not enforced',
    )
  }
  return true
}

function resolveTrustedNpmPath() {
  const resolved = resolveTrustedExecutable('npm', {
    env: process.env,
    untrustedRoot: process.cwd(),
  })
  if (!resolved.trusted || !resolved.binPath) {
    throw new Error('npm was not found on a trusted PATH entry')
  }
  return resolved.binPath
}

export function resolveAgentShieldPin(catalog) {
  const tool = catalog?.tools?.agentshield
  const match =
    typeof tool?.purl === 'string'
      ? /^pkg:npm\/ecc-agentshield@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(
          tool.purl,
        )
      : undefined
  if (!match) {
    throw new Error(
      'AgentShield catalog must contain an exact ecc-agentshield npm package pin',
    )
  }
  if (tool.version !== match[1] || tool.origin !== 'npm') {
    throw new Error(
      'AgentShield catalog version and npm origin must match its package URL',
    )
  }
  const integrity = typeof tool.integrity === 'string' ? tool.integrity : ''
  if (!/^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(integrity)) {
    throw new Error('AgentShield catalog must contain an SRI integrity pin')
  }
  return { version: match[1], integrity }
}

export function agentShieldIntegrityMatches(bytes, integrity) {
  const match = /^(sha256|sha384|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(
    integrity,
  )
  if (!match) {
    return false
  }
  const actual = crypto.createHash(match[1]).update(bytes).digest()
  const expected = Buffer.from(match[2], 'base64')
  return (
    expected.length === actual.length &&
    crypto.timingSafeEqual(expected, actual) &&
    expected.toString('base64').replace(/=+$/, '') ===
      match[2].replace(/=+$/, '')
  )
}

function runNpmPack(spec, destination) {
  const result = runNpm([
    'pack',
    '--ignore-scripts',
    '--json',
    '--pack-destination',
    destination,
    spec,
  ])
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(
      `npm pack failed for ${spec}: ${result.stderr || result.stdout}`,
    )
  }
  let packed
  try {
    packed = JSON.parse(result.stdout)
  } catch (error) {
    throw new Error(`npm pack returned invalid JSON for ${spec}`, {
      cause: error,
    })
  }
  const filename = Array.isArray(packed) ? packed[0]?.filename : ''
  if (
    typeof filename !== 'string' ||
    path.basename(filename) !== filename ||
    !filename.endsWith('.tgz')
  ) {
    throw new Error(`npm pack returned an invalid tarball name for ${spec}`)
  }
  return path.join(destination, filename)
}

export function prepareAgentShieldPackage({
  catalog,
  cacheRoot = path.join(os.homedir(), '.cache', 'vowen', 'agentshield'),
  pack = runNpmPack,
} = {}) {
  const { integrity, version } = resolveAgentShieldPin(catalog)
  const key = crypto
    .createHash('sha256')
    .update(`${version}\0${integrity}`)
    .digest('hex')
  const destination = path.join(cacheRoot, key)
  mkdirSync(destination, { recursive: true, mode: 0o700 })
  const destinationInfo = lstatSync(destination)
  if (!destinationInfo.isDirectory() || destinationInfo.isSymbolicLink()) {
    throw new Error('AgentShield cache path is not a private directory')
  }
  chmodSync(destination, 0o700)

  const spec = `ecc-agentshield@${version}`
  let tarball = existsSync(
    path.join(destination, `ecc-agentshield-${version}.tgz`),
  )
    ? path.join(destination, `ecc-agentshield-${version}.tgz`)
    : ''
  if (
    !tarball ||
    !lstatSync(tarball).isFile() ||
    !agentShieldIntegrityMatches(readFileSync(tarball), integrity)
  ) {
    if (tarball) {
      rmSync(tarball)
    }
    tarball = pack(spec, destination)
    const resolvedTarball = path.resolve(tarball)
    if (path.dirname(resolvedTarball) !== path.resolve(destination)) {
      throw new Error('npm pack returned a tarball outside the Vowen cache')
    }
    if (
      !agentShieldIntegrityMatches(readFileSync(resolvedTarball), integrity)
    ) {
      rmSync(resolvedTarball, { force: true })
      throw new Error(
        `AgentShield tarball integrity mismatch for ${spec}; expected ${integrity}`,
      )
    }
    chmodSync(resolvedTarball, 0o400)
    tarball = resolvedTarball
  }
  chmodSync(tarball, 0o400)
  return { integrity, tarball, version }
}

function main() {
  verifyNpmInstallerFloor()
  const catalogPath = process.argv[2]
  if (!catalogPath) {
    throw new Error('Usage: prepare-agentshield.mjs <external-tools.json>')
  }
  const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
  const prepared = prepareAgentShieldPackage({ catalog })
  const envFile = process.env.GITHUB_ENV
  if (!envFile) {
    throw new Error('GITHUB_ENV is not set')
  }
  if (/[\r\n]/.test(prepared.tarball)) {
    throw new Error('AgentShield tarball path contains a line break')
  }
  appendFileSync(
    envFile,
    `VOWEN_TOOL_AGENTSHIELD_TARBALL=${prepared.tarball}\n` +
      `VOWEN_TOOL_AGENTSHIELD_VERSION=${prepared.version}\n`,
  )
  process.stdout.write(
    `AgentShield tarball verified: ${prepared.tarball} (${prepared.version})\n`,
  )
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`${error?.message ?? error}\n`)
    process.exitCode = 1
  }
}
