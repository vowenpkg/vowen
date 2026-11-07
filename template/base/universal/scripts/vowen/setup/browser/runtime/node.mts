import crypto from 'node:crypto'
import { chmod, copyFile, readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import { readNodePin } from '../../../registry/npm/pinned-npm.mts'
import { REPO_ROOT } from '../../../paths.mts'
import { sharedFnmDataPath } from '../../../paths/util.mts'
import { validateBrowserNodeRuntimeExecutable } from './node-validation.mts'

export { validateBrowserNodeRuntimeExecutable } from './node-validation.mts'
export type { BrowserNodeRuntimeValidation } from './node-validation.mts'

export interface BrowserNodeRuntime {
  path: string
  version: string
  sha256: string
  manager: 'fnm' | 'nvm' | 'asdf'
  resolverSha256: string
}

export function browserNodeRuntimeFingerprint(
  runtime: BrowserNodeRuntime,
): string {
  return JSON.stringify({
    manager: runtime.manager,
    resolverSha256: runtime.resolverSha256,
    sha256: runtime.sha256,
    version: runtime.version,
  })
}

export function browserNodeRuntimeCandidates(
  version: string,
  options: { env?: NodeJS.ProcessEnv; home?: string } = {},
): Array<{ manager: BrowserNodeRuntime['manager']; path: string }> {
  const {
    env = {
      ASDF_DATA_DIR: getEnvValue('ASDF_DATA_DIR'),
      FNM_DIR: getEnvValue('FNM_DIR'),
      NVM_DIR: getEnvValue('NVM_DIR'),
    },
    home = os.homedir(),
  } = options
  const bareVersion = version.replace(/^v/u, '')
  const versionDirectory = `v${bareVersion}`
  const fnmRoot = env['FNM_DIR'] || sharedFnmDataPath(home)
  const nvmRoot = env['NVM_DIR'] || path.join(home, '.nvm')
  const asdfRoot = env['ASDF_DATA_DIR'] || path.join(home, '.asdf')
  const candidates: Array<{
    manager: BrowserNodeRuntime['manager']
    path: string
  }> = []
  if (path.isAbsolute(fnmRoot)) {
    candidates.push({
      manager: 'fnm',
      path: path.join(
        fnmRoot,
        'node-versions',
        versionDirectory,
        'installation',
        'bin',
        'node',
      ),
    })
  }
  if (path.isAbsolute(nvmRoot)) {
    candidates.push({
      manager: 'nvm',
      path: path.join(
        nvmRoot,
        'versions',
        'node',
        versionDirectory,
        'bin',
        'node',
      ),
    })
  }
  if (path.isAbsolute(asdfRoot)) {
    candidates.push({
      manager: 'asdf',
      path: path.join(
        asdfRoot,
        'installs',
        'nodejs',
        bareVersion,
        'bin',
        'node',
      ),
    })
  }
  return candidates
}

export async function stageBrowserNodeRuntime(
  runtime: BrowserNodeRuntime,
  target: string,
): Promise<void> {
  await copyFile(runtime.path, target)
  await chmod(target, 0o700)
  await validateBrowserNodeRuntimeExecutable(target, {
    expectedVersion: runtime.version,
    expectedSha256: runtime.sha256,
  })
}

export async function resolveBrowserNodeRuntime(): Promise<BrowserNodeRuntime> {
  if (process.platform !== 'darwin') {
    throw new Error('Browser Node runtime resolution requires macOS.')
  }
  const pin = readNodePin(REPO_ROOT)
  if (!pin) {
    throw new Error(
      'Browser Node runtime requires a non-empty .node-version pin.',
    )
  }
  const candidates = browserNodeRuntimeCandidates(pin)
  const failures: string[] = []
  for (const candidate of candidates) {
    try {
      const validation = await validateBrowserNodeRuntimeExecutable(
        candidate.path,
        { expectedVersion: pin },
      )
      return {
        ...validation,
        path: candidate.path,
        manager: candidate.manager,
        resolverSha256: crypto.hash(
          'sha256',
          await readFile(import.meta.filename),
          'hex',
        ),
      }
    } catch (error) {
      failures.push(`${candidate.manager}: ${errorMessage(error)}`)
    }
  }
  throw new Error(
    `No safe Node runtime matches .node-version ${pin}. Saw: ${failures.join('; ')}. Fix: install the pinned runtime with fnm, nvm, or asdf.`,
  )
}
