import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after, beforeEach, describe } from 'node:test'

import type { GhAnswer } from '../../../../.vowen/scripts/security/posture-probe.mts'
import type { VowenRepo } from '../../../../.vowen/scripts/check/member-ci-fires-on-push.mts'

interface ExecFileCall {
  command: string
  args: readonly string[]
  options: unknown
}

interface ExecFileMockResult {
  error: (Error & { code?: unknown }) | null
  stdout: string
  stderr: string
}

const STATE_SYMBOL = Symbol.for('vowen.test.postureGhRead.state')

const mockState: {
  calls: ExecFileCall[]
  handler: (endpoint: string) => ExecFileMockResult
} = {
  calls: [],
  handler: () => ({ error: null, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = mockState

const childProcessMockUrl = `data:text/javascript,${encodeURIComponent(`
const sym = Symbol.for('vowen.test.postureGhRead.state')
export function execFile(command, args, options, callback) {
  const cb = typeof options === 'function' ? options : callback
  const opts = typeof options === 'function' ? undefined : options
  const st = globalThis[sym]
  st.calls.push({ command, args, options: opts })
  const res = st.handler(args[1] ?? '')
  queueMicrotask(() => cb(res.error, res.stdout, res.stderr))
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:child_process' &&
      context.parentURL?.endsWith(
        '/.vowen/scripts/security/posture-gh-read.mts',
      )
    ) {
      return { shortCircuit: true, url: childProcessMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const { securityPostureGhAnswer, sweepSecurityPostureReads } =
  await import('../../../../.vowen/scripts/security/posture-gh-read.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  mockState.calls = []
  mockState.handler = () => ({ error: null, stdout: '', stderr: '' })
})

function makeRepo(name: string): VowenRepo {
  return {
    owner: 'acme',
    name,
    localDir: `/tmp/${name}`,
    visibility: 'public',
  } as unknown as VowenRepo
}

describe('securityPostureGhAnswer', () => {
  test('passes through status 0 and defined 404/403 endpoint states', () => {
    assert.deepEqual(
      securityPostureGhAnswer(['api', 'repos/acme/app'], {
        status: 0,
        stderr: '',
        stdout: '{"visibility":"public"}',
      }),
      {
        ok: true,
        stderr: '',
        stdout: '{"visibility":"public"}',
      },
    )

    const defined404Endpoints = [
      'repos/acme/app/vulnerability-alerts',
      'repos/acme/app/contents/.github/dependabot.yml',
      'repos/acme/app/contents/.github/workflows/scan-codeql.yml',
      'repos/acme/app/contents/.github/actions/vowen/_shared/codeql-languages.mts',
    ]
    for (const endpoint of defined404Endpoints) {
      assert.deepEqual(
        securityPostureGhAnswer(['api', endpoint], {
          status: 1,
          stderr: 'gh: Not Found (HTTP 404)',
          stdout: '{"message":"Not Found"}',
        }),
        {
          ok: false,
          stderr: 'gh: Not Found (HTTP 404)',
          stdout: '{"message":"Not Found"}',
        },
      )
    }

    assert.deepEqual(
      securityPostureGhAnswer(
        ['api', 'repos/acme/app/code-scanning/default-setup'],
        {
          status: 1,
          stderr:
            'gh: Code security must be enabled for this repository (HTTP 403)',
          stdout: '{"message":"forbidden"}',
        },
      ),
      {
        ok: false,
        stderr:
          'gh: Code security must be enabled for this repository (HTTP 403)',
        stdout: '{"message":"forbidden"}',
      },
    )
  })

  test('blanks streams on unavailable fallback and throws on unexpected errors', () => {
    assert.deepEqual(
      securityPostureGhAnswer(['api'], {
        status: 1,
        stderr: 'gh: Not Found (HTTP 404)',
        stdout: 'raw',
      }),
      { ok: false, stderr: '', stdout: '' },
    )

    assert.deepEqual(
      securityPostureGhAnswer(['api', 'repos/acme/app/languages'], {
        status: 1,
        stderr: 'gh: Must have admin rights to Repository. (HTTP 403)',
        stdout: 'secret',
      }),
      { ok: false, stderr: '', stdout: '' },
    )

    assert.throws(
      () =>
        securityPostureGhAnswer(['api', 'repos/acme/app/languages'], {
          status: 1,
          stderr: 'gh: Internal Server Error (HTTP 500)',
          stdout: '',
        }),
      /GitHub settings command failed/u,
    )
  })
})

describe('sweepSecurityPostureReads', () => {
  test('returns empty array for empty repo list', async () => {
    const result = await sweepSecurityPostureReads(
      [],
      () => 'unused',
      () => ({ ok: false, stderr: '', stdout: '' }),
    )
    assert.deepEqual(result, [])
    assert.equal(mockState.calls.length, 0)
  })

  test('stops prefetching after base when repo visibility is missing and skips undefined audit results', async () => {
    mockState.handler = endpoint => {
      if (endpoint === 'repos/acme/hidden') {
        return {
          error: null,
          stdout: JSON.stringify({ default_branch: 'main' }),
          stderr: '',
        }
      }
      throw new Error(`Unexpected endpoint fetch: ${endpoint}`)
    }

    const fallbackCalls: string[] = []
    const result = await sweepSecurityPostureReads<string>(
      [makeRepo('hidden')],
      (_repo, read) => {
        const baseAnswer = read(['api', 'repos/acme/hidden'])
        assert.equal(baseAnswer.ok, true)
        const extra = read(['api', 'repos/acme/hidden/languages'])
        assert.equal(extra.ok, false)
        return undefined
      },
      args => {
        fallbackCalls.push(args[1]!)
        return { ok: false, stderr: '', stdout: '' }
      },
    )

    assert.deepEqual(result, [])
    assert.deepEqual(
      mockState.calls.map(c => c.args[1]),
      ['repos/acme/hidden'],
    )
    assert.deepEqual(fallbackCalls, ['repos/acme/hidden/languages'])
  })

  test('sweeps >3 repos concurrently, uses prefetched cache and fallback, and preserves order', async () => {
    mockState.handler = endpoint => {
      if (endpoint.endsWith('/vulnerability-alerts')) {
        const err = Object.assign(new Error('404'), { code: 1 })
        return { error: err, stderr: 'gh: Not Found (HTTP 404)', stdout: '' }
      }
      if (!endpoint.includes('/', 'repos/acme/'.length)) {
        return {
          error: null,
          stderr: '',
          stdout: JSON.stringify({
            visibility: 'public',
            default_branch: 'main',
          }),
        }
      }
      return {
        error: null,
        stderr: '',
        stdout: JSON.stringify({ ok: true }),
      }
    }

    const repos = [
      makeRepo('r1'),
      makeRepo('r2'),
      makeRepo('r3'),
      makeRepo('r4'),
    ]
    const fallbackEndpoints: string[] = []

    const results = await sweepSecurityPostureReads<{
      name: string
      vulnOk: boolean
      workflowOk: boolean
    }>(
      repos,
      (repo, read) => {
        const vuln = read([
          'api',
          `repos/acme/${repo.name}/vulnerability-alerts`,
        ])
        const workflow = read([
          'api',
          `repos/acme/${repo.name}/contents/.github/workflows/scan-codeql.yml`,
        ])
        return {
          name: repo.name,
          vulnOk: vuln.ok,
          workflowOk: workflow.ok,
        }
      },
      args => {
        fallbackEndpoints.push(args[1]!)
        return { ok: true, stderr: '', stdout: '{}' } as GhAnswer
      },
    )

    assert.deepEqual(results, [
      { name: 'r1', vulnOk: false, workflowOk: true },
      { name: 'r2', vulnOk: false, workflowOk: true },
      { name: 'r3', vulnOk: false, workflowOk: true },
      { name: 'r4', vulnOk: false, workflowOk: true },
    ])
    assert.equal(mockState.calls.length, 24)
    assert.equal(fallbackEndpoints.length, 4)
  })

  test('rethrows Error from execFile failure with non-numeric code and wraps non-Error throws', async () => {
    mockState.handler = () => ({
      error: Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }),
      stderr: '',
      stdout: '',
    })

    await assert.rejects(
      () =>
        sweepSecurityPostureReads(
          [makeRepo('broken')],
          () => 'never',
          () => ({ ok: false, stderr: '', stdout: '' }),
        ),
      /GitHub settings command failed\. Saw HTTP unknown/u,
    )

    mockState.handler = () => ({
      error: null,
      stderr: '',
      stdout: JSON.stringify({ visibility: 'public' }),
    })

    await assert.rejects(
      () =>
        sweepSecurityPostureReads(
          [makeRepo('throws-string')],
          () => {
            // eslint-disable-next-line no-throw-literal
            throw 'non-error failure'
          },
          () => ({ ok: false, stderr: '', stdout: '' }),
        ),
      (err: unknown) =>
        err instanceof Error && err.message === 'non-error failure',
    )
  })
})
