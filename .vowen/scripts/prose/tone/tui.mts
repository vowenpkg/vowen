import type { ToneReceipt } from './types.mts'

export function renderToneSummary(receipt: ToneReceipt): string {
  if (receipt.status !== 'advisory') {
    return `Tone analysis: ${receipt.status} (${receipt.reason})`
  }
  return `Tone analysis: advisory; confidence ${Math.round((receipt.confidence ?? 0) * 100)}%; ${Object.entries(
    receipt.labels,
  )
    .map(([key, value]) => `${key}=${value}`)
    .join(', ')}`
}

export function renderToneTui(config: {
  readonly action: 'preview' | 'sent'
  readonly cancelled: boolean
  readonly estimatedCost: 'unknown'
  readonly receipt?: ToneReceipt | undefined
  readonly requestCount: number
}): string {
  const lines = [
    `Tone action: ${config.action}`,
    `Requests: ${config.requestCount}`,
    `Estimated cost: ${config.estimatedCost}`,
    `Cancelled: ${config.cancelled ? 'yes' : 'no'}`,
  ]
  if (config.receipt !== undefined) {
    lines.push(renderToneSummary(config.receipt))
  }
  lines.push(
    config.action === 'preview'
      ? 'Action: run again with --send to transmit eligible prose.'
      : 'Action: review the advisory receipt.',
  )
  return lines.join('\n')
}
