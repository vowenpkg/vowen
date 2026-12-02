import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { nodeModulesBinPath } from '../../../../.vowen/scripts/paths.mts'

export const meta = {
  describe: 'Update and verify the opencode browser relay extension.',
  help: 'Usage: node scripts/update/opencode/browse/update.mts [--cdp <url>] [--refresh]',
  json: true,
} as const

const id = 'mfnicocicmmlkpjnaffgihfjhdgjkdjg'
type Status = {
  relay?: { version?: string }
  extension?: {
    connected?: boolean
    version?: string
    protocolCompatible?: boolean
    origin?: string
  }
}
type Options = { cdp?: string; refresh?: boolean }
type Dependencies = {
  execFileSync?: typeof execFileSync
  log?: typeof console.log
  fetch?: typeof fetch
  timeoutSignal?: typeof AbortSignal.timeout
  maxAttempts?: number
  delay?: typeof delay
  delayMs?: number
  randomUUID?: typeof randomUUID
  agentBrowserPath?: () => string
  nodeModulesBinPath?: typeof nodeModulesBinPath
  kill?: typeof process.kill
}
export async function updateBrowse(values: Options, deps: Dependencies = {}) {
  const execute = deps.execFileSync ?? execFileSync
  const log = deps.log ?? console.log
  const run = (bin: string, args: string[]) =>
    execute(bin, args, { encoding: 'utf8', timeout: 90_000 }).trim()
  const status = (): Status => JSON.parse(run('browse', ['status', '--json']))
  const response = await (deps.fetch ?? fetch)(
    'https://chromewebstore.google.com/detail/' + id + '?hl=en',
    { signal: (deps.timeoutSignal ?? AbortSignal.timeout)(20_000) },
  )
  if (!response.ok)
    throw new Error('Chrome Web Store returned HTTP ' + response.status)
  const published =
    /Version<\/div>\s*<div[^>]*>(\d+(?:\.\d+){1,3})<\/div>/.exec(
      await response.text(),
    )?.[1]
  if (!published)
    throw new Error('Could not read the published Browse extension version.')
  log(run('browse', ['update']))
  const cli = run('browse', ['version'])
  if (status().relay?.version !== cli) log(run('browse', ['restart']))
  async function waitFor(check: (result: Status) => boolean, message: string) {
    const maxAttempts = deps.maxAttempts ?? 30
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const result = status()
      if (check(result)) return result
      await (deps.delay ?? delay)(deps.delayMs ?? 1000)
    }
    throw new Error(message)
  }
  const ready = await waitFor(
    s => s.relay?.version === cli && s.extension?.connected === true,
    'Browse relay or extension did not reconnect. Check browse status.',
  )
  if (ready.extension?.origin !== 'chrome-extension://' + id)
    throw new Error(
      'Connected extension does not match the Chrome Web Store installation.',
    )
  if (values.refresh || ready.extension.version !== published) {
    const session = 'browse-update-' + (deps.randomUUID ?? randomUUID)()
    const agent = (...args: string[]) =>
      run(
        deps.agentBrowserPath?.() ??
          (deps.nodeModulesBinPath ?? nodeModulesBinPath)('agent-browser'),
        ['--session', session, ...args],
      )
    let opened = false
    try {
      if (values.cdp) agent('connect', values.cdp)
      else agent('--auto-connect', 'get', 'url')
      agent('tab', 'new', '--label', 'browse-update', 'chrome://extensions/')
      opened = true
      const result = agent(
        'eval',
        `(async () => { const api = chrome.developerPrivate; const info = await api.getExtensionInfo('${id}'); if (info.id !== '${id}' || info.state !== 'ENABLED') throw Error('Browse must be enabled in the attached Chrome profile.'); await api.autoUpdate(); return 'Extension update check completed' })()`,
      )
      log(result)
    } finally {
      try {
        if (opened) agent('tab', 'close', 'browse-update')
      } finally {
        const info = JSON.parse(agent('session', 'info', '--json')).data
        if (
          info.active &&
          info.session === session &&
          Number.isSafeInteger(info.pid) &&
          info.pid > 1
        )
          (deps.kill ?? process.kill)(info.pid, 'SIGTERM')
      }
    }
  }
  const final = await waitFor(
    s =>
      s.relay?.version === cli &&
      s.extension?.connected === true &&
      s.extension.protocolCompatible === true &&
      s.extension.version === published,
    'Browse extension did not report the published version and a compatible protocol. Check browse status and Chrome extension update policy.',
  )
  log(
    `Browse CLI ${cli}, relay ${final.relay?.version}, connected extension ${final.extension?.version} (verified).`,
  )
  return final
}

export async function main(
  argv = process.argv.slice(2),
  deps: Dependencies = {},
) {
  const { values } = parseArgs({
    args: argv,
    options: {
      cdp: { type: 'string' },
      refresh: { type: 'boolean' },
      help: { type: 'boolean' },
    },
  })
  if (values.help) {
    ;(deps.log ?? console.log)(
      'node scripts/update/opencode/browse/update.mts [--cdp ENDPOINT] [--refresh]\nUpdates Browse, checks its relay and verifies the connected Chrome extension. --refresh also asks Chrome to run its profile-wide extension update check.',
    )
    return
  }
  return updateBrowse(values, deps)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main()
