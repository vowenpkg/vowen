import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const meta = {
  describe: 'Look up upstream GitHub repository files, symbols, or docs.',
  help: 'Usage: node scripts/audit/automation/upstream.mts --repo <owner/name> [--path <file>]',
  json: true,
} as const
type Options = {
  repo?: string
  ref?: string
  path?: string
  symbol?: string
  docs?: string
  screenshot?: string
}
type UpstreamDeps = {
  execFileSync?: typeof execFileSync
  setExitCode?: (code: number) => void
  log?: typeof console.log
}
export async function lookupUpstream(v: Options, deps: UpstreamDeps = {}) {
  if (
    !v.repo ||
    !/^[\w.-]+\/[\w.-]+$/.test(v.repo) ||
    !v.path ||
    v.path.split('/').some(x => !x || x === '.' || x === '..')
  )
    throw new Error(
      'Use --repo OWNER/REPO --path FILE [--ref REF] [--symbol TEXT]',
    )
  const execute = deps.execFileSync ?? execFileSync
  const api = (path: string) =>
    JSON.parse(
      execute('gh', ['api', 'repos/' + v.repo + '/' + path], {
        encoding: 'utf8',
        maxBuffer: 16e6,
      }),
    )
  const { sha } = api('commits/' + encodeURIComponent(v.ref ?? 'HEAD'))
  const file = api(
    'contents/' +
      v.path.split('/').map(encodeURIComponent).join('/') +
      '?ref=' +
      sha,
  )
  if (file.type !== 'file' || file.encoding !== 'base64')
    throw new Error('Expected a readable source file')
  const lines = Buffer.from(file.content, 'base64').toString().split('\n')
  const line = v.symbol
    ? lines.findIndex(text => text.includes(v.symbol!)) + 1
    : undefined
  const result = {
    sha,
    path: v.path,
    symbol: v.symbol,
    line,
    url: file.html_url + (line ? '#L' + line : ''),
  }
  if (line === 0)
    (
      deps.setExitCode ??
      ((value: number) => {
        process.exitCode = value
      })
    )(1)
  if (v.docs) {
    const docs = new URL(v.docs)
    if (docs.protocol !== 'https:' || !v.screenshot)
      throw new Error('Supply an HTTPS --docs URL and --screenshot FILE')
    execute(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            '../../../packages/ai/catalog/skills/vowen/rendering-chromium-to-png/screenshot.mts',
            import.meta.url,
          ),
        ),
        docs.href,
        '--out',
        v.screenshot,
      ],
      { stdio: 'inherit' },
    )
  }
  ;(deps.log ?? console.log)(JSON.stringify(result, null, 2))
  return result
}
export async function main(
  argv = process.argv.slice(2),
  deps: UpstreamDeps = {},
) {
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' },
      ref: { type: 'string', default: 'HEAD' },
      path: { type: 'string' },
      symbol: { type: 'string' },
      docs: { type: 'string' },
      screenshot: { type: 'string' },
    },
  })
  return lookupUpstream(values, deps)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main()
