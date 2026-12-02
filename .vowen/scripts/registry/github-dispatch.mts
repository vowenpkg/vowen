import { createWriteStream } from 'node:fs'
import { spawn } from 'node:child_process'

import { safeDeleteSync } from '../fs/safe.mts'
import { sleep } from '../promises/timers.mts'
import { REPO_ROOT } from '../paths.mts'
import { withFilteredTlsChildEnv } from '../process/tls-child-env.mts'
import { GH_ENV_TOKEN_VARS } from './gh-auth.mts'

function spawnGithubApiDownload(
  endpoint: string,
  env: NodeJS.ProcessEnv,
  executable: 'gh' | 'pnpm',
) {
  const args =
    executable === 'pnpm'
      ? ['--silent', 'gh', 'api', '--method', 'GET', endpoint]
      : ['api', '--method', 'GET', endpoint]
  return spawn(executable, args, {
    cwd: REPO_ROOT,
    env,
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function githubDispatchChildEnv(
  environment: NodeJS.ProcessEnv,
  token: string | undefined,
): NodeJS.ProcessEnv {
  const childEnv = { ...environment }
  if (token === undefined) {
    return childEnv
  }
  if (!token) {
    throw new Error('GitHub API token must not be empty.')
  }
  for (const name of GH_ENV_TOKEN_VARS) {
    delete childEnv[name]
  }
  childEnv['GH_HOST'] = 'github.com'
  childEnv['GH_TOKEN'] = token
  return childEnv
}

function shouldUsePnpmGh(
  environment: NodeJS.ProcessEnv,
  token: string | undefined,
): boolean {
  return (
    token === undefined &&
    environment['GITHUB_ACTIONS'] !== 'true' &&
    !GH_ENV_TOKEN_VARS.some(name => Boolean(environment[name]))
  )
}

function githubDispatchResponse(output: unknown) {
  if (!Buffer.isBuffer(output)) {
    return undefined
  }
  const crlfEnd = output.indexOf('\r\n\r\n')
  const lfEnd = output.indexOf('\n\n')
  const useCrlf = crlfEnd !== -1 && (lfEnd === -1 || crlfEnd < lfEnd)
  const end = useCrlf ? crlfEnd : lfEnd
  if (end < 0 || end > 65_536) {
    return undefined
  }
  const lines = output.subarray(0, end).toString('latin1').split(/\r?\n/u)
  // Match the HTTP version, whitespace, and three-digit response status.
  const status = /^HTTP\/\d(?:\.\d)?[ \t]+(\d{3})(?:[ \t]|$)/u.exec(
    lines[0] ?? '',
  )
  if (!status) {
    return undefined
  }
  const headers = new Map<string, string>()
  for (let i = 1, { length } = lines; i < length; i += 1) {
    const line = lines[i]!
    const separator = line.indexOf(':')
    if (separator > 0) {
      headers.set(
        line.slice(0, separator).toLowerCase(),
        line.slice(separator + 1).trim(),
      )
    }
  }
  return {
    __proto__: null,
    body: output.subarray(end + (useCrlf ? 4 : 2)),
    headers,
    status: Number(status[1]),
  }
}

function githubDispatchResponseBody(stdout: Buffer): Buffer {
  const response = githubDispatchResponse(stdout)
  if (!response || response.status < 200 || response.status >= 300) {
    throw Object.assign(
      new Error(
        'GitHub API response is invalid. Where: included HTTP response. Saw missing headers or a failed HTTP status; wanted a successful response. Fix: inspect the endpoint response before retrying.',
      ),
      { stdout },
    )
  }
  return response.body
}

function githubDispatchRetryAt(
  error: unknown,
  now: number,
): number | undefined {
  if (typeof error !== 'object' || error === null || !('stdout' in error)) {
    return undefined
  }
  const response = githubDispatchResponse(error.stdout)
  if (!response || (response.status !== 403 && response.status !== 429)) {
    return undefined
  }
  const retryAfter = response.headers.get('retry-after')
  const retryAt =
    retryAfter === undefined
      ? Number.NaN
      : /^\d+$/u.test(retryAfter)
        ? now + Number(retryAfter) * 1000
        : Date.parse(retryAfter)
  const reset = response.headers.get('x-ratelimit-reset')
  const resetAt =
    response.headers.get('x-ratelimit-remaining') === '0' &&
    reset !== undefined &&
    /^\d+$/u.test(reset)
      ? Number(reset) * 1000
      : Number.NaN
  const retryTimes = [retryAt, resetAt].filter(Number.isFinite)
  if (!retryTimes.length && response.status !== 429) {
    return undefined
  }
  return retryTimes.length ? Math.max(now + 1000, ...retryTimes) : now + 60_000
}

function githubDispatchDeadlineError(cause: unknown): Error {
  return Object.assign(
    new Error(
      'GitHub API read deadline expired. Where: producer API request. Saw no completed read within the caller budget; wanted a response before its deadline. Fix: inspect the producer before retrying.',
      { cause },
    ),
    { code: 'ETIMEDOUT' },
  )
}

export async function requestGithubDispatchApi(
  endpoint: string,
  options: {
    method?: 'GET' | 'POST' | undefined
    input?: unknown | undefined
    timeoutMs?: number | undefined
    deadlineMs?: number | undefined
    token?: string | undefined
    allowEscapeSequences?: boolean | undefined
  } = {},
): Promise<Buffer> {
  const method = options.method ?? 'GET'
  const deadlineMs = method === 'GET' ? options.deadlineMs : undefined
  if (deadlineMs !== undefined && !Number.isFinite(deadlineMs)) {
    throw new TypeError(
      'GitHub API read deadline is invalid. Where: request options. Saw a non-finite deadline; wanted an absolute timestamp. Fix: supply the caller deadline.',
    )
  }
  const args = ['api', '--method', method, endpoint]
  if (options.allowEscapeSequences) {
    if (
      method !== 'GET' ||
      !/^repos\/[^/]+\/[^/]+\/actions\/jobs\/\d+\/logs$/u.test(endpoint)
    ) {
      throw new TypeError(
        'Escape sequence output is only allowed for GitHub Actions job logs.',
      )
    }
    args.push('--allow-escape-sequences')
  }
  if (deadlineMs !== undefined) {
    args.push('--include')
  }
  if (options.input !== undefined) {
    args.push('--input', '-')
  }
  return await withFilteredTlsChildEnv(async env => {
    const childEnv = githubDispatchChildEnv(env, options.token)
    const usePnpmGh = shouldUsePnpmGh(childEnv, options.token)
    const executable = usePnpmGh ? 'pnpm' : 'gh'
    const commandArgs = usePnpmGh ? ['--silent', 'gh', ...args] : args
    let lastFailure: unknown
    while (true) {
      const remaining =
        deadlineMs === undefined ? 60_000 : deadlineMs - Date.now()
      if (remaining <= 0) {
        throw githubDispatchDeadlineError(lastFailure)
      }
      try {
        const child = spawn(executable, commandArgs, {
          cwd: REPO_ROOT,
          env: childEnv,
          shell: false,
          stdio: [
            options.input === undefined ? 'ignore' : 'pipe',
            'pipe',
            'pipe',
          ],
          signal: AbortSignal.timeout(
            Math.min(
              60_000,
              remaining,
              Math.max(1, options.timeoutMs ?? 60_000),
            ),
          ),
        })
        if (options.input !== undefined) {
          child.stdin?.end(JSON.stringify(options.input))
        }
        const stdout = await new Promise<Buffer>((resolve, reject) => {
          const output: Buffer[] = []
          const errors: Buffer[] = []
          child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
          child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
          child.once('error', reject)
          child.once('close', code => {
            const out = Buffer.concat(output)
            if (code !== 0) {
              reject(
                Object.assign(
                  new Error(Buffer.concat(errors).toString('utf8')),
                  {
                    code: code ?? 1,
                    stdout: out,
                  },
                ),
              )
              return
            }
            resolve(out)
          })
        })
        if (deadlineMs === undefined) {
          return stdout
        }
        return githubDispatchResponseBody(stdout)
      } catch (error) {
        const now = Date.now()
        const retryAt =
          deadlineMs === undefined
            ? undefined
            : githubDispatchRetryAt(error, now)
        if (retryAt === undefined || deadlineMs === undefined) {
          throw error
        }
        lastFailure = error
        await sleep(Math.max(0, Math.min(retryAt, deadlineMs) - now))
      }
    }
  })
}

export async function downloadGithubDispatchApi(
  endpoint: string,
  destination: string,
  maxBytes: number,
  options: { timeoutMs?: number | undefined; token?: string | undefined } = {},
): Promise<void> {
  const normalizedOptions = { __proto__: null, ...options }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error('GitHub API download needs a positive byte limit.')
  }
  safeDeleteSync(destination)
  try {
    await withFilteredTlsChildEnv(async env => {
      const childEnv = githubDispatchChildEnv(env, normalizedOptions.token)
      const usePnpmGh = shouldUsePnpmGh(childEnv, normalizedOptions.token)
      return await new Promise<void>((resolve, reject) => {
        const child = spawnGithubApiDownload(
          endpoint,
          childEnv,
          usePnpmGh ? 'pnpm' : 'gh',
        )
        const output = createWriteStream(destination, { flags: 'wx' })
        const stderr: Buffer[] = []
        let stderrBytes = 0
        let bytes = 0
        let failure: Error | undefined
        const timer = setTimeout(
          () => {
            failure = new Error('GitHub API download exceeded its deadline.')
            child.kill('SIGTERM')
          },
          Math.min(
            1_800_000,
            Math.max(1, normalizedOptions.timeoutMs ?? 600_000),
          ),
        )
        child.stderr.on('data', (chunk: Buffer) => {
          if (stderrBytes < 65_536) {
            stderr.push(chunk.subarray(0, 65_536 - stderrBytes))
            stderrBytes += chunk.length
          }
        })
        child.stdout.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > maxBytes) {
            failure = new Error('GitHub API download exceeded its byte limit.')
            child.kill('SIGTERM')
            return
          }
          if (!output.write(chunk)) {
            child.stdout.pause()
            output.once('drain', () => child.stdout.resume())
          }
        })
        child.once('error', error => {
          failure = error
        })
        child.once('close', code => {
          clearTimeout(timer)
          if (failure !== undefined || code !== 0) {
            output.destroy()
            reject(
              failure ??
                new Error(
                  `GitHub API download failed with status ${code}: ${Buffer.concat(stderr).toString('utf8')}`,
                ),
            )
            return
          }
          output.end(resolve)
        })
        output.once('error', error => {
          failure = error
          child.kill('SIGTERM')
        })
      })
    })
  } catch (error) {
    safeDeleteSync(destination)
    throw error
  }
}
