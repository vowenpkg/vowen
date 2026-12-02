/**
 * @file Self-contained fail-soft entrypoint runner (`isMainModule` + `runMain`)
 *   for scripts under `scripts/` that may be copied into isolated mirrors
 *   without `.vowen/` present (such as coverage runners).
 */

import { realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export interface ScriptMeta {
  readonly describe: string
  readonly help: string
  readonly json?: 'native' | 'result' | undefined
  readonly passthroughArgs?: boolean | undefined
  readonly intents?: readonly string[] | undefined
  readonly replaces?: readonly string[] | undefined
}

export function isMainModule(
  importMetaUrl: string,
  entryPath = process.argv[1],
): boolean {
  if (!entryPath) {
    return false
  }
  try {
    return (
      realpathSync(fileURLToPath(importMetaUrl)) === realpathSync(entryPath)
    )
  } catch {
    return false
  }
}

type MainFn = () => number | void | Promise<number | void>

function emitDescribe(args: readonly string[], meta: ScriptMeta): void {
  if (args.includes('--json')) {
    console.log(
      JSON.stringify({
        describe: meta.describe,
        help: meta.help,
        json: meta.json ?? null,
      }),
    )
  } else {
    console.log(meta.describe)
  }
  process.exitCode = 0
}

export function runMain(main: MainFn, meta?: ScriptMeta | undefined): void {
  const args = process.argv.slice(2)
  if (meta) {
    if (meta.passthroughArgs === true) {
      if (
        args.length > 0 &&
        args.includes('--describe') &&
        args.every(arg => arg === '--describe' || arg === '--json')
      ) {
        emitDescribe(args, meta)
        return
      }
    } else if (args.includes('--describe')) {
      emitDescribe(args, meta)
      return
    } else if (args.includes('--help') || args.includes('-h')) {
      console.log(`${meta.describe}\n\n${meta.help}`)
      process.exitCode = 0
      return
    }
  }
  void Promise.resolve()
    .then(() => main())
    .then(outcome => {
      if (typeof outcome === 'number') {
        process.exitCode = outcome
      }
      if (args.includes('--json') && meta?.json === 'result') {
        console.log(
          JSON.stringify({
            ok: (process.exitCode ?? 0) === 0,
            exitCode: process.exitCode ?? 0,
          }),
        )
      }
    })
    .catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      console.error(message)
      process.exitCode = 1
      if (args.includes('--json') && meta?.json === 'result') {
        console.log(JSON.stringify({ ok: false, exitCode: 1, error: message }))
      }
    })
}
