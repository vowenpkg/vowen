import crypto from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, rename } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { errorMessage } from '@fleet/lib-stable/errors/message'
import { safeDelete } from '@fleet/lib-stable/fs/safe'
import { processEnv } from '@fleet/lib-stable/primordials/process'
import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { BROWSER_BRIDGE_LAST_FAILURE } from '../../../paths/ai/browser/bridge/runtime.mts'
import { browserBridgeErrnoDetails } from './diagnostics-cause.mts'

const BROWSER_BRIDGE_FAILURE_MAX_BYTES = 1024
const BROWSER_BRIDGE_FAILURE_CODE_PATTERN = /^[A-Z][A-Z\d_]{0,95}$/u
const BROWSER_BRIDGE_LAUNCHER_FAILURE_CODES = new Set([
  'KEEL_BROWSER_LAUNCHER_CHROME_PATH_MISMATCH',
  'KEEL_BROWSER_LAUNCHER_CHROME_RESTART_REQUIRED',
  'KEEL_BROWSER_LAUNCHER_CHROME_SIGNATURE_INVALID',
  'KEEL_BROWSER_LAUNCHER_EXEC_FAILED',
  'KEEL_BROWSER_LAUNCHER_FORK_FAILED',
  'KEEL_BROWSER_LAUNCHER_PARENT_CHAIN_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_CHROME_PATH_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_CHROME_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_HOST_PATH_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_HOST_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_IDENTITY_CHANGED',
  'KEEL_BROWSER_LAUNCHER_PARENT_NODE_PATH_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_PARENT_NODE_UNTRUSTED',
  'KEEL_BROWSER_LAUNCHER_RUNTIME_MISSING',
  'KEEL_BROWSER_LAUNCHER_SIGNAL_SETUP_FAILED',
  'KEEL_BROWSER_LAUNCHER_UNTRUSTED_PATH',
  'KEEL_BROWSER_LAUNCHER_WAIT_FAILED',
])

export interface BrowserBridgeFailureRecovery {
  readonly code: string
  readonly fix: string
  readonly summary: string
}

const BROWSER_BRIDGE_FAILURE_RECOVERY: Readonly<
  Record<string, Omit<BrowserBridgeFailureRecovery, 'code'>>
> = {
  KEEL_BROWSER_LAUNCHER_CHROME_PATH_MISMATCH: {
    summary:
      'Chrome was launched from a path other than the installed Chrome binary.',
    fix: 'Quit Chrome, reopen Google Chrome from /Applications, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_CHROME_RESTART_REQUIRED: {
    summary:
      'Chrome changed on disk while its current process was still running.',
    fix: 'Quit every Google Chrome window and process, reopen Chrome, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_CHROME_SIGNATURE_INVALID: {
    summary: 'The running Chrome executable failed its signature check.',
    fix: 'Quit Chrome, repair or reinstall Google Chrome, reopen it, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_EXEC_FAILED: {
    summary: 'The browser bridge could not execute its Node runtime.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_FORK_FAILED: {
    summary: 'The browser bridge could not create its Node process.',
    fix: 'Close other browser bridge tasks, reload the Keel extension, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_CHAIN_UNTRUSTED: {
    summary:
      'The browser bridge process chain did not match the trusted Chrome chain.',
    fix: 'Quit Chrome, reopen Google Chrome from /Applications, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_CHROME_PATH_UNTRUSTED: {
    summary: 'The parent Chrome process uses an untrusted executable path.',
    fix: 'Quit Chrome, reopen Google Chrome from /Applications, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_CHROME_UNTRUSTED: {
    summary: 'The parent Chrome process failed its live validation.',
    fix: 'Quit Chrome, repair or reinstall Google Chrome, reopen it, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_HOST_PATH_UNTRUSTED: {
    summary: 'The parent native host uses an untrusted executable path.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_HOST_UNTRUSTED: {
    summary: 'The parent native host failed its live validation.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_IDENTITY_CHANGED: {
    summary: 'A process in the trusted browser chain changed during startup.',
    fix: 'Quit Chrome, reopen Google Chrome from /Applications, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_NODE_PATH_UNTRUSTED: {
    summary: 'The parent Node runtime uses an untrusted executable path.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_PARENT_NODE_UNTRUSTED: {
    summary: 'The parent Node runtime failed its live validation.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_RUNTIME_MISSING: {
    summary: 'The installed browser bridge Node runtime is missing.',
    fix: 'Run pnpm run ai:drive:setup, reload the Keel extension, then run pnpm run ai:drive:doctor.',
  },
  KEEL_BROWSER_LAUNCHER_SIGNAL_SETUP_FAILED: {
    summary: 'The browser bridge could not install its signal handlers.',
    fix: 'Close the current browser bridge task, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_UNTRUSTED_PATH: {
    summary: 'The installed browser bridge contains an unsafe path.',
    fix: 'Run pnpm run ai:drive:setup from the trusted Keel checkout, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_LAUNCHER_WAIT_FAILED: {
    summary: 'The browser bridge could not wait for its Node process.',
    fix: 'Close the current browser bridge task, reload the Keel extension, then retry.',
  },
  KEEL_BROWSER_NATIVE_HOST_ENDPOINT_FAILED: {
    summary: 'The native host could not bind its local connection endpoint.',
    fix: 'Run pnpm run ai:drive:doctor --fix to inspect and remove verified abandoned endpoints.',
  },
  KEEL_BROWSER_NATIVE_HOST_WORKER_MISMATCH: {
    summary:
      'The executing browser worker does not match the installed generation.',
    fix: 'Finish browser tasks, quit Chrome, run pnpm run ai:drive:setup, reopen Chrome, then run pnpm run ai:drive:doctor.',
  },
}

export function browserBridgeFailureRecovery(
  code: string,
): BrowserBridgeFailureRecovery {
  const known = BROWSER_BRIDGE_FAILURE_RECOVERY[code]
  return {
    code,
    fix:
      known?.fix ??
      'Open the Chrome setup page with pnpm run chrome:open-setup, reload the Keel extension, then run pnpm run ai:drive:doctor.',
    summary:
      known?.summary ??
      'The browser bridge recorded an unrecognized launcher failure code.',
  }
}

export interface BrowserBridgeLastFailure {
  causeCode?: string | undefined
  code: string
  message?: string | undefined
  parentPid: number
  pid: number
  source: 'launcher' | 'native-host'
  stage?: string | undefined
  syscall?: string | undefined
  timestamp: string
  version: 1 | 2
}

export interface BrowserBridgeStartupFailureDetails {
  causeCode?: string | undefined
  stage: string
  syscall?: string | undefined
}

export class BrowserBridgeStartupError extends Error {
  diagnosticCode: string
  diagnosticMessage: string
  diagnosticDetails: BrowserBridgeStartupFailureDetails | undefined

  constructor(
    error: unknown,
    code: string,
    message: string,
    details?: BrowserBridgeStartupFailureDetails | undefined,
  ) {
    super(errorMessage(error), { cause: error })
    const nested =
      error instanceof BrowserBridgeStartupError ? error : undefined
    this.name = 'BrowserBridgeStartupError'
    this.diagnosticCode = nested?.diagnosticCode ?? code
    this.diagnosticMessage = nested?.diagnosticMessage ?? message
    const causeDetails = browserBridgeStartupFailureDetails(error, 'startup')
    this.diagnosticDetails =
      nested?.diagnosticDetails ??
      details ??
      (causeDetails.causeCode === 'STARTUP_ERROR' ? undefined : causeDetails)
  }
}

export function browserBridgeStartupFailureDetails(
  error: unknown,
  stage: string,
): BrowserBridgeStartupFailureDetails {
  if (error instanceof BrowserBridgeStartupError && error.diagnosticDetails) {
    return error.diagnosticDetails
  }
  const causeDetails = browserBridgeErrnoDetails(error)
  return {
    causeCode: causeDetails?.causeCode ?? 'STARTUP_ERROR',
    stage,
    ...(causeDetails?.syscall ? { syscall: causeDetails.syscall } : {}),
  }
}

function browserBridgeLauncherFailureCode(observation: {
  code: number
  stderr: string
  stdout: string
}): string | undefined {
  if (observation.code !== 70 || observation.stdout !== '') {
    return undefined
  }
  const code = observation.stderr.endsWith('\n')
    ? observation.stderr.slice(0, -1)
    : ''
  return observation.stderr === `${code}\n` &&
    BROWSER_BRIDGE_LAUNCHER_FAILURE_CODES.has(code)
    ? code
    : undefined
}

export function browserBridgeParentAttestationIsValid(observation: {
  code: number
  stderr: string
  stdout: string
}): boolean {
  return (
    observation.code === 0 &&
    observation.stderr === '' &&
    observation.stdout === 'KEEL_BROWSER_PARENT_ATTESTED/1\n'
  )
}

export async function assertBrowserBridgeLauncherParent(
  launcher: string,
): Promise<void> {
  const environment = processEnv()
  const smokeEnvironment =
    environment['KEEL_BROWSER_BRIDGE_SMOKE'] === '1' &&
    environment['KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH']
      ? {
          KEEL_BROWSER_BRIDGE_SMOKE: '1',
          KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH:
            environment['KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH'],
        }
      : {}
  const result = await spawn(launcher, ['--attest-parent'], {
    env: smokeEnvironment,
    stdioString: false,
    throws: false,
    timeout: 5000,
  }).catch(error => {
    throw new Error(
      `Browser bridge native host refused its launcher. Where: ${launcher}. Saw: ${errorMessage(error)}; wanted the installed launcher and live Node-to-launcher-to-Chrome chain. Fix: rerun ai:drive:setup, then invoke the host through the loaded Keel extension.`,
      { cause: error },
    )
  })
  const observation = {
    __proto__: null,
    code: result.code ?? 1,
    stderr: String(result.stderr ?? ''),
    stdout: String(result.stdout ?? ''),
  }
  if (!browserBridgeParentAttestationIsValid(observation)) {
    throw new BrowserBridgeStartupError(
      new Error(
        `Browser bridge native host refused its launcher. Where: parent pid ${process.ppid}. Saw: attestation exit ${observation.code}; wanted the live Node-to-launcher-to-Chrome chain. Fix: invoke the host only through the loaded Keel extension.`,
      ),
      browserBridgeLauncherFailureCode(observation) ??
        'KEEL_BROWSER_NATIVE_HOST_LAUNCHER_ATTESTATION_FAILED',
      'launcher ancestry attestation failed',
    )
  }
}

async function assertBrowserBridgeFailureRootIsSafe(
  failurePath: string,
): Promise<void> {
  const root = path.dirname(failurePath)
  const info = await lstat(root)
  const mode = info.mode & 0o777
  if (
    info.isSymbolicLink() ||
    !info.isDirectory() ||
    info.uid !== process.getuid?.() ||
    (mode & 0o077) !== 0
  ) {
    throw new Error(
      `Browser bridge failure record is unsafe. Where: ${root}. Saw: an untrusted runtime root; wanted a private current-user directory. Fix: rerun ai:drive:setup from a trusted Keel checkout.`,
    )
  }
}

function browserBridgeFailureKeysAreValid(
  record: Record<string, unknown>,
): boolean {
  const optionalKeys =
    record['version'] === 1
      ? ['message']
      : ['causeCode', 'message', 'stage', 'syscall']
  const requiredKeys = [
    'code',
    'parentPid',
    'pid',
    'source',
    'timestamp',
    'version',
  ]
  const keys = Object.keys(record).toSorted()
  const expectedKeys = [
    ...requiredKeys,
    ...optionalKeys.filter(key => record[key] !== undefined),
  ].toSorted()
  return (
    keys.length === expectedKeys.length &&
    keys.every((key, index) => key === expectedKeys[index])
  )
}

function browserBridgeFailureDetailIsValid(
  value: unknown,
  pattern: RegExp,
  maxLength: number,
): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length <= maxLength &&
      pattern.test(value))
  )
}

function browserBridgeFailureMessageIsValid(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === 'string' &&
      value.length > 0 &&
      Buffer.byteLength(value) <= 256)
  )
}

function browserBridgeFailurePidIsValid(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) > 0
}

function browserBridgeFailureFieldsAreValid(
  record: Record<string, unknown>,
): boolean {
  return (
    browserBridgeFailureKeysAreValid(record) &&
    (record['version'] === 1 || record['version'] === 2) &&
    (record['source'] === 'launcher' || record['source'] === 'native-host') &&
    typeof record['code'] === 'string' &&
    BROWSER_BRIDGE_FAILURE_CODE_PATTERN.test(record['code']) &&
    browserBridgeFailurePidIsValid(record['pid']) &&
    browserBridgeFailurePidIsValid(record['parentPid']) &&
    typeof record['timestamp'] === 'string' &&
    Number.isFinite(Date.parse(record['timestamp'])) &&
    browserBridgeFailureMessageIsValid(record['message']) &&
    browserBridgeFailureDetailIsValid(
      record['stage'],
      /^[a-z][a-z\d-]{0,31}$/u,
      32,
    ) &&
    browserBridgeFailureDetailIsValid(
      record['causeCode'],
      /^[A-Z][A-Z\d_]{0,63}$/u,
      64,
    ) &&
    browserBridgeFailureDetailIsValid(
      record['syscall'],
      /^[a-z][a-z\d_-]{0,31}$/u,
      32,
    )
  )
}

export function parseBrowserBridgeLastFailure(
  value: unknown,
): BrowserBridgeLastFailure {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('browser bridge failure record must be an object')
  }
  const record = value as Record<string, unknown>
  if (!browserBridgeFailureFieldsAreValid(record)) {
    throw new Error('browser bridge failure record has invalid fields')
  }
  return record as unknown as BrowserBridgeLastFailure
}

export async function readBrowserBridgeLastFailure(
  options: { path?: string | undefined } = {},
): Promise<BrowserBridgeLastFailure | undefined> {
  const failurePath = options.path ?? BROWSER_BRIDGE_LAST_FAILURE
  await assertBrowserBridgeFailureRootIsSafe(failurePath)
  let handle
  try {
    handle = await open(failurePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw error
  }
  try {
    const info = await handle.stat()
    const mode = info.mode & 0o777
    if (
      !info.isFile() ||
      info.uid !== process.getuid?.() ||
      info.nlink !== 1 ||
      (mode & 0o077) !== 0 ||
      info.size > BROWSER_BRIDGE_FAILURE_MAX_BYTES
    ) {
      throw new Error('browser bridge failure record is not a private file')
    }
    return parseBrowserBridgeLastFailure(
      JSON.parse(await handle.readFile('utf8')) as unknown,
    )
  } finally {
    await handle.close()
  }
}

export async function clearBrowserBridgeLastFailure(
  options: { path?: string | undefined } = {},
): Promise<void> {
  const failurePath = options.path ?? BROWSER_BRIDGE_LAST_FAILURE
  await assertBrowserBridgeFailureRootIsSafe(failurePath)
  await safeDelete(failurePath)
}

export async function writeBrowserBridgeLastFailure(
  failure: Pick<
    BrowserBridgeLastFailure,
    'causeCode' | 'code' | 'message' | 'source' | 'stage' | 'syscall'
  >,
  options: { path?: string | undefined } = {},
): Promise<void> {
  const failurePath = options.path ?? BROWSER_BRIDGE_LAST_FAILURE
  await assertBrowserBridgeFailureRootIsSafe(failurePath)
  const record = parseBrowserBridgeLastFailure({
    __proto__: null,
    code: failure.code,
    ...(failure.message === undefined ? {} : { message: failure.message }),
    ...(failure.causeCode === undefined
      ? {}
      : { causeCode: failure.causeCode }),
    parentPid: process.ppid,
    pid: process.pid,
    source: failure.source,
    ...(failure.stage === undefined ? {} : { stage: failure.stage }),
    ...(failure.syscall === undefined ? {} : { syscall: failure.syscall }),
    timestamp: new Date().toISOString(),
    version: 2,
  })
  const body = `${JSON.stringify(record)}\n`
  if (Buffer.byteLength(body) > BROWSER_BRIDGE_FAILURE_MAX_BYTES) {
    throw new Error('browser bridge failure record exceeds the size limit')
  }
  const temporary = `${failurePath}.${process.pid}.${crypto.randomUUID()}.tmp`
  let handle
  try {
    handle = await open(temporary, 'wx', 0o600)
    await handle.writeFile(body, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await rename(temporary, failurePath)
  } finally {
    await handle?.close().catch(() => undefined)
    await safeDelete(temporary).catch(() => undefined)
  }
}

export async function recordBrowserBridgeNativeHostStartupFailure(
  error: unknown,
  options: { path?: string | undefined } = {},
): Promise<void> {
  const startupError =
    error instanceof BrowserBridgeStartupError ? error : undefined
  await writeBrowserBridgeLastFailure(
    {
      code:
        startupError?.diagnosticCode ??
        'KEEL_BROWSER_NATIVE_HOST_START_FAILED',
      message: startupError?.diagnosticMessage ?? 'native host startup failed',
      ...startupError?.diagnosticDetails,
      source: 'native-host',
    },
    options,
  )
}
