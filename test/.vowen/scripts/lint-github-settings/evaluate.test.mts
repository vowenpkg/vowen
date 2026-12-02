import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  evaluate,
  severityOverride,
} from '../../../../.vowen/scripts/lint-github-settings/evaluate.mts'
import type {
  BranchProtectionPayload,
  RepoApiPayload,
} from '../../../../.vowen/scripts/lint-github-settings/types.mts'
import { REQUIRED_APP_SLUGS } from '../../../../.vowen/scripts/lint-github-settings/types.mts'

function makeCompliantRepo(
  overrides?: Partial<RepoApiPayload>,
): RepoApiPayload {
  return {
    allow_auto_merge: true,
    allow_merge_commit: false,
    allow_rebase_merge: false,
    allow_squash_merge: true,
    allow_update_branch: true,
    default_branch: 'main',
    delete_branch_on_merge: true,
    has_discussions: false,
    has_issues: true,
    has_projects: false,
    has_wiki: false,
    private: false,
    pull_request_creation_policy: 'collaborators_only',
    web_commit_signoff_required: true,
    ...overrides,
  }
}

function makeCompliantProtection(
  overrides?: Partial<BranchProtectionPayload>,
): BranchProtectionPayload {
  return {
    allow_deletions: { enabled: false },
    allow_force_pushes: { enabled: false },
    enforce_admins: { enabled: true },
    required_pull_request_reviews: {
      dismiss_stale_reviews: true,
      required_approving_review_count: 1,
    },
    required_signatures: { enabled: true },
    ...overrides,
  }
}

describe('lint-github-settings/evaluate', () => {
  describe('severityOverride', () => {
    const branchRules = [
      'branch-protection-allow-deletions',
      'branch-protection-allow-force-pushes',
      'branch-protection-dismiss-stale-reviews',
      'branch-protection-enforce-admins',
      'branch-protection-exists',
      'branch-protection-required-pr-reviews',
      'branch-protection-required-signatures',
    ]

    const customerRules = [
      'has_discussions must be false',
      'has_projects must be false',
      'has_wiki must be false',
      'pull_request_creation_policy must be collaborators_only',
    ]

    it('defaults to error when no opt-out property is true', () => {
      for (const rule of [...branchRules, ...customerRules, 'other-rule']) {
        assert.equal(severityOverride(rule, {}), 'error')
        assert.equal(
          severityOverride(rule, {
            'disable-github-actions-security': 'false',
            'doesnt-touch-customers': 'false',
            'temporarily-doesnt-touch-customers': null,
          }),
          'error',
        )
      }
    })

    it('downgrades branch protection rules when disable-github-actions-security is true', () => {
      const props = { 'disable-github-actions-security': 'true' }
      for (const rule of branchRules) {
        assert.equal(severityOverride(rule, props), 'warn')
      }
      assert.equal(severityOverride('has_wiki must be false', props), 'error')
    })

    it('downgrades customer-facing rules when doesnt-touch-customers or temporarily-doesnt-touch-customers is true', () => {
      for (const propKey of [
        'doesnt-touch-customers',
        'temporarily-doesnt-touch-customers',
      ]) {
        const props = { [propKey]: 'true' }
        for (const rule of customerRules) {
          assert.equal(severityOverride(rule, props), 'warn')
        }
        assert.equal(
          severityOverride('branch-protection-exists', props),
          'error',
        )
      }
    })
  })

  describe('evaluate', () => {
    const allApps = new Set<string>(REQUIRED_APP_SLUGS)

    it('returns no findings for compliant public and private repositories', () => {
      assert.deepEqual(
        evaluate(
          'org/public-repo',
          makeCompliantRepo({ issue_creation_policy: 'all_users' }),
          makeCompliantProtection(),
          allApps,
          [],
          {},
        ),
        [],
      )

      assert.deepEqual(
        evaluate(
          'org/private-repo',
          makeCompliantRepo({ has_issues: false, private: true }),
          makeCompliantProtection(),
          allApps,
          [],
          {},
        ),
        [],
      )
    })

    it('reports fixable and manual repo settings violations for public and private repos', () => {
      const publicFindings = evaluate(
        'org/bad-public',
        {
          allow_auto_merge: false,
          allow_merge_commit: true,
          allow_rebase_merge: true,
          allow_squash_merge: false,
          allow_update_branch: false,
          default_branch: 'master',
          delete_branch_on_merge: false,
          has_discussions: true,
          has_issues: false,
          has_projects: true,
          has_wiki: true,
          issue_creation_policy: 'collaborators_only',
          private: false,
          pull_request_creation_policy: 'all',
          web_commit_signoff_required: false,
        },
        makeCompliantProtection(),
        allApps,
        [],
        { 'doesnt-touch-customers': 'true' },
      )

      const byRule = new Map(publicFindings.map(f => [f.rule, f]))
      assert.equal(byRule.get('default_branch must be main')?.fixable, false)
      assert.equal(
        byRule.get('default_branch must be main')?.fixPatch,
        undefined,
      )
      assert.equal(byRule.get('has_wiki must be false')?.severity, 'warn')
      assert.equal(byRule.get('has_wiki must be false')?.fixable, true)
      assert.deepEqual(byRule.get('has_wiki must be false')?.fixPatch, {
        has_wiki: false,
      })
      assert.equal(
        byRule.get('has_wiki must be false')?.fixRequires,
        'repo:admin',
      )
      assert.equal(
        byRule.get('has_discussions must be false')?.severity,
        'warn',
      )
      assert.equal(byRule.get('has_projects must be false')?.severity, 'warn')
      assert.equal(
        byRule.get('pull_request_creation_policy must be collaborators_only')
          ?.severity,
        'warn',
      )
      assert.deepEqual(
        byRule.get('has_issues must be true (public repo)')?.fixPatch,
        { has_issues: true },
      )
      assert.deepEqual(
        byRule.get('issue_creation_policy must be all_users (public repo)')
          ?.fixPatch,
        { issue_creation_policy: 'all_users' },
      )
      assert.deepEqual(
        byRule.get('web_commit_signoff_required must be true')?.fixPatch,
        { web_commit_signoff_required: true },
      )
      assert.equal(publicFindings.length, 14)

      const privateFindings = evaluate(
        'org/bad-private',
        makeCompliantRepo({ has_issues: true, private: true }),
        makeCompliantProtection(),
        allApps,
        [],
        {},
      )
      assert.equal(privateFindings.length, 1)
      assert.equal(
        privateFindings[0]?.rule,
        'has_issues must be false (private repo)',
      )
      assert.deepEqual(privateFindings[0]?.fixPatch, { has_issues: false })
    })

    it('reports missing branch protection and individual protection sub-rule failures', () => {
      const missingProtection = evaluate(
        'org/no-protect',
        makeCompliantRepo(),
        undefined,
        allApps,
        [],
        { 'disable-github-actions-security': 'true' },
      )
      assert.equal(missingProtection.length, 1)
      assert.equal(
        missingProtection[0]?.rule,
        'main branch protection must exist',
      )
      assert.equal(missingProtection[0]?.severity, 'warn')
      assert.equal(
        missingProtection[0]?.fixUrl,
        'https://github.com/org/no-protect/settings/branches',
      )

      const missingPrReviews = evaluate(
        'org/no-pr-reviews',
        makeCompliantRepo(),
        {
          allow_deletions: { enabled: true },
          allow_force_pushes: { enabled: true },
          enforce_admins: { enabled: false },
          required_signatures: { enabled: false },
        },
        allApps,
        [],
        {},
      )
      assert.deepEqual(
        missingPrReviews.map(f => f.rule),
        [
          'main branch protection: required_signatures must be enabled',
          'main branch protection: required_pull_request_reviews must be enabled',
          'main branch protection: allow_force_pushes must be disabled',
          'main branch protection: allow_deletions must be disabled',
          'main branch protection: enforce_admins must be enabled',
        ],
      )

      const weakPrReviews = evaluate(
        'org/weak-pr-reviews',
        makeCompliantRepo(),
        {
          required_pull_request_reviews: {},
        },
        allApps,
        [],
        {},
      )
      const weakByRule = new Map(weakPrReviews.map(f => [f.rule, f]))
      assert.equal(
        weakByRule.get(
          'main branch protection: required_signatures must be enabled',
        )?.current,
        false,
      )
      assert.equal(
        weakByRule.get(
          'main branch protection: required_approving_review_count must be ≥ 1',
        )?.current,
        0,
      )
      assert.equal(
        weakByRule.get(
          'main branch protection: dismiss_stale_reviews must be enabled',
        )?.current,
        false,
      )
      assert.equal(
        weakByRule.get('main branch protection: enforce_admins must be enabled')
          ?.current,
        false,
      )
    })

    it('reports missing required apps and local workflow shadows with default_branch fallback', () => {
      const findings = evaluate(
        'org/apps-and-shadows',
        makeCompliantRepo({ default_branch: undefined }),
        makeCompliantProtection(),
        new Set(['cursor']),
        [{ basename: 'lint.yml', localPath: '.github/workflows/lint.yml' }],
        {},
      )

      const rules = findings.map(f => f.rule)
      assert.ok(rules.includes('default_branch must be main'))
      assert.ok(rules.includes('GitHub App must be installed: vowen-security'))
      assert.ok(
        rules.includes('GitHub App must be installed: vowen-trufflehog'),
      )
      const shadow = findings.find(
        f => f.rule === 'Local workflow shadows a shared one: lint.yml',
      )
      assert.ok(shadow)
      assert.equal(
        shadow.fixUrl,
        'https://github.com/org/apps-and-shadows/blob/main/.github/workflows/lint.yml',
      )
      assert.equal(shadow.fixable, false)
    })
  })
})
