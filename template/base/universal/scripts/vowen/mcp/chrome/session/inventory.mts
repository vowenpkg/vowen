export interface BrowserSessionPage {
  origin: string
  title: string
}

export interface BrowserSessionInventory {
  pages: BrowserSessionPage[]
  serviceWorkers: BrowserSessionServiceWorkerInspection
  profile: 'keel'
  scope: 'keel-profile'
  status: 'connected' | 'open-no-debugger' | 'not-open'
}

export interface BrowserSessionServiceWorkerInspection {
  targets: Array<{ targetId: string; url: string }>
}

function pageOrigin(value: unknown): string {
  if (typeof value !== 'string') {
    return 'unknown'
  }
  try {
    return new URL(value).origin
  } catch {
    return 'unknown'
  }
}

function pageTitle(value: unknown): string {
  if (typeof value !== 'string') {
    return '(untitled)'
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 120)
}

export function parseBrowserSessionPages(value: unknown): BrowserSessionPage[] {
  if (!Array.isArray(value)) {
    throw new Error(
      'Chrome target inspection failed. Where: the Keel profile. Saw: an invalid DevTools target list; wanted all open page targets. Fix: reconnect the profile and retry pnpm run chrome:session --inspect.',
    )
  }
  return value.flatMap(target => {
    if (target === null || typeof target !== 'object') {
      return []
    }
    const record = target as Record<string, unknown>
    if (record['type'] !== 'page') {
      return []
    }
    return [
      {
        origin: pageOrigin(record['url']),
        title: pageTitle(record['title']),
      },
    ]
  })
}

export function parseBrowserSessionServiceWorkers(
  value: unknown,
  extensionId: string,
): BrowserSessionServiceWorkerInspection {
  const prefix = `chrome-extension://${extensionId}/`
  const targets = Array.isArray(value) ? value : []
  return {
    targets: targets.flatMap(target => {
      if (typeof target !== 'object' || target === null) {
        return []
      }
      const record = target as Record<string, unknown>
      const url = record['url']
      const targetId = record['id']
      if (
        record['type'] !== 'service_worker' ||
        typeof url !== 'string' ||
        !url.startsWith(prefix) ||
        typeof targetId !== 'string'
      ) {
        return []
      }
      return [{ targetId: targetId.slice(0, 256), url: url.slice(0, 1024) }]
    }),
  }
}

export function browserSessionInventory(config: {
  profileOpen: boolean
  targets?: unknown | undefined
  serviceWorkers?: BrowserSessionServiceWorkerInspection | undefined
}): BrowserSessionInventory {
  if (config.targets !== undefined) {
    return {
      pages: parseBrowserSessionPages(config.targets),
      serviceWorkers: config.serviceWorkers ?? {
        targets: [],
      },
      profile: 'keel',
      scope: 'keel-profile',
      status: 'connected',
    }
  }
  return {
    pages: [],
    serviceWorkers: config.serviceWorkers ?? {
      targets: [],
    },
    profile: 'keel',
    scope: 'keel-profile',
    status: config.profileOpen ? 'open-no-debugger' : 'not-open',
  }
}

export function formatBrowserSessionInventory(
  inventory: BrowserSessionInventory,
): string {
  const lines = [
    `Keel Chrome profile: ${inventory.status}.`,
    `Inspected ${inventory.scope}; other Chrome profiles are not included.`,
  ]
  if (inventory.status === 'connected') {
    lines.push(
      `${inventory.pages.length} open page(s) across this profile's windows.`,
    )
    for (let index = 0; index < inventory.pages.length; index += 1) {
      const page = inventory.pages[index]!
      lines.push(`${index + 1}. ${page.title} — ${page.origin}`)
    }
    if (inventory.serviceWorkers.targets.length === 0) {
      lines.push('No running Keel extension service-worker target is visible.')
    } else {
      for (
        let index = 0, { length } = inventory.serviceWorkers.targets;
        index < length;
        index += 1
      ) {
        const target = inventory.serviceWorkers.targets[index]!
        lines.push(`Keel extension worker target: ${target.url}`)
      }
    }
  } else if (inventory.status === 'open-no-debugger') {
    lines.push(
      'The profile is locked, but its DevTools endpoint is unavailable.',
    )
  } else {
    lines.push('Open it with pnpm run chrome:session --login.')
  }
  return lines.join('\n')
}
