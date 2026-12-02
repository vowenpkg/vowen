import {
  FLOOR_EFFORT,
  FLOOR_MODEL,
  SUB_FLOOR_EFFORT,
  SUB_FLOOR_MODELS,
} from '../../lib/known-models.mts'
import { spawnSync } from '../../process/child-process.mts'

export type BackendName = 'claude' | 'codex' | 'kimi' | 'opencode'
export type BackendOutMode = 'file' | 'stdout'

export interface BackendRun {
  readonly argv: readonly string[]
  readonly outMode: BackendOutMode
}

export interface BackendDescriptor {
  readonly bin: string
  readonly hybrid: boolean
  readonly name: BackendName
  readonly run: (promptFile: string, outFile: string) => BackendRun
}

export const BACKENDS: Readonly<Record<BackendName, BackendDescriptor>> = {
  __proto__: null,
  claude: {
    bin: 'claude',
    hybrid: false,
    name: 'claude',
    run(): BackendRun {
      const model = process.env['CLAUDE_MODEL'] ?? FLOOR_MODEL
      const effort = process.env['CLAUDE_EFFORT'] ?? FLOOR_EFFORT
      const effortArgs =
        /\b(?:fable|mythos)\b/i.test(model) ||
        /claude-(?:fable|mythos)/i.test(model)
          ? []
          : ['--effort', effort]
      return {
        argv: [
          '--print',
          '--model',
          model,
          ...effortArgs,
          '--permission-mode',
          'dontAsk',
        ],
        outMode: 'stdout',
      }
    },
  },
  codex: {
    bin: 'codex',
    hybrid: false,
    name: 'codex',
    run(_promptFile: string, outFile: string): BackendRun {
      const model = process.env['CODEX_MODEL'] ?? SUB_FLOOR_MODELS.openai
      const reasoning = process.env['CODEX_REASONING'] ?? SUB_FLOOR_EFFORT
      return {
        argv: [
          'exec',
          '--model',
          model,
          '-c',
          `model_reasoning_effort=${reasoning}`,
          '--full-auto',
          '--ephemeral',
          '-o',
          outFile,
          '-',
        ],
        outMode: 'file',
      }
    },
  },
  kimi: {
    bin: 'kimi',
    hybrid: false,
    name: 'kimi',
    run(): BackendRun {
      const model = process.env['KIMI_MODEL'] ?? 'kimi-latest'
      return {
        argv: ['chat', '--model', model, '--no-stream'],
        outMode: 'stdout',
      }
    },
  },
  opencode: {
    bin: 'opencode',
    hybrid: true,
    name: 'opencode',
    run(): BackendRun {
      const model = process.env['OPENCODE_MODEL']
      return {
        argv: model ? ['run', '--model', model] : ['run'],
        outMode: 'stdout',
      }
    },
  },
}

export async function detectAvailableBackends(
  isAvailable: (bin: string) => Promise<boolean> = isCommandAvailable,
): Promise<ReadonlySet<BackendName>> {
  const names = Object.keys(BACKENDS) as BackendName[]
  const results = await Promise.all(
    names.map(async name => ({
      available: await isAvailable(BACKENDS[name]!.bin),
      name,
    })),
  )
  return new Set(results.filter(result => result.available).map(r => r.name))
}

export function isBackendName(value: string): value is BackendName {
  return value in BACKENDS
}

export async function isCommandAvailable(bin: string): Promise<boolean> {
  const command = process.platform === 'win32' ? 'where' : 'which'
  try {
    const result = spawnSync(command, [bin], { encoding: 'utf8' })
    return result.status === 0 && Boolean(result.stdout)
  } catch {
    return false
  }
}

export type BackendResolution =
  | { readonly backend: BackendName; readonly reason: 'override' }
  | { readonly backend: BackendName; readonly reason: 'preference' }
  | {
      readonly backend: BackendName
      readonly reason: 'preference'
      readonly overrideMissing: BackendName
    }
  | { readonly backend: undefined; readonly reason: 'unavailable' }

export interface ResolveBackendOptions {
  readonly preferenceOrder: readonly BackendName[]
  readonly available: ReadonlySet<BackendName>
  readonly override?: BackendName | undefined
}

export function resolveBackendForRole(
  options: ResolveBackendOptions,
): BackendResolution {
  const { available, override, preferenceOrder } = options
  if (override && available.has(override)) {
    return { backend: override, reason: 'override' }
  }
  for (const candidate of preferenceOrder) {
    if (BACKENDS[candidate]?.hybrid) {
      continue
    }
    if (available.has(candidate)) {
      return override
        ? {
            backend: candidate,
            overrideMissing: override,
            reason: 'preference',
          }
        : { backend: candidate, reason: 'preference' }
    }
  }
  return { backend: undefined, reason: 'unavailable' }
}
