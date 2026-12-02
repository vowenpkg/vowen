import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

interface CheckMockState {
  setRepoRoot?: ((root: string | undefined) => void) | undefined
}

const MOCK_KEY = Symbol.for(
  'vowen.agent-offload-routes-are-declared.test.mocks',
)
const mockState: CheckMockState = {}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/agent-offload-routes-are-declared.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?agent-offload-routes-mock=1'

const PATHS_WRAPPER_SOURCE = `
import * as realPaths from ${JSON.stringify(PATHS_URL)}
const state = globalThis[Symbol.for('vowen.agent-offload-routes-are-declared.test.mocks')]
export let REPO_ROOT = realPaths.REPO_ROOT
state.setRepoRoot = root => {
  REPO_ROOT = root ?? realPaths.REPO_ROOT
}
`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      const resolved = nextResolve(specifier, context)
      if (resolved.url === PATHS_URL) {
        return { ...resolved, url: `${resolved.url}${MOCK_QUERY}` }
      }
      return resolved
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === `${PATHS_URL}${MOCK_QUERY}`) {
      return {
        format: 'module',
        shortCircuit: true,
        source: PATHS_WRAPPER_SOURCE,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  OPT_OUT_MARKER,
  ROUTE_REFERENCE_PREFIX,
  SCRIPT_META,
  agentFiles,
  findRoutingGaps,
  main,
  readAgentDeclaration,
} =
  await import('../../../../.vowen/scripts/check/agent-offload-routes-are-declared.mts')

describe('agent-offload-routes-are-declared', () => {
  const originalArgv = [...process.argv]
  const originalDebug = process.env['SOCKET_DEBUG']

  afterEach(() => {
    mockState.setRepoRoot?.(undefined)
    process.argv = [...originalArgv]
    if (originalDebug === undefined) {
      delete process.env['SOCKET_DEBUG']
    } else {
      process.env['SOCKET_DEBUG'] = originalDebug
    }
  })

  function createTempRepo(t: { after: (fn: () => void) => void }): {
    root: string
    agentsDir: string
  } {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-routes-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const agentsDir = path.join(root, '.claude', 'agents', 'vowen')
    mkdirSync(agentsDir, { recursive: true })
    return { agentsDir, root }
  }

  it('exports expected constants and script metadata', () => {
    assert.equal(OPT_OUT_MARKER, 'offload: none')
    assert.equal(ROUTE_REFERENCE_PREFIX, '.vowen/scripts/ai/agent-offload.mts#')
    assert.equal(SCRIPT_META.json, 'result')
    assert.ok(SCRIPT_META.describe.length > 0)
    assert.ok(SCRIPT_META.help?.includes(OPT_OUT_MARKER))
  })

  it('reads frontmatter routes, legacy prose, opt-outs, and filename fallbacks', () => {
    const byRouteRef = readAgentDeclaration(
      '.claude/agents/vowen/code-reviewer.md',
      [
        '---',
        'name: code-reviewer',
        `route: ${ROUTE_REFERENCE_PREFIX}code-reviewer`,
        '---',
        'Delegate via route.',
      ].join('\n'),
    )
    assert.deepEqual(byRouteRef, {
      agent: 'code-reviewer',
      declaresBackend: true,
      file: '.claude/agents/vowen/code-reviewer.md',
      optsOut: false,
      routeReference: `${ROUTE_REFERENCE_PREFIX}code-reviewer`,
    })

    const byLegacyProseWithModel = readAgentDeclaration(
      '.claude/agents/vowen/fix.md',
      [
        '---',
        'name: fix',
        '---',
        'Run opencode with fireworks-ai/accounts/fireworks/models/deepseek-v4-flash-0731.',
      ].join('\n'),
    )
    assert.equal(byLegacyProseWithModel.declaresBackend, true)

    const missingModelInProse = readAgentDeclaration(
      '.claude/agents/vowen/fix.md',
      ['---', 'name: fix', '---', 'Run opencode without model id.'].join('\n'),
    )
    assert.equal(missingModelInProse.declaresBackend, false)

    const codexAgentFromBasename = readAgentDeclaration(
      '.claude/agents/vowen/pr-review.md',
      'Run the diff loop through codex.',
    )
    assert.equal(codexAgentFromBasename.agent, 'pr-review')
    assert.equal(codexAgentFromBasename.declaresBackend, true)

    const claudeNative = readAgentDeclaration(
      '.claude/agents/vowen/security-reviewer.md',
      [
        '---',
        'name: security-reviewer',
        '---',
        `${OPT_OUT_MARKER}: needs CLAUDE.md`,
      ].join('\n'),
    )
    assert.equal(claudeNative.declaresBackend, false)
    assert.equal(claudeNative.optsOut, true)
  })

  it('detects all routing gap shapes and accepts compliant declarations', () => {
    const gaps = findRoutingGaps([
      {
        agent: 'unknown-agent',
        declaresBackend: false,
        file: 'unknown.md',
        optsOut: false,
      },
      {
        agent: 'security-reviewer',
        declaresBackend: false,
        file: 'security.md',
        optsOut: true,
      },
      {
        agent: 'code-reviewer',
        declaresBackend: true,
        file: 'code-reviewer-optout.md',
        optsOut: true,
      },
      {
        agent: 'fix',
        declaresBackend: false,
        file: 'fix.md',
        optsOut: false,
      },
      {
        agent: 'pr-review',
        declaresBackend: false,
        file: 'pr-review.md',
        optsOut: false,
      },
      {
        agent: 'refactor-cleaner',
        declaresBackend: true,
        file: 'refactor-cleaner.md',
        optsOut: false,
      },
    ])

    assert.equal(gaps.length, 4)
    assert.match(gaps[0]!, /unknown\.md: 'unknown-agent' has no entry/)
    assert.match(
      gaps[1]!,
      /code-reviewer-optout\.md: 'code-reviewer' is routed to opencode.*declares 'offload: none'/,
    )
    assert.match(
      gaps[2]!,
      /fix\.md: 'fix' is routed to opencode.*or the model fireworks-ai\//,
    )
    assert.match(
      gaps[3]!,
      /pr-review\.md: 'pr-review' is routed to codex.*never name that backend\./,
    )
    assert.doesNotMatch(gaps[3]!, /or the model/)
  })

  it('discovers vowen agent markdown files in a repository root', t => {
    const { agentsDir, root } = createTempRepo(t)
    writeFileSync(path.join(agentsDir, 'code-reviewer.md'), '# reviewer\n')
    writeFileSync(path.join(agentsDir, 'notes.txt'), 'ignored\n')

    const found = agentFiles(root)
    assert.deepEqual(found, [path.join(agentsDir, 'code-reviewer.md')])

    mockState.setRepoRoot?.(root)
    assert.deepEqual(agentFiles(), [path.join(agentsDir, 'code-reviewer.md')])
  })

  it('returns 1 when no vowen agent files exist', async t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-agent-empty-'))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    mockState.setRepoRoot?.(root)

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    const code = await main()
    assert.equal(code, 1)
    assert.match(stderrChunks.join(''), /No vowen agent files found/)
  })

  it('returns 1 and logs every gap when declarations violate routing rules', async t => {
    const { agentsDir, root } = createTempRepo(t)
    writeFileSync(
      path.join(agentsDir, 'mystery.md'),
      ['---', 'name: mystery', '---', 'No route or opt-out.'].join('\n'),
    )
    mockState.setRepoRoot?.(root)

    const stderrChunks: string[] = []
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    const code = await main()
    assert.equal(code, 1)
    assert.match(
      stderrChunks.join(''),
      /\.claude\/agents\/vowen\/mystery\.md: 'mystery' has no entry/,
    )
  })

  it('returns 0 and logs debug summary unless --quiet is set', async t => {
    const { agentsDir, root } = createTempRepo(t)
    writeFileSync(
      path.join(agentsDir, 'code-reviewer.md'),
      [
        '---',
        'name: code-reviewer',
        `route: ${ROUTE_REFERENCE_PREFIX}code-reviewer`,
        '---',
      ].join('\n'),
    )
    writeFileSync(
      path.join(agentsDir, 'security-reviewer.md'),
      ['---', 'name: security-reviewer', '---', OPT_OUT_MARKER].join('\n'),
    )
    mockState.setRepoRoot?.(root)

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    const infoLogs: unknown[][] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      infoLogs.push(args)
    })

    process.argv = ['node', 'agent-offload-routes-are-declared.mts']
    const verboseCode = await main()
    assert.equal(verboseCode, 0)
    assert.equal(infoLogs.length, 1)
    assert.match(
      String(infoLogs[0]?.[0]),
      /1 of 2 vowen agents offloaded; 1 declared Claude-native\./,
    )

    infoLogs.length = 0
    process.argv = ['node', 'agent-offload-routes-are-declared.mts', '--quiet']
    const quietCode = await main()
    assert.equal(quietCode, 0)
    assert.equal(infoLogs.length, 0)
  })

  it('executes the CLI entrypoint under isMainModule with mocked REPO_ROOT', t => {
    const { agentsDir, root } = createTempRepo(t)
    writeFileSync(
      path.join(agentsDir, 'code-reviewer.md'),
      [
        '---',
        'name: code-reviewer',
        `route: ${ROUTE_REFERENCE_PREFIX}code-reviewer`,
        '---',
      ].join('\n'),
    )
    const preloadPath = path.join(root, 'preload.mjs')
    const targetPath = path.join(
      SCRIPTS_DIR,
      'check/agent-offload-routes-are-declared.mts',
    )
    writeFileSync(
      preloadPath,
      [
        `import { registerHooks } from 'node:module'`,
        `const targetUrl = ${JSON.stringify(TARGET_URL)}`,
        `const pathsUrl = ${JSON.stringify(PATHS_URL)}`,
        `const wrapper = 'export const REPO_ROOT = ' + ${JSON.stringify(JSON.stringify(root))}`,
        `registerHooks({`,
        `  resolve(specifier, context, nextResolve) {`,
        `    if (context.parentURL === targetUrl) {`,
        `      const resolved = nextResolve(specifier, context)`,
        `      if (resolved.url === pathsUrl) return { ...resolved, url: resolved.url + '?cli-mock=1' }`,
        `      return resolved`,
        `    }`,
        `    return nextResolve(specifier, context)`,
        `  },`,
        `  load(url, context, nextLoad) {`,
        `    if (url === pathsUrl + '?cli-mock=1') return { format: 'module', shortCircuit: true, source: wrapper }`,
        `    return nextLoad(url, context)`,
        `  },`,
        `})`,
      ].join('\n'),
    )

    const res = spawnSync(
      process.execPath,
      ['--import', preloadPath, targetPath, '--quiet'],
      { encoding: 'utf8' },
    )
    assert.equal(res.status, 0, res.stderr)
  })
})
