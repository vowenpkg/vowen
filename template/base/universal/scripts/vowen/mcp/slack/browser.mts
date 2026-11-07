/**
 * @file Reads Slack in the connected Chrome profile and leaves sign-in visible.
 */

import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { readFile } from 'node:fs/promises'

import { isPlainObject } from '@fleet/lib-stable/objects/predicates'
import { errorMessage } from '@fleet/lib-stable/errors/message'
import { httpJson } from '@fleet/lib-stable/http-request'

import {
  nodeModulesBinPath,
  REPO_ROOT,
  KEEL_BROWSER_DEVTOOLS_ACTIVE_PORT_PATH,
} from '../../paths.mts'
import { chromeDevtoolsMcpArgs } from '../chrome/devtools/run.mts'
import { envWithNodeOnPath } from '../util.mts'
import { parseSlackArgumentsRef } from './format.mts'
import { slackChannelIdIsValid } from './validation.mts'
import { SlackSignInRequiredError } from './browser/errors.mts'
export { SlackSignInRequiredError } from './browser/errors.mts'

import type { CallToolResult } from '@modelcontextprotocol/client'
import type { SlackRef } from './format.mts'

const SLACK_APP_ORIGIN = 'https://app.slack.com'
const SLACK_WORKSPACE_ID = 'T018LBF5H0S'
const SLACK_WORKSPACE_URL = `${SLACK_APP_ORIGIN}/client/${SLACK_WORKSPACE_ID}`
const SLACK_MAX_BROWSER_READ_CHARS = 48_000
const SLACK_SIGN_IN_WAIT_MS = 120_000
const SLACK_PAGE_LOAD_WAIT_MS = 30_000
const SLACK_POLL_INTERVAL_MS = 500
const CHROME_DEVTOOLS_TIMEOUT_MS = 10_000

export interface SlackBrowserReadRequest {
  readonly args: Record<string, unknown>
  readonly name: 'read_channel' | 'read_thread'
  readonly signal?: AbortSignal | undefined
}

interface SlackPageState {
  readonly readyState: string
  readonly text: string
  readonly url: string
}

interface SlackBrowserPage {
  readonly id: number
  readonly url: string
}

export interface SlackBrowserTargetUrlOptions {
  readonly reference?: SlackRef | undefined
  readonly workspaceId?: string | undefined
}

export interface SlackBrowserWorkspaceOptions {
  readonly workspaceId?: string | undefined
}

export function slackBrowserTargetUrl(
  name: string,
  args: Record<string, unknown>,
  options: SlackBrowserTargetUrlOptions = {},
): string {
  const { reference, workspaceId = SLACK_WORKSPACE_ID } = options
  const url = new URL(`${SLACK_APP_ORIGIN}/client/${workspaceId}`)
  if (name === 'read_thread') {
    const ref = reference ?? parseSlackArgumentsRef(args)
    if (!ref) {
      throw new Error(
        'A Slack thread permalink or channel and timestamp is required',
      )
    }
    url.pathname += `/${ref.channel}`
    url.searchParams.set('thread_ts', ref.ts)
    return url.href
  }
  if (name === 'read_channel') {
    const channel = args['channel']
    if (!slackChannelIdIsValid(channel)) {
      throw new Error('A valid Slack channel ID is required')
    }
    url.pathname += `/${channel}`
    return url.href
  }
  throw new Error(`Slack browser read is unsupported: ${name}`)
}

export function slackBrowserPageNeedsSignIn(state: SlackPageState): boolean {
  let url: URL
  try {
    url = new URL(state.url)
  } catch {
    return true
  }
  const firstPathSegment = url.pathname.split('/').filter(Boolean)[0]
  const loginRoute = ['auth', 'login', 'sign-in', 'signin'].includes(
    firstPathSegment ?? '',
  )
  const pageText = state.text.toLowerCase()
  const signInPrompt = [
    'continue with email',
    'continue with google',
    'enter your email',
    'sign in to slack',
  ].some(prompt => pageText.includes(prompt))
  return url.origin !== SLACK_APP_ORIGIN || loginRoute || signInPrompt
}

export function slackBrowserPageIsWorkspaceReady(
  state: SlackPageState,
  options: SlackBrowserWorkspaceOptions = {},
): boolean {
  const { workspaceId = SLACK_WORKSPACE_ID } = options
  if (slackBrowserPageNeedsSignIn(state) || state.readyState !== 'complete') {
    return false
  }
  try {
    const url = new URL(state.url)
    return (
      url.origin === SLACK_APP_ORIGIN &&
      url.pathname.split('/')[1] === 'client' &&
      url.pathname.split('/')[2] === workspaceId &&
      state.text.trim().length > 0
    )
  } catch {
    return false
  }
}

export function slackBrowserWorkspaceId(
  state: SlackPageState | undefined,
): string | undefined {
  if (!state) {
    return undefined
  }
  try {
    const url = new URL(state.url)
    const { 0: route, 1: workspaceId } = url.pathname.split('/').filter(Boolean)
    return url.origin === SLACK_APP_ORIGIN &&
      route === 'client' &&
      /^(?:E|T)[A-Z0-9]+$/u.test(workspaceId ?? '')
      ? workspaceId
      : undefined
  } catch {
    return undefined
  }
}

function mcpText(result: CallToolResult): string {
  return result.content
    .filter(
      (item): item is { readonly type: 'text'; readonly text: string } =>
        item.type === 'text',
    )
    .map(item => item.text)
    .join('\n')
}

function assertMcpToolSuccess(result: CallToolResult, name: string): string {
  const text = mcpText(result)
  if (result.isError) {
    throw new Error(`Chrome DevTools ${name} failed: ${text}`)
  }
  return text
}

function parseSlackBrowserPages(text: string): SlackBrowserPage[] {
  const pages: SlackBrowserPage[] = []
  const lines = text.split(/\r?\n/u)
  for (let index = 0, { length } = lines; index < length; index += 1) {
    const line = lines[index]!
    // Captures the page id and its trailing absolute URL from Chrome's list.
    const match = /^(\d+):.*\((https?:\/\/[^)]+)\)/u.exec(line)
    if (!match) {
      continue
    }
    try {
      const url = new URL(match[2]!)
      if (url.origin === SLACK_APP_ORIGIN) {
        pages.push({ id: Number(match[1]), url: url.href })
      }
    } catch {
      continue
    }
  }
  return pages
}

function parseEvaluatedState(text: string): SlackPageState | undefined {
  const match = /```json\s*([\s\S]*?)\s*```/u.exec(text)
  if (!match) {
    return undefined
  }
  let value: unknown
  try {
    value = JSON.parse(match[1]!) as unknown
  } catch {
    return undefined
  }
  if (
    !isPlainObject(value) ||
    typeof value['readyState'] !== 'string' ||
    typeof value['text'] !== 'string' ||
    typeof value['url'] !== 'string'
  ) {
    return undefined
  }
  return {
    readyState: value['readyState'],
    text: value['text'],
    url: value['url'],
  }
}

function waitForPoll(signal?: AbortSignal | undefined): Promise<void> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(resolve, SLACK_POLL_INTERVAL_MS)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timeout)
        reject(signal.reason)
      },
      { once: true },
    )
  })
}

async function callBrowserTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal | undefined,
): Promise<string> {
  signal?.throwIfAborted()
  const result = await client.callTool(
    { arguments: args, name },
    {
      timeout: CHROME_DEVTOOLS_TIMEOUT_MS,
      ...(signal === undefined ? {} : { signal }),
    },
  )
  return assertMcpToolSuccess(result, name)
}

export async function socketKeelBrowserDevToolsEndpoint(): Promise<string> {
  const content = await readFile(
    KEEL_BROWSER_DEVTOOLS_ACTIVE_PORT_PATH,
    'utf8',
  )
  const port = Number(content.split(/\r?\n/u)[0])
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error('Keel Chrome has no valid DevTools port')
  }
  const endpoint = `http://127.0.0.1:${port}`
  await httpJson(`${endpoint}/json/version`, { timeout: 1000 })
  return endpoint
}

async function currentSlackPageState(
  client: Client,
  pageId: number,
  signal?: AbortSignal | undefined,
): Promise<SlackPageState | undefined> {
  const text = await callBrowserTool(
    client,
    'evaluate_script',
    {
      function:
        "() => ({url: location.href, text: document.body?.innerText ?? '', readyState: document.readyState})",
      pageId,
      waitForStableDom: false,
    },
    signal,
  )
  return parseEvaluatedState(text)
}

async function slackBrowserPageId(
  client: Client,
  signal?: AbortSignal | undefined,
): Promise<number> {
  const pages = parseSlackBrowserPages(
    await callBrowserTool(client, 'list_pages', {}, signal),
  )
  if (pages[0]) {
    return pages[0].id
  }
  await callBrowserTool(
    client,
    'new_page',
    { url: SLACK_WORKSPACE_URL, background: false },
    signal,
  )
  const openedPages = parseSlackBrowserPages(
    await callBrowserTool(client, 'list_pages', {}, signal),
  )
  if (!openedPages[0]) {
    throw new Error('Slack could not open in the connected Chrome session')
  }
  return openedPages[0].id
}

async function selectSlackPage(
  client: Client,
  pageId: number,
  options?: { readonly bringToFront?: boolean | undefined } | undefined,
  signal?: AbortSignal | undefined,
): Promise<void> {
  const { bringToFront = false } = { __proto__: null, ...options } as {
    bringToFront?: boolean | undefined
  }
  await callBrowserTool(client, 'select_page', { bringToFront, pageId }, signal)
}

async function navigateSlackPage(
  client: Client,
  pageId: number,
  url: string,
  signal?: AbortSignal | undefined,
): Promise<void> {
  await callBrowserTool(
    client,
    'navigate_page',
    { pageId, type: 'url', url },
    signal,
  )
}

async function waitForSlackWorkspace(
  client: Client,
  pageId: number,
  workspaceId: string,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<SlackPageState> {
  const opts = { __proto__: null, ...options } as typeof options
  const expiresAt = Date.now() + SLACK_SIGN_IN_WAIT_MS
  while (Date.now() < expiresAt) {
    opts?.signal?.throwIfAborted()
    const state = await currentSlackPageState(client, pageId, opts?.signal)
    if (state && slackBrowserPageIsWorkspaceReady(state, { workspaceId })) {
      return state
    }
    await waitForPoll(opts?.signal)
  }
  throw new SlackSignInRequiredError()
}

async function readSlackPageText(
  client: Client,
  pageId: number,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as typeof options
  const expiresAt = Date.now() + SLACK_PAGE_LOAD_WAIT_MS
  while (Date.now() < expiresAt) {
    opts?.signal?.throwIfAborted()
    const text = await callBrowserTool(
      client,
      'evaluate_script',
      {
        function:
          "() => (document.querySelector('[data-qa=thread-panel]') ?? document.querySelector('[data-qa=messages_view]') ?? document.querySelector('main') ?? document.body)?.innerText ?? ''",
        pageId,
        waitForStableDom: false,
      },
      opts?.signal,
    )
    const match = /```json\s*([\s\S]*?)\s*```/u.exec(text)
    if (match) {
      try {
        const value = JSON.parse(match[1]!) as unknown
        if (typeof value === 'string' && value.trim()) {
          return value.trim().slice(0, SLACK_MAX_BROWSER_READ_CHARS)
        }
      } catch {
        throw new Error('Slack returned unreadable page text')
      }
    }
    await waitForPoll(opts?.signal)
  }
  return ''
}

async function readSlackBrowserPage(
  client: Client,
  name: string,
  args: Record<string, unknown>,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as typeof options
  const pageId = await slackBrowserPageId(client, opts?.signal)
  const workspaceId = await ensureSlackBrowserWorkspace(client, pageId, opts)
  const text = await readSlackBrowserTarget(
    client,
    pageId,
    slackBrowserTargetUrl(name, args, { workspaceId }),
    workspaceId,
    opts,
  )
  if (!text) {
    throw new Error('Slack did not load the requested messages')
  }
  return text
}

async function ensureSlackBrowserWorkspace(
  client: Client,
  pageId: number,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as typeof options
  const before = await currentSlackPageState(client, pageId, opts?.signal)
  const workspaceId = slackBrowserWorkspaceId(before) ?? SLACK_WORKSPACE_ID
  if (!before || !slackBrowserPageIsWorkspaceReady(before, { workspaceId })) {
    await selectSlackPage(client, pageId, { bringToFront: true }, opts?.signal)
    await navigateSlackPage(
      client,
      pageId,
      `${SLACK_APP_ORIGIN}/client/${workspaceId}`,
      opts?.signal,
    )
    await waitForSlackWorkspace(client, pageId, workspaceId, opts)
  }
  return workspaceId
}

async function readSlackBrowserTarget(
  client: Client,
  pageId: number,
  targetUrl: string,
  workspaceId: string,
  options?: { readonly signal?: AbortSignal | undefined } | undefined,
): Promise<string> {
  const opts = { __proto__: null, ...options } as typeof options
  opts?.signal?.throwIfAborted()
  await navigateSlackPage(client, pageId, targetUrl, opts?.signal)
  let text = await readSlackPageText(client, pageId, opts)
  const state = await currentSlackPageState(client, pageId, opts?.signal)
  if (state && slackBrowserPageNeedsSignIn(state)) {
    await selectSlackPage(client, pageId, { bringToFront: true }, opts?.signal)
    await waitForSlackWorkspace(client, pageId, workspaceId, opts)
    await navigateSlackPage(client, pageId, targetUrl, opts?.signal)
    text = await readSlackPageText(client, pageId, opts)
  }
  return text
}

export async function readSlackThroughChromeDevTools(
  request: SlackBrowserReadRequest,
): Promise<string> {
  request.signal?.throwIfAborted()
  const environment = envWithNodeOnPath()
  const transport = new StdioClientTransport({
    args: chromeDevtoolsMcpArgs({
      browserUrl: await socketKeelBrowserDevToolsEndpoint(),
    }),
    command: nodeModulesBinPath('chrome-devtools-mcp'),
    cwd: REPO_ROOT,
    env: Object.fromEntries(
      Object.entries(environment).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
    stderr: 'ignore',
  })
  const client = new Client(
    { name: 'keel-slack-browser', version: '1.0.0' },
    { capabilities: {} },
  )
  try {
    await client.connect(transport)
    return await readSlackBrowserPage(
      client,
      request.name,
      request.args,
      request,
    )
  } catch (error) {
    request.signal?.throwIfAborted()
    if (error instanceof SlackSignInRequiredError) {
      throw error
    }
    throw new Error(`Slack browser read failed: ${errorMessage(error)}`, {
      cause: error,
    })
  } finally {
    await client.close()
  }
}
