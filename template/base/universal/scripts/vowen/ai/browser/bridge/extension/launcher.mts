import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeRecord } from './chrome.mts'
import { createBrowserSessionMarkers } from './markers.mts'

const launcherMark = 'data-keel-launcher'
let activeLauncherHelpId: string | undefined

function removeLauncher(helpId?: string | undefined) {
  if (helpId && helpId !== activeLauncherHelpId) {
    return
  }
  document.querySelector(`[${launcherMark}]`)?.remove()
  activeLauncherHelpId = undefined
}

function showLauncher(helpId: string) {
  removeLauncher()
  activeLauncherHelpId = helpId
  const host = document.createElement('aside')
  host.setAttribute(launcherMark, '')
  host.setAttribute('aria-label', 'Keel Keel Browser Bridge')
  const shadow = host.attachShadow({ mode: 'closed' })
  const style = document.createElement('style')
  style.textContent = `
    :host { all: initial; }
    aside { align-items: center; background: Canvas; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); border-radius: 999px; bottom: 20px; box-shadow: 0 8px 24px rgb(0 0 0 / 18%); color: CanvasText; display: flex; font: 13px/1.2 system-ui, sans-serif; gap: 10px; max-width: calc(100vw - 32px); padding: 7px 8px 7px 14px; position: fixed; right: 20px; z-index: 2147483647; }
    span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    button { background: CanvasText; border: 0; border-radius: 999px; color: Canvas; cursor: pointer; font: 600 13px/1 system-ui, sans-serif; min-height: 34px; padding: 8px 13px; white-space: nowrap; }
    button:focus-visible { outline: 3px solid #9955ff; outline-offset: 2px; }
    @media (max-width: 360px) { aside { bottom: 12px; left: 12px; right: 12px; } }
  `
  const surface = document.createElement('aside')
  const label = document.createElement('span')
  label.textContent = 'Keel Keel Browser Bridge'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = 'Open route'
  button.addEventListener('click', async () => {
    button.disabled = true
    try {
      const result = await extensionChrome.runtime.sendMessage({
        helpId,
        operation: 'help.open',
      })
      if (result?.['ok'] === true) {
        removeLauncher()
      } else {
        label.textContent = 'Could not open the route'
      }
    } catch {
      label.textContent = 'Browser bridge disconnected'
    } finally {
      button.disabled = false
    }
  })
  surface.append(label, button)
  shadow.append(style, surface)
  document.documentElement.append(host)
}

function installLauncherListener() {
  const markers = createBrowserSessionMarkers({
    document,
    faviconUrl: extensionChrome.runtime.getURL('icons/agent-favicon.svg'),
    mutationObserver: MutationObserver,
    shieldUrl: extensionChrome.runtime.getURL('icons/agent-banner-shield.svg'),
  })
  let markerUpdate = 0
  extensionChrome.runtime.onMessage.addListener(message => {
    if (
      message['operation'] === 'session.marker.update' &&
      typeof message['active'] === 'boolean'
    ) {
      markerUpdate += 1
      markers.setActive(message['active'])
      return
    }
    if (
      message['operation'] === 'help.launcher.hide' &&
      typeof message['helpId'] === 'string'
    ) {
      removeLauncher(message['helpId'])
      return
    }
    if (
      message['operation'] !== 'help.launcher.show' ||
      typeof message['helpId'] !== 'string'
    ) {
      return
    }
    const helpId = message['helpId']
    extensionChrome.runtime
      .sendMessage({ helpId, operation: 'help.status' })
      .then((status: BrowserBridgeRecord | undefined) => {
        if (status?.['active'] === true) {
          showLauncher(helpId)
        } else {
          removeLauncher()
        }
      })
      .catch(removeLauncher)
  })
  const initialMarkerUpdate = markerUpdate
  extensionChrome.runtime
    .sendMessage({ operation: 'session.marker.status' })
    .then((status: BrowserBridgeRecord | undefined) => {
      if (markerUpdate === initialMarkerUpdate) {
        markers.setActive(status?.['active'] === true)
      }
    })
    .catch(() => {
      if (markerUpdate === initialMarkerUpdate) {
        markers.setActive(false)
      }
    })
}

if (typeof extensionChrome !== 'undefined') {
  installLauncherListener()
}
