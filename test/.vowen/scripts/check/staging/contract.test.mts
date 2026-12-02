import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  analyzeStagingPromotion,
  type StagingWorkflowSet,
} from '../../../../../.vowen/scripts/check/staging/contract.mts'

const BOOTSTRAP_RUN = [
  'set -euo pipefail',
  'git init -q',
  'git config --local advice.detachedHead false',
  'git remote add origin "${SERVER_URL}/${REPOSITORY}"',
  'AUTH_B64="$(printf \'x-access-token:%s\' "${GITHUB_TOKEN}" | base64 | tr -d \'\\n\')"',
  'export GIT_CONFIG_COUNT=1',
  'export GIT_CONFIG_KEY_0="http.${SERVER_URL}/.extraheader"',
  'export GIT_CONFIG_VALUE_0="AUTHORIZATION: basic ${AUTH_B64}"',
  'git fetch --no-tags --depth 1 origin "${TRIGGER_REF}"',
  'git checkout -q --detach FETCH_HEAD',
  'test "$(git rev-parse HEAD)" = "${TRIGGER_REF}"',
].join('\n')

const DEFAULT_BRANCH_PUBLICATION_IF =
  "github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && github.event.workflow_run.head_branch == github.event.repository.default_branch && github.event.workflow_run.head_repository.full_name == github.repository"

function createValidWorkflowSet(): StagingWorkflowSet {
  return {
    promotion: {
      on: {
        workflow_run: {
          workflows: ['ci: gates'],
          types: ['completed'],
        },
      },
      permissions: {},
      concurrency: {
        group: 'vowen-pack-promotion',
        'cancel-in-progress': false,
      },
      jobs: {
        promote: {
          if: "${{ github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.event == 'push' && startsWith(github.event.workflow_run.head_branch, 'staging/') && github.event.workflow_run.head_repository.full_name == github.repository }}",
          permissions: {
            contents: 'read',
            actions: 'read',
            packages: 'read',
          },
          'runs-on': 'ubuntu-24.04',
          steps: [
            {
              id: 'bootstrap',
              name: 'Bootstrap trusted checkout',
              shell: 'bash',
              env: {
                GITHUB_TOKEN: '${{ github.token }}',
                SERVER_URL: '${{ github.server_url }}',
                REPOSITORY: '${{ github.repository }}',
                TRIGGER_REF: '${{ github.workflow_sha }}',
              },
              run: BOOTSTRAP_RUN,
            },
            {
              id: 'setup',
              name: 'Setup workspace',
              uses: './.github/actions/vowen/setup-and-install',
              with: {
                checkout: 'false',
                'socket-api-token': '${{ secrets.SOCKET_API_TOKEN }}',
              },
            },
            {
              id: 'verify',
              name: 'Verify staging candidate',
              env: {
                GH_TOKEN: '${{ github.token }}',
                SOURCE_CI_RUN: '${{ github.event.workflow_run.id }}',
              },
              run: 'pnpm run staging:verify --run-id "$SOURCE_CI_RUN" --json',
            },
            {
              id: 'release_token',
              name: 'Mint release token',
              uses: './.github/actions/vowen/github-release-app-token',
              with: {
                'client-id':
                  '${{ secrets.VOWEN_RELEASE_CLIENT_ID || vars.VOWEN_RELEASE_CLIENT_ID }}',
                'private-key': '${{ secrets.VOWEN_RELEASE_APP_PRIVATE_KEY }}',
                owner: '${{ github.repository_owner }}',
                repositories: '${{ github.event.repository.name }}',
              },
            },
            {
              id: 'promote',
              name: 'Promote staging branch',
              env: {
                GH_TOKEN: '${{ github.token }}',
                SOURCE_CI_RUN: '${{ github.event.workflow_run.id }}',
                STAGING_RELEASE_TOKEN:
                  '${{ steps.release_token.outputs.token }}',
                STAGING_RELEASE_APP_SLUG:
                  '${{ steps.release_token.outputs.slug }}',
              },
              run: 'pnpm run staging:promote --run-id "$SOURCE_CI_RUN" --json',
            },
          ],
        },
      },
    },
    gates: {
      on: {
        push: {
          branches: ['main', 'staging/**'],
        },
      },
      concurrency: {
        group: '${{ github.workflow }}-${{ github.ref }}',
        'cancel-in-progress':
          "${{ github.event_name == 'pull_request' || startsWith(github.ref, 'refs/heads/staging/') }}",
      },
      jobs: {
        'cover-shards': {
          if: "${{   github.event_name == 'schedule' ||\n  github.event_name == 'workflow_dispatch' || startsWith(github.ref, 'refs/tags/') || startsWith(github.ref, 'refs/heads/staging/') }}",
          steps: [
            {
              uses: './.github/actions/vowen/run-script',
              with: {
                'main-script':
                  'pnpm run ci:gates --stage=cover-shard --shard="$COVERAGE_SHARD/$COVERAGE_SHARD_COUNT"',
              },
            },
          ],
        },
        cover: {
          needs: ['cover-shards'],
          if: "!cancelled() && needs.cover-shards.result != 'skipped'",
        },
      },
    },
    publication: {
      on: {
        workflow_run: {
          workflows: ['ci: gates'],
          types: ['completed'],
        },
      },
      jobs: {
        orchestrate: {
          if: `\${{ ${DEFAULT_BRANCH_PUBLICATION_IF} }}`,
        },
      },
    },
    otherWorkflows: {
      'ci.yml': {
        jobs: {
          lint: {
            steps: [
              { run: 'pnpm run lint' },
              { uses: './.github/actions/noop' },
            ],
          },
        },
      },
    },
  }
}

describe('analyzeStagingPromotion', () => {
  it('returns no findings for a compliant workflow set', () => {
    const workflows = createValidWorkflowSet()
    assert.deepEqual(analyzeStagingPromotion(workflows), [])
  })

  it('accepts scheduled or workflow_run publication expression and omitted otherWorkflows', () => {
    const workflows = createValidWorkflowSet()
    delete workflows.otherWorkflows
    const publication = workflows.publication as {
      jobs: { orchestrate: { if: string } }
    }
    publication.jobs.orchestrate.if = `\${{ github.event_name == 'schedule' || (${DEFAULT_BRANCH_PUBLICATION_IF}) }}`
    assert.deepEqual(analyzeStagingPromotion(workflows), [])
  })

  it('reports promotion workflow trigger, permissions, concurrency, job, and override violations', () => {
    const workflows = createValidWorkflowSet()
    const promotion = workflows.promotion as Record<string, unknown>
    promotion['on'] = {
      workflow_run: {
        workflows: ['ci: gates'],
        types: ['completed'],
      },
      workflow_dispatch: {},
    }
    promotion['permissions'] = { contents: 'write' }
    promotion['concurrency'] = {
      group: 'other',
      'cancel-in-progress': true,
    }
    promotion['env'] = { FOO: 'bar' }
    promotion['jobs'] = {
      promote: {
        if: 123,
        permissions: { contents: 'write' },
        'continue-on-error': true,
        'runs-on': 'ubuntu-latest',
        steps: [],
      },
      extra: {},
    }

    const findings = analyzeStagingPromotion(workflows)
    assert.deepEqual(findings, [
      { code: 'trusted-trigger', location: 'promotion.on' },
      { code: 'minimal-permissions', location: 'promotion.permissions' },
      { code: 'serialized-promotion', location: 'promotion.concurrency' },
      { code: 'single-promotion-job', location: 'promotion.jobs' },
      {
        code: 'successful-owned-staging',
        location: 'promotion.jobs.promote.if',
      },
      {
        code: 'minimal-permissions',
        location: 'promotion.jobs.promote.permissions',
      },
      { code: 'trusted-job', location: 'promotion.jobs.promote' },
      { code: 'hosted-runner', location: 'promotion.jobs.promote.runs-on' },
      { code: 'no-inherited-overrides', location: 'promotion' },
      {
        code: 'verification-before-mint',
        location: 'promotion.jobs.promote.steps',
      },
      { code: 'trusted-checkout', location: 'promotion.steps.bootstrap' },
      { code: 'trusted-checkout', location: 'promotion.steps.bootstrap.run' },
      { code: 'bootstrap-inputs', location: 'promotion.steps.bootstrap.env' },
      { code: 'trusted-install', location: 'promotion.steps.setup' },
      { code: 'verify-candidate', location: 'promotion.steps.verify' },
      { code: 'release-app-only', location: 'promotion.steps.release_token' },
      { code: 'exact-promotion-command', location: 'promotion.steps.promote' },
    ])
  })

  it('reports step surface, conditional step, and step content violations', () => {
    const workflows = createValidWorkflowSet()
    const promotion = workflows.promotion as {
      jobs: { promote: { steps: Array<Record<string, unknown>> } }
    }
    const steps = promotion.jobs.promote.steps
    steps[0]!['if'] = 'always()'
    steps[0]!['extra'] = true
    steps[0]!['shell'] = 'sh'
    steps[0]!['run'] = 42
    ;(steps[0]!['env'] as Record<string, unknown>)['TRIGGER_REF'] =
      '${{ github.event.workflow_run.head_sha }}'
    steps[1]!['uses'] = './.github/actions/other'
    steps[2]!['run'] = 'echo nope'
    steps[3]!['continue-on-error'] = true
    steps[3]!['uses'] = 'other/action@v1'
    steps[4]!['run'] = 'echo wrong'

    const findings = analyzeStagingPromotion(workflows)
    assert.deepEqual(findings, [
      { code: 'step-surface', location: 'promotion.steps.bootstrap' },
      {
        code: 'unconditional-security-step',
        location: 'promotion.steps.bootstrap',
      },
      { code: 'step-surface', location: 'promotion.steps.release_token' },
      {
        code: 'unconditional-security-step',
        location: 'promotion.steps.release_token',
      },
      { code: 'trusted-checkout', location: 'promotion.steps.bootstrap' },
      { code: 'trusted-checkout', location: 'promotion.steps.bootstrap.run' },
      { code: 'bootstrap-inputs', location: 'promotion.steps.bootstrap.env' },
      { code: 'trusted-install', location: 'promotion.steps.setup' },
      { code: 'verify-candidate', location: 'promotion.steps.verify' },
      { code: 'release-app-only', location: 'promotion.steps.release_token' },
      { code: 'exact-promotion-command', location: 'promotion.steps.promote' },
    ])
  })

  it('reports staging CI, publication, and rogue promotion workflow findings', () => {
    const workflows = createValidWorkflowSet()
    workflows.gates = {
      on: { push: { branches: ['main'] } },
      concurrency: { group: 'other', 'cancel-in-progress': true },
      jobs: {
        'cover-shards': {
          if: 'always()',
          'continue-on-error': true,
          steps: [
            {
              if: 'always()',
              with: {
                'main-script':
                  'pnpm run ci:gates --stage=cover-shard --shard="$COVERAGE_SHARD/$COVERAGE_SHARD_COUNT"',
              },
            },
          ],
        },
        cover: {
          needs: ['other'],
          if: 'always()',
        },
      },
    }
    workflows.publication = {
      on: { push: {} },
      jobs: {
        orchestrate: {
          if: 'always()',
        },
      },
    }
    workflows.otherWorkflows = {
      'rogue.yml': {
        jobs: {
          bypass: {
            steps: [
              { run: 'pnpm run staging:promote --run-id 1' },
              {
                with: {
                  'main-script': 'node scripts/repo/staging/promote.mts',
                },
              },
            ],
          },
        },
      },
    }

    const findings = analyzeStagingPromotion(workflows)
    assert.deepEqual(findings, [
      { code: 'staging-push-ci', location: 'gates.on.push' },
      { code: 'staging-latest-ci', location: 'gates.concurrency' },
      {
        code: 'full-staging-coverage',
        location: 'gates.jobs.cover-shards.if',
      },
      {
        code: 'full-staging-tests',
        location: 'gates.jobs.cover-shards.steps',
      },
      { code: 'required-coverage-result', location: 'gates.jobs.cover' },
      {
        code: 'no-direct-branch-publication',
        location: 'publication.on',
      },
      {
        code: 'default-branch-publication',
        location: 'publication.jobs.orchestrate.if',
      },
      {
        code: 'canonical-promotion-entry',
        location: 'rogue.yml.jobs.bypass',
      },
      {
        code: 'canonical-promotion-entry',
        location: 'rogue.yml.jobs.bypass',
      },
    ])
  })

  it('handles non-object and malformed top-level workflow inputs defensively', () => {
    const findings = analyzeStagingPromotion({
      promotion: null,
      gates: 'invalid',
      publication: [],
      otherWorkflows: {
        'empty.yml': null,
      },
    })
    assert.ok(findings.length > 0)
    assert.ok(
      findings.some(
        finding =>
          finding.code === 'trusted-trigger' &&
          finding.location === 'promotion.on',
      ),
    )
    assert.ok(
      findings.some(
        finding =>
          finding.code === 'default-branch-publication' &&
          finding.location === 'publication.jobs.orchestrate.if',
      ),
    )
  })
})
