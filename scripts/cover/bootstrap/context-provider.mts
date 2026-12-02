import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export const COVERAGE_CONTEXT_PARAMETER = '__vowen_v8_context'

// The upstream provider merges raw ranges by URL before choosing the source
// transform. Native children and Vitest's rewritten modules must remain separate
// until each range has been mapped to its own source. The query labels metadata
// only; fileURLToPath still resolves the original file for final Istanbul maps.
export function separateCoverageContexts(coverage) {
  if (!Array.isArray(coverage?.result)) {
    throw new TypeError('Expected V8 coverage with a result array')
  }
  for (const script of coverage.result) {
    if (script.isExtendedContext !== true) {
      continue
    }
    const url = new URL(script.url)
    if (
      url.protocol !== 'file:' ||
      url.searchParams.has(COVERAGE_CONTEXT_PARAMETER)
    ) {
      throw new Error(`Unsupported coverage context URL: ${script.url}`)
    }
    url.searchParams.set(COVERAGE_CONTEXT_PARAMETER, 'node')
    script.url = url.href
  }
  return coverage
}

let upstreamPromise
function loadUpstream() {
  if (upstreamPromise === undefined) {
    const directory = process.env.VOWEN_VITEST_DIR
    if (!directory) {
      throw new Error(
        'Set VOWEN_VITEST_DIR to the existing Vitest installation',
      )
    }
    const filename = path.resolve(
      directory,
      '../@vitest/coverage-v8/dist/index.js',
    )
    upstreamPromise = import(pathToFileURL(filename).href).then(
      module => module.default,
    )
  }
  return upstreamPromise
}

export default {
  async getProvider(...args) {
    const upstream = await loadUpstream()
    const provider = await upstream.getProvider(...args)
    // BaseCoverageProvider serializes provider.name into worker options. Keeping
    // the upstream name "v8" would bypass this wrapper inside every worker.
    provider.name = 'custom'
    const timingFile = process.env.VOWEN_COVERAGE_TIMING_FILE
    if (timingFile) {
      const timings = {}
      for (const method of ['generateCoverage', 'generateReports']) {
        const original = provider[method]
        provider[method] = async function (...arguments_) {
          const started = performance.now()
          try {
            return await original.apply(this, arguments_)
          } finally {
            timings[method + 'Ms'] = performance.now() - started
            await writeFile(timingFile, JSON.stringify(timings) + '\n')
          }
        }
      }
    }
    return provider
  },
  async startCoverage(...args) {
    return (await loadUpstream()).startCoverage(...args)
  },
  async stopCoverage(...args) {
    return (await loadUpstream()).stopCoverage(...args)
  },
  async takeCoverage(...args) {
    const filename = await (await loadUpstream()).takeCoverage(...args)
    if (filename === undefined) {
      return undefined
    }
    if (typeof filename !== 'string') {
      throw new TypeError(
        'Expected the V8 provider to return a coverage filename',
      )
    }
    const coverage = separateCoverageContexts(
      JSON.parse(await readFile(filename, 'utf8')),
    )
    await writeFile(filename, JSON.stringify(coverage))
    return filename
  },
}
