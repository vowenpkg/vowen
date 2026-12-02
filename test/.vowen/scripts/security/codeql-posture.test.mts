import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test, { after, beforeEach, describe } from 'node:test'
import { stringify as stringifyYaml } from 'yaml'

import { hostedRunnerLabel } from '../../../../.vowen/scripts/github/runner-images.mts'
import {
  CODEQL_ACTION_SHA,
  CODEQL_CANCEL_IN_PROGRESS_CONDITION,
  CODEQL_CHECKOUT_SCRIPT,
  CODEQL_PLAN_SCRIPT,
  CODEQL_PUSH_CONDITION,
  CODEQL_WORKFLOW_PATH,
} from '../../../../.vowen/scripts/security/codeql-workflow.mts'
import type { GhAnswer } from '../../../../.vowen/scripts/security/posture-probe.mts'

const STATE_SYMBOL = Symbol.for('vowen.test.codeqlPosture.state')
const PLANNER_HELPER = '.github/actions/vowen/_shared/codeql-languages.mts'
const CANONICAL_PLANNER_SOURCE = '// canonical codeql planner source\n'

const mockState = {
  plannerSource: CANONICAL_PLANNER_SOURCE,
}
;(globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL] = mockState

const fsMockUrl = `data:text/javascript,${encodeURIComponent(`
import * as realFs from 'node:fs'
const sym = Symbol.for('vowen.test.codeqlPosture.state')
export * from 'node:fs'
export default realFs
export function readFileSync(target, options) {
  const href = target instanceof URL ? target.href : String(target)
  if (href.endsWith('/${PLANNER_HELPER}')) {
    return globalThis[sym].plannerSource
  }
  return realFs.readFileSync(target, options)
}
`)}`

const hook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === 'node:fs' &&
      context.parentURL?.endsWith('/.vowen/scripts/security/codeql-posture.mts')
    ) {
      return { shortCircuit: true, url: fsMockUrl }
    }
    return nextResolve(specifier, context)
  },
})

const { hasCompleteCodeqlAnalysis, readCodeqlPosture } =
  await import('../../../../.vowen/scripts/security/codeql-posture.mts')

after(() => {
  hook.deregister()
  delete (globalThis as Record<PropertyKey, unknown>)[STATE_SYMBOL]
})

beforeEach(() => {
  mockState.plannerSource = CANONICAL_PLANNER_SOURCE
})

function validWorkflowSource(): string {
  const checkoutStep = {
    name: 'Bootstrap checkout',
    shell: 'bash',
    env: {
      GITHUB_TOKEN: '${{ github.token }}',
      SERVER_URL: '${{ github.server_url }}',
      REPOSITORY: '${{ github.repository }}',
      TRIGGER_SHA: '${{ github.sha }}',
    },
    run: CODEQL_CHECKOUT_SCRIPT,
  }
  const swiftBuild = '.github/actions/repo/codeql-swift-build/run.sh'
  const swiftCondition = `matrix.language == 'swift' && hashFiles('${swiftBuild}') != ''`

  return stringifyYaml({
    name: 'scan: codeql',
    'run-name': 'scan: codeql',
    on: {
      push: { branches: ['**'] },
      pull_request: null,
      schedule: [{ cron: '37 3 * * 1' }],
      workflow_dispatch: null,
    },
    permissions: { contents: 'read' },
    concurrency: {
      group: '${{ github.workflow }}-${{ github.ref }}',
      'cancel-in-progress': CODEQL_CANCEL_IN_PROGRESS_CONDITION,
    },
    jobs: {
      plan: {
        'cache-mode': 'none',
        name: 'Plan analysis',
        if: CODEQL_PUSH_CONDITION,
        'runs-on': hostedRunnerLabel('linux-x64'),
        'timeout-minutes': 5,
        outputs: { matrix: '${{ steps.languages.outputs.matrix }}' },
        steps: [
          structuredClone(checkoutStep),
          {
            name: 'Detect source languages',
            id: 'languages',
            shell: 'bash',
            run: CODEQL_PLAN_SCRIPT,
          },
        ],
      },
      analyze: {
        name: 'Analyze (${{ matrix.language }})',
        needs: 'plan',
        'runs-on': '${{ matrix.runner }}',
        'timeout-minutes': 45,
        permissions: {
          actions: 'read',
          contents: 'read',
          'security-events': 'write',
        },
        strategy: {
          'fail-fast': false,
          matrix: '${{ fromJSON(needs.plan.outputs.matrix) }}',
        },
        steps: [
          structuredClone(checkoutStep),
          {
            name: 'Initialize CodeQL',
            uses: `github/codeql-action/init@${CODEQL_ACTION_SHA}`,
            with: {
              languages: '${{ matrix.language }}',
              'build-mode': `\${{ ${swiftCondition} && 'manual' || matrix.build-mode }}`,
              'dependency-caching': true,
              tools: 'linked',
              config: 'threat-models:\n  - remote\n',
            },
          },
          {
            name: 'Build repository Swift sources',
            if: swiftCondition,
            shell: 'bash',
            run: `bash ${swiftBuild}`,
          },
          {
            name: 'Analyze CodeQL',
            uses: `github/codeql-action/analyze@${CODEQL_ACTION_SHA}`,
            with: {
              category: '/language:${{ matrix.language }}',
              upload: 'always',
            },
          },
        ],
      },
    },
  })
}

function okJson(value: unknown): GhAnswer {
  return { ok: true, stderr: '', stdout: JSON.stringify(value) }
}

function encodedFile(text: string): GhAnswer {
  return okJson({
    encoding: 'base64',
    content: Buffer.from(text, 'utf8').toString('base64'),
  })
}

function notFound(): GhAnswer {
  return { ok: false, stderr: 'gh: Not Found (HTTP 404)', stdout: '' }
}

function serverError(): GhAnswer {
  return { ok: false, stderr: 'gh: Server Error (HTTP 500)', stdout: '' }
}

const COMMIT_A = 'a'.repeat(40)
const COMMIT_B = 'b'.repeat(40)
const NOW = Date.parse('2026-11-29T00:00:00Z')

describe('hasCompleteCodeqlAnalysis', () => {
  test('throws on malformed non-array response or non-plain-object entry', () => {
    assert.throws(
      () =>
        hasCompleteCodeqlAnalysis(
          { bad: true },
          { languages: ['actions'], defaultBranch: 'main', now: NOW },
        ),
      /Expected an analysis array/u,
    )
    assert.throws(
      () =>
        hasCompleteCodeqlAnalysis([null], {
          languages: ['actions'],
          defaultBranch: 'main',
          now: NOW,
        }),
      /Expected an analysis object/u,
    )
    assert.throws(
      () =>
        hasCompleteCodeqlAnalysis([['nested']], {
          languages: ['actions'],
          defaultBranch: 'main',
          now: NOW,
        }),
      /Expected an analysis object/u,
    )
  })

  test('skips non-matching, errored, invalid-sha, future, and stale analyses', () => {
    const recentIso = new Date(NOW - 5 * 86_400_000).toISOString()
    const staleIso = new Date(NOW - 90 * 86_400_000).toISOString()
    const futureIso = new Date(NOW + 1000).toISOString()

    const entries = [
      // wrong analysis_key
      {
        analysis_key: '.github/workflows/other.yml:analyze',
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: recentIso,
      },
      // wrong ref
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/other',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: recentIso,
      },
      // non-empty error
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: 'failed',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: recentIso,
      },
      // invalid commit_sha
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: 'not-a-sha',
        category: '/language:actions',
        created_at: recentIso,
      },
      // non-string category
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: 123,
        created_at: recentIso,
      },
      // invalid date
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: 'not-a-date',
      },
      // future date
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: futureIso,
      },
      // stale (>= 90 days)
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:actions',
        created_at: staleIso,
      },
      // COMMIT_A only has javascript-typescript
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_A,
        category: '/language:javascript-typescript',
        created_at: recentIso,
      },
      // COMMIT_B only has actions -> neither commit alone is complete
      {
        analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
        ref: 'refs/heads/main',
        error: '',
        commit_sha: COMMIT_B,
        category: '/language:actions',
        created_at: recentIso,
      },
    ]

    assert.equal(
      hasCompleteCodeqlAnalysis(entries, {
        languages: ['actions', 'javascript-typescript'],
        defaultBranch: 'main',
        now: NOW,
      }),
      false,
    )

    // Completing COMMIT_A makes the analysis complete
    entries.push({
      analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
      ref: 'refs/heads/main',
      error: '',
      commit_sha: COMMIT_A,
      category: '/language:actions',
      created_at: recentIso,
    })

    assert.equal(
      hasCompleteCodeqlAnalysis(entries, {
        languages: ['actions', 'javascript-typescript'],
        defaultBranch: 'main',
        now: NOW,
      }),
      true,
    )
  })
})

describe('readCodeqlPosture', () => {
  const base = 'repos/acme/app'
  const languages = ['actions', 'javascript-typescript']

  test('handles non-advanced default-setup states and malformed payloads', () => {
    assert.equal(
      readCodeqlPosture({
        base,
        languages,
        read: () => serverError(),
      }),
      undefined,
    )

    assert.deepEqual(
      readCodeqlPosture({
        base,
        languages,
        read: () => ({
          ok: false,
          stderr: 'Code security must be enabled (HTTP 403)',
          stdout: '',
        }),
      }),
      { state: 'ghas-required' },
    )

    assert.deepEqual(
      readCodeqlPosture({
        base,
        languages,
        read: () =>
          okJson({
            state: 'configured',
            languages: ['actions'],
            query_suite: 'default',
          }),
      }),
      { state: 'configured', languages: ['actions'], querySuite: 'default' },
    )

    assert.throws(
      () =>
        readCodeqlPosture({
          base,
          languages,
          read: () => ({ ok: true, stderr: '', stdout: 'not-json' }),
        }),
      /CodeQL default setup response is malformed/u,
    )
  })

  test('handles absent, unreadable, malformed, and invalid workflow files', () => {
    const routes = new Map<string, GhAnswer>([
      [
        `${base}/code-scanning/default-setup`,
        okJson({ state: 'not-configured' }),
      ],
      [`${base}/contents/${CODEQL_WORKFLOW_PATH}`, notFound()],
    ])
    assert.deepEqual(
      readCodeqlPosture({
        base,
        languages,
        read: args => routes.get(args[1]!)!,
      }),
      { state: 'not-configured', languages: undefined, querySuite: undefined },
    )

    routes.set(`${base}/contents/${CODEQL_WORKFLOW_PATH}`, serverError())
    assert.equal(
      readCodeqlPosture({
        base,
        languages,
        read: args => routes.get(args[1]!)!,
      }),
      undefined,
    )

    routes.set(
      `${base}/contents/${CODEQL_WORKFLOW_PATH}`,
      okJson({ encoding: 'utf8', content: 'plain' }),
    )
    assert.throws(
      () =>
        readCodeqlPosture({
          base,
          languages,
          read: args => routes.get(args[1]!)!,
        }),
      /CodeQL workflow response is malformed/u,
    )

    routes.set(
      `${base}/contents/${CODEQL_WORKFLOW_PATH}`,
      encodedFile('name: broken\non: {}\n'),
    )
    const invalidWorkflow = readCodeqlPosture({
      base,
      languages,
      read: args => routes.get(args[1]!)!,
    })
    assert.equal(invalidWorkflow?.setup, 'advanced')
    assert.ok(invalidWorkflow?.problems && invalidWorkflow.problems.length > 0)
  })

  test('validates planner, workflow state, defaultBranch, and analyses', () => {
    const validWorkflow = validWorkflowSource()
    const makeRoutes = (overrides: Record<string, GhAnswer> = {}) => {
      const map = new Map<string, GhAnswer>([
        [
          `${base}/code-scanning/default-setup`,
          okJson({ state: 'not-configured' }),
        ],
        [
          `${base}/contents/${CODEQL_WORKFLOW_PATH}`,
          encodedFile(validWorkflow),
        ],
        [
          `${base}/contents/${PLANNER_HELPER}`,
          encodedFile(CANONICAL_PLANNER_SOURCE),
        ],
        [
          `${base}/actions/workflows/scan-codeql.yml`,
          okJson({ path: CODEQL_WORKFLOW_PATH, state: 'active' }),
        ],
        [
          `${base}/code-scanning/analyses?tool_name=CodeQL&ref=${encodeURIComponent('refs/heads/main')}&per_page=100`,
          okJson([
            {
              analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
              ref: 'refs/heads/main',
              error: '',
              commit_sha: COMMIT_A,
              category: '/language:actions',
              created_at: new Date(Date.now() - 60_000).toISOString(),
            },
            {
              analysis_key: `${CODEQL_WORKFLOW_PATH}:analyze`,
              ref: 'refs/heads/main',
              error: '',
              commit_sha: COMMIT_A,
              category: '/language:javascript-typescript',
              created_at: new Date(Date.now() - 60_000).toISOString(),
            },
          ]),
        ],
      ])
      for (const [k, v] of Object.entries(overrides)) {
        map.set(`${base}/${k}`, v)
      }
      return (args: readonly string[]) => map.get(args[1]!)!
    }

    // Planner unreadable (500)
    assert.equal(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({ [`contents/${PLANNER_HELPER}`]: serverError() }),
      }),
      undefined,
    )

    // Planner absent (404)
    assert.deepEqual(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({ [`contents/${PLANNER_HELPER}`]: notFound() }),
      })?.problems,
      [
        'the advanced CodeQL language planner is missing or differs from the vowen source',
      ],
    )

    // Planner malformed (non-base64)
    assert.throws(
      () =>
        readCodeqlPosture({
          base,
          defaultBranch: 'main',
          languages,
          read: makeRoutes({
            [`contents/${PLANNER_HELPER}`]: okJson({ encoding: 'utf8' }),
          }),
        }),
      /CodeQL planner response is malformed/u,
    )

    // Planner differs from local source
    assert.deepEqual(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({
          [`contents/${PLANNER_HELPER}`]: encodedFile('// drifted\n'),
        }),
      })?.problems,
      [
        'the advanced CodeQL language planner is missing or differs from the vowen source',
      ],
    )

    // Workflow metadata unreadable
    assert.equal(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({
          'actions/workflows/scan-codeql.yml': serverError(),
        }),
      }),
      undefined,
    )

    // Workflow metadata malformed JSON
    assert.throws(
      () =>
        readCodeqlPosture({
          base,
          defaultBranch: 'main',
          languages,
          read: makeRoutes({
            'actions/workflows/scan-codeql.yml': {
              ok: true,
              stderr: '',
              stdout: '{invalid',
            },
          }),
        }),
      /CodeQL settings response is malformed/u,
    )

    // Workflow inactive
    assert.deepEqual(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({
          'actions/workflows/scan-codeql.yml': okJson({
            path: CODEQL_WORKFLOW_PATH,
            state: 'disabled_manually',
          }),
        }),
      })?.problems,
      ['the advanced CodeQL workflow is not active'],
    )

    // Missing defaultBranch
    assert.throws(
      () =>
        readCodeqlPosture({
          base,
          languages,
          read: makeRoutes(),
        }),
      /CodeQL repository metadata is malformed/u,
    )

    // Analyses unreadable
    const analysesKey = `code-scanning/analyses?tool_name=CodeQL&ref=${encodeURIComponent('refs/heads/main')}&per_page=100`
    assert.equal(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes({ [analysesKey]: serverError() }),
      }),
      undefined,
    )

    // Analyses incomplete with explicit now
    assert.deepEqual(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        now: NOW,
        read: makeRoutes({ [analysesKey]: okJson([]) }),
      })?.problems,
      [
        'the latest 100 analyses contain no complete successful advanced scan from the past 90 days',
      ],
    )

    // Complete advanced CodeQL posture (without explicit now, exercising Date.now())
    assert.deepEqual(
      readCodeqlPosture({
        base,
        defaultBranch: 'main',
        languages,
        read: makeRoutes(),
      }),
      {
        languages,
        querySuite: 'default',
        setup: 'advanced',
        state: 'configured',
      },
    )
  })
})
