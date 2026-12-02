import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ALWAYS_TRACKED_GITHUB_PREFIXES,
  ALWAYS_TRACKED_PREFIXES,
  isAlwaysTrackedGitHubSurface,
  isAlwaysTrackedSurface,
} from '../../../../.vowen/scripts/github/tracked-surface.mts'

test('ALWAYS_TRACKED_PREFIXES and ALWAYS_TRACKED_GITHUB_PREFIXES expose expected entries', () => {
  assert.ok(ALWAYS_TRACKED_GITHUB_PREFIXES.includes('.github/workflows/'))
  assert.ok(ALWAYS_TRACKED_GITHUB_PREFIXES.includes('.github/dependabot.yml'))
  assert.ok(ALWAYS_TRACKED_PREFIXES.includes('.npmrc'))
  assert.ok(ALWAYS_TRACKED_PREFIXES.includes('scripts/repo/bootstrap/'))
})

test('isAlwaysTrackedGitHubSurface matches workflow, dependabot, nested and bare action dirs, and normalizes backslashes', () => {
  assert.equal(isAlwaysTrackedGitHubSurface('.github/dependabot.yml'), true)
  assert.equal(isAlwaysTrackedGitHubSurface('.github\\dependabot.yml'), true)
  assert.equal(
    isAlwaysTrackedGitHubSurface('.github/workflows/ci-gates.yml'),
    true,
  )
  assert.equal(
    isAlwaysTrackedGitHubSurface(
      '.github\\workflows\\cron-weekly-odai-cache.yml',
    ),
    true,
  )
  assert.equal(
    isAlwaysTrackedGitHubSurface('.github/actions/vowen/setup/action.yml'),
    true,
  )
  assert.equal(
    isAlwaysTrackedGitHubSurface('.github/actions/vowen/setup'),
    true,
  )
  assert.equal(
    isAlwaysTrackedGitHubSurface('.github/actions/vowen/other/action.yml'),
    false,
  )
  assert.equal(isAlwaysTrackedGitHubSurface('.github/CODEOWNERS'), false)
  assert.equal(isAlwaysTrackedGitHubSurface('.npmrc'), false)
})

test('isAlwaysTrackedSurface matches non-GitHub exact files, directory prefixes, GitHub surfaces, and rejects unrelated paths', () => {
  assert.equal(isAlwaysTrackedSurface('.npmrc'), true)
  assert.equal(isAlwaysTrackedSurface('.npmrc.local'), false)
  assert.equal(isAlwaysTrackedSurface('.git-hooks/pre-commit'), true)
  assert.equal(
    isAlwaysTrackedSurface('scripts\\repo\\bootstrap\\install.mjs'),
    true,
  )
  assert.equal(
    isAlwaysTrackedSurface('.github/actions/vowen/_shared/helper.mts'),
    true,
  )
  assert.equal(isAlwaysTrackedSurface('src/index.ts'), false)
})
