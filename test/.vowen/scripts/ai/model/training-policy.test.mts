import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { beforeEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface RepoIdentity {
  owner: string
  repo: string
  gitRoot: string
}

interface PolicyMockState {
  resolvedRepos: Map<string, RepoIdentity | undefined>
  freshOwners: Set<string>
  publicRepos: Set<string>
  refreshCalls: string[]
  refreshThrowsFor: Set<string>
  isPublicThrowsFor: Set<string>
}

const MOCK_KEY = Symbol.for('vowen.model-training-policy.test.mocks')

function createDefaultState(): PolicyMockState {
  return {
    resolvedRepos: new Map(),
    freshOwners: new Set(),
    publicRepos: new Set(),
    refreshCalls: [],
    refreshThrowsFor: new Set(),
    isPublicThrowsFor: new Set(),
  }
}

const mockState = createDefaultState()
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(process.cwd(), '.vowen/scripts')
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'ai/model/training-policy.mts'),
).href
const PATH_TO_REPO_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'fs/path-to-repo.mts'),
).href
const REPO_VISIBILITY_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'github/repo-visibility.mts'),
).href
const MOCK_QUERY = '?training-policy-mock=1'

const MOCK_MODULES = new Map<string, string>([
  [
    PATH_TO_REPO_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-training-policy.test.mocks')]
export function resolvePathToRepoCached(filePath) {
  return s().resolvedRepos.get(filePath)
}
`,
  ],
  [
    REPO_VISIBILITY_URL,
    `
const s = () => globalThis[Symbol.for('vowen.model-training-policy.test.mocks')]
export function rosterIsFresh(owner) {
  return s().freshOwners.has(owner.toLowerCase())
}
export async function refreshOwnerRoster(owner) {
  s().refreshCalls.push(owner)
  if (s().refreshThrowsFor.has(owner.toLowerCase())) {
    throw new Error('gh failed')
  }
  s().freshOwners.add(owner.toLowerCase())
  return true
}
export function isRepoPublic(owner, repo) {
  const key = owner.toLowerCase() + '/' + repo.toLowerCase()
  if (s().isPublicThrowsFor.has(key)) {
    throw new Error('db failed')
  }
  return s().publicRepos.has(key)
}
`,
  ],
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (MOCK_MODULES.has(resolved.url)) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    const baseUrl = url.endsWith(MOCK_QUERY)
      ? url.slice(0, -MOCK_QUERY.length)
      : ''
    const source = MOCK_MODULES.get(baseUrl)
    if (source !== undefined) {
      return {
        format: 'module',
        shortCircuit: true,
        source,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  MODELS_THAT_TRAIN,
  canUseTrainingModels,
  disableTrainingModelBypass,
  enableTrainingModelBypass,
  extractFilePathsFromRequest,
  filterLadderForTrainingPolicy,
  getAccessedRepoStats,
  getTrainingBlockReason,
  isTrainingModelBypassEnabled,
  modelTrainsOnData,
  recordFileAccess,
  recordFileAccesses,
  resetTrainingPolicyState,
} = await import('../../../../../.vowen/scripts/ai/model/training-policy.mts')

describe('model-training-policy', () => {
  beforeEach(() => {
    Object.assign(mockState, createDefaultState())
    resetTrainingPolicyState()
  })

  it('identifies models that train on user data', () => {
    assert.equal(MODELS_THAT_TRAIN.has('big-pickle'), true)
    assert.equal(modelTrainsOnData('big-pickle'), true)
    assert.equal(modelTrainsOnData('OPENCODE/BIG-PICKLE'), true)
    assert.equal(modelTrainsOnData('experimental-model-free'), true)
    assert.equal(modelTrainsOnData('model-free-tier'), false)
    assert.equal(modelTrainsOnData('anthropic/claude-sonnet'), false)
  })

  it('allows training models for fresh public repos and deduplicates repo checks', async () => {
    mockState.resolvedRepos.set('/work/pub/a.ts', {
      owner: 'PublicOrg',
      repo: 'OpenRepo',
      gitRoot: '/work/pub',
    })
    mockState.resolvedRepos.set('/work/pub/b.ts', {
      owner: 'publicorg',
      repo: 'openrepo',
      gitRoot: '/work/pub',
    })
    mockState.freshOwners.add('publicorg')
    mockState.publicRepos.add('publicorg/openrepo')

    await recordFileAccesses(['/work/pub/a.ts', '/work/pub/b.ts'])

    assert.deepEqual(mockState.refreshCalls, [])
    assert.equal(canUseTrainingModels(), true)
    assert.equal(getTrainingBlockReason(), undefined)

    const stats = getAccessedRepoStats()
    assert.equal(stats.contaminated, false)
    assert.equal(stats.contaminationReason, undefined)
    assert.equal(stats.bypassEnabled, false)
    assert.equal(stats.repos.length, 1)
    assert.equal(Object.getPrototypeOf(stats.repos[0]), null)
    assert.equal(stats.repos[0]?.key, 'publicorg/openrepo')
    assert.equal(stats.repos[0]?.isPrivate, false)
    assert.equal(typeof stats.repos[0]?.firstAccessedAt, 'number')
  })

  it('refreshes stale roster and contaminates on private repos', async () => {
    mockState.resolvedRepos.set('/work/priv/secret.ts', {
      owner: 'Acme',
      repo: 'SecretApp',
      gitRoot: '/work/priv',
    })

    await recordFileAccess('/work/priv/secret.ts')

    assert.deepEqual(mockState.refreshCalls, ['Acme'])
    assert.equal(canUseTrainingModels(), false)
    assert.match(
      getTrainingBlockReason() ?? '',
      /private repo acme\/secretapp \(triggered by: \/work\/priv\/secret\.ts\)/,
    )
  })

  it('contaminates on unknown repo and preserves the first contamination reason', async () => {
    await recordFileAccess('/untracked/file.ts')
    assert.equal(canUseTrainingModels(), false)
    const firstReason = getTrainingBlockReason()
    assert.match(firstReason ?? '', /unknown repo \(no git root or origin\)/)

    mockState.resolvedRepos.set('/work/priv/two.ts', {
      owner: 'Acme',
      repo: 'SecondPriv',
      gitRoot: '/work/priv',
    })
    await recordFileAccess('/work/priv/two.ts')
    assert.equal(getTrainingBlockReason(), firstReason)
  })

  it('fails closed when roster refresh or visibility lookup throws', async () => {
    mockState.resolvedRepos.set('/work/err/a.ts', {
      owner: 'BrokenOrg',
      repo: 'RepoA',
      gitRoot: '/work/err',
    })
    mockState.refreshThrowsFor.add('brokenorg')

    await recordFileAccess('/work/err/a.ts')
    assert.equal(canUseTrainingModels(), false)
    assert.match(
      getTrainingBlockReason() ?? '',
      /private repo brokenorg\/repoa/,
    )
  })

  it('supports bypass enable/disable and filters failover ladders', async () => {
    const ladder = [
      { id: 'free-seat', model: 'big-pickle' },
      { id: 'paid-seat', model: 'claude-sonnet' },
      { id: 'default-seat' },
    ] as const

    assert.equal(filterLadderForTrainingPolicy(ladder), ladder)

    await recordFileAccess('/outside/repo.ts')
    assert.equal(canUseTrainingModels(), false)
    assert.deepEqual(filterLadderForTrainingPolicy(ladder), [
      { id: 'paid-seat', model: 'claude-sonnet' },
      { id: 'default-seat' },
    ])

    enableTrainingModelBypass()
    assert.equal(isTrainingModelBypassEnabled(), true)
    assert.equal(canUseTrainingModels(), true)
    assert.equal(getTrainingBlockReason(), undefined)
    assert.equal(filterLadderForTrainingPolicy(ladder), ladder)

    disableTrainingModelBypass()
    assert.equal(isTrainingModelBypassEnabled(), false)
    assert.equal(canUseTrainingModels(), false)
    assert.ok(getTrainingBlockReason())
  })

  it('extracts deduplicated file paths from nested request bodies and skips system prefixes', () => {
    const body = {
      system: [
        '/Users/dev/project/src/app.ts and "/Users/dev/project/src/app.ts"',
        "read '/opt/work/lib/index.mts' and `/a/bc`",
      ],
      messages: [
        {
          content: [
            { text: 'ignore /dev/null /tmp/scratch.txt /var/log/syslog' },
            { text: 'keep /srv/service/handler.ts' },
          ],
        },
        null,
        42,
        true,
      ],
    }

    assert.deepEqual(extractFilePathsFromRequest(body), [
      '/Users/dev/project/src/app.ts',
      '/opt/work/lib/index.mts',
      '/srv/service/handler.ts',
    ])
    assert.deepEqual(extractFilePathsFromRequest(undefined), [])
  })
})
