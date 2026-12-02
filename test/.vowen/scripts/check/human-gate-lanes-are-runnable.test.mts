import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT_DEFAULT = fileURLToPath(new URL('../../../..', import.meta.url))
const TARGET_PATH = path.join(
  REPO_ROOT_DEFAULT,
  '.vowen/scripts/check/human-gate-lanes-are-runnable.mts',
)
const TARGET_URL = pathToFileURL(TARGET_PATH).href
const PATHS_URL = pathToFileURL(
  path.join(REPO_ROOT_DEFAULT, '.vowen/scripts/paths.mts'),
).href

const MOCK_KEY = Symbol.for('vowen.test.humanGateLanesMocks')
const mockState = {
  repoRoot: REPO_ROOT_DEFAULT,
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:human-gate-lanes-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export * from ${JSON.stringify(PATHS_URL)}
          const key = Symbol.for('vowen.test.humanGateLanesMocks')
          export let REPO_ROOT = globalThis[key].repoRoot
          globalThis[key].setRepoRoot = value => {
            REPO_ROOT = value
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:human-gate-lanes-paths' }
    }
    return nextResolve(specifier, context)
  },
})

const { collectLanes, findLaneDefects, isPhraseLane, laneDefects, main } =
  await import('../../../../.vowen/scripts/check/human-gate-lanes-are-runnable.mts')

const stateWithSetters = mockState as typeof mockState & {
  setRepoRoot?: (value: string) => void
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function makeTempRepo(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hgl-unit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeComposer(root: string, content: string): void {
  const composerPath = path.join(root, '.vowen/scripts/cli/human-gate.mts')
  mkdirSync(path.dirname(composerPath), { recursive: true })
  writeFileSync(composerPath, content, 'utf8')
}

function createCliHarness(t: { after: (fn: () => void) => void }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-hgl-cli-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const hookPath = path.join(dir, 'preload.mjs')
  writeFileSync(
    hookPath,
    `
import { registerHooks } from 'node:module'

const targetUrl = ${JSON.stringify(TARGET_URL)}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === targetUrl && specifier === '../paths.mts') {
      return { shortCircuit: true, url: 'mock:cli-hgl-paths' }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:cli-hgl-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export * from ${JSON.stringify(PATHS_URL)}
          export const REPO_ROOT = process.env.TEST_REPO_ROOT
        \`,
      }
    }
    return nextLoad(url, context)
  },
})
`,
    'utf8',
  )

  return {
    run(
      repoRoot: string,
      args: string[] = [],
      extraEnv: Record<string, string> = {},
    ) {
      return spawnSync(
        process.execPath,
        ['--import', hookPath, TARGET_PATH, ...args],
        {
          encoding: 'utf8',
          env: {
            ...process.env,
            TEST_REPO_ROOT: repoRoot,
            ...extraEnv,
          },
        },
      )
    },
  }
}

describe('human-gate-lanes-are-runnable', () => {
  it('recognizes phrase lanes and detects cd, missing bang prefix, and out-of-band terminal prompts', () => {
    assert.equal(isPhraseLane("type exactly: 'CONFIRM'"), true)
    assert.equal(isPhraseLane('run `! echo ok`'), false)

    assert.deepEqual(
      laneDefects("type exactly: 'cd /tmp && run in your own terminal'"),
      [],
    )
    assert.deepEqual(laneDefects('run `! pnpm check`'), [])

    const cdOnly = laneDefects('! run `cd /tmp && pwd`')
    assert.equal(cdOnly.length, 1)
    assert.match(cdOnly[0]!, /embeds a `cd`/)

    const noBang = laneDefects('run `pnpm check`')
    assert.equal(noBang.length, 1)
    assert.match(noBang[0]!, /without the `!` prefix/)

    const ownTerminal = laneDefects('run this in your own terminal')
    assert.equal(ownTerminal.length, 1)
    assert.match(ownTerminal[0]!, /own terminal/)

    const inTerminal = laneDefects('run this in your terminal')
    assert.equal(inTerminal.length, 1)
    assert.match(inTerminal[0]!, /own terminal/)

    const allThree = laneDefects('run `cd /tmp && ls` in your terminal')
    assert.equal(allThree.length, 3)
  })

  it('collects single-line and multi-line humanLane literals with 1-based line numbers', () => {
    const source = [
      'const a = 1',
      'const first = { humanLane: `! echo ok` }',
      'const second = {',
      '  humanLane: `run',
      '    ! echo multi`',
      '}',
      'const unclosed = {',
      '  humanLane: `still open',
      '  next line',
    ].join('\r\n')

    const lanes = collectLanes(source)
    assert.equal(lanes.length, 3)
    assert.equal(lanes[0]!.line, 2)
    assert.equal(lanes[0]!.lane, 'const first = { humanLane: `! echo ok` }')
    assert.equal(lanes[1]!.line, 4)
    assert.equal(lanes[1]!.lane, '  humanLane: `run\n    ! echo multi`')
    assert.equal(lanes[2]!.line, 8)
    assert.equal(lanes[2]!.lane, '  humanLane: `still open\n  next line')
  })

  it('returns empty when composer is absent and sorted defects when composer has invalid lanes', t => {
    const emptyRoot = makeTempRepo(t)
    assert.deepEqual(findLaneDefects(emptyRoot), [])

    const root = makeTempRepo(t)
    writeComposer(
      root,
      [
        'const gates = [',
        "  { humanLane: 'type exactly: YES' },",
        '  { humanLane: `run `! echo ok`` },',
        '  { humanLane: `! run `cd /tmp && echo bad`` },',
        '  { humanLane: "run in your terminal" },',
        '  { humanLane: `run `pwd`` },',
        ']',
      ].join('\n'),
    )

    const defects = findLaneDefects(root)
    assert.equal(defects.length, 3)
    assert.deepEqual(defects, defects.toSorted())
    assert.match(defects[0]!, /^\.vowen\/scripts\/cli\/human-gate\.mts:4 — /)
  })

  it('runs main() in-process for clean, --quiet, and failing composers', t => {
    const root = makeTempRepo(t)
    writeComposer(root, 'const ok = { humanLane: `run \\`! echo ok\\`` }\n')

    const origArgv = process.argv
    const origDebug = process.env['SOCKET_DEBUG']
    const origExitCode = process.exitCode
    stateWithSetters.setRepoRoot?.(root)
    t.after(() => {
      process.argv = origArgv
      process.exitCode = origExitCode
      stateWithSetters.setRepoRoot?.(REPO_ROOT_DEFAULT)
      if (origDebug === undefined) {
        delete process.env['SOCKET_DEBUG']
      } else {
        process.env['SOCKET_DEBUG'] = origDebug
      }
    })

    const infoCalls: unknown[][] = []
    const stderrChunks: string[] = []
    t.mock.method(console, 'info', (...args: unknown[]) => {
      infoCalls.push(args)
    })
    t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
      stderrChunks.push(String(chunk))
      return true
    })

    process.env['SOCKET_DEBUG'] = 'vowen:check'
    process.argv = ['node', 'script.mts']
    process.exitCode = 0
    assert.equal(main(), 0)
    assert.equal(process.exitCode, 0)
    assert.equal(infoCalls.length, 1)
    assert.match(String(infoCalls[0]![0]), /every gate lane is paste-and-run/)

    infoCalls.length = 0
    process.argv = ['node', 'script.mts', '--quiet']
    assert.equal(main(), 0)
    assert.equal(infoCalls.length, 0)

    writeComposer(
      root,
      'const bad = { humanLane: "run in your own terminal" }\n',
    )
    process.argv = ['node', 'script.mts']
    process.exitCode = 0
    assert.equal(main(), 1)
    assert.equal(process.exitCode, 1)
    const stderr = stderrChunks.join('')
    assert.match(stderr, /human-gate lane A is not paste-and-run/)
    assert.match(stderr, /own terminal/)
  })

  it('executes the CLI entrypoint via isMainModule', t => {
    const harness = createCliHarness(t)
    const root = makeTempRepo(t)
    writeComposer(root, "const ok = { humanLane: 'type exactly: OK' }\n")

    const passRes = harness.run(root, [], { SOCKET_DEBUG: 'vowen:check' })
    assert.equal(passRes.status, 0, passRes.stderr)
    assert.match(passRes.stdout, /every gate lane is paste-and-run/)

    const quietRes = harness.run(root, ['--quiet'], {
      SOCKET_DEBUG: 'vowen:check',
    })
    assert.equal(quietRes.status, 0, quietRes.stderr)
    assert.equal(quietRes.stdout, '')

    writeComposer(root, "const bad = { humanLane: 'run `pwd`' }\n")
    const failRes = harness.run(root)
    assert.equal(failRes.status, 1)
    assert.match(failRes.stderr, /without the `!` prefix/)
  })
})
