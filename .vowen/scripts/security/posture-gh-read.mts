import { execFile } from 'node:child_process'

import { assertSettingsCommandResult } from '../checks/local-settings.mts'
import { parseRepoSecurity } from './posture-probe.mts'

import type { GhAnswer } from './posture-probe.mts'
import type { VowenRepo } from '../check/member-ci-fires-on-push.mts'

export function securityPostureGhAnswer(
  args: readonly string[],
  result: { status: number | null; stderr: string; stdout: string },
): GhAnswer {
  const stderr = result.stderr
  const endpoint = args[1]
  const definedState =
    endpoint !== undefined &&
    ((stderr.includes('(HTTP 404)') &&
      (endpoint.endsWith('/vulnerability-alerts') ||
        endpoint.endsWith('/contents/.github/dependabot.yml') ||
        endpoint.endsWith('/contents/.github/workflows/scan-codeql.yml') ||
        endpoint.endsWith(
          '/contents/.github/actions/vowen/_shared/codeql-languages.mts',
        ))) ||
      (endpoint.endsWith('/code-scanning/default-setup') &&
        stderr.includes(
          'Code security must be enabled for this repository (HTTP 403)',
        )))
  const access = definedState
    ? 'available'
    : assertSettingsCommandResult(result)
  return {
    ok: result.status === 0,
    stderr: access === 'unavailable' ? '' : stderr,
    stdout: access === 'unavailable' ? '' : result.stdout,
  }
}

function securityPostureGhRead(endpoint: string): Promise<GhAnswer> {
  const args = ['api', endpoint]
  return new Promise((resolve, reject) => {
    execFile('gh', args, { encoding: 'utf8' }, (error, stdout, stderr) => {
      try {
        resolve(
          securityPostureGhAnswer(args, {
            status: error
              ? typeof error.code === 'number'
                ? error.code
                : -1
              : 0,
            stderr,
            stdout,
          }),
        )
      } catch (cause) {
        reject(cause)
      }
    })
  })
}

export async function sweepSecurityPostureReads<T>(
  repos: readonly VowenRepo[],
  audit: (
    repo: VowenRepo,
    read: (args: readonly string[]) => GhAnswer,
  ) => T | undefined,
  fallbackRead: (args: readonly string[]) => GhAnswer,
): Promise<T[]> {
  const slots: Array<T | Error | undefined> = Array.from({
    length: repos.length,
  })
  async function worker(start: number): Promise<void> {
    for (let index = start; index < repos.length; index += 3) {
      const repo = repos[index]!
      const base = `repos/${repo.owner}/${repo.name}`
      const endpoints = [
        base,
        `${base}/languages`,
        `${base}/automated-security-fixes`,
        `${base}/code-scanning/default-setup`,
        `${base}/contents/.github/dependabot.yml`,
        `${base}/vulnerability-alerts`,
      ]
      const answers = new Map<string, GhAnswer>()
      try {
        for (let i = 0, { length } = endpoints; i < length; i += 1) {
          const endpoint = endpoints[i]!
          const answer = await securityPostureGhRead(endpoint)
          answers.set(endpoint, answer)
          if (endpoint === base && !parseRepoSecurity(answer)?.visibility) {
            break
          }
        }
        slots[index] = audit(
          repo,
          args => answers.get(args[1]!) ?? fallbackRead(args),
        )
      } catch (cause) {
        slots[index] = cause instanceof Error ? cause : new Error(String(cause))
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(3, repos.length) }, (_, index) =>
      worker(index),
    ),
  )
  const out: T[] = []
  for (let i = 0, { length } = slots; i < length; i += 1) {
    const slot = slots[i]
    if (slot instanceof Error) {
      throw slot
    }
    if (slot !== undefined) {
      out.push(slot)
    }
  }
  return out
}
