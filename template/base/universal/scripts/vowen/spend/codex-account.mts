import { spawn as spawnCodex } from '@fleet/lib-stable/process/spawn/child'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'

export interface CodexQuotaWindow {
  usedPercent: number
  windowDurationMins: number
  resetsAt: number
}

export interface CodexQuotaBucket {
  limitId: string
  limitName?: string | null | undefined
  planType?: string | null | undefined
  primary?: CodexQuotaWindow | null | undefined
  secondary?: CodexQuotaWindow | null | undefined
  credits?:
    | {
        hasCredits: boolean
        unlimited: boolean
        balance: string | null
      }
    | null
    | undefined
  spendControlReached?: boolean | null | undefined
}

export interface CodexAccountUsage {
  source: 'codex-api'
  checkedAt: string
  buckets: CodexQuotaBucket[]
  error?: string | undefined
}

function quotaRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateCodexWindows(bucket: Record<string, unknown>): void {
  for (const name of ['primary', 'secondary']) {
    const window = bucket[name]
    if (window == null) {
      continue
    }
    if (
      !quotaRecord(window) ||
      typeof window['usedPercent'] !== 'number' ||
      !Number.isFinite(window['usedPercent']) ||
      window['usedPercent'] < 0 ||
      window['usedPercent'] > 100 ||
      typeof window['windowDurationMins'] !== 'number' ||
      !Number.isFinite(window['windowDurationMins']) ||
      window['windowDurationMins'] <= 0 ||
      typeof window['resetsAt'] !== 'number' ||
      !Number.isSafeInteger(window['resetsAt']) ||
      window['resetsAt'] < 0 ||
      window['resetsAt'] > 8_640_000_000_000
    ) {
      throw new Error('Invalid quota window')
    }
  }
}

function validateCodexCredits(credits: unknown): unknown {
  if (
    credits != null &&
    (!quotaRecord(credits) ||
      typeof credits['hasCredits'] !== 'boolean' ||
      typeof credits['unlimited'] !== 'boolean' ||
      !(
        credits['balance'] == null ||
        (typeof credits['balance'] === 'string' &&
          /^\d+(?:\.\d+)?$/.test(credits['balance']))
      ))
  ) {
    throw new Error('Invalid quota credits')
  }
  return credits
}

export function parseCodexAccountUsage(value: unknown): CodexQuotaBucket[] {
  if (!quotaRecord(value)) {
    throw new Error('Invalid quota response')
  }
  const buckets = quotaRecord(value['rateLimitsByLimitId'])
    ? Object.entries(value['rateLimitsByLimitId']).map(([id, bucket]) =>
        quotaRecord(bucket) ? { ...bucket, limitId: id } : bucket,
      )
    : [value['rateLimits']]
  if (!buckets.length) {
    throw new Error('Missing quota buckets')
  }
  return buckets.map(bucket => {
    if (!quotaRecord(bucket) || typeof bucket['limitId'] !== 'string') {
      throw new Error('Invalid quota bucket')
    }
    validateCodexWindows(bucket)
    const credits = validateCodexCredits(bucket['credits'])
    for (const name of ['limitName', 'planType']) {
      if (bucket[name] != null && typeof bucket[name] !== 'string') {
        throw new Error('Invalid quota label')
      }
    }
    if (
      bucket['spendControlReached'] != null &&
      typeof bucket['spendControlReached'] !== 'boolean'
    ) {
      throw new Error('Invalid spend control')
    }
    return {
      limitId: bucket['limitId'],
      limitName: bucket['limitName'],
      planType: bucket['planType'],
      primary: bucket['primary'],
      secondary: bucket['secondary'],
      credits,
      spendControlReached: bucket['spendControlReached'],
    } as CodexQuotaBucket
  })
}

export function readCodexAccountUsage(
  options: {
    env?: NodeJS.ProcessEnv | undefined
    command?: string | undefined
    args?: string[] | undefined
    timeoutMs?: number | undefined
  } = {},
): Promise<CodexAccountUsage> {
  const checkedAt = new Date().toISOString()
  return new Promise(resolve => {
    let finished = false
    let initialized = false
    const decoder = new StringDecoder('utf8')
    let buffer = ''
    let bytes = 0
    const task = spawnCodex(
      options.command ?? 'codex',
      options.args ?? ['app-server', '--stdio'],
      {
        env: options.env ?? process.env,
        stdio: ['pipe', 'pipe', 'ignore'],
      },
    )
    const child = task.process
    void task.catch(() => finish('Codex quota API process failed'))
    const timer = setTimeout(
      () => finish('Codex quota request timed out'),
      options.timeoutMs ?? 15_000,
    )
    function finish(
      error?: string | undefined,
      buckets: CodexQuotaBucket[] = [],
    ): void {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      child.stdin!.end()
      child.kill()
      resolve({
        source: 'codex-api',
        checkedAt,
        buckets,
        ...(error ? { error } : {}),
      })
    }
    function send(value: unknown): void {
      child.stdin!.write(`${JSON.stringify(value)}\n`)
    }
    child.on('error', () => finish('Codex quota API could not start'))
    child.on('close', () => finish('Codex quota API closed without a result'))
    child.stdin!.on('error', () => finish('Codex quota API input closed'))
    child.stdout!.on('data', (chunk: Buffer) => {
      if (finished) {
        return
      }
      bytes += Buffer.byteLength(chunk)
      if (bytes > 1_048_576) {
        finish('Codex quota response exceeded the output limit')
        return
      }
      buffer += decoder.write(chunk)
      let newline: number
      while (!finished && (newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(newline + 1)
        if (!line.trim()) {
          continue
        }
        try {
          const message: unknown = JSON.parse(line)
          if (!quotaRecord(message)) {
            throw new Error('Invalid protocol message')
          }
          if (message['id'] === 1 && !initialized) {
            if (message['error'] || !quotaRecord(message['result'])) {
              finish('Codex quota API initialization failed')
              return
            }
            initialized = true
            send({ method: 'initialized', params: {} })
            send({ id: 2, method: 'account/rateLimits/read', params: {} })
          } else if (message['id'] === 2 && initialized) {
            if (message['error']) {
              finish('Codex quota API rejected the account request')
              return
            }
            finish(undefined, parseCodexAccountUsage(message['result']))
          }
        } catch {
          finish('Codex quota API returned an invalid response')
        }
      }
    })
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'keel_spend', version: '1.0.0' } },
    })
  })
}

export function formatCodexAccountUsage(usage: CodexAccountUsage): string[] {
  if (usage.error) {
    return [
      `Codex account: unavailable (${usage.error}). Checked ${usage.checkedAt}.`,
      'No cached account record was substituted.',
    ]
  }
  const lines = [
    `Codex account: live signed-in API; checked ${usage.checkedAt}.`,
  ]
  for (const bucket of usage.buckets) {
    lines.push(
      `${bucket.limitName ?? bucket.limitId}: plan ${bucket.planType ?? 'unknown'}`,
    )
    for (const [name, window] of [
      ['primary', bucket.primary],
      ['secondary', bucket.secondary],
    ] as const) {
      if (window) {
        lines.push(
          `  ${name}: ${100 - window.usedPercent}% remaining in ${window.windowDurationMins}min window; resets ${new Date(window.resetsAt * 1000).toISOString()}`,
        )
      }
    }
    if (bucket.credits) {
      lines.push(
        `  Credits: ${bucket.credits.unlimited ? 'unlimited' : (bucket.credits.balance ?? 'balance unavailable')}`,
      )
    }
    if (bucket.spendControlReached != null) {
      lines.push(
        `  Spend control reached: ${bucket.spendControlReached ? 'yes' : 'no'}`,
      )
    }
  }
  lines.push(
    'Quota percentages and credits are not a remaining token count. Task fit requires a measured consumption estimate.',
  )
  return lines
}
