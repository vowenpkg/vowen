/**
 * @file Cross-platform secure storage for the Keel API token. Wraps each OS's
 *   native credential store: macOS → `security add-generic-password` /
 *   `find-generic-password`, Keychain Access. Linux → `secret-tool store` /
 *   `secret-tool lookup` (libsecret). Windows → `cmdkey /add` plus PowerShell
 *   readback via `Get-StoredCredential` (CredentialManager module). Falls back
 *   to `DPAPI`-encrypted file under `%APPDATA%\\keel-security\\token.enc` when
 *   neither CredentialManager module nor cmdkey-readback is available. The
 *   token is stored under service name `keel-security` with account
 *   `KEEL_API_TOKEN` or `KEEL_API_KEY`. It does not read, overwrite, or
 *   delete vendor-owned `keel-cli` storage. **Never read from or write to a
 *   plain file.** The point of this module is to keep the token off the
 *   filesystem entirely. The fallback DPAPI file on Windows is encrypted under
 *   the user's machine key — still not plaintext. Returned values are the raw
 *   token string or `undefined`. Errors during read are silent (returns
 *   undefined); errors during write throw so the caller can surface why
 *   persistence failed.
 */

import { safeDeleteSync } from '../../../registry/npm/vowen-helpers.mts'
import { spawnSync } from './child-process.mts'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getEnvValue } from '../../../paths/runtime.mts'
import {
  deleteSecret,
  readSecret,
  writeSecret,
} from '../../../../../scripts/vowen/auth/keychain/store.mts'

const SERVICE = 'keel-security'

// These are two compatible slots of the existing bootstrap-owned service. The
// profile-backed resolver owns scoped credentials; this pre-install bootstrap
// must not borrow the vendor-owned keel-cli service.
// keel-api-token-env: bootstrap -- setup compatibility slots.
const TOKEN_ACCOUNTS = ['KEEL_API_TOKEN', 'KEEL_API_KEY'] as const

export function deleteLinux(
  account: string,
  options: { service?: string | undefined } = {},
): void {
  const { service = SERVICE } = options
  spawnSync('secret-tool', ['clear', 'service', service, 'user', account], {
    stdio: 'ignore',
  })
}

export async function deleteMacOS(
  account: string,
  options: { service?: string | undefined } = {},
): Promise<void> {
  const { service = SERVICE } = options
  await deleteSecret({ service, account })
}

/**
 * Remove the token from the platform's secure store. Idempotent: succeeds
 * whether the entry exists or not. It touches only bootstrap-owned
 * `keel-security` slots and never changes a vendor-owned keel-cli record.
 */
export async function deleteTokenFromKeychain(): Promise<void> {
  const platform_ = detectPlatform()
  for (const account of TOKEN_ACCOUNTS) {
    switch (platform_) {
      case 'darwin':
        await deleteMacOS(account)
        break
      case 'linux':
        deleteLinux(account)
        break
      case 'win32':
        deleteWindows(account)
        break
      default:
        return
    }
  }
}

export function deleteWindows(
  account: string,
  options: { service?: string | undefined } = {},
): void {
  const { service = SERVICE } = options
  // Try the PowerShell removal first, ignore failures.
  spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `try { Remove-StoredCredential -Target '${service}:${account}' } catch {}`,
    ],
    { stdio: 'ignore' },
  )
  // Also remove the DPAPI file if present.
  const filePath = getWindowsDpapiFilePath()
  if (existsSync(filePath)) {
    try {
      safeDeleteSync(filePath, {
        allowedDirs: [path.dirname(filePath)],
      })
    } catch {
      // best-effort
    }
  }
}

type Platform = 'darwin' | 'linux' | 'win32' | 'other'

export function detectPlatform(): Platform {
  const p = os.platform()
  if (p === 'darwin' || p === 'linux' || p === 'win32') {
    return p
  }
  return 'other'
}

export function getWindowsDpapiFilePath(): string {
  const appData =
    getEnvValue('APPDATA') ?? path.join(os.homedir(), 'AppData', 'Roaming')
  return path.join(appData, 'keel-security', 'token.enc')
}

/**
 * Diagnostic: report whether the platform's keychain tool is available. Used by
 * the install script to tell the operator upfront if
 * libsecret/CredentialManager need installing before the prompt.
 */
export function keychainAvailable(): {
  available: boolean
  toolName: string
  installHint: string | undefined
} {
  const p = detectPlatform()
  switch (p) {
    case 'darwin': {
      // security(1) ships with macOS — always present.
      return {
        available: true,
        toolName: 'security(1)',
        installHint: undefined,
      }
    }
    case 'linux': {
      const r = spawnSync('secret-tool', ['--version'], { stdio: 'ignore' })
      return r.status === 0
        ? { available: true, toolName: 'secret-tool', installHint: undefined }
        : {
            available: false,
            toolName: 'secret-tool',
            installHint:
              'apt install libsecret-tools  (Debian/Ubuntu) | ' +
              'dnf install libsecret  (Fedora/RHEL)',
          }
    }
    case 'win32': {
      // PowerShell is always present on Windows 10+.
      return {
        available: true,
        toolName: 'PowerShell (CredentialManager / DPAPI)',
        installHint: undefined,
      }
    }
    default:
      return {
        available: false,
        toolName: 'n/a',
        installHint: `Platform ${os.platform()} is not supported. Set KEEL_API_KEY in your shell rc.`,
      }
  }
}

export function readLinux(
  account: string,
  options: { service?: string | undefined } = {},
): string | undefined {
  const { service = SERVICE } = options
  const r = spawnSync(
    'secret-tool',
    ['lookup', 'service', service, 'user', account],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (r.status !== 0) {
    // secret-tool exits 1 when the entry doesn't exist AND when the
    // command isn't on PATH — both map to "no token here, try the
    // next source." Don't try to distinguish.
    return undefined
  }
  const out = String(r.stdout).trim()
  return out || undefined
}

export async function readMacOS(
  account: string,
  options: { service?: string | undefined } = {},
): Promise<string | undefined> {
  const { service = SERVICE } = options
  return await readSecret({ service, account })
}

/**
 * Read the token from the platform's secure store. Returns undefined when the
 * entry doesn't exist OR when the underlying tool isn't on PATH — read paths
 * never throw, so callers can fall through to the next source (env, .env,
 * prompt) cleanly.
 *
 * Reads bootstrap-owned `keel-security` slots only. Vendor-owned keel-cli
 * storage is deliberately outside this resolver.
 */
export async function readTokenFromKeychain(): Promise<string | undefined> {
  const platform_ = detectPlatform()
  for (const account of TOKEN_ACCOUNTS) {
    let value: string | undefined
    switch (platform_) {
      case 'darwin':
        value = await readMacOS(account)
        break
      case 'linux':
        value = readLinux(account)
        break
      case 'win32':
        value = readWindows(account)
        break
      default:
        return undefined
    }
    if (value) {
      return value
    }
  }
  return undefined
}

export function readWindows(
  account: string,
  options: { service?: string | undefined } = {},
): string | undefined {
  const { service = SERVICE } = options
  // Try the CredentialManager PowerShell module first (clean
  // structured read). Falls back to the DPAPI file if the module
  // isn't installed.
  const ps = spawnSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `try { (Get-StoredCredential -Target '${service}:${account}').Password | ConvertFrom-SecureString -AsPlainText } catch { exit 1 }`,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  if (ps.status === 0) {
    const out = String(ps.stdout).trim()
    if (out) {
      return out
    }
  }
  // Fallback: DPAPI-encrypted file (encrypted under the current
  // user's machine key — readable only by this user on this machine).
  // The DPAPI file uses one filename regardless of slot; we only fall
  // back when the CredentialManager read missed entirely, so a single
  // file is enough.
  return readWindowsDpapiFile()
}

export function readWindowsDpapiFile(): string | undefined {
  const filePath = getWindowsDpapiFilePath()
  if (!existsSync(filePath)) {
    return undefined
  }
  // Decrypt via DPAPI (System.Security.Cryptography.ProtectedData).
  // The file holds base64(DPAPI-protected UTF8(token)).
  const psScript = `
    $bytes = [Convert]::FromBase64String((Get-Content -Raw '${filePath.replace(/'/g, "''")}'))
    $plain = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, 'CurrentUser')
    [System.Text.Encoding]::UTF8.GetString($plain)
  `
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', psScript], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  if (ps.status !== 0) {
    return undefined
  }
  const out = String(ps.stdout).trim()
  return out || undefined
}

export function writeLinux(token: string, account: string): void {
  // secret-tool reads the token from stdin so it never appears in
  // `ps` / `/proc/<pid>/cmdline`.
  const r = spawnSync(
    'secret-tool',
    ['store', '--label=Keel API token', 'service', SERVICE, 'user', account],
    {
      input: token,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  )
  if (r.status !== 0) {
    throw new Error(
      `secret-tool store failed (exit ${r.status}, user=${account}): ${String(r.stderr).trim()}. ` +
        'Install libsecret-tools (apt install libsecret-tools / dnf install libsecret) ' +
        'or ensure a Secret Service provider (gnome-keyring, kwallet) is running.',
    )
  }
}

export async function writeMacOS(
  token: string,
  account: string,
): Promise<void> {
  // `-U` updates the entry if it already exists; without -U a second
  // `add-generic-password` call would error.
  await writeSecret({ service: SERVICE, account, value: token })
}

/**
 * Persist the token to the platform's secure store. Throws on write failure —
 * the caller is in a user-initiated setup flow and should see why persistence
 * failed, not silently continue.
 *
 * Writes the token to the existing bootstrap slots. This compatibility path is
 * separate from the profile-backed scoped credential resolver and never uses a
 * cross-service fallback.
 */
export async function writeTokenToKeychain(token: string): Promise<void> {
  if (!token || typeof token !== 'string') {
    throw new TypeError(
      'writeTokenToKeychain: token must be a non-empty string',
    )
  }
  const platform_ = detectPlatform()
  if (platform_ === 'other') {
    throw new Error(
      `Unsupported platform: ${os.platform()}. ` +
        'Token storage requires macOS, Linux, or Windows.',
    )
  }
  for (const account of TOKEN_ACCOUNTS) {
    switch (platform_) {
      case 'darwin':
        await writeMacOS(token, account)
        break
      case 'linux':
        writeLinux(token, account)
        break
      case 'win32':
        writeWindows(token, account)
        break
    }
  }
}

export function writeWindows(token: string, account: string): void {
  // Prefer CredentialManager PowerShell module — most idiomatic.
  // The token is passed via stdin to avoid leaking into command
  // history / ps output.
  const psScript = `
    $token = $input | Out-String
    $token = $token.Trim()
    $secure = ConvertTo-SecureString $token -AsPlainText -Force
    try {
      New-StoredCredential -Target '${SERVICE}:${account}' -UserName '${account}' -SecurePassword $secure -Persist LocalMachine | Out-Null
      exit 0
    } catch { exit 1 }
  `
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', psScript], {
    input: token,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (ps.status === 0) {
    return
  }
  // Fallback: DPAPI-encrypted file. Used when the CredentialManager
  // module isn't installed (common on bare Windows; `Install-Module
  // CredentialManager` requires admin or a user-scope install). The
  // Each slot's pass calls this, and writeWindowsDpapiFile rewrites the same
  // file with the same value, so only the first pass has any effect.
  writeWindowsDpapiFile(token)
}

export function writeWindowsDpapiFile(token: string): void {
  const filePath = getWindowsDpapiFilePath()
  const dir = path.dirname(filePath)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true })
  }
  const psScript = `
    $token = $input | Out-String
    $token = $token.Trim()
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($token)
    $protected = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, 'CurrentUser')
    [Convert]::ToBase64String($protected) | Set-Content -Path '${filePath.replace(/'/g, "''")}' -NoNewline
  `
  const ps = spawnSync('powershell', ['-NoProfile', '-Command', psScript], {
    input: token,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  if (ps.status !== 0) {
    throw new Error(
      `DPAPI file write failed: ${String(ps.stderr).trim()}. ` +
        'Install the CredentialManager PowerShell module (' +
        '`Install-Module CredentialManager -Scope CurrentUser`) for a cleaner storage path.',
    )
  }
  // chmod-equivalent: NTFS ACLs default to user-only for AppData files
  // created this way, so no extra step needed.
}

// Hide unused-import lint when readFileSync / writeFileSync aren't
// used, Windows-only fallback path. Reference them once at module
// scope so the bundler still tree-shakes correctly on non-Windows.
void readFileSync
void writeFileSync
