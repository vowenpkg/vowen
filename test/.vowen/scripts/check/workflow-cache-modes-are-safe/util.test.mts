import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  AIAH_SETUP_ACTION,
  jobUsesReleaseAdvice,
  aiahSetupOrderFindings,
  aiahSetupSteps,
  releaseReadinessCondition,
} from '../../../../../.vowen/scripts/check/workflow-cache-modes-are-safe/util.mts'

describe('workflow-cache-modes-are-safe/util', () => {
  it('detects release advice usage across run, main-script, and setup-script', () => {
    assert.equal(jobUsesReleaseAdvice({}), false)
    assert.equal(
      jobUsesReleaseAdvice({ steps: ['not-an-object', null] }),
      false,
    )
    assert.equal(
      jobUsesReleaseAdvice({
        steps: [
          {
            run: 'echo hello\nnode scripts/other.mts',
          },
        ],
      }),
      false,
    )
    assert.equal(
      jobUsesReleaseAdvice({
        steps: [
          {
            run: 'exec node ".vowen/scripts/release/npm-publish.mts" --dry-run',
          },
        ],
      }),
      true,
    )
    assert.equal(
      jobUsesReleaseAdvice({
        steps: [
          {
            uses: './.github/actions/local/run',
            with: {
              'main-script': 'node scripts/vowen/npm/publish/run-cli.mts',
            },
          },
        ],
      }),
      true,
    )
    assert.equal(
      jobUsesReleaseAdvice({
        steps: [
          {
            uses: './.github/actions/local/run',
            with: {
              'setup-script': 'node scripts/vowen/npm-publish.mts\r\necho done',
            },
          },
        ],
      }),
      true,
    )
  })

  it('checks releaseReadinessCondition', () => {
    assert.equal(
      releaseReadinessCondition('${{ inputs.resume-publish != true }}'),
      true,
    )
    assert.equal(releaseReadinessCondition('${{ always() }}'), false)
    assert.equal(releaseReadinessCondition(undefined), false)
  })

  it('validates AIAH setup ordering and deterministic weekly-update flags', () => {
    assert.deepEqual(aiahSetupOrderFindings({}), [])
    assert.deepEqual(
      aiahSetupOrderFindings({
        steps: [
          'ignored',
          {
            uses: AIAH_SETUP_ACTION,
            if: '${{ inputs.resume-publish != true }}',
          },
          {
            run: 'node scripts/vowen/npm/publish/run-cli.mts',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts --check-updates',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts --dry-run "--no-agent"',
          },
          {
            run: "node scripts/vowen/weekly-update.mts '--check-updates'",
          },
          {
            run: 'node scripts/vowen/weekly-update.mts',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts --dry-run',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts # --no-agent',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts $FLAG',
          },
        ],
      }),
      [
        'weekly-update must follow required AIAH setup',
        'weekly-update must follow required AIAH setup',
        'weekly-update must follow required AIAH setup',
        'weekly-update must follow required AIAH setup',
      ],
    )

    assert.deepEqual(
      aiahSetupOrderFindings({
        steps: [
          {
            uses: AIAH_SETUP_ACTION,
            'continue-on-error': true,
          },
          {
            uses: AIAH_SETUP_ACTION,
            if: '${{ false }}',
          },
          {
            run: 'node scripts/vowen/npm-publish.mts',
          },
          {
            uses: AIAH_SETUP_ACTION,
            'continue-on-error': false,
          },
          {
            run: 'node scripts/vowen/npm-publish.mts',
          },
          {
            run: 'node scripts/vowen/weekly-update.mts',
          },
        ],
      }),
      ['npm-publish must follow required AIAH setup'],
    )
  })

  it('collects AIAH setup steps', () => {
    assert.deepEqual(aiahSetupSteps({}), [])
    const setupA = { uses: AIAH_SETUP_ACTION, with: { 'prebaked-image': 'v1' } }
    const setupB = { uses: AIAH_SETUP_ACTION }
    assert.deepEqual(
      aiahSetupSteps({
        steps: [null, { uses: './.github/actions/other' }, setupA, setupB],
      }),
      [setupA, setupB],
    )
  })
})
