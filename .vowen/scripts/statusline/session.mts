export interface StatuslineRateWindow {
  readonly usedPercent: number
  readonly resetsAt?: number | undefined
}

export interface StatuslineSession {
  readonly model?: string | undefined
  readonly contextUsedPercent?: number | undefined
  readonly effort?: string | undefined
  readonly fiveHour?: StatuslineRateWindow | undefined
  readonly sevenDay?: StatuslineRateWindow | undefined
}

function sessionRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function sessionPercent(value: unknown): number | undefined {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
    ? value
    : undefined
}

function sessionText(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined
  }
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()
  return text || undefined
}

function sessionRateWindow(value: unknown): StatuslineRateWindow | undefined {
  const record = sessionRecord(value)
  const usedPercent = sessionPercent(record?.['used_percentage'])
  if (usedPercent === undefined) {
    return undefined
  }
  const resetsAt = record?.['resets_at']
  return {
    usedPercent,
    resetsAt:
      typeof resetsAt === 'number' && Number.isFinite(resetsAt) && resetsAt >= 0
        ? resetsAt
        : undefined,
  }
}

export function parseStatuslineSession(payload: unknown): StatuslineSession {
  const record = sessionRecord(payload)
  const model = sessionRecord(record?.['model'])
  const context = sessionRecord(record?.['context_window'])
  const effort = sessionRecord(record?.['effort'])
  const limits = sessionRecord(record?.['rate_limits'])
  return {
    model: sessionText(model?.['display_name']) ?? sessionText(model?.['id']),
    contextUsedPercent: sessionPercent(context?.['used_percentage']),
    effort: sessionText(effort?.['level']),
    fiveHour: sessionRateWindow(limits?.['five_hour']),
    sevenDay: sessionRateWindow(limits?.['seven_day']),
  }
}

export interface StatuslineTerminal {
  readonly columns: number
  readonly color: boolean
  readonly links: boolean
  readonly balanced: boolean | undefined
  readonly activeProvider: string | undefined
}

export function statuslineTerminal(
  env: NodeJS.ProcessEnv,
  options: { columns?: number | undefined } = {},
): StatuslineTerminal {
  const { columns } = options
  const configured = Number(env['COLUMNS'])
  const width =
    Number.isInteger(configured) && configured > 0
      ? configured
      : Number.isInteger(columns) && columns! > 0
        ? columns!
        : 80
  const color = !env['NO_COLOR'] && env['TERM'] !== 'dumb'
  const links =
    env['TERM'] !== 'dumb' &&
    (env['TERM_PROGRAM'] === 'iTerm.app' ||
      env['TERM_PROGRAM'] === 'WezTerm' ||
      env['WT_SESSION'] !== undefined)
  const enabled = env['AI_BALANCER_ENABLED']
  return {
    columns: width,
    color,
    links,
    balanced: enabled === '1' ? true : enabled === '0' ? false : undefined,
    activeProvider: env['AI_BALANCER_PRIMARY_PROVIDER'],
  }
}
