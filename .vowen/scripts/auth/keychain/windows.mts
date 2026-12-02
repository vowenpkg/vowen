import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { win32 as winPath } from 'node:path'
import process from 'node:process'

import { spawn } from '../../process/child-process.mts'

interface PowerShellResult {
  readonly status: number | null
  readonly stdout: string
}

export interface WindowsKeychainRuntime {
  readonly appData?: string | undefined
  readonly home?: string | undefined
  readonly readFile?: typeof readFile | undefined
  readonly writeFile?: typeof writeFile | undefined
  readonly mkdir?: typeof mkdir | undefined
  readonly remove?: typeof rm | undefined
  readonly runPowerShell?: (
    script: string,
    input?: string | undefined,
  ) => Promise<PowerShellResult>
}

function quotePowerShell(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function windowsKeychainFilePath(
  service: string,
  account: string,
  runtime: WindowsKeychainRuntime = {},
): string {
  assertKeychainComponent(service, 'service')
  assertKeychainComponent(account, 'account')
  const root =
    runtime.appData ??
    process.env['APPDATA'] ??
    path.join(runtime.home ?? os.homedir(), 'AppData', 'Roaming')
  return winPath.join(root, service, `${account}.enc`)
}

export async function readWindowsSecret(
  service: string,
  account: string,
  runtime: WindowsKeychainRuntime = {},
): Promise<string | undefined> {
  const target = quotePowerShell(`${service}:${account}`)
  const script = `
try {
  (Get-StoredCredential -Target ${target}).Password |
    ConvertFrom-SecureString -AsPlainText
} catch { exit 1 }
`
  const credential = await runPowerShell(script, undefined, runtime)
  const value = credential.stdout.trim()
  if (credential.status === 0 && value) {
    return value
  }
  const filename = windowsKeychainFilePath(service, account, runtime)
  const read = runtime.readFile ?? readFile
  let encoded: string
  try {
    encoded = await read(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    return undefined
  }
  const decrypted = await runPowerShell(
    `
Add-Type -AssemblyName System.Security
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')
[System.Text.Encoding]::UTF8.GetString($plain)
`,
    encoded,
    runtime,
  )
  return decrypted.status === 0
    ? decrypted.stdout.trim() || undefined
    : undefined
}

export async function writeWindowsSecret(
  service: string,
  account: string,
  value: string,
  runtime: WindowsKeychainRuntime = {},
): Promise<void> {
  const target = quotePowerShell(`${service}:${account}`)
  const credential = await runPowerShell(
    `
$token = [Console]::In.ReadToEnd().Trim()
$secure = ConvertTo-SecureString $token -AsPlainText -Force
try {
  New-StoredCredential -Target ${target} -UserName ${quotePowerShell(account)} -SecurePassword $secure -Persist LocalMachine | Out-Null
  exit 0
} catch { exit 1 }
`,
    value,
    runtime,
  )
  if (credential.status === 0) {
    return
  }
  const filename = windowsKeychainFilePath(service, account, runtime)
  const makeDirectory = runtime.mkdir ?? mkdir
  const write = runtime.writeFile ?? writeFile
  await makeDirectory(winPath.dirname(filename), { recursive: true })
  const encrypted = await runPowerShell(
    `
Add-Type -AssemblyName System.Security
$token = [Console]::In.ReadToEnd().Trim()
$bytes = [System.Text.Encoding]::UTF8.GetBytes($token)
$protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
[Convert]::ToBase64String($protected)
`,
    value,
    runtime,
  )
  if (encrypted.status !== 0 || !encrypted.stdout.trim()) {
    throw new Error('Windows credential storage failed.')
  }
  await write(filename, encrypted.stdout.trim(), 'utf8')
}

export async function deleteWindowsSecret(
  service: string,
  account: string,
  runtime: WindowsKeychainRuntime = {},
): Promise<'removed' | 'absent'> {
  const target = quotePowerShell(`${service}:${account}`)
  const credential = await runPowerShell(
    `
try { Remove-StoredCredential -Target ${target}; exit 0 }
catch { exit 1 }
`,
    undefined,
    runtime,
  )
  const filename = windowsKeychainFilePath(service, account, runtime)
  const remove = runtime.remove ?? rm
  let fileRemoved = false
  try {
    await remove(filename)
    fileRemoved = true
  } catch {}
  return credential.status === 0 || fileRemoved ? 'removed' : 'absent'
}

async function runPowerShell(
  script: string,
  input: string | undefined,
  runtime: WindowsKeychainRuntime,
): Promise<PowerShellResult> {
  if (runtime.runPowerShell) {
    return await runtime.runPowerShell(script, input)
  }
  try {
    const child = spawn('powershell', ['-NoProfile', '-Command', script], {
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

function assertKeychainComponent(value: string, name: string): void {
  if (
    value === '' ||
    value === '.' ||
    value.includes('..') ||
    /[\\/\0]/u.test(value)
  ) {
    throw new Error(`Credential ${name} is not a valid keychain identifier.`)
  }
}
