import { openScratchRenderer } from '../../../.vowen/scripts/ai/browser/scratch-renderer.mts'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { arch, cpus, platform } from 'node:os'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

export const meta = {
  describe: 'Run baseline vs candidate benchmark experiments with optional chart rendering.',
  help: 'Usage: node scripts/audit/automation/experiment.mts --baseline <ref> --candidate <ref>',
  json: true,
} as const

type Options = {
  baseline?: string
  candidate?: string
  model?: string
  patch?: string
  upstream?: string
  runs?: number
  chart?: string
  args?: string[]
}
type ExperimentDeps = {
  execFileSync?: typeof execFileSync
  now?: () => number
  digest?: (file: string) => string
  readFileSync?: typeof readFileSync
  platform?: typeof platform
  arch?: typeof arch
  cpus?: typeof cpus
  openRenderer?: typeof openScratchRenderer
  log?: typeof console.log
}
export async function runExperiment(
  options: Options,
  deps: ExperimentDeps = {},
) {
  const runs = options.runs ?? 3
  if (
    !options.baseline ||
    !options.candidate ||
    !options.model ||
    !options.patch ||
    !options.upstream ||
    !Number.isSafeInteger(runs) ||
    runs < 1
  )
    throw new Error(
      'Use --baseline EXE --candidate EXE --model MODEL_ID --upstream SHA --patch FILE [--runs N] -- ARGS',
    )
  const execute = deps.execFileSync ?? execFileSync
  const now = deps.now ?? (() => performance.now())
  const digest =
    deps.digest ??
    ((file: string) =>
      createHash('sha256')
        .update((deps.readFileSync ?? readFileSync)(file))
        .digest('hex'))
  const args = options.args ?? []
  const samples = []
  for (let i = 0; i < runs; i += 1)
    for (const kind of (i % 2
      ? ['candidate', 'baseline']
      : ['baseline', 'candidate']) as Array<'baseline' | 'candidate'>) {
      const start = now()
      execute(resolve(options[kind]!), args, {
        stdio: ['ignore', 'ignore', 'inherit'],
      })
      samples.push({ kind, round: i + 1, ms: now() - start })
    }
  const report = {
    model: options.model,
    upstream: options.upstream,
    patch: digest(options.patch),
    binaries: {
      baseline: digest(options.baseline),
      candidate: digest(options.candidate),
    },
    runner: {
      platform: deps.platform?.() ?? platform(),
      arch: deps.arch?.() ?? arch(),
      cpu: (deps.cpus?.() ?? cpus())[0]?.model,
    },
    args,
    samples,
  }
  if (options.chart) {
    const renderer = await (deps.openRenderer ?? openScratchRenderer)()
    try {
      await renderer.page.goto('about:blank')
      await renderer.page.setViewportSize({ width: 680, height: 220 })
      await renderer.page.evaluate(
        (rows: Array<{ kind: string; ms: number }>) => {
          document.body.style.cssText = 'font:17px system-ui;margin:24px'
          const h = document.createElement('h2')
          h.textContent = 'Mean elapsed time per run'
          document.body.append(h)
          const means = ['baseline', 'candidate'].map(k => {
            const times = rows.filter(r => r.kind === k)
            return times.reduce((sum, r) => sum + r.ms, 0) / times.length
          })
          for (const [i, mean] of means.entries()) {
            const band = document.createElement('div')
            band.textContent =
              (i ? 'Candidate' : 'Baseline') + ' · ' + mean.toFixed(1) + ' ms'
            const bar = document.createElement('div')
            bar.style.cssText =
              'height:12px;margin:4px 0 14px;background:#325ed3;width:' +
              Math.max(1, (mean / Math.max(...means)) * 95) +
              '%'
            document.body.append(band, bar)
          }
        },
        samples,
      )
      await renderer.page.screenshot({ path: options.chart })
    } finally {
      await renderer.close()
    }
  }
  return report
}

export async function main(
  argv = process.argv.slice(2),
  deps: ExperimentDeps = {},
) {
  const { values: v, positionals: args } = parseArgs({
    allowPositionals: true,
    args: argv,
    options: {
      baseline: { type: 'string' },
      candidate: { type: 'string' },
      model: { type: 'string' },
      patch: { type: 'string' },
      upstream: { type: 'string' },
      runs: { type: 'string', default: '3' },
      chart: { type: 'string' },
    },
  })
  const report = await runExperiment({ ...v, runs: Number(v.runs), args }, deps)
  ;(deps.log ?? console.log)(JSON.stringify(report, null, 2))
  return report
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  await main()
