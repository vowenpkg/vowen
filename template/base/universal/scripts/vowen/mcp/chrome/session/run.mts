#!/usr/bin/env node

import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { joinAnd } from '@fleet/lib-stable/arrays/join'
import { isWin32 } from '@fleet/lib-stable/constants/platform'
import { whichSync } from '@fleet/lib-stable/exe/path/which'
import { httpJson } from '@fleet/lib-stable/http-request'
import { normalizePath } from '@fleet/lib-stable/paths/normalize'
import { spawn } from '@fleet/lib-stable/process/spawn/child'
import { chromium } from 'playwright-core'

import {
  CONFIG_KEEL_PLAYWRIGHT_DIR,
  MCP_BROWSER_OUTPUT_DIR,
  nodeModulesBinPath,
  ONEPASSWORD_CHROME_EXTENSION_DIR,
  KEEL_CHROME_PROFILE_DIR,
} from '../../../paths.mts'
import { isMainModule } from '../../../process/is-main-module.mts'
import { runMain } from '../../../process/main/run.mts'
import {
  getScriptLogger,
  scriptStdio,
} from '../../../process/script-output.mts'
import { envWithNodeOnPath } from '../../util.mts'
import {
  browserSessionInventory,
  formatBrowserSessionInventory,
  parseBrowserSessionServiceWorkers,
} from './inventory.mts'
import { BROWSER_BRIDGE_EXTENSION_ID } from '../../../ai/browser/bridge/policy.mts'

import type { Browser, BrowserContext } from 'playwright-core'
import type { Page } from 'playwright-core'
import type { ScriptMeta } from '../../../process/main/run.mts'

export const ONEPASSWORD_CHROME_EXTENSION_ID =
  'aeblfdkhhhdcdjpifhhbdiojplfjncoa'
export const GOOGLE_DOCS_OFFLINE_CHROME_EXTENSION_ID =
  'ghbmnnjooekpmoecnnnilnnbdlolhkhi'

export const BROWSER_SESSION_REMOTE_DEBUGGING_ADDRESS = '127.0.0.1'
const BROWSER_SESSION_CDP_CALL_TIMEOUT_MS = 5000

export function browserSessionLaunchArgs(config: unknown): string[] {
  const browser =
    typeof config === 'object' && config !== null
      ? Reflect.get(config, 'browser')
      : undefined
  const launchOptions =
    typeof browser === 'object' && browser !== null
      ? Reflect.get(browser, 'launchOptions')
      : undefined
  const args =
    typeof launchOptions === 'object' && launchOptions !== null
      ? Reflect.get(launchOptions, 'args')
      : undefined
  if (
    !Array.isArray(args) ||
    !args.every(argument => typeof argument === 'string')
  ) {
    throw new Error(
      'WebMCP launch arguments are missing. Where: keel Playwright MCP config. Saw: no browser.launchOptions.args list; wanted --enable-features=WebMCP. Fix: add the feature flag to .config/vowen/playwright/mcp-config.json.',
    )
  }
  const webMcpArgs = args.filter(
    argument => argument === '--enable-features=WebMCP',
  )
  if (webMcpArgs.length === 0) {
    throw new Error(
      'WebMCP launch arguments are missing. Where: keel Playwright MCP config. Saw: no --enable-features=WebMCP argument; wanted the shared WebMCP feature flag. Fix: add the feature flag to .config/vowen/playwright/mcp-config.json.',
    )
  }
  return [webMcpArgs[0]!]
}

async function readBrowserSessionLaunchArgs(): Promise<string[]> {
  const configPath = path.join(CONFIG_KEEL_PLAYWRIGHT_DIR, 'mcp-config.json')
  const config = JSON.parse(await readFile(configPath, 'utf8')) as unknown
  return browserSessionLaunchArgs(config)
}

export async function verifyBrowserSessionExtensions(
  context: BrowserContext,
): Promise<string[]> {
  const expected = [ONEPASSWORD_CHROME_EXTENSION_ID]
  const browser = context.browser()
  if (!browser) {
    throw new Error(
      'Browser extension verification is unavailable. Where: persistent Chrome session. Saw: no connected browser handle; wanted a DevTools extension list. Fix: relaunch pnpm run chrome:session --login.',
    )
  }
  const client = await browser.newBrowserCDPSession()
  let enabled: string[] = []
  try {
    const { extensions } = await client.send('Extensions.getExtensions')
    const unavailable = expected.filter(
      extensionId =>
        !extensions.some(item => item.id === extensionId && item.enabled),
    )
    if (unavailable.length > 0) {
      throw new Error(
        `Required Chrome extensions are missing or disabled. Where: keel profile. Saw: ${joinAnd(unavailable)}; wanted 1Password enabled. Fix: install 1Password in Chrome, then run pnpm run chrome:session --login.`,
      )
    }
    enabled = extensions
      .filter(extension => extension.enabled)
      .map(extension => extension.id)
  } finally {
    await client.detach()
  }
  return enabled
}

export async function setBrowserSessionExtensionEnabled(
  context: BrowserContext,
  extensionId: string,
  action: 'enable' | 'disable',
): Promise<void> {
  const shouldEnable = action === 'enable'
  const page = await context.newPage()
  try {
    await page.goto('chrome://extensions/', { waitUntil: 'domcontentloaded' })
    const toggled = await page.evaluate(
      ({ id, enabled }) => {
        const roots: Array<Document | ShadowRoot> = [document]
        const items: Element[] = []
        while (roots.length > 0) {
          const root = roots.pop()!
          for (const element of root.querySelectorAll('*')) {
            if (element.tagName === 'EXTENSIONS-ITEM') {
              items.push(element)
            }
            if (element.shadowRoot) {
              roots.push(element.shadowRoot)
            }
          }
        }
        const item = items.find(candidate => {
          const data = Reflect.get(candidate, 'data') as
            | { id?: string | undefined; state?: number | undefined }
            | undefined
          return data?.id === id
        })
        if (!item) {
          return false
        }
        const data = Reflect.get(item, 'data') as
          | { state?: number | undefined }
          | undefined
        if (data?.state === Number(enabled)) {
          return true
        }
        const nestedRoots: Array<Element | ShadowRoot> = [item]
        while (nestedRoots.length > 0) {
          const root = nestedRoots.pop()!
          for (const element of root.querySelectorAll('*')) {
            if (element.tagName === 'CR-TOGGLE') {
              const checked = Reflect.get(element, 'checked')
              if (checked !== enabled) {
                element.dispatchEvent(
                  new MouseEvent('click', { bubbles: true }),
                )
              }
              return true
            }
            if (element.shadowRoot) {
              nestedRoots.push(element.shadowRoot)
            }
          }
        }
        return false
      },
      { id: extensionId, enabled: shouldEnable },
    )
    if (!toggled) {
      throw new Error(
        `Chrome cannot ${action} the extension. Where: chrome://extensions. Saw: no toggle for ${extensionId}; wanted the requested state in the keel profile. Fix: inspect Chrome policy and rerun pnpm run chrome:session.`,
      )
    }
    await page.waitForTimeout(500)
  } finally {
    await page.close()
  }
}

export async function enableBrowserSessionExtension(
  context: BrowserContext,
  extensionId: string,
): Promise<void> {
  await setBrowserSessionExtensionEnabled(context, extensionId, 'enable')
}

export async function disableBrowserSessionExtension(
  context: BrowserContext,
  extensionId: string,
): Promise<void> {
  await setBrowserSessionExtensionEnabled(context, extensionId, 'disable')
}

export async function disableUnneededBrowserSessionExtensions(
  context: BrowserContext,
): Promise<void> {
  const browser = context.browser()
  if (!browser) {
    throw new Error(
      'Browser extension inspection is unavailable. Where: keel profile. Saw: no connected browser; wanted the active extension list. Fix: relaunch pnpm run chrome:session.',
    )
  }
  const client = await browser.newBrowserCDPSession()
  let shouldDisable = false
  try {
    const { extensions } = await client.send('Extensions.getExtensions')
    shouldDisable = extensions.some(
      extension =>
        extension.id === GOOGLE_DOCS_OFFLINE_CHROME_EXTENSION_ID &&
        extension.enabled,
    )
  } finally {
    await client.detach()
  }
  if (!shouldDisable) {
    return
  }
  await disableBrowserSessionExtension(
    context,
    GOOGLE_DOCS_OFFLINE_CHROME_EXTENSION_ID,
  )
  const verification = await browser.newBrowserCDPSession()
  try {
    const { extensions } = await verification.send('Extensions.getExtensions')
    if (
      extensions.some(
        extension =>
          extension.id === GOOGLE_DOCS_OFFLINE_CHROME_EXTENSION_ID &&
          extension.enabled,
      )
    ) {
      throw new Error(
        'Chrome kept Google Docs Offline enabled. Where: keel profile. Saw: the extension remains active; wanted it disabled. Fix: inspect Chrome policy for this profile.',
      )
    }
  } finally {
    await verification.detach()
  }
}

export async function installBrowserSessionExtensions(
  context: BrowserContext,
): Promise<void> {
  if (typeof ONEPASSWORD_CHROME_EXTENSION_DIR !== 'string') {
    throw new Error(
      '1Password Chrome extension is not installed. Where: local Chrome profile. Saw: no unpacked extension directory; wanted the official extension files. Fix: install 1Password in Chrome, then retry.',
    )
  }
  const browser = context.browser()
  if (!browser) {
    throw new Error(
      'Browser extension installation is unavailable. Where: persistent Chrome session. Saw: no connected browser handle; wanted a DevTools installation route. Fix: relaunch pnpm run chrome:session --login.',
    )
  }
  const extensions = [
    {
      id: ONEPASSWORD_CHROME_EXTENSION_ID,
      path: ONEPASSWORD_CHROME_EXTENSION_DIR,
    },
  ]
  const client = await browser.newBrowserCDPSession()
  try {
    let installed = (await client.send('Extensions.getExtensions')).extensions
    for (let index = 0, { length } = extensions; index < length; index += 1) {
      const expected = extensions[index]!
      const existing = installed.find(extension => extension.id === expected.id)
      if (existing?.enabled) {
        continue
      }
      if (existing) {
        await enableBrowserSessionExtension(context, expected.id)
        installed = (await client.send('Extensions.getExtensions')).extensions
        if (
          installed.some(
            extension => extension.id === expected.id && extension.enabled,
          )
        ) {
          continue
        }
      }
      const result = await client.send('Extensions.loadUnpacked', {
        path: expected.path,
      })
      if (result.id !== expected.id) {
        throw new Error(
          `Browser loaded the wrong extension. Where: ${expected.path}. Saw: ${result.id}; wanted ${expected.id}. Fix: check the extension source folder and retry.`,
        )
      }
      installed = (await client.send('Extensions.getExtensions')).extensions
    }
  } finally {
    await client.detach()
  }
}

function browserSessionConfigPath(): string {
  return path.join(
    KEEL_CHROME_PROFILE_DIR,
    'playwright-mcp-config.json',
  )
}

async function writeBrowserSessionConfig(cdpEndpoint: string): Promise<string> {
  await mkdir(KEEL_CHROME_PROFILE_DIR, { recursive: true })
  const configPath = browserSessionConfigPath()
  await writeFile(
    configPath,
    JSON.stringify(
      {
        browser: {
          browserName: 'chromium',
          cdpEndpoint,
        },
        outputDir: MCP_BROWSER_OUTPUT_DIR,
      },
      null,
      2,
    ),
    { mode: 0o600 },
  )
  return configPath
}

function chromeExecutablePath(): string {
  const platformCandidates =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          path.join(
            os.homedir(),
            'Applications',
            'Google Chrome.app',
            'Contents',
            'MacOS',
            'Google Chrome',
          ),
        ]
      : isWin32()
        ? [
            path.join(
              os.homedir(),
              'AppData',
              'Local',
              'Google',
              'Chrome',
              'Application',
              'chrome.exe',
            ),
          ]
        : []
  for (
    let index = 0, { length } = platformCandidates;
    index < length;
    index += 1
  ) {
    const candidate = platformCandidates[index]!
    if (existsSync(candidate)) {
      return candidate
    }
  }
  const pathCandidates = isWin32()
    ? ['chrome.exe']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']
  for (let index = 0, { length } = pathCandidates; index < length; index += 1) {
    const candidate = whichSync(pathCandidates[index]!, { nothrow: true })
    if (typeof candidate === 'string') {
      return candidate
    }
  }
  throw new Error(
    'Google Chrome is unavailable. Where: PATH and standard application locations. Saw: no Chrome executable; wanted the keel browser. Fix: install Google Chrome and retry.',
  )
}

function browserSessionDevToolsActivePortPath(): string {
  return path.join(KEEL_CHROME_PROFILE_DIR, 'DevToolsActivePort')
}

export interface BrowserSessionDevToolsActivePort {
  port: number
  webKeelPath: string
}

export class BrowserSessionPageError extends Error {
  code: string

  constructor(code: string) {
    super(code)
    this.name = 'BrowserSessionPageError'
    this.code = code
  }
}

export function parseBrowserSessionDevToolsActivePort(
  value: string,
): BrowserSessionDevToolsActivePort | undefined {
  const lines = value.split(/\r?\n/u)
  const portValue = lines[0]
  const webKeelPath = lines[1]
  if (
    !portValue ||
    !/^\d{1,5}$/u.test(portValue) ||
    !webKeelPath ||
    !/^\/devtools\/browser\/[\da-f-]{1,64}$/iu.test(
      normalizePath(webKeelPath),
    ) ||
    lines.slice(2).some(line => line.length > 0)
  ) {
    return undefined
  }
  const port = Number(portValue)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    return undefined
  }
  return { port, webKeelPath }
}

export function isBrowserSessionWebKeelEndpoint(
  value: unknown,
  expected: BrowserSessionDevToolsActivePort,
): value is string {
  if (typeof value !== 'string') {
    return false
  }
  try {
    const endpoint = new URL(value)
    return (
      endpoint.protocol === 'ws:' &&
      endpoint.hostname === BROWSER_SESSION_REMOTE_DEBUGGING_ADDRESS &&
      Number(endpoint.port) === expected.port &&
      endpoint.pathname === expected.webKeelPath &&
      endpoint.username.length === 0 &&
      endpoint.password.length === 0 &&
      endpoint.search.length === 0 &&
      endpoint.hash.length === 0
    )
  } catch {
    return false
  }
}

function browserSessionSingletonLockPath(): string {
  return path.join(KEEL_CHROME_PROFILE_DIR, 'SingletonLock')
}

async function activeBrowserSessionEndpoint(): Promise<string | undefined> {
  try {
    return await existingBrowserSessionEndpoint()
  } catch {
    return undefined
  }
}

export async function existingBrowserSessionEndpoint(): Promise<string> {
  let content: string
  try {
    content = await readFile(browserSessionDevToolsActivePortPath(), 'utf8')
  } catch {
    throw new BrowserSessionPageError('CHROME_NOT_RUNNING')
  }
  const activePort = parseBrowserSessionDevToolsActivePort(content)
  if (!activePort) {
    throw new BrowserSessionPageError('CHROME_AUTOMATION_UNAVAILABLE')
  }
  const endpoint = `http://${BROWSER_SESSION_REMOTE_DEBUGGING_ADDRESS}:${activePort.port}`
  try {
    const version = await httpJson<{
      webKeelDebuggerUrl?: string | undefined
    }>(`${endpoint}/json/version`, { timeout: 1000 })
    if (
      !isBrowserSessionWebKeelEndpoint(
        version.webKeelDebuggerUrl,
        activePort,
      )
    ) {
      throw new BrowserSessionPageError('CHROME_AUTOMATION_UNAVAILABLE')
    }
  } catch (error) {
    if (error instanceof BrowserSessionPageError) {
      throw error
    }
    throw new BrowserSessionPageError('CHROME_NOT_RUNNING')
  }
  return endpoint
}

export async function withExistingBrowserSessionPage<Result>(
  url: string,
  action: (
    evaluate: (expression: string) => Promise<unknown>,
  ) => Promise<Result>,
  dependencies: {
    endpoint?: (() => Promise<string>) | undefined
    connect?: ((endpoint: string) => Promise<Browser>) | undefined
  } = {},
): Promise<Result> {
  const endpoint = await (
    dependencies.endpoint ?? existingBrowserSessionEndpoint
  )()
  const browser = await (
    dependencies.connect ??
    (value => chromium.connectOverCDP(value, { noDefaults: true }))
  )(endpoint)
  try {
    const pages = browser
      .contexts()
      .flatMap(context => context.pages())
      .filter(page => page.url() === url)
    if (pages.length === 0) {
      throw new BrowserSessionPageError('EXTENSIONS_PAGE_NOT_OPEN')
    }
    if (pages.length !== 1) {
      throw new BrowserSessionPageError('CHROME_EXTENSIONS_PAGE_AMBIGUOUS')
    }
    const page: Page = pages[0]!
    const client = await page.context().newCDPSession(page)
    try {
      return await action(async expression => {
        const response = await client.send('Runtime.evaluate', {
          awaitPromise: true,
          expression,
          returnByValue: true,
          timeout: BROWSER_SESSION_CDP_CALL_TIMEOUT_MS,
        })
        if (response.exceptionDetails) {
          throw new BrowserSessionPageError('CHROME_AUTOMATION_UNAVAILABLE')
        }
        return response.result?.value
      })
    } finally {
      await client.detach()
    }
  } finally {
    await browser.close()
  }
}

async function launchBrowserSessionChrome(headless: boolean): Promise<void> {
  await mkdir(KEEL_CHROME_PROFILE_DIR, { recursive: true })
  const executable = chromeExecutablePath()
  const args = [
    `--user-data-dir=${KEEL_CHROME_PROFILE_DIR}`,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--disable-sync',
    ...(await readBrowserSessionLaunchArgs()),
  ]
  if (headless) {
    args.push('--headless=new')
  }
  const launch = spawn(executable, args, {
    detached: true,
    stdio: 'ignore',
    throws: false,
  })
  launch.catch(() => undefined)
  launch.process.unref()
}

export async function browserSessionEndpoint(
  headless: boolean,
): Promise<string> {
  await mkdir(KEEL_CHROME_PROFILE_DIR, { recursive: true })
  let endpoint = await activeBrowserSessionEndpoint()
  if (!endpoint) {
    if (!isWin32() && existsSync(browserSessionSingletonLockPath())) {
      throw new Error(
        'Chrome owns the keel profile without a reachable DevTools endpoint. Where: browser session startup. Saw: the Chrome profile lock; wanted an idle profile. Fix: reconnect to the existing Chrome session or close its owning process, then retry.',
      )
    }
    await launchBrowserSessionChrome(headless)
  } else if (!headless) {
    const version = await httpJson<{
      Browser?: string | undefined
      'User-Agent'?: string | undefined
    }>(`${endpoint}/json/version`, { timeout: 1000 })
    if (
      version.Browser?.includes('Headless') ||
      version['User-Agent']?.includes('HeadlessChrome')
    ) {
      throw new Error(
        'The keel profile already has an active headless Chrome session. Where: visible browser session startup. Saw: an active headless DevTools endpoint; wanted a visible sign-in window. Fix: keep using the active session or stop it before opening a visible window.',
      )
    }
  }
  for (let attempt = 0; attempt < 60; attempt += 1) {
    endpoint = await activeBrowserSessionEndpoint()
    if (endpoint) {
      return endpoint
    }
    await new Promise(resolve => setTimeout(resolve, 500))
  }
  throw new Error(
    'Google Chrome did not open its local DevTools endpoint. Where: keel profile. Saw: no DevToolsActivePort; wanted a local-only CDP connection. Fix: close Chrome using this profile and rerun pnpm run chrome:session.',
  )
}

async function browserSessionBrowserContext(
  headless: boolean,
): Promise<{ browser: Browser; context: BrowserContext; endpoint: string }> {
  const endpoint = await browserSessionEndpoint(headless)
  const browser = await chromium.connectOverCDP(endpoint, { noDefaults: true })
  const context = browser.contexts()[0]
  if (!context) {
    throw new Error(
      'Chrome has no default profile context. Where: keel DevTools endpoint. Saw: no contexts; wanted the persistent user profile. Fix: close this Chrome process and rerun pnpm run chrome:session.',
    )
  }
  await disableUnneededBrowserSessionExtensions(context)
  if (headless) {
    await installBrowserSessionExtensions(context)
    await verifyBrowserSessionExtensions(context)
  }
  return { browser, context, endpoint }
}

export async function browserSessionMcpArgs(
  endpoint: string,
): Promise<string[]> {
  return ['--config', await writeBrowserSessionConfig(endpoint)]
}

export async function runBrowserSessionLogin(): Promise<number> {
  const session = await browserSessionBrowserContext(false)
  const { context } = session
  if (context.pages().length === 0) {
    await context.newPage()
  }
  await new Promise<void>(resolve => {
    process.once('SIGINT', resolve)
    process.once('SIGTERM', resolve)
  })
  if (!session.browser.isConnected()) {
    throw new Error(
      'Keel Chrome disconnected. Where: active Chrome session. Saw: the DevTools connection closed; wanted Chrome to stay available. Fix: rerun pnpm run chrome:session --login.',
    )
  }
  return 0
}

export async function inspectBrowserSession(): Promise<{
  exitCode: number
  data: ReturnType<typeof browserSessionInventory>
}> {
  const endpoint = await activeBrowserSessionEndpoint()
  const targets = endpoint
    ? await httpJson(`${endpoint}/json/list`, { timeout: 1000 })
    : undefined
  const data = endpoint
    ? browserSessionInventory({
        profileOpen: true,
        targets,
        serviceWorkers: parseBrowserSessionServiceWorkers(
          targets,
          BROWSER_BRIDGE_EXTENSION_ID,
        ),
      })
    : browserSessionInventory({
        profileOpen: existsSync(browserSessionSingletonLockPath()),
      })
  if (!process.argv.includes('--json')) {
    getScriptLogger().log(formatBrowserSessionInventory(data))
  }
  return { exitCode: 0, data }
}

export async function main(): Promise<
  number | Awaited<ReturnType<typeof inspectBrowserSession>>
> {
  const args = process.argv.slice(2)
  const login = args.includes('--login')
  const inspect = args.includes('--inspect')
  const unsupported = args.filter(
    argument =>
      argument !== '--inspect' &&
      argument !== '--json' &&
      argument !== '--login',
  )
  const duplicateLogin =
    args.filter(argument => argument === '--login').length > 1
  const duplicateInspect =
    args.filter(argument => argument === '--inspect').length > 1
  if (
    unsupported.length > 0 ||
    duplicateLogin ||
    duplicateInspect ||
    (login && inspect)
  ) {
    const optionDescription =
      unsupported.length > 0
        ? joinAnd(unsupported)
        : duplicateLogin
          ? 'duplicate --login'
          : duplicateInspect
            ? 'duplicate --inspect'
            : '--login and --inspect'
    throw new Error(
      `Unsupported Chrome session option. Where: ${optionDescription}; wanted the default session, one --login, or one --inspect. Fix: run pnpm run chrome:session, pnpm run chrome:session --login, or pnpm run chrome:session --inspect.`,
    )
  }
  if (inspect) {
    return await inspectBrowserSession()
  }
  if (login) {
    return await runBrowserSessionLogin()
  }
  const session = await browserSessionBrowserContext(true)
  const serverArgs = await browserSessionMcpArgs(session.endpoint)
  const result = await spawn(nodeModulesBinPath('playwright-mcp'), serverArgs, {
    env: envWithNodeOnPath(),
    stdio: scriptStdio('inherit'),
    throws: false,
  })
  if (!session.browser.isConnected()) {
    throw new Error(
      'Keel Chrome disconnected. Where: MCP session. Saw: the DevTools connection closed; wanted Chrome to stay available. Fix: rerun pnpm run chrome:session.',
    )
  }
  return typeof result.code === 'number' ? result.code : 0
}

const SCRIPT_META: ScriptMeta = {
  describe: 'run the persistent keel Chrome session MCP',
  help: 'Usage: pnpm run chrome:session [--login | --inspect] [--json]\nThe keel-chrome-session MCP starts the persistent profile automatically. Use --login to open the same profile in visible Chrome for attended sign-in. Use --inspect to list all open pages in every window of that profile. Other Chrome profiles are not included.',
  json: 'result',
}

if (isMainModule(import.meta.url)) {
  runMain(() => main(), SCRIPT_META)
}
