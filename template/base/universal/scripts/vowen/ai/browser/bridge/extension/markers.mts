export const sessionBannerMark = 'data-socket-session-banner'
export const sessionFaviconMark = 'data-socket-session-favicon'

export interface BrowserSessionMarkerConfig {
  __proto__?: null | undefined
  document: Document
  faviconUrl: string
  mutationObserver: typeof MutationObserver
  shieldUrl: string
}

export interface BrowserSessionMarkers {
  __proto__?: null | undefined
  dispose: () => void
  setActive: (active: boolean) => void
}

export function createBrowserSessionMarkers(
  config: BrowserSessionMarkerConfig,
): BrowserSessionMarkers {
  const options = {
    __proto__: null,
    ...config,
  } satisfies BrowserSessionMarkerConfig
  const { document, faviconUrl, mutationObserver, shieldUrl } = options
  let active = false
  let observer: MutationObserver | undefined
  let reconciliationQueued = false
  let banner: HTMLElement | undefined
  let bannerDismissed = false
  let favicon: HTMLLinkElement | undefined

  function removeBrowserSessionMarkers() {
    banner?.remove()
    favicon?.remove()
    banner = undefined
    favicon = undefined
  }

  function appendBrowserSessionBanner(shield: string) {
    if (!document.body || bannerDismissed || banner?.isConnected) {
      return
    }
    banner = document.createElement('aside')
    banner.setAttribute(sessionBannerMark, '')
    const shadow = banner.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = `
      :host { all: initial; left: 0; pointer-events: none; position: fixed; top: 0; z-index: 2147483647; }
      button { align-items: center; background: #1f8ceb; border: 1px solid rgb(13 71 161 / 55%); box-shadow: 0 1px 4px rgb(0 0 0 / 25%); color: inherit; cursor: pointer; display: flex; font: 700 10px/1.2 system-ui, sans-serif; gap: 16px; justify-content: center; left: -52px; letter-spacing: .04em; padding: 3px 0; pointer-events: auto; position: fixed; text-align: center; top: 38px; transform: rotate(-45deg); user-select: none; width: 210px; }
      button:focus-visible { outline: 3px solid #6d28d9; outline-offset: 2px; }
      img { filter: drop-shadow(0 1px 1px rgb(0 0 0 / 55%)) drop-shadow(0 0 1px rgb(140 80 255 / 50%)); height: 14px; transform: translateY(-1px) scale(3); width: 14px; }
      span { color: #f2f2f2; text-shadow: 0 1px 1px rgb(0 0 0 / 35%); }
    `
    const surface = document.createElement('button')
    surface.type = 'button'
    surface.setAttribute('title', 'Click to hide')
    surface.setAttribute(
      'aria-label',
      'AI Driven. Activate to hide this banner.',
    )
    const image = document.createElement('img')
    image.alt = ''
    image.src = shield
    const label = document.createElement('span')
    label.textContent = 'AI Driven'
    surface.append(image, label)
    surface.addEventListener('click', () => {
      bannerDismissed = true
      banner?.remove()
      banner = undefined
    })
    shadow.append(style, surface)
    document.body.append(banner)
  }

  function appendBrowserSessionFavicon(faviconAsset: string) {
    if (!document.head) {
      return
    }
    if (!favicon?.isConnected) {
      favicon = document.createElement('link')
      favicon.setAttribute(sessionFaviconMark, '')
      favicon.rel = 'icon'
      favicon.type = 'image/svg+xml'
      favicon.href = faviconAsset
      document.head.append(favicon)
      return
    }
    const icons =
      document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')
    if (icons.item(icons.length - 1) !== favicon) {
      document.head.append(favicon)
    }
  }

  function reconcileBrowserSessionMarkers() {
    reconciliationQueued = false
    if (!active) {
      return
    }
    appendBrowserSessionBanner(shieldUrl)
    appendBrowserSessionFavicon(faviconUrl)
  }

  function browserSessionMarkerMutationNeedsReconciliation(
    records: readonly MutationRecord[],
  ) {
    if ((!bannerDismissed && !banner?.isConnected) || !favicon?.isConnected) {
      return true
    }
    return records.some(
      record =>
        record.target === document.head &&
        [...record.addedNodes].some(
          node =>
            typeof (node as Element).matches === 'function' &&
            (node as Element).matches('link[rel~="icon"]'),
        ),
    )
  }

  function observeBrowserSessionMarkerMutations(records: MutationRecord[]) {
    if (browserSessionMarkerMutationNeedsReconciliation(records)) {
      queueBrowserSessionMarkerReconciliation()
    }
  }

  function queueBrowserSessionMarkerReconciliation() {
    if (reconciliationQueued) {
      return
    }
    reconciliationQueued = true
    queueMicrotask(reconcileBrowserSessionMarkers)
  }

  function setActive(nextActive: boolean) {
    active = nextActive
    if (!active) {
      observer?.disconnect()
      observer = undefined
      removeBrowserSessionMarkers()
      return
    }
    if (!observer) {
      observer = new mutationObserver(observeBrowserSessionMarkerMutations)
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      })
    }
    queueBrowserSessionMarkerReconciliation()
  }

  function dispose() {
    active = false
    observer?.disconnect()
    observer = undefined
    removeBrowserSessionMarkers()
  }

  return {
    __proto__: null,
    dispose,
    setActive,
  } satisfies BrowserSessionMarkers
}
