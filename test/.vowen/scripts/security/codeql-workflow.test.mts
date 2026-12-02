import assert from 'node:assert/strict'
import test, { describe } from 'node:test'
import { stringify as stringifyYaml } from 'yaml'

import { hostedRunnerLabel } from '../../../../.vowen/scripts/github/runner-images.mts'
import {
  CODEQL_ACTION_SHA,
  CODEQL_ACTION_VERSION,
  CODEQL_CANCEL_IN_PROGRESS_CONDITION,
  CODEQL_CHECKOUT_SCRIPT,
  CODEQL_PLAN_SCRIPT,
  CODEQL_PUSH_CONDITION,
  codeqlWorkflowProblems,
  isApprovedCodeqlAction,
} from '../../../../.vowen/scripts/security/codeql-workflow.mts'

function buildValidWorkflowObject(): Record<string, unknown> {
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

  return {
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
        outputs: {
          matrix: '${{ steps.languages.outputs.matrix }}',
        },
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
  }
}

function renderMutatedWorkflow(
  mutate: (workflow: Record<string, unknown>) => void,
): string {
  const workflow = buildValidWorkflowObject()
  mutate(workflow)
  return stringifyYaml(workflow)
}

describe('isApprovedCodeqlAction', () => {
  test('accepts pinned init, analyze, and upload-sarif refs', () => {
    assert.equal(
      isApprovedCodeqlAction(`github/codeql-action/init@${CODEQL_ACTION_SHA}`),
      true,
    )
    assert.equal(
      isApprovedCodeqlAction(
        `github/codeql-action/analyze@${CODEQL_ACTION_SHA}`,
      ),
      true,
    )
    assert.equal(
      isApprovedCodeqlAction(
        `github/codeql-action/upload-sarif@${CODEQL_ACTION_SHA}`,
      ),
      true,
    )
  })

  test('rejects unapproved actions or unpinned refs', () => {
    assert.equal(isApprovedCodeqlAction('github/codeql-action/init@v4'), false)
    assert.equal(
      isApprovedCodeqlAction(
        `github/codeql-action/autobuild@${CODEQL_ACTION_SHA}`,
      ),
      false,
    )
    assert.equal(
      isApprovedCodeqlAction(`actions/checkout@${CODEQL_ACTION_SHA}`),
      false,
    )
  })
})

describe('codeqlWorkflowProblems', () => {
  test('returns no problems for a canonical CodeQL workflow', () => {
    const source = stringifyYaml(buildValidWorkflowObject())
    assert.deepEqual(
      codeqlWorkflowProblems(source, ['actions', 'javascript-typescript']),
      [],
    )
  })

  test('reports invalid YAML when aliases exceed maxAliasCount or syntax fails', () => {
    const aliased = 'a: &anchor 1\nb: *anchor\n'
    assert.deepEqual(codeqlWorkflowProblems(aliased, ['actions']), [
      'CodeQL workflow YAML is invalid',
    ])

    const syntaxError = 'on: [\n'
    const problems = codeqlWorkflowProblems(syntaxError, ['actions'])
    assert.equal(problems.length, 6)

    const nonObject = '- just\n- a\n- list\n'
    assert.equal(codeqlWorkflowProblems(nonObject, ['actions']).length, 6)
  })

  test('flags trigger, concurrency, permissions, and language matrix drift', () => {
    const missingTriggers = renderMutatedWorkflow(workflow => {
      const on = workflow['on'] as Record<string, unknown>
      on['pull_request'] = { branches: ['main'] }
    })
    assert.deepEqual(codeqlWorkflowProblems(missingTriggers, ['actions']), [
      'CodeQL must scan pushes, pull requests, weekly schedules and dispatches',
    ])

    const badConcurrency = renderMutatedWorkflow(workflow => {
      workflow['concurrency'] = {
        group: '${{ github.workflow }}',
        'cancel-in-progress': true,
      }
    })
    assert.deepEqual(codeqlWorkflowProblems(badConcurrency, ['actions']), [
      'CodeQL must preserve active default-branch analysis and cancel superseded branch analysis',
    ])

    const badPermissions = renderMutatedWorkflow(workflow => {
      workflow['permissions'] = { contents: 'write' }
    })
    assert.deepEqual(codeqlWorkflowProblems(badPermissions, ['actions']), [
      'CodeQL requires only content reads, action reads and security result uploads',
    ])

    const badJobPermissions = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['analyze']!['permissions'] = { contents: 'read' }
    })
    assert.deepEqual(codeqlWorkflowProblems(badJobPermissions, ['actions']), [
      'CodeQL requires only content reads, action reads and security result uploads',
    ])

    const emptyLanguages = stringifyYaml(buildValidWorkflowObject())
    assert.deepEqual(codeqlWorkflowProblems(emptyLanguages, []), [
      'CodeQL must analyze every required language independently',
    ])

    const badStrategy = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['analyze']!['strategy'] = {
        'fail-fast': true,
        matrix: '${{ fromJSON(needs.plan.outputs.matrix) }}',
      }
    })
    assert.deepEqual(codeqlWorkflowProblems(badStrategy, ['actions']), [
      'CodeQL must analyze every required language independently',
    ])
  })

  test('flags job shape and plan job violations', () => {
    const extraWorkflowKey = renderMutatedWorkflow(workflow => {
      workflow['env'] = { FOO: 'bar' }
    })
    assert.deepEqual(codeqlWorkflowProblems(extraWorkflowKey, ['actions']), [
      'CodeQL analysis must remain mandatory on the standard runner',
    ])

    const badAnalyzeTimeout = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['analyze']!['timeout-minutes'] = 60
    })
    assert.deepEqual(codeqlWorkflowProblems(badAnalyzeTimeout, ['actions']), [
      'CodeQL analysis must remain mandatory on the standard runner',
    ])

    const nonArrayPlanSteps = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['plan']!['steps'] = 'not-an-array'
    })
    assert.deepEqual(codeqlWorkflowProblems(nonArrayPlanSteps, ['actions']), [
      'CodeQL analysis must remain mandatory on the standard runner',
    ])

    const conditionalPlanStep = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['plan']!['steps'] as Array<Record<string, unknown>>
      steps[1]!['if'] = 'always()'
    })
    assert.deepEqual(codeqlWorkflowProblems(conditionalPlanStep, ['actions']), [
      'CodeQL analysis must remain mandatory on the standard runner',
    ])

    const badPlanRunner = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['plan']!['runs-on'] = 'ubuntu-latest'
    })
    assert.deepEqual(codeqlWorkflowProblems(badPlanRunner, ['actions']), [
      'CodeQL analysis must remain mandatory on the standard runner',
    ])
  })

  test('flags analyze checkout, init, swift build, and analyze step violations', () => {
    const stepProblem = `CodeQL requires the event revision, approved ${CODEQL_ACTION_VERSION} action pin, default queries, remote threat model and complete result uploads`

    const nonArrayAnalyzeSteps = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      jobs['analyze']!['steps'] = 'invalid'
    })
    assert.deepEqual(
      codeqlWorkflowProblems(nonArrayAnalyzeSteps, ['actions']),
      [stepProblem],
    )

    const checkoutWithContinueOnError = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['analyze']!['steps'] as Array<Record<string, unknown>>
      steps[0]!['continue-on-error'] = true
    })
    assert.deepEqual(
      codeqlWorkflowProblems(checkoutWithContinueOnError, ['actions']),
      [stepProblem],
    )

    const initWithInvalidYamlConfig = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['analyze']!['steps'] as Array<Record<string, unknown>>
      const withObj = steps[1]!['with'] as Record<string, unknown>
      withObj['config'] = 'threat-models: ['
    })
    assert.deepEqual(
      codeqlWorkflowProblems(initWithInvalidYamlConfig, ['actions']),
      [stepProblem],
    )

    const initWithWrongThreatModel = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['analyze']!['steps'] as Array<Record<string, unknown>>
      const withObj = steps[1]!['with'] as Record<string, unknown>
      withObj['config'] = 'threat-models:\n  - local\n'
    })
    assert.deepEqual(
      codeqlWorkflowProblems(initWithWrongThreatModel, ['actions']),
      [stepProblem],
    )

    const wrongSwiftStep = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['analyze']!['steps'] as Array<Record<string, unknown>>
      steps[2]!['run'] = 'echo skip'
    })
    assert.deepEqual(codeqlWorkflowProblems(wrongSwiftStep, ['actions']), [
      stepProblem,
    ])

    const wrongAnalyzeUpload = renderMutatedWorkflow(workflow => {
      const jobs = workflow['jobs'] as Record<string, Record<string, unknown>>
      const steps = jobs['analyze']!['steps'] as Array<Record<string, unknown>>
      const withObj = steps[3]!['with'] as Record<string, unknown>
      withObj['upload'] = 'never'
    })
    assert.deepEqual(codeqlWorkflowProblems(wrongAnalyzeUpload, ['actions']), [
      stepProblem,
    ])
  })
})
