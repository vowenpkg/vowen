import type { BrowserBridgeInput, BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import { sendBrowserBridgeDebuggerCommand } from './debugger.mts'
import type { BrowserBridgeDownload } from './chrome.mts'

async function ownedTab(session: BrowserBridgeSession) {
  const tab = await extensionChrome.tabs.get(session.tabId)
  if (tab.windowId !== session.windowId) {
    throw new Error('TAB_RECLAIMED')
  }
  return tab
}

async function waitForOwnedTab(
  session: BrowserBridgeSession,
  pathname: string,
) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const tab = await ownedTab(session)
    if (
      tab.status === 'complete' &&
      new URL(tab.url || '').pathname === pathname
    ) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('APPLE_NAVIGATION_TIMEOUT')
}
async function navigateApplePortal(
  session: BrowserBridgeSession,
  pathname: string,
  teamId: string,
) {
  await ownedTab(session)
  await extensionChrome.tabs.update(session.tabId, {
    url: `https://developer.apple.com${pathname}?teamId=${teamId}`,
  })
  await waitForOwnedTab(session, pathname)
}
export async function appleCertificatesRead(
  session: BrowserBridgeSession,
  teamId: string,
) {
  const pathname = '/account/resources/certificates/list'
  await navigateApplePortal(session, pathname, teamId)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: async () => {
      const deadline = Date.now() + 6000
      let text = ''
      while (Date.now() < deadline) {
        text = document.body?.innerText || ''
        if (
          text.includes('Certificates, Identifiers') ||
          text.includes('Getting Started with Certificates')
        ) {
          break
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      if (location.origin !== 'https://developer.apple.com') {
        return { __proto__: null, rows: 0, state: 'signed-out' }
      }
      const activeTeamId =
        / - (?<teamId>[0-9A-Z]{10})\b/.exec(text)?.groups?.['teamId'] || ''
      if (text.includes('Getting Started with Certificates')) {
        return {
          __proto__: null,
          rows: 0,
          state: 'readable',
          teamId: activeTeamId,
        }
      }
      if (!text.includes('Certificates, Identifiers')) {
        return {
          __proto__: null,
          rows: 0,
          state: 'error',
          teamId: activeTeamId,
        }
      }
      return {
        __proto__: null,
        rows: text.match(/Developer ID Application/g)?.length || 0,
        state: 'readable',
        teamId: activeTeamId,
      }
    },
  })
  return result
}
export async function appleCertificateOptionRead(
  session: BrowserBridgeSession,
  teamId: string,
) {
  const pathname = '/account/resources/certificates/add'
  await navigateApplePortal(session, pathname, teamId)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: async () => {
      const deadline = Date.now() + 6000
      while (
        Date.now() < deadline &&
        !document.body?.innerText.includes('Developer ID Application')
      ) {
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      const inputs = [
        ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
      ]
      const radio = inputs.find(input => {
        const label = input.labels?.[0]?.textContent || ''
        return /Developer ID Application/.test(label)
      })
      return {
        __proto__: null,
        optionState: radio
          ? radio.disabled
            ? 'disabled'
            : 'available'
          : 'missing',
      }
    },
  })
  return result
}
export async function appleTeamSwitch(
  session: BrowserBridgeSession,
  teamId: string,
) {
  await navigateApplePortal(
    session,
    '/account/resources/certificates/list',
    teamId,
  )
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [teamId],
    target: { tabId: session.tabId },
    func: async (wantedTeamId: string) => {
      const readTeam = () =>
        / - (?<teamId>[0-9A-Z]{10})\b/.exec(document.body?.innerText || '')
          ?.groups?.['teamId'] || ''
      if (readTeam() === wantedTeamId) {
        return { __proto__: null, teamId: wantedTeamId }
      }
      const option = document.querySelector(
        `.user-menu li[data-id="${wantedTeamId}"]`,
      )
      if (!(option instanceof HTMLElement)) {
        return { __proto__: null, teamId: readTeam() }
      }
      if (option.getClientRects().length === 0) {
        document.querySelector<HTMLElement>('.user-menu .user-name')?.click()
      }
      option.click()
      const deadline = Date.now() + 10_000
      while (Date.now() < deadline && readTeam() !== wantedTeamId) {
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      return { __proto__: null, teamId: readTeam() }
    },
  })
  return result
}
async function waitForAppleDownload(tabId: number) {
  const created = await new Promise<BrowserBridgeDownload>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        extensionChrome.downloads.onCreated.removeListener(onCreated)
        reject(new Error('APPLE_DOWNLOAD_TIMEOUT'))
      }, 60_000)
      const onCreated = (item: BrowserBridgeDownload) => {
        let origin = ''
        try {
          origin = new URL(item.finalUrl || item.url || '').origin
        } catch {}
        if (origin === 'https://developer.apple.com') {
          clearTimeout(timer)
          extensionChrome.downloads.onCreated.removeListener(onCreated)
          resolve(item)
        }
      }
      extensionChrome.downloads.onCreated.addListener(onCreated)
    },
  )
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const { 0: item } = await extensionChrome.downloads.search({
      id: created.id,
    })
    if (item?.state === 'complete') {
      return {
        __proto__: null,
        bytes: item.fileSize,
        downloadPath: item.filename,
        tabId,
      }
    }
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('APPLE_DOWNLOAD_INCOMPLETE')
}
export async function appleCertificateCreate(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await navigateApplePortal(
    session,
    '/account/resources/certificates/add',
    input.teamId,
  )
  await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: () => {
      const radio = [
        ...document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
      ].find(candidate =>
        /Developer ID Application/.test(
          candidate.labels?.[0]?.textContent || '',
        ),
      )
      if (!(radio instanceof HTMLInputElement) || radio.disabled) {
        throw new Error('APPLE_CERTIFICATE_OPTION_UNAVAILABLE')
      }
      radio.click()
      ;[...document.querySelectorAll<HTMLButtonElement>('button')]
        .find(button => /continue/i.test(button.textContent || ''))
        ?.click()
    },
  })
  const debuggee = { tabId: session.tabId }
  await extensionChrome.debugger.attach(debuggee, '1.3')
  try {
    const root = (await sendBrowserBridgeDebuggerCommand(
      session.tabId,
      'DOM.getDocument',
      {
        parameters: {
          depth: -1,
          pierce: true,
        },
      },
    )) as unknown as { root: { nodeId: number } }
    const fileInput = (await sendBrowserBridgeDebuggerCommand(
      session.tabId,
      'DOM.querySelector',
      {
        parameters: {
          nodeId: root.root.nodeId,
          selector: 'input[type="file"]',
        },
      },
    )) as unknown as { nodeId?: number | undefined }
    if (!fileInput.nodeId) {
      throw new Error('APPLE_CSR_INPUT_MISSING')
    }
    await sendBrowserBridgeDebuggerCommand(
      session.tabId,
      'DOM.setFileInputFiles',
      {
        parameters: {
          files: [input.csrPath],
          nodeId: fileInput.nodeId,
        },
      },
    )
  } finally {
    await extensionChrome.debugger.detach(debuggee).catch(() => undefined)
  }
  const download = waitForAppleDownload(session.tabId)
  await extensionChrome.scripting.executeScript({
    target: { tabId: session.tabId },
    func: async () => {
      const click = (pattern: RegExp) =>
        [...document.querySelectorAll<HTMLElement>('button,a,[download]')]
          .find(element => pattern.test(element.textContent || ''))
          ?.click()
      click(/continue/i)
      const deadline = Date.now() + 60_000
      while (Date.now() < deadline) {
        const control = [
          ...document.querySelectorAll<HTMLElement>('button,a,[download]'),
        ].find(element => /download/i.test(element.textContent || ''))
        if (control) {
          control.click()
          return
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      throw new Error('APPLE_DOWNLOAD_CONTROL_MISSING')
    },
  })
  return await download
}
