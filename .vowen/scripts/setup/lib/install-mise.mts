/**
 * @file Dep-zero installer for the vowen mise prerequisite. The release asset
 *   and SRI come from the canonical setup external-tools catalog. The emitted
 *   shim carries the fail-closed mise policy for every later invocation.
 */

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  BIN_DIR,
  detectPlatform,
  installTool,
  jq,
  log,
  RACK_DIR,
  WORKSPACE_FILE,
  writeShim,
} from './bootstrap-common.mts'

const REQUIRED_POLICY = {
  autoInstall: 'false',
  autoUpdate: 'false',
  execAutoInstall: 'false',
  locked: 'true',
  notFoundAutoInstall: 'false',
  notFoundSystemFallback: 'false',
  paranoid: 'true',
  registryFloating: 'false',
  safe: 'true',
  useVersionsHost: 'false',
  useVersionsHostTrack: 'false',
}

export function vowenMinimumReleaseAgeMinutes(readFile = readFileSync) {
  const source = readFile(WORKSPACE_FILE, 'utf8')
  // pnpm and its YAML parser are unavailable at this dep-zero boundary.
  // oxlint-disable-next-line vowen/no-source-sniffing -- dep-zero YAML scalar
  const match = /^minimumReleaseAge:\s*(\d+)\s*$/m.exec(source)
  const minutes = Number(match?.[1])
  if (!Number.isSafeInteger(minutes) || minutes < 1) {
    throw new Error(
      `What: the vowen soak policy is missing.\nWhere: ${WORKSPACE_FILE}.\nSaw: no positive minimumReleaseAge; wanted: minutes.\nFix: restore the canonical workspace soak value.`,
    )
  }
  return minutes
}

export function misePolicyEnvironment(
  read = jq,
  readMinimumReleaseAge = vowenMinimumReleaseAgeMinutes,
) {
  const policy = {}
  for (const [field, wanted] of Object.entries(REQUIRED_POLICY)) {
    const saw = read('mise', 'misePolicy', field)
    if (saw !== wanted) {
      throw new Error(
        `What: mise policy is incomplete.\nWhere: external-tools.json misePolicy.${field}.\nSaw: ${saw ?? 'missing'}; wanted: ${wanted}.\nFix: restore the vowen mise policy.`,
      )
    }
    policy[field] = saw
  }
  const idiomatic = JSON.parse(
    read('mise', 'misePolicy', 'idiomaticVersionFileEnableTools') || 'null',
  )
  if (!Array.isArray(idiomatic) || idiomatic.join(',') !== 'node,rust,go') {
    throw new Error(
      'What: mise pin discovery is incomplete.\nWhere: external-tools.json misePolicy.idiomaticVersionFileEnableTools.\nSaw: an unexpected tool list; wanted: node, rust, go.\nFix: restore the vowen idiomatic version-file list.',
    )
  }
  return {
    __proto__: null,
    MISE_AUTO_INSTALL: '0',
    MISE_AUTO_UPDATE: '0',
    MISE_EXEC_AUTO_INSTALL: '0',
    MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS: idiomatic.join(','),
    MISE_LOCKED: '1',
    MISE_MINIMUM_RELEASE_AGE: `${readMinimumReleaseAge()}m`,
    MISE_NOT_FOUND_AUTO_INSTALL: '0',
    MISE_NOT_FOUND_SYSTEM_FALLBACK: '0',
    MISE_PARANOID: '1',
    MISE_REGISTRY_FLOATING: '0',
    MISE_SAFE: '1',
    MISE_USE_VERSIONS_HOST: '0',
    MISE_USE_VERSIONS_HOST_TRACK: '0',
  }
}

export function miseInstallPlan(platform, read = jq) {
  const version = read('mise', 'version')
  const repository = String(read('mise', 'repository') || '').replace(
    /^github:/,
    '',
  )
  const asset = read('mise', 'platforms', platform, 'asset')
  const binary = read('mise', 'platforms', platform, 'binary')
  const integrity = read('mise', 'platforms', platform, 'integrity')
  const binaryName = read('mise', 'binaryName')
  if (
    !version ||
    !repository ||
    !asset ||
    !binary ||
    !integrity ||
    binaryName !== 'mise'
  ) {
    throw new Error(
      `What: mise has no complete platform pin.\nWhere: external-tools.json tools.mise.platforms.${platform}.\nSaw: a missing asset, binary, integrity, repository, or version; wanted: one verified release plan.\nFix: restore the vowen mise platform entry.`,
    )
  }
  const destination = path.join(RACK_DIR, 'mise', version)
  return {
    __proto__: null,
    asset,
    binary: path.join(destination, ...binary.split('/')),
    destination,
    integrity,
    url: `https://github.com/${repository}/releases/download/v${version}/${asset}`,
    version,
  }
}

export function installMise(platform) {
  const plan = miseInstallPlan(platform)
  const environment = misePolicyEnvironment()
  if (existsSync(plan.binary)) {
    log(`✓ mise@${plan.version} already installed at ${plan.binary}`)
  } else {
    log(`Installing mise@${plan.version} (${plan.asset}) → ${plan.destination}`)
    if (
      !installTool(
        plan.url,
        plan.integrity,
        plan.destination,
        path.basename(plan.binary),
      )
    ) {
      throw new Error(
        `What: mise installation failed.\nWhere: ${plan.destination}.\nSaw: the verified release installer failed; wanted: mise@${plan.version}.\nFix: check network access and retry the setup.`,
      )
    }
  }
  const shimPath = writeShim(BIN_DIR, 'mise', {
    env: environment,
    exec: plan.binary,
  })
  log(`✓ mise shim → ${shimPath}`)
  return plan.binary
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  installMise(detectPlatform())
}
