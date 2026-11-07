import type { BrowserBridgeInput, BrowserBridgeSession } from './types.mts'
import { extensionChrome } from './chrome.mts'
import type { BrowserBridgeDownload } from './chrome.mts'

const appleOrigin = 'https://developer.apple.com'

async function ownedAppleProfileTab(session: BrowserBridgeSession) {
  const tab = await extensionChrome.tabs.get(session.tabId)
  if (tab.windowId !== session.windowId) {
    throw new Error('APPLE_PROFILE_TAB_OWNERSHIP_CHANGED')
  }
  return tab
}

async function waitForAppleProfileTab(
  session: BrowserBridgeSession,
  pathname: string,
) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const tab = await ownedAppleProfileTab(session)
    if (
      tab.status === 'complete' &&
      new URL(tab.url || '').pathname === pathname
    ) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('APPLE_PROFILE_NAVIGATION_TIMEOUT')
}

async function navigateAppleProfilePortal(
  session: BrowserBridgeSession,
  pathname: string,
  teamId: string,
) {
  await ownedAppleProfileTab(session)
  await extensionChrome.tabs.update(session.tabId, {
    url: `${appleOrigin}${pathname}?teamId=${teamId}`,
  })
  await waitForAppleProfileTab(session, pathname)
}

async function readAppleProfileList(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
  kind: string,
) {
  const isIdentifier = kind === 'identifier'
  const pathname = isIdentifier
    ? '/account/resources/identifiers/list'
    : '/account/resources/profiles/list'
  await navigateAppleProfilePortal(session, pathname, input.teamId)
  const {
    0: { result },
  } = await extensionChrome.scripting.executeScript({
    args: [
      isIdentifier ? input.bundleIdentifier : input.profileName,
      isIdentifier ? 'identifier' : 'profile',
    ],
    target: { tabId: session.tabId },
    func: async (wanted: string, listKind: string) => {
      const identifierList = listKind === 'identifier'
      const deadline = Date.now() + 6000
      const heading = identifierList ? 'Identifiers' : 'Profiles'
      let text = ''
      while (Date.now() < deadline) {
        text = document.body?.innerText || ''
        if (text.includes(heading)) {
          break
        }
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      if (location.origin !== 'https://developer.apple.com') {
        return { __proto__: null, state: 'signed-out', teamId: '' }
      }
      const teamId =
        / - (?<teamId>[0-9A-Z]{10})\b/.exec(text)?.groups?.['teamId'] || ''
      if (!text.includes(heading)) {
        return { __proto__: null, state: 'unreadable', teamId }
      }
      const matches = [
        ...document.querySelectorAll<HTMLAnchorElement>('a'),
      ].filter(link => (link.textContent || '').trim() === wanted)
      return {
        __proto__: null,
        state:
          matches.length === 0
            ? 'absent'
            : matches.length === 1
              ? identifierList
                ? 'ready'
                : 'present'
              : 'ambiguous',
        teamId,
      }
    },
  })
  return result
}

export async function appleAppIdentifierRead(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  return await readAppleProfileList(session, input, 'identifier')
}

export async function appleProfileRead(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  return await readAppleProfileList(session, input, 'profile')
}

export async function appleAppIdentifierRegister(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await navigateAppleProfilePortal(
    session,
    '/account/resources/identifiers/add/bundleId',
    input.teamId,
  )
  await extensionChrome.scripting.executeScript({
    args: [input.bundleIdentifier, input.description, input.teamId],
    target: { tabId: session.tabId },
    func: async (
      bundleIdentifier: string,
      description: string,
      expectedTeamId: string,
    ) => {
      const visible = (element: Element) =>
        element instanceof HTMLElement &&
        element.getClientRects().length > 0 &&
        !element.hasAttribute('disabled')
      const exact = (elements: Iterable<HTMLElement>, label: string) => {
        const matches = [...elements].filter(element => {
          const text =
            (element instanceof HTMLInputElement
              ? element.labels?.[0]?.textContent
              : undefined) ||
            element.textContent ||
            ''
          return text.trim() === label && visible(element)
        })
        if (matches.length !== 1) {
          throw new Error('APPLE_PROFILE_EXACT_CONTROL_MISSING')
        }
        return matches[0]!
      }
      const button = (label: string) =>
        exact(document.querySelectorAll<HTMLElement>('button'), label)
      const radio = (label: string) =>
        exact(
          document.querySelectorAll<HTMLInputElement>('input[type="radio"]'),
          label,
        ) as HTMLInputElement
      const textInput = (label: string) =>
        exact(
          document.querySelectorAll<HTMLInputElement>('input[type="text"]'),
          label,
        ) as HTMLInputElement
      const wait = async <Result,>(read: () => Result): Promise<Result> => {
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline) {
          try {
            return read()
          } catch {}
          await new Promise(resolve => setTimeout(resolve, 200))
        }
        throw new Error('APPLE_PROFILE_CONTROL_TIMEOUT')
      }
      const renderedTeamId =
        / - (?<teamId>[0-9A-Z]{10})\b/.exec(document.body?.innerText || '')
          ?.groups?.['teamId'] || ''
      if (renderedTeamId !== expectedTeamId) {
        throw new Error('APPLE_PROFILE_TEAM_MISMATCH')
      }
      ;(await wait(() => radio('App IDs'))).click()
      ;(await wait(() => button('Continue'))).click()
      ;(await wait(() => radio('App'))).click()
      ;(await wait(() => button('Continue'))).click()
      const descriptionInput = await wait(() => textInput('Description'))
      descriptionInput.value = description
      descriptionInput.dispatchEvent(new Event('input', { bubbles: true }))
      ;(await wait(() => radio('Explicit'))).click()
      const bundleInput = await wait(() => textInput('Bundle ID'))
      bundleInput.value = bundleIdentifier
      bundleInput.dispatchEvent(new Event('input', { bubbles: true }))
      ;(await wait(() => button('Continue'))).click()
      ;(await wait(() => button('Register'))).click()
    },
  })
  return await appleAppIdentifierRead(session, input)
}

async function clickExactAppleProfileLink(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await navigateAppleProfilePortal(
    session,
    '/account/resources/profiles/list',
    input.teamId,
  )
  await extensionChrome.scripting.executeScript({
    args: [input.profileName],
    target: { tabId: session.tabId },
    func: (profileName: string) => {
      const matches = [
        ...document.querySelectorAll<HTMLAnchorElement>('a'),
      ].filter(
        link =>
          (link.textContent || '').trim() === profileName &&
          link.getClientRects().length > 0,
      )
      if (matches.length !== 1) {
        throw new Error('APPLE_PROFILE_EXACT_LINK_MISSING')
      }
      matches[0]!.click()
    },
  })
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const tab = await ownedAppleProfileTab(session)
    if (
      tab.status === 'complete' &&
      new URL(tab.url || '').pathname !== '/account/resources/profiles/list'
    ) {
      return
    }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  throw new Error('APPLE_PROFILE_DETAIL_TIMEOUT')
}

async function waitForAppleProfileDownload(tabId: number) {
  const created = await new Promise<BrowserBridgeDownload>(
    (resolve, reject) => {
      const timer = setTimeout(() => {
        extensionChrome.downloads.onCreated.removeListener(onCreated)
        reject(new Error('APPLE_PROFILE_DOWNLOAD_TIMEOUT'))
      }, 60_000)
      const onCreated = (item: BrowserBridgeDownload) => {
        let origin = ''
        try {
          origin = new URL(item.finalUrl || item.url || '').origin
        } catch {}
        if (origin === appleOrigin) {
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
  throw new Error('APPLE_PROFILE_DOWNLOAD_INCOMPLETE')
}

async function clickAppleProfileButton(
  session: BrowserBridgeSession,
  label: string,
) {
  await extensionChrome.scripting.executeScript({
    args: [label],
    target: { tabId: session.tabId },
    func: async (wanted: string) => {
      const deadline = Date.now() + 15_000
      while (Date.now() < deadline) {
        const matches = [
          ...document.querySelectorAll<HTMLElement>('button,a,[download]'),
        ].filter(
          element =>
            (element.textContent || '').trim() === wanted &&
            element.getClientRects().length > 0 &&
            !element.hasAttribute('disabled'),
        )
        if (matches.length === 1) {
          matches[0]!.click()
          return
        }
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      throw new Error('APPLE_PROFILE_EXACT_BUTTON_MISSING')
    },
  })
}

export async function appleProfileDownload(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const state = await appleProfileRead(session, input)
  if (state.state !== 'present' || state.teamId !== input.teamId) {
    return state
  }
  await clickExactAppleProfileLink(session, input)
  const download = waitForAppleProfileDownload(session.tabId)
  await clickAppleProfileButton(session, 'Download')
  const completed = await download
  return {
    __proto__: null,
    bytes: completed.bytes,
    downloadPath: completed.downloadPath,
    state: 'present',
    tabId: completed.tabId,
    teamId: input.teamId,
  }
}

export async function appleProfileDelete(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  const state = await appleProfileRead(session, input)
  if (state.state !== 'present' || state.teamId !== input.teamId) {
    return state
  }
  await clickExactAppleProfileLink(session, input)
  await clickAppleProfileButton(session, 'Delete')
  await clickAppleProfileButton(session, 'Confirm')
  return await appleProfileRead(session, input)
}

export async function appleProfileCreate(
  session: BrowserBridgeSession,
  input: BrowserBridgeInput,
) {
  await navigateAppleProfilePortal(
    session,
    '/account/resources/profiles/add',
    input.teamId,
  )
  const download = waitForAppleProfileDownload(session.tabId)
  await extensionChrome.scripting.executeScript({
    args: [
      input.bundleIdentifier,
      input.certificateLabel,
      input.profileName,
      input.teamId,
    ],
    target: { tabId: session.tabId },
    func: async (
      bundleIdentifier: string,
      certificateLabel: string,
      profileName: string,
      expectedTeamId: string,
    ) => {
      const visible = (element: Element) =>
        element instanceof HTMLElement &&
        element.getClientRects().length > 0 &&
        !element.hasAttribute('disabled')
      const waitUnique = async <Result extends HTMLElement>(
        read: () => Iterable<Result>,
      ): Promise<Result> => {
        const deadline = Date.now() + 15_000
        while (Date.now() < deadline) {
          const matches = [...read()].filter(visible)
          if (matches.length === 1) {
            return matches[0]!
          }
          await new Promise(resolve => setTimeout(resolve, 200))
        }
        throw new Error('APPLE_PROFILE_EXACT_CONTROL_MISSING')
      }
      const byLabel = (selector: string, label: string) => () =>
        [...document.querySelectorAll<HTMLElement>(selector)].filter(
          element => {
            const text =
              (element instanceof HTMLInputElement
                ? element.labels?.[0]?.textContent
                : undefined) ||
              element.textContent ||
              ''
            return text.trim() === label
          },
        )
      const button = (label: string) =>
        waitUnique(byLabel('button,a,[download]', label))
      const renderedTeamId =
        / - (?<teamId>[0-9A-Z]{10})\b/.exec(document.body?.innerText || '')
          ?.groups?.['teamId'] || ''
      if (renderedTeamId !== expectedTeamId) {
        throw new Error('APPLE_PROFILE_TEAM_MISMATCH')
      }
      ;(
        await waitUnique(byLabel('input[type="radio"]', 'Developer ID'))
      ).click()
      ;(await button('Continue')).click()
      const appId = await waitUnique(() =>
        [...document.querySelectorAll<HTMLSelectElement>('select')].filter(
          select =>
            [...select.options].some(
              option => option.textContent?.trim() === bundleIdentifier,
            ),
        ),
      )
      const appOption = [...appId.options].find(
        option => option.textContent?.trim() === bundleIdentifier,
      )
      if (!appOption) {
        throw new Error('APPLE_PROFILE_APP_ID_OPTION_MISSING')
      }
      appId.value = appOption.value
      appId.dispatchEvent(new Event('change', { bubbles: true }))
      ;(await button('Continue')).click()
      ;(
        await waitUnique(() =>
          [
            ...document.querySelectorAll<HTMLInputElement>(
              'input[type="radio"]',
            ),
          ].filter(radio =>
            (radio.labels?.[0]?.textContent || '').includes(certificateLabel),
          ),
        )
      ).click()
      ;(await button('Continue')).click()
      const name = await waitUnique(() =>
        [
          ...document.querySelectorAll<HTMLInputElement>('input[type="text"]'),
        ].filter(field =>
          (field.labels?.[0]?.textContent || '').includes(
            'Provisioning Profile Name',
          ),
        ),
      )
      name.value = profileName
      name.dispatchEvent(new Event('input', { bubbles: true }))
      ;(await button('Generate')).click()
      ;(await button('Download')).click()
    },
  })
  const downloaded = await download
  const reread = await appleProfileRead(session, input)
  return {
    __proto__: null,
    bytes: downloaded.bytes,
    downloadPath: downloaded.downloadPath,
    state: reread.state,
    tabId: downloaded.tabId,
    teamId: reread.teamId,
  }
}
