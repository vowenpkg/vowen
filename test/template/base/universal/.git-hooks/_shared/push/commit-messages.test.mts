import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import type * as CommitMessagesModule from '../../../../../../template/base/universal/.git-hooks/_shared/push/commit-messages.mts'

interface LogEntry {
  level: 'fail' | 'info'
  text: string
}

interface MockState {
  debugCalls: string[]
  exemption: {
    exempt: Array<{ oneline: string; sha: string }>
    scanned: string[]
    tags: string[]
    unverifiedTags: string[]
  }
  gitCalls: string[][]
  logs: LogEntry[]
  messages: Map<string, string>
  onelines: Map<string, string>
  reported: Array<{ exemption: unknown; scanLabel: string }>
  resolveCalls: Array<{ range: string; remote: string; options: unknown }>
}

const MOCK_KEY = Symbol.for('vowen.commit-messages.test.mocks')
const mockState: MockState = {
  debugCalls: [],
  exemption: { exempt: [], scanned: [], tags: [], unverifiedTags: [] },
  gitCalls: [],
  logs: [],
  messages: new Map(),
  onelines: new Map(),
  reported: [],
  resolveCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const COMMIT_MESSAGES_PATH = path.resolve(
  process.cwd(),
  'template/base/universal/.git-hooks/_shared/push/commit-messages.mts',
)
const COMMIT_MESSAGES_URL = pathToFileURL(COMMIT_MESSAGES_PATH).href

const MOCK_RUNTIME_URL = 'mock:commit-messages-runtime?v=1'
const MOCK_CHECK_OUTPUT_URL = 'mock:commit-messages-check-output?v=1'
const MOCK_GIT_URL = 'mock:commit-messages-git?v=1'
const MOCK_RELEASE_TAGS_URL = 'mock:commit-messages-release-tags?v=1'

const MOCK_SOURCES = new Map<string, string>([
  [
    MOCK_RUNTIME_URL,
    `
const state = globalThis[Symbol.for('vowen.commit-messages.test.mocks')]
const logger = {
  fail: msg => state.logs.push({ level: 'fail', text: String(msg) }),
  info: msg => state.logs.push({ level: 'info', text: String(msg) }),
}
export function getDefaultLogger() {
  return logger
}
`,
  ],
  [
    MOCK_CHECK_OUTPUT_URL,
    `
const state = globalThis[Symbol.for('vowen.commit-messages.test.mocks')]
export function debugCheck(msg) {
  state.debugCalls.push(String(msg))
}
`,
  ],
  [
    MOCK_GIT_URL,
    `
const state = globalThis[Symbol.for('vowen.commit-messages.test.mocks')]
export function git(...args) {
  state.gitCalls.push(args)
  const sha = args[args.length - 1]
  if (args.includes('--oneline')) {
    return state.onelines.get(sha) ?? (sha + ' commit')
  }
  return state.messages.get(sha) ?? ''
}
`,
  ],
  [
    MOCK_RELEASE_TAGS_URL,
    `
const state = globalThis[Symbol.for('vowen.commit-messages.test.mocks')]
export function resolveRewritableCommits(range, remote, options) {
  state.resolveCalls.push({ range, remote, options })
  return state.exemption
}
export function reportReleaseTagExemption(exemption, scanLabel) {
  state.reported.push({ exemption, scanLabel })
}
`,
  ],
])

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === COMMIT_MESSAGES_URL) {
      if (specifier === '../runtime.mts') {
        return { shortCircuit: true, url: MOCK_RUNTIME_URL }
      }
      if (specifier === '../check-output.mts') {
        return { shortCircuit: true, url: MOCK_CHECK_OUTPUT_URL }
      }
      if (specifier === '../git.mts') {
        return { shortCircuit: true, url: MOCK_GIT_URL }
      }
      if (specifier === './release-tags.mts') {
        return { shortCircuit: true, url: MOCK_RELEASE_TAGS_URL }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { scanCommitMessages } = (await import(
  COMMIT_MESSAGES_URL
)) as typeof CommitMessagesModule

function resetMocks(t: test.TestContext): void {
  mockState.debugCalls = []
  mockState.exemption = {
    exempt: [],
    scanned: [],
    tags: [],
    unverifiedTags: [],
  }
  mockState.gitCalls = []
  mockState.logs = []
  mockState.messages = new Map()
  mockState.onelines = new Map()
  mockState.reported = []
  mockState.resolveCalls = []
  t.after(() => {
    mockState.debugCalls = []
    mockState.gitCalls = []
    mockState.logs = []
    mockState.messages = new Map()
    mockState.onelines = new Map()
    mockState.reported = []
    mockState.resolveCalls = []
  })
}

test('scanCommitMessages returns 0 for clean commits and skips empty SHAs', t => {
  resetMocks(t)
  mockState.exemption = {
    exempt: [],
    scanned: ['', 'abc1234'],
    tags: [],
    unverifiedTags: [],
  }
  mockState.messages.set('abc1234', 'feat: clean commit message')

  const errors = scanCommitMessages('main..HEAD', 'origin')
  assert.equal(errors, 0)
  assert.equal(mockState.logs.length, 0)
  assert.deepEqual(mockState.resolveCalls, [
    { options: { cwd: undefined }, range: 'main..HEAD', remote: 'origin' },
  ])
  assert.deepEqual(mockState.reported, [
    { exemption: mockState.exemption, scanLabel: 'AI-attribution' },
  ])
  assert.deepEqual(mockState.gitCalls, [
    ['log', '-1', '--format=%B', 'abc1234'],
  ])
})

test('scanCommitMessages reports AI attribution across multiple commits and forwards cwd', t => {
  resetMocks(t)
  mockState.exemption = {
    exempt: [],
    scanned: ['sha1111', 'sha2222', 'sha3333'],
    tags: [],
    unverifiedTags: [],
  }
  mockState.messages.set('sha1111', 'feat: first\n\nGenerated with Claude')
  mockState.messages.set('sha2222', 'fix: ordinary commit')
  mockState.messages.set(
    'sha3333',
    'chore: third\n\nCo-Authored-By: Claude <noreply@anthropic.com>',
  )
  mockState.onelines.set('sha1111', 'sha1111 feat: first')
  mockState.onelines.set('sha3333', 'sha3333 chore: third')

  const errors = scanCommitMessages('origin/main..HEAD', 'upstream', {
    cwd: '/tmp/sample-repo',
  })
  assert.equal(errors, 2)
  assert.deepEqual(mockState.resolveCalls, [
    {
      options: { cwd: '/tmp/sample-repo' },
      range: 'origin/main..HEAD',
      remote: 'upstream',
    },
  ])
  assert.deepEqual(mockState.gitCalls[0], [
    '-C',
    '/tmp/sample-repo',
    'log',
    '-1',
    '--format=%B',
    'sha1111',
  ])
  assert.equal(mockState.logs.filter(l => l.level === 'fail').length, 1)
  assert.ok(mockState.logs.some(l => l.text.includes('sha1111 feat: first')))
  assert.ok(mockState.logs.some(l => l.text.includes('sha3333 chore: third')))
  assert.ok(
    mockState.logs.some(l => l.text.includes('git rebase -i origin/main')),
  )
})
