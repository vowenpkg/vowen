import { spawn } from '../../../process/child-process.mts'
import { stripAnsi } from '../../../term/ansi/strip.mts'

const VERSION_TIMEOUT_MS = 10_000

export function openCodeMajorVersion(output: string): 1 | 2 {
  // Bounded, with no trailing prerelease/build suffix (`2.0.2-extra` stays
  // unsupported). The CLI prints `opencode v2.0.8`, so `v?` is optional.
  const match = /(?:^|\s)v?(\d+\.\d+\.\d+)(?:\s|$)/u.exec(
    stripAnsi(output).trim(),
  )
  const major = match && Number(match[1]!.split('.')[0])
  if (major !== 1 && major !== 2) {
    throw new Error(
      'OpenCode version unavailable. Where: ai-balancer launch. Saw: no supported major version; wanted OpenCode 1 or 2. Fix: install the pinned OpenCode client.',
    )
  }
  return major
}

export async function probeOpenCodeMajorVersion(
  command: string,
  env: NodeJS.ProcessEnv,
  options?: { cwd?: string | undefined } | undefined,
): Promise<1 | 2> {
  const config = { __proto__: null, ...options }
  const result = await spawn(command, ['--version'], {
    cwd: config.cwd,
    env,
    stdio: 'pipe',
    throws: false,
    timeout: VERSION_TIMEOUT_MS,
  })
  if (result.code !== 0) {
    throw new Error(
      'OpenCode version probe failed. Where: ai-balancer launch. Saw: unsuccessful --version; wanted exit 0. Fix: repair the selected OpenCode installation.',
    )
  }
  return openCodeMajorVersion(String(result.stdout))
}
