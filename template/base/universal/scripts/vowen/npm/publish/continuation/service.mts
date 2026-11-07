import crypto from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { safeDeleteSync } from '@fleet/lib-stable/fs/safe'
import path from 'node:path'
import process from 'node:process'
import { getEnvValue } from '@fleet/lib-stable/env/rewire'
import {
  renderServiceUnit,
  isSupportedPlatform,
} from '../../../ai/balancer/service-units.mts'
import { serviceUnitPath } from '../../../ai/balancer/service.mts'
import { runCapture } from '../../../registry/shared.mts'
import { npmContinuationLogDir } from './state.mts'
import type { NpmContinuationState } from './state.mts'

export async function registerNpmContinuationService(
  cwd: string,
  state: NpmContinuationState,
): Promise<void> {
  const platform = process.platform
  if (!isSupportedPlatform(platform)) {
    throw new Error(
      'Npm continuation supervisor is unavailable. Where: host platform. Wanted macOS, Linux or Windows. Fix: resume the same publish journal on a supported host.',
    )
  }
  const name = `socket-npm-${state.id}`
  const label = `dev.vowen.npm.${state.id}`
  const unit = serviceUnitPath(platform, { label, name })
  const logDir = npmContinuationLogDir(cwd, state.id)
  mkdirSync(logDir, { recursive: true, mode: 0o700 })
  mkdirSync(path.dirname(unit), { recursive: true })
  const shell = getEnvValue('SHELL')
  const contents = renderServiceUnit(platform, {
    args: ['--continue-stage', state.id],
    description: `Continue ${state.packageName}@${state.version}`,
    label,
    name,
    logDir,
    nodePath: process.execPath,
    port: 0,
    restartOnFailure: true,
    script: path.join(cwd, 'scripts', 'keel', 'npm', 'publish', 'run.mts'),
    shell: typeof shell === 'string' ? shell : undefined,
    workingDirectory: cwd,
  })
  const temporary = `${unit}.${crypto.randomUUID()}.tmp`
  try {
    writeFileSync(temporary, contents, {
      mode: 0o600,
      flag: 'wx',
      encoding: platform === 'win32' ? 'utf16le' : 'utf8',
    })
    renameSync(temporary, unit)
  } finally {
    safeDeleteSync(temporary)
  }
  async function run(command: string, args: string[]): Promise<number> {
    return (await runCapture(command, args, cwd)).code
  }
  let code: number
  if (platform === 'darwin') {
    const domain = `gui/${process.getuid?.() ?? ''}`
    const target = `${domain}/${label}`
    const loaded = (await run('launchctl', ['print', target])) === 0
    code = loaded
      ? await run('launchctl', ['kickstart', target])
      : await run('launchctl', ['bootstrap', domain, unit])
  } else if (platform === 'linux') {
    code = await run('systemctl', ['--user', 'daemon-reload'])
    if (code === 0)
      code = await run('systemctl', [
        '--user',
        'enable',
        '--now',
        `${name}.service`,
      ])
    if (code === 0)
      code = await run('systemctl', ['--user', 'start', `${name}.service`])
  } else {
    code = await run('schtasks', ['/Create', '/TN', name, '/XML', unit, '/F'])
    if (code === 0) code = await run('schtasks', ['/Run', '/TN', name])
  }
  if (code !== 0) {
    throw new Error(
      `Npm continuation registration failed. Where: ${name}. Saw exit ${code}; wanted an active supervisor. Fix: run pnpm run publish:npm again to register the saved stage.`,
    )
  }
}
