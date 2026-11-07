import { spawn } from '@fleet/lib-stable/process/spawn/child'

import { startBrowserTask } from '../ai/browser/bridge.mts'
import { getOriginRemoteUrl, parseGitRemoteUrl } from '../fs/path-to-repo.mts'
import { REPO_ROOT } from '../paths.mts'

export const GITHUB_ORIGIN = 'https://github.com'
export const DEVICE_LOGIN_URL = `${GITHUB_ORIGIN}/login/device?skip_account_picker=true`
export const DEVICE_SUCCESS_PATH = '/login/device/success'
export const DEVICE_CODE_LENGTH = 8
type BrowserTask = Awaited<ReturnType<typeof startBrowserTask>>

export interface DeviceCodeBrowserOptions {
  expectedLogin?: string | undefined
  deadline?: number | undefined
  signal?: AbortSignal | undefined
}

export function normalizeDeviceCode(raw: string): string {
  const stripped = raw.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return stripped.length === DEVICE_CODE_LENGTH ? stripped : ''
}

export function formatDeviceCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`
}

export function deviceFlowOrg(
  options: { repository?: string | undefined } = {},
): string {
  const { repository } = options
  if (repository !== undefined) {
    const [owner, name, ...extra] = repository.split('/')
    if (
      !owner ||
      !isGithubLogin(owner) ||
      !name ||
      /[^A-Za-z0-9_.-]/.test(name) ||
      extra.length > 0
    ) {
      throw new Error(
        'GitHub target is invalid. Where: authentication repository. Saw an invalid repository; wanted owner/repo. Fix: pass --repo owner/repo.',
      )
    }
    return owner
  }
  const url = getOriginRemoteUrl(REPO_ROOT)
  return url ? (parseGitRemoteUrl(url)?.owner ?? '') : ''
}

/**
 * Whether `value` has the shape of a GitHub login.
 */
export function isGithubLogin(value: string): boolean {
  const parts = value.split('-')
  return (
    value.length > 0 &&
    value.length <= 39 &&
    parts.every(part => part.length > 0 && !/[^A-Za-z0-9]/.test(part))
  )
}

async function authenticatedGithubLogin(): Promise<string> {
  try {
    const result = await spawn(
      'gh',
      ['api', '--hostname', 'github.com', 'user', '--jq', '.login'],
      {
        stdio: 'pipe',
        stdioString: true,
        throws: false,
        timeout: 5000,
      },
    )
    const login = result.code === 0 ? result.stdout.trim() : ''
    return isGithubLogin(login) ? login : ''
  } catch {
    return ''
  }
}

/**
 * The operator's login as git holds it, for the picker step of a COLD login.
 *
 * `gh api user` answers nothing while signed out, which is when a login runs.
 */
export async function gitConfiguredLogin(): Promise<string> {
  try {
    const result = await spawn('git', ['config', 'user.name'], {
      stdio: 'pipe',
      stdioString: true,
      throws: false,
      timeout: 5000,
    })
    const login = result.code === 0 ? result.stdout.trim() : ''
    return isGithubLogin(login) ? login : ''
  } catch {
    return ''
  }
}

/**
 * The login the picker step should continue: gh's session, else git's identity.
 */
async function expectedGithubLogin(signal: AbortSignal): Promise<string> {
  const login = await waitForDeviceOperation(authenticatedGithubLogin(), signal)
  signal.throwIfAborted()
  return login || (await waitForDeviceOperation(gitConfiguredLogin(), signal))
}

function deviceCodeDeadline(requested: number | undefined): number {
  const now = Date.now()
  const deadline = Math.min(requested ?? now + 13 * 60_000, now + 13 * 60_000)
  return Number.isSafeInteger(deadline) && deadline > now ? deadline : 0
}

function verifiedDeviceLogin(login: unknown, expectedLogin: string): string {
  if (
    expectedLogin &&
    (typeof login !== 'string' ||
      login.toLowerCase() !== expectedLogin.toLowerCase())
  ) {
    return ''
  }
  return typeof login === 'string' && login ? login : 'your GitHub account'
}

export async function enterDeviceCodeInBrowser(
  raw: string,
  options: DeviceCodeBrowserOptions = {},
): Promise<string> {
  const code = normalizeDeviceCode(raw)
  if (!code || options.signal?.aborted) {
    return ''
  }
  const deadline = deviceCodeDeadline(options.deadline)
  if (!deadline) {
    return ''
  }
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(1, deadline - Date.now()),
  )
  const cancel = (): void => controller.abort()
  options.signal?.addEventListener('abort', cancel, { once: true })
  let task: BrowserTask | undefined
  try {
    const expectedLogin =
      options.expectedLogin ?? (await expectedGithubLogin(controller.signal))
    controller.signal.throwIfAborted()
    if (expectedLogin && !isGithubLogin(expectedLogin)) {
      throw new Error(
        'GitHub identity is invalid. Where: authentication user. Saw an invalid login; wanted a GitHub login. Fix: pass --user with your GitHub login.',
      )
    }
    task = await startDeviceBrowserTask(controller.signal)
    return await completeAttendedDeviceApproval(
      task,
      expectedLogin,
      deadline,
      controller.signal,
    )
  } catch (error) {
    if (!controller.signal.aborted) {
      throw error
    }
    return ''
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', cancel)
    await task?.cleanup()
  }
}

async function completeAttendedDeviceApproval(
  task: BrowserTask,
  expectedLogin: string,
  deadline: number,
  signal: AbortSignal,
): Promise<string> {
  const { outcome } = await waitForDeviceOperation(
    task.help(
      'Enter the one-time code shown in the terminal on the GitHub device page. Review the requested access and complete approval only if it is expected.',
      Math.max(1, deadline - Date.now()),
    ),
    signal,
  )
  if (outcome !== 'completed') {
    return ''
  }
  const observation = await waitForDeviceOperation(task.observe(), signal)
  const currentUrl = new URL(observation.url)
  return observation.authenticated &&
    currentUrl.pathname === DEVICE_SUCCESS_PATH
    ? verifiedDeviceLogin(expectedLogin, expectedLogin)
    : ''
}

async function startDeviceBrowserTask(
  signal: AbortSignal,
): Promise<BrowserTask> {
  signal.throwIfAborted()
  const pending = startBrowserTask({
    authCommand: 'gh:auth login',
    targetUrl: DEVICE_LOGIN_URL,
    taskName: 'github-device-authorization',
  })
  try {
    return await waitForDeviceOperation(pending, signal)
  } catch (error) {
    if (signal.aborted) {
      void pending.then(task => task.cleanup()).catch(() => {})
    }
    throw error
  }
}

function waitForDeviceOperation<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    function cancel(): void {
      reject(signal.reason)
    }
    signal.addEventListener('abort', cancel, { once: true })
    void operation.then(
      result => {
        signal.removeEventListener('abort', cancel)
        resolve(result)
      },
      error => {
        signal.removeEventListener('abort', cancel)
        reject(error)
      },
    )
    if (signal.aborted) {
      signal.removeEventListener('abort', cancel)
      cancel()
    }
  })
}
