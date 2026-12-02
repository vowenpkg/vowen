import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  REQUIRED_APP_SLUGS,
  SHARED_WORKFLOW_BASENAMES,
  type BranchProtectionPayload,
  type CacheEntry,
  type CheckSuitesPayload,
  type CliFlags,
  type CustomPropertyValue,
  type Finding,
  type RepoApiPayload,
  type Severity,
  type WorkflowsPayload,
} from '../../../../.vowen/scripts/lint-github-settings/types.mts'

describe('lint-github-settings/types', () => {
  it('defines REQUIRED_APP_SLUGS in alphabetical order', () => {
    assert.deepEqual(REQUIRED_APP_SLUGS, [
      'cursor',
      'vowen-security',
      'vowen-trufflehog',
    ])
    assert.deepEqual([...REQUIRED_APP_SLUGS], REQUIRED_APP_SLUGS.toSorted())
  })

  it('defines SHARED_WORKFLOW_BASENAMES in alphabetical order with .yml extensions', () => {
    assert.deepEqual(SHARED_WORKFLOW_BASENAMES, [
      'build.yml',
      'install.yml',
      'lint.yml',
      'release.yml',
      'setup.yml',
      'test.yml',
    ])
    assert.deepEqual(
      [...SHARED_WORKFLOW_BASENAMES],
      SHARED_WORKFLOW_BASENAMES.toSorted(),
    )
    for (const name of SHARED_WORKFLOW_BASENAMES) {
      assert.match(name, /^[a-z-]+\.yml$/)
    }
  })

  it('supports the exported payload, finding, cache, and CLI flag shapes', () => {
    const severity: Severity = 'error'
    const finding: Finding = {
      current: false,
      expected: true,
      fixPatch: { delete_branch_on_merge: true },
      fixRequires: 'admin',
      fixUrl: 'https://api.github.com/repos/org/repo',
      fixable: true,
      rule: 'delete-branch-on-merge',
      severity,
    }
    const cacheEntry: CacheEntry = {
      findings: [finding],
      pass: false,
      repo: 'org/repo',
      ttl: 3600,
      verifiedAt: '2026-01-01T00:00:00.000Z',
    }
    const flags: CliFlags = {
      fix: false,
      force: true,
      json: false,
    }
    const repo: RepoApiPayload = {
      default_branch: 'main',
      full_name: 'org/repo',
      private: false,
    }
    const protection: BranchProtectionPayload = {
      allow_deletions: { enabled: false },
      allow_force_pushes: { enabled: false },
      enforce_admins: { enabled: true },
      required_pull_request_reviews: {
        dismiss_stale_reviews: true,
        require_code_owner_reviews: true,
        required_approving_review_count: 1,
      },
      required_signatures: { enabled: true },
    }
    const prop: CustomPropertyValue = {
      property_name: 'doesnt-touch-customers',
      value: 'false',
    }
    const suites: CheckSuitesPayload = {
      check_suites: [{ app: { slug: REQUIRED_APP_SLUGS[0] } }],
    }
    const workflows: WorkflowsPayload = {
      workflows: [
        {
          name: 'Lint',
          path: `.github/workflows/${SHARED_WORKFLOW_BASENAMES[2]}`,
          state: 'active',
        },
      ],
    }

    assert.equal(cacheEntry.findings[0]?.rule, 'delete-branch-on-merge')
    assert.equal(flags.force, true)
    assert.equal(repo.default_branch, 'main')
    assert.equal(protection.required_signatures?.enabled, true)
    assert.equal(prop.value, 'false')
    assert.equal(suites.check_suites?.[0]?.app?.slug, 'cursor')
    assert.equal(workflows.workflows?.[0]?.path, '.github/workflows/lint.yml')
  })
})
