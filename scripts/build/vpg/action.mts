import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { rolldown } from 'rolldown'

export const PURL_GUARD_ACTION_ENTRIES = Object.freeze([
  {
    input: 'packages/vowen-purl-guard/action-setup.mts',
    output: 'setup-vpg.mjs',
  },
] as const)

const nodeBuiltins = new Set(
  builtinModules.flatMap(specifier => [specifier, `node:${specifier}`]),
)

export function assertBundleHasNoExternalPackages(
  bundle: { readonly fileName: string; readonly imports: readonly string[] }[],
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
  readonly bundle?: typeof rolldown
}): Promise<readonly string[]> {
  const actionDirectory =
    options.actionDirectory ??
    path.join(
      options.root,
      'template/base/universal/.github/actions/vowen/setup',
    )
  const createBundle = options.bundle ?? rolldown
  await mkdir(actionDirectory, { recursive: true })
  const outputs: string[] = []

  const scriptPath = fileURLToPath(import.meta.url)
  const lockfilePath = path.join(options.root, 'pnpm-lock.yaml')
  const hasLockfile = existsSync(lockfilePath)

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
    })
    try {
      const result = await bundle.generate({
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

const entryPath = process.argv[1]
if (entryPath && path.resolve(entryPath) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../..',
  )
  const outputs = await buildPurlGuardAction({ root })
  process.stdout.write(
    `Built ${outputs.length} Vowen PURL Guard Action files.\n`,
  )
}
