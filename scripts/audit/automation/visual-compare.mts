import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { openScratchRenderer } from '../../../.vowen/scripts/ai/browser/scratch-renderer.mts'

export const meta = {
  describe: 'Render and visually compare HTML/UI snapshots via scratch renderer.',
  help: 'Usage: node scripts/audit/automation/visual-compare.mts <file...>',
  json: true,
} as const

type Dependencies = {
  readFile?: typeof readFile
  mkdtemp?: typeof mkdtemp
  rm?: typeof rm
  join?: typeof join
  tmpdir?: string
  execFileSync?: typeof execFileSync
  nodePath?: string
  screenshot?: string
  openRenderer?: typeof openScratchRenderer
}
const screenshot = fileURLToPath(
  new URL(
    '../../../packages/ai/catalog/skills/vowen/rendering-chromium-to-png/screenshot.mts',
    import.meta.url,
  ),
)
export async function image(path: string, deps: Dependencies = {}) {
  const mime = {
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
  }[extname(path).toLowerCase()]
  if (!mime) throw new Error('Expected PNG, SVG, JPEG or WebP')
  const bytes = await (deps.readFile ?? readFile)(path)
  return 'data:' + mime + ';base64,' + bytes.toString('base64')
}
export async function capture(
  input: string,
  steps?: string,
  deps: Dependencies = {},
) {
  if (!steps && !/^https?:/.test(input) && extname(input) !== '.html')
    return image(input, deps)
  const makeTemp = deps.mkdtemp ?? mkdtemp
  const remove = deps.rm ?? rm
  const tmp = await makeTemp(
    (deps.join ?? join)(deps.tmpdir ?? tmpdir(), 'vowen-visual-'),
  )
  try {
    const out = (deps.join ?? join)(tmp, 'state.png')
    ;(deps.execFileSync ?? execFileSync)(
      deps.nodePath ?? process.execPath,
      [
        deps.screenshot ?? screenshot,
        input,
        '--out',
        out,
        ...(steps ? ['--steps', steps] : []),
      ],
      { stdio: ['ignore', 'ignore', 'inherit'] },
    )
    return await image(out, deps)
  } finally {
    await remove(tmp, { recursive: true, force: true })
  }
}
export async function compare(
  options: {
    before?: string
    after?: string
    out?: string
    beforeSteps?: string
    afterSteps?: string
  },
  deps: Dependencies = {},
) {
  const { before, after, out } = options
  if (!before || !after || !out)
    throw new Error('Use --before IMAGE --after IMAGE --out COMPARISON.png')
  const sources = await Promise.all([
    capture(before, options.beforeSteps, deps),
    capture(after, options.afterSteps, deps),
  ])
  const session = await (deps.openRenderer ?? openScratchRenderer)()
  try {
    await session.page.goto('about:blank')
    await session.page.setViewportSize({ width: 1040, height: 670 })
    await session.page.evaluate(async (images: string[]) => {
      document.body.style.cssText =
        'display:flex;gap:16px;margin:12px;font:16px system-ui'
      for (const [i, src] of images.entries()) {
        const column = document.createElement('section')
        document.body.append(column)
        const title = document.createElement('h3')
        title.textContent = i ? 'After' : 'Before'
        column.append(title)
        for (const size of [84, 480]) {
          const img = new Image(size, size)
          img.style.cssText =
            'display:block;object-fit:contain;margin-bottom:12px'
          img.src = src
          column.append(img)
          await img.decode()
        }
      }
    }, sources)
    await session.page.screenshot({ path: out })
  } finally {
    await session.close()
  }
  return { before: sources[0], after: sources[1], out }
}
export async function main(
  argv = process.argv.slice(2),
  deps: Dependencies = {},
) {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      before: { type: 'string' },
      after: { type: 'string' },
      out: { type: 'string' },
      'before-steps': { type: 'string' },
      'after-steps': { type: 'string' },
    },
  })
  return compare(
    {
      before: v.before,
      after: v.after,
      out: v.out,
      beforeSteps: v['before-steps'],
      afterSteps: v['after-steps'],
    },
    deps,
  )
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main()
