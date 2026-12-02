export function percent(value) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.max(0, Math.min(100, Math.round(value)))
    : undefined
}

export async function readSpendSnapshot($) {
  try {
    const home = await $.env.get('HOME')
    if (!home) {
      return undefined
    }
    const file = await $.fs.read(`${home}/.cache/vowen/socket-model-cost`)
    const record = JSON.parse(new TextDecoder().decode(file))
    const amount = Number(record?.todayUsd ?? record?.today_usd)
    return Number.isFinite(amount) && amount >= 0
      ? `today $${amount.toFixed(2)}`
      : undefined
  } catch {
    return undefined
  }
}

export function register(on) {
  on('session.start', async ($, event, next) => {
    await updateStatus($)
    return next(event)
  })
  on('session.measure', async ($, event, next) => {
    await updateStatus($)
    return next(event)
  })
}

export async function updateStatus($) {
  try {
    const usage = await $.session.usage()
    const model = await $.session.model()
    const context = percent(usage?.context?.percent)
    const parts = [String(model ?? 'Claude')]
    if (context !== undefined) {
      parts.push(`ctx ${context}%`)
    }
    const spend = await readSpendSnapshot($)
    if (spend) {
      parts.push(spend)
    }
    await $.ui.status(parts.join(' · '))
  } catch {
    await $.ui.status('Claude')
  }
}
