import { spawn } from '../../process/child-process.mts'

export interface LinuxKeychainResult {
  readonly status: number | null
  readonly stdout: string
}

export interface LinuxKeychainRuntime {
  readonly run?: (
    args: readonly string[],
    input?: string | undefined,
  ) => Promise<LinuxKeychainResult>
}

export async function readLinuxSecret(
  service: string,
  account: string,
  runtime: LinuxKeychainRuntime = {},
): Promise<string | undefined> {
  const result = await runSecretTool(
    ['lookup', 'service', service, 'user', account],
    undefined,
    runtime,
  )
  return result.status === 0 ? result.stdout.trim() || undefined : undefined
}

export async function writeLinuxSecret(
  service: string,
  account: string,
  value: string,
  runtime: LinuxKeychainRuntime = {},
): Promise<void> {
  const result = await runSecretTool(
    [
      'store',
      `--label=${service} credential`,
      'service',
      service,
      'user',
      account,
    ],
    value,
    runtime,
  )
  if (result.status !== 0) {
    throw new Error(
      'Secret Service storage failed. Install libsecret-tools and ensure a Secret Service provider is running.',
    )
  }
}

export async function deleteLinuxSecret(
  service: string,
  account: string,
  runtime: LinuxKeychainRuntime = {},
): Promise<'removed' | 'absent'> {
  const result = await runSecretTool(
    ['clear', 'service', service, 'user', account],
    undefined,
    runtime,
  )
  return result.status === 0 ? 'removed' : 'absent'
}

async function runSecretTool(
  args: readonly string[],
  input: string | undefined,
  runtime: LinuxKeychainRuntime,
): Promise<LinuxKeychainResult> {
  if (runtime.run) {
    return await runtime.run(args, input)
  }
  try {
    const child = spawn('secret-tool', [...args], {
      throws: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (input !== undefined) {
      child.process.stdin?.end(input)
    }
    const result = await child
    return { status: result.code, stdout: String(result.stdout) }
  } catch {
    return { status: -1, stdout: '' }
  }
}
