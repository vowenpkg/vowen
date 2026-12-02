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
import { after, afterEach, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'

const MOCK_KEY = Symbol.for('vowen.test.sourceIsWin32PortableScan')
const tempRoot = mkdtempSync(
  path.join(os.tmpdir(), 'vowen-win32-portable-scan-'),
)
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = {
  repoRoot: tempRoot,
}

const SCRIPTS_DIR = path.resolve(
  import.meta.dirname,
  '../../../../../.vowen/scripts',
)
const SCAN_URL = pathToFileURL(
  path.join(SCRIPTS_DIR, 'check/source-is-win32-portable/scan.mts'),
).href
const PATHS_URL = pathToFileURL(path.join(SCRIPTS_DIR, 'paths.mts')).href
const MOCK_QUERY = '?win32-portable-scan-mock=1'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === SCAN_URL) {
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
        source: `export const REPO_ROOT = globalThis[Symbol.for('vowen.test.sourceIsWin32PortableScan')].repoRoot`,
      }
    }
    return nextLoad(url, context)
  },
})

const {
  blankBlockCommentSpan,
  blankLineCommentSpan,
  blankQuotedSpan,
  scanCmdShimSpawns,
  scanFile,
  scanPlatformLiteral,
  scanRepo,
  scanSpawnTimeouts,
  scanUrlPathname,
  SHORT_SPAWN_TIMEOUT_CEILING_MS,
  stripInertText,
  walk,
} =
  await import('../../../../../.vowen/scripts/check/source-is-win32-portable/scan.mts')

function resetTempRoot(): void {
  rmSync(tempRoot, { recursive: true, force: true })
  mkdirSync(tempRoot, { recursive: true })
}

after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
  rmSync(tempRoot, { recursive: true, force: true })
})

describe('source-is-win32-portable/scan', () => {
  afterEach(() => {
    resetTempRoot()
  })

  it('blank* helpers and stripInertText preserve newlines and strip comments/strings', () => {
    assert.deepEqual(blankLineCommentSpan('// abc\ncode', 0, 11), {
      text: '      ',
      next: 6,
    })
    assert.deepEqual(blankLineCommentSpan('// eof', 0, 6), {
      text: '      ',
      next: 6,
    })
    assert.deepEqual(blankBlockCommentSpan('/* a\nb */x', 0, 10), {
      text: '    \n    ',
      next: 9,
    })
    assert.deepEqual(blankQuotedSpan('"a\\"b\nc"x', 0, 9), {
      text: '"    \n "',
      next: 8,
    })
    assert.deepEqual(blankQuotedSpan("'unterminated", 0, 13), {
      text: "'            ",
      next: 14,
    })

    const source = [
      'const a = 1 // process.platform === "win32"',
      '/* multi',
      "   spawn('pnpm', ['install']) */",
      'const b = "escaped \\" quote"',
      "const c = 'single'",
      'const d = `tpl\nline`',
      'const e = 2',
    ].join('\n')

    const stripped = stripInertText(source)
    assert.equal(stripped.split('\n').length, source.split('\n').length)
    assert.doesNotMatch(stripped, /process\.platform|spawn|escaped|single|tpl/)
    assert.match(stripped, /const a = 1/)
    assert.match(stripped, /const e = 2/)
  })

  it('scanCmdShimSpawns flags unshelled package-manager spawns and allows shelled or non-shim spawns', () => {
    const source = [
      "spawn('git', ['status'])",
      "spawn('pnpm', ['install'])",
      "spawnSync('npm', ['test'], { shell: true })",
      "spawn('npx', [formatArg('x')], { cwd: getDir() })",
      "spawn('yarn', ['build'], { shell: isWin32 })",
      "// spawn('pnpm', ['ignored'])",
    ].join('\n')

    assert.deepEqual(scanCmdShimSpawns(source), [2, 4])
  })

  it('scanUrlPathname flags filesystem URL pathnames and skips web URLs, non-URL receivers, and parse errors', () => {
    // 1. No https?: token -> fast path in webUrlPathnameEnds.
    assert.deepEqual(
      scanUrlPathname("const a = new URL('./a', import.meta.url).pathname"),
      [1],
    )
    assert.deepEqual(
      scanUrlPathname("const b = new URL('file:///tmp/b').pathname"),
      [1],
    )
    assert.deepEqual(scanUrlPathname('const c = getUrl().pathname'), [])
    assert.deepEqual(
      scanUrlPathname('const d = new URL(dynamicArg, otherArg).pathname'),
      [],
    )
    assert.deepEqual(
      scanUrlPathname("// new URL('./ignored', import.meta.url).pathname"),
      [],
    )

    // 2. Mixed web URLs + file URLs + non-matching AST nodes.
    const withWebUrls = [
      "const w1 = new URL('https://example.com/path').pathname",
      "const w2 = new URL('/rel', 'https://example.com').pathname",
      "const w3 = new URL('https://example.com/a')['pathname']",
      'const w4 = new Foo().pathname',
      'const w5 = new URL("https://example.com/b").origin',
      'const n = null',
      "const f1 = new URL('file:///tmp/x', 'https://example.com').pathname",
      "const f2 = new URL('./local', import.meta.url).pathname",
    ].join('\n')
    assert.deepEqual(scanUrlPathname(withWebUrls), [7, 8])

    // 3. Malformed JS containing https: falls back cleanly when rolldown reports parse errors.
    const invalidSyntax = [
      'const broken = (',
      "const f = new URL('https://example.com/x').pathname",
      "const g = new URL('./local', import.meta.url).pathname",
    ].join('\n')
    assert.deepEqual(scanUrlPathname(invalidSyntax), [3])
  })

  it('scanPlatformLiteral flags executable comparisons and ignores comments/strings', () => {
    const source = [
      "if (process.platform === 'win32') {}",
      "if ('win32' !== process.platform) {}",
      "// process.platform === 'win32'",
      'const msg = "process.platform === \'win32\'"',
    ].join('\n')

    assert.deepEqual(scanPlatformLiteral(source), [1, 2])
  })

  it('scanSpawnTimeouts flags short raw numeric timeouts unless opted out or above ceiling', () => {
    assert.equal(SHORT_SPAWN_TIMEOUT_CEILING_MS, 15_000)
    const source = [
      "spawn('node', ['a.js'], { timeout: 5_000 })",
      "spawnSync('node', [fn()], { timeout: 15001 })",
      "spawn('gh', ['api'], { /* win-timeout: network */ timeout: 5000 })",
      "spawn('node', ['a.js'], { cwd: '.' })",
      '// spawn("node", ["a.js"], { timeout: 1000 })',
    ].join('\n')

    assert.deepEqual(scanSpawnTimeouts(source), [1])
  })

  it('scanFile applies spawn-timeout only to .claude/hooks/ files and reports relative paths', () => {
    const scriptFile = path.join(tempRoot, 'scripts/repo/tool.mts')
    mkdirSync(path.dirname(scriptFile), { recursive: true })
    writeFileSync(
      scriptFile,
      [
        "spawn('pnpm', ['install'])",
        "const p = new URL('./x', import.meta.url).pathname",
        "const w = process.platform === 'win32'",
        "spawn('node', ['probe.js'], { timeout: 1000 })",
      ].join('\n'),
      'utf8',
    )

    assert.deepEqual(scanFile(scriptFile), [
      {
        file: path.join('scripts', 'repo', 'tool.mts'),
        line: 1,
        rule: 'cmd-shim',
        snippet: 'pnpm/npm/npx/yarn spawn without a `shell:` option',
      },
      {
        file: path.join('scripts', 'repo', 'tool.mts'),
        line: 2,
        rule: 'url-pathname',
        snippet: 'new URL(…).pathname used as a filesystem path',
      },
      {
        file: path.join('scripts', 'repo', 'tool.mts'),
        line: 3,
        rule: 'platform-literal',
        snippet: "process.platform compared to 'win32'",
      },
    ])

    const hookFile = path.join(
      tempRoot,
      'template/base/universal/.claude/hooks/guard.mts',
    )
    mkdirSync(path.dirname(hookFile), { recursive: true })
    writeFileSync(
      hookFile,
      "spawn('node', ['probe.js'], { timeout: 2500 })\n",
      'utf8',
    )

    assert.deepEqual(scanFile(hookFile), [
      {
        file: path.join(
          'template',
          'base',
          'universal',
          '.claude',
          'hooks',
          'guard.mts',
        ),
        line: 1,
        rule: 'spawn-timeout',
        snippet: 'short raw spawn timeout — wrap in spawnTimeoutMs()',
      },
    ])
  })

  it('walk and scanRepo skip ignored segments, hidden entries, broken symlinks, and never-gated paths', () => {
    const missingOut: string[] = []
    walk(path.join(tempRoot, 'does-not-exist'), missingOut)
    assert.deepEqual(missingOut, [])

    const scriptsRoot = path.join(tempRoot, 'scripts/repo')
    const configRoot = path.join(tempRoot, 'template/base/universal/.config')
    mkdirSync(path.join(scriptsRoot, 'nested'), { recursive: true })
    mkdirSync(path.join(scriptsRoot, 'node_modules/pkg'), { recursive: true })
    mkdirSync(path.join(scriptsRoot, '.hidden-dir'), { recursive: true })
    mkdirSync(path.join(scriptsRoot, 'tmp'), { recursive: true })
    mkdirSync(path.join(configRoot, '.claude/hooks'), { recursive: true })

    writeFileSync(
      path.join(scriptsRoot, 'nested/check.mts'),
      "export const win = process.platform === 'win32'\n",
      'utf8',
    )
    writeFileSync(
      path.join(scriptsRoot, 'nested/types.d.ts'),
      'export type T = string\n',
      'utf8',
    )
    writeFileSync(
      path.join(scriptsRoot, 'nested/readme.md'),
      '# ignore\n',
      'utf8',
    )
    writeFileSync(
      path.join(scriptsRoot, 'node_modules/pkg/ignored.mts'),
      "process.platform === 'win32'\n",
      'utf8',
    )
    writeFileSync(
      path.join(scriptsRoot, '.hidden-dir/ignored.mts'),
      "process.platform === 'win32'\n",
      'utf8',
    )
    writeFileSync(
      path.join(scriptsRoot, 'tmp/never-gated.mts'),
      "process.platform === 'win32'\n",
      'utf8',
    )
    writeFileSync(
      path.join(configRoot, '.claude/hooks/hook.js'),
      "spawn('node', ['x.js'], { timeout: 1000 })\n",
      'utf8',
    )
    symlinkSync(
      path.join(tempRoot, 'missing-target.mts'),
      path.join(scriptsRoot, 'dangling.mts'),
    )

    const hits = scanRepo(tempRoot)
    assert.deepEqual(hits, [
      {
        file: path.join(
          'template',
          'base',
          'universal',
          '.config',
          '.claude',
          'hooks',
          'hook.js',
        ),
        line: 1,
        rule: 'spawn-timeout',
        snippet: 'short raw spawn timeout — wrap in spawnTimeoutMs()',
      },
      {
        file: path.join('scripts', 'repo', 'nested', 'check.mts'),
        line: 1,
        rule: 'platform-literal',
        snippet: "process.platform compared to 'win32'",
      },
    ])
  })
})
