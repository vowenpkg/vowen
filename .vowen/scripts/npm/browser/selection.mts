import crypto from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { getVowenAppStateDir } from '../../paths/runtime.mts'
import { safeDelete } from '../../fs/safe.mts'

export interface NpmBrowserSelection {
  account: string
  browserId: string
}

const NPM_BROWSER_SELECTION_PATH = path.join(
  getVowenAppStateDir('npm'),
  'npm-browser-selection.json',
)

function isSelection(value: unknown): value is NpmBrowserSelection {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record['browserId'] === 'string' &&
    isSelectionText(record['browserId']) &&
    typeof record['account'] === 'string' &&
    isSelectionText(record['account'])
  )
}

function isSelectionText(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 512 &&
    value.trim().length > 0 &&
    !/[\u0000-\u001f]/u.test(value)
  )
}

export async function readNpmBrowserSelection(
  options?:
    | {
        path?: string | undefined
      }
    | undefined,
): Promise<NpmBrowserSelection | undefined> {
  const opts = { __proto__: null, ...options } as typeof options
  try {
    const content = await readFile(
      opts?.path ?? NPM_BROWSER_SELECTION_PATH,
      'utf8',
    )
    if (content.length > 2048) {
      return undefined
    }
    const value: unknown = JSON.parse(content)
    return isSelection(value) ? value : undefined
  } catch {
    return undefined
  }
}

export async function writeNpmBrowserSelection(
  selection: NpmBrowserSelection,
  options?: { path?: string | undefined } | undefined,
): Promise<boolean> {
  const opts = { __proto__: null, ...options } as typeof options
  if (!isSelection(selection)) {
    return false
  }
  const target = opts?.path ?? NPM_BROWSER_SELECTION_PATH
  const directory = path.dirname(target)
  const temporary = path.join(
    directory,
    `.${path.basename(target)}.${crypto.randomUUID()}.tmp`,
  )
  try {
    await mkdir(directory, { mode: 0o700, recursive: true })
    await writeFile(temporary, `${JSON.stringify(selection)}\n`, {
      flag: 'wx',
      mode: 0o600,
    })
    await rename(temporary, target)
    return true
  } catch {
    await safeDelete(temporary).catch(() => undefined)
    return false
  }
}

export async function rememberVerifiedNpmBrowserSelection(config: {
  account: string | undefined
  browserAccount: string | undefined
  browserId: string | undefined
  browserTaskFinished: boolean
  browserTaskStarted: boolean
  path?: string | undefined
  verified: boolean
}): Promise<boolean> {
  if (
    !config.verified ||
    !config.browserTaskStarted ||
    !config.browserTaskFinished ||
    !config.browserId ||
    !config.account ||
    config.browserAccount !== config.account
  ) {
    return false
  }
  return writeNpmBrowserSelection(
    { browserId: config.browserId, account: config.account },
    { path: config.path },
  )
}

export async function resolveNpmBrowserSelection(
  options?:
    | { browserId?: string | undefined; path?: string | undefined }
    | undefined,
): Promise<{ browserId: string; account: string | undefined } | undefined> {
  const opts = { __proto__: null, ...options } as typeof options
  const saved = await readNpmBrowserSelection(opts)
  const explicitBrowserId = opts?.browserId
  if (explicitBrowserId !== undefined) {
    if (!isSelectionText(explicitBrowserId)) {
      return undefined
    }
    return {
      browserId: explicitBrowserId,
      account:
        saved?.browserId === explicitBrowserId ? saved.account : undefined,
    }
  }
  return saved
}
