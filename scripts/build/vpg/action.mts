import { existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import type { rolldown as rolldownFn } from 'rolldown'

import { directCjsCalls } from '../../../packages/pasta/rolldown/plugins/direct-cjs-calls.mts'
import { isMainModule } from '../../../.vowen/scripts/process/is-main-module.mts'
import { runMain } from '../../../.vowen/scripts/process/main/run.mts'
import type { ScriptMeta } from '../../../.vowen/scripts/process/main/run.mts'

export const PURL_GUARD_ACTION_ENTRIES = Object.freeze([
  {
    input: 'packages/vowen-purl-guard/action/setup.mts',
    output: 'setup-vpg.mjs',
  },
] as const)

const nodeBuiltins = new Set(
  builtinModules.flatMap(specifier => [specifier, `node:${specifier}`]),
)

function latestSourceMtime(target: string): number {
  let stat
  try {
    stat = statSync(target)
  } catch {
    return 0
  }
  if (!stat.isDirectory()) {
    return stat.mtimeMs
  }
  let newest = 0
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target') {
      continue
    }
    const full = path.join(target, entry.name)
    const mtime = entry.isDirectory()
      ? latestSourceMtime(full)
      : statSync(full).mtimeMs
    if (mtime > newest) {
      newest = mtime
    }
  }
  return newest
}

export function assertBundleHasNoExternalPackages(
  bundle: Array<{
    readonly fileName: string
    readonly imports: readonly string[]
  }>,
): void {
  const external = new Set(
    bundle.flatMap(chunk =>
      chunk.imports.filter(specifier => !nodeBuiltins.has(specifier)),
    ),
  )
  if (external.size > 0) {
    throw new Error(
      `PURL Guard Action bundle has external imports: ${[...external].join(', ')}`,
    )
  }
}

export async function buildPurlGuardAction(options: {
  readonly root: string
  readonly actionDirectory?: string
  readonly bundle?: typeof rolldownFn
  readonly force?: boolean
}): Promise<readonly string[]> {
  const actionDirectory =
    options.actionDirectory ??
    path.join(
      options.root,
      'template/base/universal/.github/actions/vowen/setup',
    )
  const scriptPath = fileURLToPath(import.meta.url)
  const lockfilePath = path.join(options.root, 'pnpm-lock.yaml')
  const hasLockfile = existsSync(lockfilePath)

  if (!options.force && !options.bundle) {
    const existingOutputs = PURL_GUARD_ACTION_ENTRIES.map(entry =>
      path.join(actionDirectory, entry.output),
    )
    if (existingOutputs.every(file => existsSync(file))) {
      const oldestOutput = Math.min(
        ...existingOutputs.map(file => statSync(file).mtimeMs),
      )
      const newestInput = Math.max(
        latestSourceMtime(path.join(options.root, 'packages/vowen-purl-guard')),
        latestSourceMtime(scriptPath),
        hasLockfile ? latestSourceMtime(lockfilePath) : 0,
      )
      if (oldestOutput >= newestInput) {
        return existingOutputs
      }
    }
  }

  const createBundle = options.bundle ?? (await import('rolldown')).rolldown
  await mkdir(actionDirectory, { recursive: true })
  const outputs: string[] = []

  for (const entry of PURL_GUARD_ACTION_ENTRIES) {
    const bundle = await createBundle({
      experimental: {
        cache: {
          ...(hasLockfile ? { assumeUnchanged: ['**/node_modules/**'] } : {}),
          buildDependencies: hasLockfile
            ? [scriptPath, lockfilePath]
            : [scriptPath],
          dir: path.join(
            options.root,
            'node_modules/.cache/rolldown/vpg-action',
            path.parse(entry.output).name,
          ),
        },
      },
      input: path.join(options.root, entry.input),
      platform: 'node',
      plugins: [directCjsCalls()],
    })
    try {
      const result = await bundle.generate({
        charset: 'ascii',
        comments: {
          annotation: true,
          jsdoc: false,
          legal: true,
        },
        entryFileNames: entry.output,
        format: 'esm',
        sourcemap: false,
      })
      const chunks = result.output.filter(
        (
          item,
        ): item is Extract<(typeof result.output)[number], { type: 'chunk' }> =>
          item.type === 'chunk',
      )
      if (chunks.length !== result.output.length) {
        throw new Error(
          `Unexpected non-code asset while bundling ${entry.input}.`,
        )
      }
      assertBundleHasNoExternalPackages(chunks)
      for (const chunk of chunks) {
        if (chunk.code.includes('__name(')) {
          throw new Error(
            `PURL Guard Action chunk ${chunk.fileName} contains __name() helper (V8 dictionary-mode deopt; see nodejs/undici#6366).`,
          )
        }
        const destination = path.join(actionDirectory, chunk.fileName)
        await mkdir(path.dirname(destination), { recursive: true })
        await writeFile(destination, chunk.code)
        outputs.push(destination)
      }
    } finally {
      await bundle.close()
    }
  }
  return outputs
}

export const SCRIPT_META: ScriptMeta = {
  describe: 'Bundle the Vowen PURL Guard GitHub Action (setup-vpg.mjs)',
  help: 'Usage: node scripts/build/vpg/action.mts [--force] [--json]',
  json: 'result',
  intents: ['build vpg action', 'bundle purl guard github action'],
}

if (isMainModule(import.meta.url)) {
  runMain(async () => {
    const root = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../..',
    )
    const outputs = await buildPurlGuardAction({
      root,
      force: process.argv.includes('--force'),
    })
    process.stdout.write(
      `Built ${outputs.length} Vowen PURL Guard Action files.\n`,
    )
    return 0
  }, SCRIPT_META)
}
