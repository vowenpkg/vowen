import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

import type { ScriptMeta } from '../../../../.vowen/scripts/process/main/run.mts'

interface MockState {
  fails: string[]
  isMain: boolean
  repoRoot: string
  runMainCalls: Array<{ fn: () => unknown; meta: ScriptMeta }>
  setRepoRoot?: ((value: string) => void) | undefined
}

const MOCK_KEY = Symbol.for('vowen.test.publishEntrypointsAreVowenComposed')
const state: MockState = {
  fails: [],
  isMain: true,
  repoRoot: '',
  runMainCalls: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = state

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../.vowen/scripts',
)
const TARGET_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/publish-entrypoints-are-vowen-composed.mts'),
).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === TARGET_URL) {
      if (specifier === '../paths.mts') {
        return { shortCircuit: true, url: 'mock:peavc-paths' }
      }
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:peavc-logger' }
      }
      if (specifier === '../process/is-main-module.mts') {
        return { shortCircuit: true, url: 'mock:peavc-is-main' }
      }
      if (specifier === '../process/main/run.mts') {
        return { shortCircuit: true, url: 'mock:peavc-run-main' }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url === 'mock:peavc-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishEntrypointsAreVowenComposed')]
          export let REPO_ROOT = s.repoRoot
          s.setRepoRoot = value => { REPO_ROOT = value }
        `,
      }
    }
    if (url === 'mock:peavc-logger') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishEntrypointsAreVowenComposed')]
          export function getScriptLogger() {
            return {
              fail: msg => s.fails.push(String(msg)),
            }
          }
        `,
      }
    }
    if (url === 'mock:peavc-is-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export function isMainModule() {
            return globalThis[Symbol.for('vowen.test.publishEntrypointsAreVowenComposed')].isMain
          }
        `,
      }
    }
    if (url === 'mock:peavc-run-main') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const s = globalThis[Symbol.for('vowen.test.publishEntrypointsAreVowenComposed')]
          export function runMain(fn, meta) { s.runMainCalls.push({ fn, meta }) }
        `,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  auditPublishComposition,
  importGraphReachesVowenPublish,
  isPublishScriptName,
  isVowenOwnedScript,
  nodeScriptTarget,
  relativeImportsIn,
  reservationInvocationIn,
  runCheck,
  stripSourceComments,
  uploadInvocationIn,
} =
  await import('../../../../.vowen/scripts/check/publish-entrypoints-are-vowen-composed.mts')

function makeTempDir(t: { after: (fn: () => void) => void }): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-publish-comp-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(filePath: string, content = ''): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content, 'utf8')
}

describe('publish-entrypoints-are-vowen-composed helpers', () => {
  it('isVowenOwnedScript matches live, templated, and Windows-style paths', () => {
    assert.equal(
      isVowenOwnedScript('.vowen/scripts/npm/publish/run-cli.mts'),
      true,
    )
    assert.equal(
      isVowenOwnedScript('template/base/.vowen/scripts/publish.mts'),
      true,
    )
    assert.equal(
      isVowenOwnedScript('template\\base\\.vowen\\scripts\\publish.mts'),
      true,
    )
    assert.equal(isVowenOwnedScript('scripts/publish.mts'), false)
  })

  it('nodeScriptTarget extracts .mts/.mjs/.js targets and ignores non-node commands', () => {
    assert.equal(
      nodeScriptTarget('node scripts/publish.mts'),
      'scripts/publish.mts',
    )
    assert.equal(
      nodeScriptTarget(
        'node --experimental-strip-types --env-file=.env scripts/publish.mjs --apply',
      ),
      'scripts/publish.mjs',
    )
    assert.equal(
      nodeScriptTarget('node scripts/publish.js'),
      'scripts/publish.js',
    )
    assert.equal(nodeScriptTarget('pnpm -r publish'), undefined)
  })

  it('isPublishScriptName matches publish token boundaries only', () => {
    assert.equal(isPublishScriptName('publish'), true)
    assert.equal(isPublishScriptName('publish:npm'), true)
    assert.equal(isPublishScriptName('npm:publish'), true)
    assert.equal(isPublishScriptName('pre-publish'), true)
    assert.equal(isPublishScriptName('publish-all'), true)
    assert.equal(isPublishScriptName('ci:publish:dry'), true)
    assert.equal(isPublishScriptName('release-npm'), false)
    assert.equal(isPublishScriptName('unpublished'), false)
    assert.equal(isPublishScriptName('publisher'), false)
  })

  it('stripSourceComments blanks comments while keeping newlines and URLs', () => {
    const input = [
      '// line comment',
      'const url = "https://example.com/a//b"',
      '/* block',
      'comment */',
      'const ok = 1',
    ].join('\n')
    const stripped = stripSourceComments(input)
    assert.equal(stripped.split('\n').length, input.split('\n').length)
    assert.ok(stripped.includes('"https://example.com/a//b"'))
    assert.ok(stripped.includes('const ok = 1'))
    assert.equal(stripped.includes('line comment'), false)
    assert.equal(stripped.includes('block'), false)
  })

  it('uploadInvocationIn detects argv upload patterns and ignores comments', () => {
    assert.equal(
      uploadInvocationIn("const args = ['stage', 'publish', '--dry-run']"),
      "'stage', 'publish'",
    )
    assert.equal(
      uploadInvocationIn("const args = ['publish', '--access', 'public']"),
      "'publish', '--access'",
    )
    assert.equal(
      uploadInvocationIn("const args = ['publish', '--provenance']"),
      "'publish', '--provenance'",
    )
    assert.equal(
      uploadInvocationIn("spawn(\n  'pnpm',\n  [\n    'publish',\n  ]\n)"),
      "'pnpm', [ 'publish'",
    )
    assert.equal(
      uploadInvocationIn("spawn('npm', ['stage'])"),
      "'npm', ['stage'",
    )
    assert.equal(
      uploadInvocationIn(
        "// spawn('pnpm', ['publish'])\n/* ['stage', 'publish'] */\nconst x = 1",
      ),
      undefined,
    )
  })

  it('relativeImportsIn collects static, re-export, and dynamic relative imports', () => {
    const source = [
      "import fs from 'node:fs'",
      "import { a } from './alpha.mts'",
      "export { b } from '../beta.mts'",
      "const c = await import('./gamma.mts')",
      "const ext = await import('pkg-name')",
    ].join('\n')
    assert.deepEqual(relativeImportsIn(source), [
      './alpha.mts',
      '../beta.mts',
      './gamma.mts',
    ])
  })

  it('importGraphReachesVowenPublish traverses graphs, handles cycles/missing files, and detects vowen markers', () => {
    const files = new Map<string, string>([
      [
        '/repo/scripts/a.mts',
        "import { b } from './b.mts'\nimport { c } from './c.mts'\nimport { m } from './missing.mts'",
      ],
      [
        '/repo/scripts/b.mts',
        "import { d } from './d.mts'\nimport { a } from './a.mts'",
      ],
      ['/repo/scripts/c.mts', "import { d } from './d.mts'"],
      ['/repo/scripts/d.mts', 'export const x = 1'],
      [
        '/repo/scripts/composed.mts',
        "import { upload } from '../.vowen/scripts/registry/npm/publish.mts'",
      ],
      ['/repo/scripts/indirect.mts', "import { v } from './via-shared.mts'"],
      ['/repo/scripts/via-shared.mts', "import { n } from './npm-publish.mts'"],
    ])
    let dReads = 0
    const readSource = (filePath: string) => {
      if (filePath === '/repo/scripts/d.mts') {
        dReads += 1
      }
      return files.get(filePath)
    }

    assert.equal(
      importGraphReachesVowenPublish('/repo/scripts/a.mts', readSource),
      false,
    )
    assert.equal(dReads, 1)
    assert.equal(
      importGraphReachesVowenPublish('/repo/scripts/composed.mts', readSource),
      true,
    )
    assert.equal(
      importGraphReachesVowenPublish('/repo/scripts/indirect.mts', readSource),
      true,
    )
  })

  it('reservationInvocationIn finds placeholder.mts outside hash comments', () => {
    assert.equal(
      reservationInvocationIn(
        '# explains why placeholder.mts is forbidden\r\nrun: echo ok\r\n',
      ),
      undefined,
    )
    assert.equal(
      reservationInvocationIn(
        'steps:\n  - run: node .vowen/scripts/registry/npm/placeholder.mts pkg # inline\n',
      ),
      '- run: node .vowen/scripts/registry/npm/placeholder.mts pkg',
    )
  })
})

describe('auditPublishComposition', () => {
  it('audits entry-points, duplicate uploads, and workflow reservations', () => {
    const repoRoot = '/virtual/repo'
    const sources = new Map<string, string>([
      [
        '/virtual/repo/scripts/composed-pub.mts',
        "import { h } from './helper.mts'",
      ],
      [
        '/virtual/repo/scripts/helper.mts',
        "import { r } from '../.vowen/scripts/registry/index.mts'",
      ],
      ['/virtual/repo/scripts/standalone-pub.mts', 'console.log("hi")'],
      [
        '/virtual/repo/scripts/dup-upload.mts',
        "spawn('pnpm', ['publish', '--tag', 'latest'])",
      ],
      [
        '/virtual/repo/.github/workflows/clean.yml',
        '# placeholder.mts is local only\nrun: echo hi',
      ],
      [
        '/virtual/repo/.github/workflows/bad.yml',
        'run: node .vowen/scripts/registry/npm/placeholder.mts my-pkg',
      ],
    ])

    const findings = auditPublishComposition({
      manifestScripts: {
        build: 'node scripts/standalone-pub.mts',
        publish: 'node .vowen/scripts/npm/publish/run-cli.mts',
        'publish:composed': 'node scripts/composed-pub.mts',
        'publish:empty': undefined as unknown as string,
        'publish:shell': 'pnpm -r publish',
        'publish:standalone': 'node scripts/standalone-pub.mts',
      },
      readSource: filePath => sources.get(filePath),
      repoRoot,
      scriptFiles: [
        '.vowen/scripts/npm/publish/run-cli.mts',
        'scripts/missing.mts',
        'scripts/composed-pub.mts',
        'scripts/dup-upload.mts',
      ],
      workflowFiles: [
        '.github/workflows/missing.yml',
        '.github/workflows/clean.yml',
        '.github/workflows/bad.yml',
      ],
    })

    assert.deepEqual(findings, [
      {
        detail:
          'package.json script "publish:standalone" runs scripts/standalone-pub.mts',
        kind: 'entry-point',
        relPath: 'scripts/standalone-pub.mts',
      },
      {
        detail: "'pnpm', ['publish'",
        kind: 'duplicate-upload',
        relPath: 'scripts/dup-upload.mts',
      },
      {
        detail: 'run: node .vowen/scripts/registry/npm/placeholder.mts my-pkg',
        kind: 'workflow-reservation',
        relPath: '.github/workflows/bad.yml',
      },
    ])
  })

  it('defaults workflowFiles to empty when omitted', () => {
    const findings = auditPublishComposition({
      manifestScripts: {},
      readSource: () => undefined,
      repoRoot: '/virtual/repo',
      scriptFiles: [],
    })
    assert.deepEqual(findings, [])
  })
})

describe('runCheck and CLI entrypoint', () => {
  it('returns 0 on an empty repo and on a clean repo with overrides, conditional workflows, skipped dirs, and malformed/minimal package.json', t => {
    const emptyRepo = makeTempDir(t)
    state.fails = []
    assert.equal(runCheck(emptyRepo), 0)
    assert.equal(state.fails.length, 0)

    const noScriptsRepo = makeTempDir(t)
    writeFile(
      path.join(noScriptsRepo, 'package.json'),
      JSON.stringify({ name: 'no-scripts' }),
    )
    assert.equal(runCheck(noScriptsRepo), 0)

    const badJsonRepo = makeTempDir(t)
    writeFile(path.join(badJsonRepo, 'package.json'), '{broken')
    assert.equal(runCheck(badJsonRepo), 0)

    const cleanRepo = makeTempDir(t)
    writeFile(
      path.join(cleanRepo, 'package.json'),
      JSON.stringify({
        scripts: {
          publish: 'node .vowen/scripts/npm/publish/run-cli.mts',
          'publish:custom': 'node scripts/sub/custom-pub.mts',
        },
      }),
    )
    writeFile(
      path.join(cleanRepo, 'scripts/sub/custom-pub.mts'),
      "import { p } from '../../.vowen/scripts/registry/npm/publish.mts'\n",
    )
    writeFile(path.join(cleanRepo, 'scripts/notes.txt'), 'not a script')
    writeFile(
      path.join(cleanRepo, 'scripts/node_modules/ignored.mts'),
      "spawn('pnpm', ['publish'])",
    )
    writeFile(
      path.join(cleanRepo, 'scripts/fixtures/ignored.mts'),
      "spawn('pnpm', ['publish'])",
    )
    symlinkSync(
      path.join(cleanRepo, 'scripts/does-not-exist.mts'),
      path.join(cleanRepo, 'scripts/broken-link.mts'),
    )
    writeFile(
      path.join(cleanRepo, 'template/base/universal/scripts/clean.mts'),
      'export const ok = true\n',
    )
    writeFile(
      path.join(cleanRepo, 'template/overrides/member-a/scripts/clean.mts'),
      'export const ok = true\n',
    )
    writeFile(
      path.join(cleanRepo, '.github/workflows/ci.yml'),
      'name: ci\n# placeholder.mts\n',
    )
    writeFile(
      path.join(cleanRepo, '.github/workflows/readme.txt'),
      'placeholder.mts',
    )
    writeFile(
      path.join(
        cleanRepo,
        'template/base/universal/.github/workflows/publish.yaml',
      ),
      'name: publish\n',
    )
    writeFile(
      path.join(
        cleanRepo,
        'template/base/conditional/rust/.github/workflows/rust.yml',
      ),
      'name: rust\n',
    )

    state.fails = []
    assert.equal(runCheck(cleanRepo), 0)
    assert.equal(state.fails.length, 0)
  })

  it('reports all three finding kinds, skips unreadable files, and wires main()', t => {
    const badRepo = makeTempDir(t)
    writeFile(
      path.join(badRepo, 'package.json'),
      JSON.stringify({
        scripts: {
          publish: 'node scripts/bad-entry.mts',
        },
      }),
    )
    writeFile(path.join(badRepo, 'scripts/bad-entry.mts'), 'console.log(1)\n')
    writeFile(
      path.join(badRepo, 'scripts/dup.mts'),
      "const argv = ['publish', '--dry-run']\n",
    )
    writeFile(
      path.join(badRepo, '.github/workflows/reserve.yml'),
      'run: node .vowen/scripts/registry/npm/placeholder.mts foo\n',
    )
    symlinkSync(
      path.join(badRepo, '.github/workflows/missing-target.yml'),
      path.join(badRepo, '.github/workflows/broken.yml'),
    )

    state.fails = []
    assert.equal(runCheck(badRepo), 1)
    assert.equal(state.fails.length, 1)
    const msg = state.fails[0]!
    assert.match(msg, /\[publish-entrypoints-are-vowen-composed\]/)
    assert.match(msg, /bad-entry\.mts/)
    assert.match(msg, /dup\.mts/)
    assert.match(msg, /reserve\.yml/)

    // Single-kind failure exercises false branches for the other two report sections
    const onlyEntryRepo = makeTempDir(t)
    writeFile(
      path.join(onlyEntryRepo, 'package.json'),
      JSON.stringify({ scripts: { publish: 'node scripts/only-entry.mts' } }),
    )
    writeFile(path.join(onlyEntryRepo, 'scripts/only-entry.mts'), 'export {}\n')
    state.fails = []
    assert.equal(runCheck(onlyEntryRepo), 1)
    assert.equal(state.fails.length, 1)
    assert.match(state.fails[0]!, /only-entry\.mts/)
    assert.equal(state.fails[0]!.includes('duplicate'), false)
    assert.equal(state.fails[0]!.includes('placeholder'), false)

    // Verify CLI entrypoint wiring and main() execution
    assert.equal(state.runMainCalls.length, 1)
    assert.equal(state.runMainCalls[0]!.meta.json, 'result')

    const prevExitCode = process.exitCode
    t.after(() => {
      process.exitCode = prevExitCode
    })

    state.fails = []
    state.setRepoRoot!(badRepo)
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 1)

    const emptyRepo = makeTempDir(t)
    state.fails = []
    state.setRepoRoot!(emptyRepo)
    state.runMainCalls[0]!.fn()
    assert.equal(process.exitCode, 0)
  })
})
