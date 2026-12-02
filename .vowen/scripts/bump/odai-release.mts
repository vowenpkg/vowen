import { localAssistEnabled, resolveOdaiBin, runOdai } from '../ai/odai.mts'
import type { ConventionalCommit } from '../changelog/commits.mts'

export interface BumpReleaseAdvice {
  level: 'patch' | 'minor'
  notes: string[]
}

export function parseBumpReleaseAdvice(
  value: unknown,
): BumpReleaseAdvice | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }
  const advice = value as Partial<BumpReleaseAdvice>
  if (
    (advice.level !== 'minor' && advice.level !== 'patch') ||
    !Array.isArray(advice.notes) ||
    advice.notes.length > 20 ||
    !advice.notes.every(
      note =>
        typeof note === 'string' &&
        note.trim().length > 0 &&
        note.length <= 500 &&
        !/[\r\n]/.test(note),
    )
  ) {
    return undefined
  }
  return { level: advice.level, notes: advice.notes.map(note => note.trim()) }
}

export async function adviseBumpRelease(
  commits: readonly ConventionalCommit[],
  repoRoot: string,
  options?: { firstRelease?: boolean | undefined } | undefined,
): Promise<BumpReleaseAdvice | undefined> {
  const opts = { __proto__: null, ...options } as typeof options
  try {
    if (!localAssistEnabled(repoRoot)) {
      return undefined
    }
    const bin = resolveOdaiBin()
    if (!bin) {
      return undefined
    }
    const result = await runOdai(
      'release-bump',
      JSON.stringify({
        firstRelease: opts?.firstRelease ?? false,
        commits: commits.map(
          commit =>
            `${commit.type}${commit.scope ? `(${commit.scope})` : ''}${commit.breaking ? '!' : ''}: ${commit.description}`,
        ),
      }),
      { bin, cwd: repoRoot, timeoutMs: 15_000 },
    )
    return result.outcome === 'ok'
      ? parseBumpReleaseAdvice(result.value)
      : undefined
  } catch {
    return undefined
  }
}

export function addBumpReleaseNotes(
  section: string,
  notes: readonly string[] | undefined,
): string {
  if (!notes?.length) {
    return section
  }
  return `${section}\n\n### Release summary\n\n${notes.map(note => `- ${note}`).join('\n')}`
}

export async function resolveBumpReleaseAdvice(
  commits: readonly ConventionalCommit[],
  repoRoot: string,
  options?: { firstRelease?: boolean | undefined } | undefined,
): Promise<BumpReleaseAdvice> {
  return (
    (await adviseBumpRelease(commits, repoRoot, options)) ??
    ({
      __proto__: null,
      level: 'minor',
      notes: [],
    } as BumpReleaseAdvice)
  )
}
