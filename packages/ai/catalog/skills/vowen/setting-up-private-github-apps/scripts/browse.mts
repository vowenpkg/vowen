import { execFileSync } from 'node:child_process'

export function browse(tool: string, args: Record<string, unknown>): unknown {
  if (typeof args.tab === 'string' && /^\d+$/.test(args.tab))
    args = { ...args, tab: Number(args.tab) }
  return JSON.parse(
    execFileSync('browse', [tool, '--json', JSON.stringify(args)], {
      encoding: 'utf8',
    }),
  )
}

export function openTab(url: string): number {
  const result = browse('navigate', {
    url,
    group: 'Vowen GitHub Apps',
    keepOpen: true,
  }) as { tab: number }
  if (!Number.isSafeInteger(result.tab))
    throw new Error('Browse did not return a tab ID.')
  owned.add(result.tab)
  return result.tab
}

export function requirePage(tab: string | number, url: string) {
  const actual = browse('eval', { tab, expression: 'location.href' })
  if (actual !== url) {
    if (
      typeof actual === 'string' &&
      /^https:\/\/github\.com\/(login|sessions|settings\/sudo)(?:[/?]|$)/.test(
        actual,
      )
    )
      keepTab(tab)
    throw new Error(
      'Check GitHub sign-in and the expected settings URL in tab ' + tab + '.',
    )
  }
}

const owned = new Set<number>()
function cleanup() {
  if (!owned.size) return
  try {
    browse('tabs', { action: 'close', tabs: [...owned] })
  } finally {
    owned.clear()
  }
}
export function keepTab(tab: string | number) {
  owned.delete(Number(tab))
}
process.once('exit', cleanup)
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    cleanup()
    process.exit(signal === 'SIGINT' ? 130 : 143)
  })
