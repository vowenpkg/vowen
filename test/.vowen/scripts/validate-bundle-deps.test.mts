import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  promises as fsPromises,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { REPO_ROOT } from '../../../.vowen/scripts/paths.mts'

interface LogEntry {
  args: unknown[]
  level: 'error' | 'fail' | 'info' | 'log' | 'success' | 'warn'
}

interface MockState {
  logs: LogEntry[]
}

const MOCK_STATE_KEY = Symbol.for('vowen.test.validateBundleDepsMocks')
const mockState: MockState = {
  logs: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_STATE_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:validate-bundle-deps-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.validateBundleDepsMocks')]
          export function getScriptLogger() {
            return {
              info: (...args) => state.logs.push({ level: 'info', args }),
              log: (...args) => state.logs.push({ level: 'log', args }),
              warn: (...args) => state.logs.push({ level: 'warn', args }),
              error: (...args) => state.logs.push({ level: 'error', args }),
              fail: (...args) => state.logs.push({ level: 'fail', args }),
              success: (...args) => state.logs.push({ level: 'success', args }),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/validate-bundle-deps.mts') &&
      specifier === './process/script-output.mts'
    ) {
      return {
        shortCircuit: true,
        url: 'mock:validate-bundle-deps-script-output',
      }
    }
    return nextResolve(specifier, context)
  },
})

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../.vowen/scripts/validate-bundle-deps.mts', import.meta.url),
)

const {
  collectDistPackageUsage,
  extractBundledPackages,
  extractExternalPackages,
  findDistFiles,
  findMisplacedBundledPackages,
  findUndeclaredExternals,
  getPackageName,
  isImplausiblePackageName,
  isValidPackageSpecifier,
  looksLikeCodeFragment,
  main,
  readPackageJson,
  validateBundleDeps,
} = await import('../../../.vowen/scripts/validate-bundle-deps.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_STATE_KEY]
  hooks.deregister()
})

function createTempRepo(
  t: test.TestContext,
  prefix = 'validate-bundle-deps-',
): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  return dir
}

function redirectRepoRoot(t: test.TestContext, tmpRepo: string): void {
  const origJoin = path.join.bind(path)
  t.mock.method(path, 'join', (...parts: string[]) => {
    if (
      parts[0] === REPO_ROOT &&
      (parts[1] === 'package.json' || parts[1] === 'dist')
    ) {
      return origJoin(tmpRepo, ...parts.slice(1))
    }
    return origJoin(...parts)
  })
}

function resetLogs(): void {
  mockState.logs.length = 0
}

test('findDistFiles recursively collects js, mjs, and cjs files and returns [] on missing dir', async t => {
  const dir = createTempRepo(t, 'vbd-dist-')
  const nestedDir = path.join(dir, 'nested', 'deep')
  mkdirSync(nestedDir, { recursive: true })

  const jsFile = path.join(dir, 'index.js')
  const mjsFile = path.join(dir, 'nested', 'esm.mjs')
  const cjsFile = path.join(nestedDir, 'legacy.cjs')
  writeFileSync(jsFile, 'export {}\n')
  writeFileSync(mjsFile, 'export {}\n')
  writeFileSync(cjsFile, 'module.exports = {}\n')
  writeFileSync(path.join(dir, 'types.d.ts'), 'export {}\n')
  writeFileSync(path.join(nestedDir, 'sourcemap.js.map'), '{}')

  const found = await findDistFiles(dir)
  assert.deepEqual(found.toSorted(), [cjsFile, jsFile, mjsFile].toSorted())

  const missing = await findDistFiles(path.join(dir, 'does-not-exist'))
  assert.deepEqual(missing, [])
})

test('looksLikeCodeFragment identifies empty strings, literals, and code markers', () => {
  assert.equal(looksLikeCodeFragment(''), true)
  for (const literal of ['false', 'null', 'true', 'undefined']) {
    assert.equal(looksLikeCodeFragment(literal), true)
  }
  for (const fragment of [
    '${expr}',
    'end"}',
    'tmpl`str',
    'line1\nline2',
    'stmt;next',
    'function foo()',
    'const x = 1',
    'let y = 2',
    'var z = 3',
  ]) {
    assert.equal(looksLikeCodeFragment(fragment), true)
  }
  assert.equal(looksLikeCodeFragment('lodash'), false)
  assert.equal(looksLikeCodeFragment('@scope/pkg/subpath'), false)
})

test('isValidPackageSpecifier filters relative, subpath, code fragment, and manifest field names', () => {
  assert.equal(isValidPackageSpecifier('./local'), false)
  assert.equal(isValidPackageSpecifier('../parent'), false)
  assert.equal(isValidPackageSpecifier('/abs/path'), false)
  assert.equal(isValidPackageSpecifier('#internal'), false)
  assert.equal(isValidPackageSpecifier('null'), false)
  assert.equal(isValidPackageSpecifier('const a'), false)
  for (const field of [
    'dependencies',
    'description',
    'devDependencies',
    'name',
    'peerDependencies',
    'version',
  ]) {
    assert.equal(isValidPackageSpecifier(field), false)
  }
  assert.equal(isValidPackageSpecifier('chalk'), true)
  assert.equal(isValidPackageSpecifier('@vowen/core/utils'), true)
})

test('extractExternalPackages extracts require, static import, and dynamic import while skipping internal wrappers', async t => {
  const dir = createTempRepo(t, 'vbd-ext-')
  const file = path.join(dir, 'bundle.mjs')
  writeFileSync(
    file,
    [
      "const a = require('pkg-require')",
      'const b = require("pkg-require-double/sub")',
      "const relReq = require('./relative-req')",
      "const wrapReq = require('./external/node-wrapper')",
      "const badReq = require('dependencies')",
      "import foo from 'pkg-import-from'",
      "import 'pkg-import-side-effect'",
      "import wrapImp from '../external/helper'",
      "import localImp from '#subpath'",
      "const dyn = await import('pkg-dynamic')",
      "const wrapDyn = await import('./external/dyn')",
      "const localDyn = await import('./local-dyn')",
      "const badDyn = await import('true')",
    ].join('\n'),
    'utf8',
  )

  const externals = await extractExternalPackages(file)
  assert.deepEqual(
    [...externals].toSorted(),
    [
      'pkg-dynamic',
      'pkg-import-from',
      'pkg-import-side-effect',
      'pkg-require',
      'pkg-require-double/sub',
    ].toSorted(),
  )
})

test('isImplausiblePackageName rejects empty, overlong, sibling dirs, and punctuation', () => {
  assert.equal(isImplausiblePackageName(''), true)
  assert.equal(isImplausiblePackageName('a'.repeat(215)), true)
  assert.equal(isImplausiblePackageName('a'.repeat(214)), false)

  for (const dirName of ['.bin', 'bin', 'node', 'npm', 'pnpm', 'yarn']) {
    assert.equal(isImplausiblePackageName(dirName), true)
  }

  for (const bad of [
    'a"b',
    "a'b",
    'a`b',
    'a${b',
    'a\\b',
    'a;b',
    'a\nb',
    'functionName',
    'constVal',
    'letVal',
    'varVal',
    'a=b',
    'a{b',
    'a}b',
    'a[b',
    'a]b',
    'a(b',
    'a)b',
  ]) {
    assert.equal(isImplausiblePackageName(bad), true)
  }

  assert.equal(isImplausiblePackageName('picocolors'), false)
  assert.equal(isImplausiblePackageName('@scope/package-name'), false)
})

test('extractBundledPackages extracts pnpm, scoped, and unscoped paths and ignores implausible names', async t => {
  const dir = createTempRepo(t, 'vbd-bundled-')
  const file = path.join(dir, 'bundle.js')
  writeFileSync(
    file,
    [
      '// node_modules/.pnpm/@scope+pkg-a@1.0.0/node_modules/@scope/pkg-a/index.js',
      '// node_modules/@scope/pkg-b/dist/index.js',
      '// node_modules/regular-pkg/lib/index.js',
      '// node_modules/.bin/oxlint',
      '// node_modules/pnpm/bin/pnpm.cjs',
      '// node_modules/bad=pkg/index.js',
    ].join('\n'),
    'utf8',
  )

  const bundled = await extractBundledPackages(file)
  assert.deepEqual(
    [...bundled].toSorted(),
    ['@scope/pkg-a', '@scope/pkg-b', 'regular-pkg'].toSorted(),
  )
})

test('getPackageName strips subpaths and returns undefined for invalid specifiers', () => {
  assert.equal(getPackageName('./rel'), undefined)
  assert.equal(getPackageName('/abs'), undefined)
  assert.equal(getPackageName('#subpath'), undefined)
  assert.equal(getPackageName('const x'), undefined)
  assert.equal(getPackageName('pkg"quote'), undefined)
  assert.equal(getPackageName("pkg'quote"), undefined)
  assert.equal(getPackageName('pkg\\slash'), undefined)
  assert.equal(getPackageName('@onlyscope'), undefined)

  assert.equal(getPackageName('@scope/pkg'), '@scope/pkg')
  assert.equal(getPackageName('@scope/pkg/deep/subpath'), '@scope/pkg')
  assert.equal(getPackageName('lodash'), 'lodash')
  assert.equal(getPackageName('lodash/debounce'), 'lodash')
})

test('readPackageJson parses valid manifest and wraps parse failures', async t => {
  const repo = createTempRepo(t, 'vbd-pkg-')
  redirectRepoRoot(t, repo)

  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({ name: 'fixture-pkg', dependencies: { chalk: '^5.0.0' } }),
    'utf8',
  )
  const parsed = await readPackageJson()
  assert.equal(parsed.name, 'fixture-pkg')
  assert.deepEqual(parsed.dependencies, { chalk: '^5.0.0' })

  writeFileSync(path.join(repo, 'package.json'), '{ invalid json', 'utf8')
  await assert.rejects(
    () => readPackageJson(),
    /Failed to parse .*package\.json/,
  )

  const origParse = JSON.parse
  t.mock.method(JSON, 'parse', () => {
    throw 'non-error-throw'
  })
  writeFileSync(path.join(repo, 'package.json'), '{}', 'utf8')
  await assert.rejects(
    () => readPackageJson(),
    err => {
      assert.ok(err instanceof Error)
      assert.match(err.message, /Unknown error/)
      assert.equal(origParse('{}') !== undefined, true)
      return true
    },
  )
})

test('collectDistPackageUsage collects non-builtin externals and bundled packages', async t => {
  const dir = createTempRepo(t, 'vbd-usage-')
  const file1 = path.join(dir, 'one.mjs')
  const file2 = path.join(dir, 'two.cjs')

  writeFileSync(
    file1,
    [
      "import fs from 'node:fs'",
      "import path from 'path'",
      "const smol = require('node:smol-util')",
      "const prim = require('node:smol-primordial')",
      "import { x } from '@scope/ext-a/sub'",
      "const bareScope = require('@onlyscope')",
      '// node_modules/bun-a/index.js',
    ].join('\n'),
    'utf8',
  )
  writeFileSync(
    file2,
    [
      "const extB = require('ext-b/helper')",
      '// node_modules/.pnpm/@org+bun-b@2.0.0/node_modules/@org/bun-b/index.js',
    ].join('\n'),
    'utf8',
  )

  const result = await collectDistPackageUsage([file1, file2])
  assert.deepEqual([...result.allExternals].toSorted(), [
    '@scope/ext-a',
    'ext-b',
  ])
  assert.deepEqual([...result.allBundled].toSorted(), ['@org/bun-b', 'bun-a'])
})

test('findUndeclaredExternals flags externals missing from dependencies and peerDependencies', () => {
  const violations = findUndeclaredExternals({
    allExternals: new Set(['in-deps', 'in-peer', 'in-dev-only', 'nowhere']),
    dependencies: new Set(['in-deps']),
    devDependencies: new Set(['in-dev-only']),
    peerDependencies: new Set(['in-peer']),
  })

  assert.equal(violations.length, 2)
  const devViolation = violations.find(v => v.package === 'in-dev-only')
  const missingViolation = violations.find(v => v.package === 'nowhere')
  assert.ok(devViolation)
  assert.equal(devViolation.type, 'external-not-in-deps')
  assert.match(devViolation.fix, /keep in devDependencies/)

  assert.ok(missingViolation)
  assert.equal(missingViolation.type, 'external-not-in-deps')
  assert.match(missingViolation.fix, /Add "nowhere" to dependencies/)
})

test('findMisplacedBundledPackages reports violations for dependencies and warnings for undeclared packages', () => {
  const result = findMisplacedBundledPackages({
    allBundled: new Set(['in-deps', 'in-dev', 'undeclared']),
    dependencies: new Set(['in-deps']),
    devDependencies: new Set(['in-dev']),
  })

  assert.equal(result.violations.length, 1)
  assert.equal(result.violations[0]?.type, 'bundled-in-deps')
  assert.equal(result.violations[0]?.package, 'in-deps')

  assert.equal(result.warnings.length, 1)
  assert.equal(result.warnings[0]?.type, 'bundled-not-declared')
  assert.equal(result.warnings[0]?.package, 'undeclared')
})

test('validateBundleDeps handles missing dist directory and omitted dependency fields', async t => {
  const repo = createTempRepo(t, 'vbd-empty-dist-')
  redirectRepoRoot(t, repo)
  writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x' }))

  resetLogs()
  const result = await validateBundleDeps()
  assert.deepEqual(result, { violations: [], warnings: [] })
  assert.ok(
    mockState.logs.some(
      entry =>
        entry.level === 'info' &&
        String(entry.args[0]).includes('No dist files found'),
    ),
  )
})

test('validateBundleDeps detects violations and warnings from temp dist and package.json', async t => {
  const repo = createTempRepo(t, 'vbd-full-')
  redirectRepoRoot(t, repo)

  writeFileSync(
    path.join(repo, 'package.json'),
    JSON.stringify({
      dependencies: {
        'bundled-in-deps-pkg': '^1.0.0',
        'valid-ext-pkg': '^1.0.0',
      },
      devDependencies: {
        'valid-bundled-pkg': '^1.0.0',
      },
      peerDependencies: {
        'valid-peer-pkg': '^1.0.0',
      },
    }),
    'utf8',
  )
  mkdirSync(path.join(repo, 'dist'), { recursive: true })
  writeFileSync(
    path.join(repo, 'dist', 'index.mjs'),
    [
      "import 'valid-ext-pkg'",
      "import 'valid-peer-pkg'",
      "import 'undeclared-ext-pkg'",
      '// node_modules/valid-bundled-pkg/index.js',
      '// node_modules/bundled-in-deps-pkg/index.js',
      '// node_modules/undeclared-bundled-pkg/index.js',
    ].join('\n'),
    'utf8',
  )

  const result = await validateBundleDeps()
  assert.deepEqual(
    result.violations.map(v => `${v.type}:${v.package}`).toSorted(),
    [
      'bundled-in-deps:bundled-in-deps-pkg',
      'external-not-in-deps:undeclared-ext-pkg',
    ],
  )
  assert.deepEqual(
    result.warnings.map(w => `${w.type}:${w.package}`),
    ['bundled-not-declared:undeclared-bundled-pkg'],
  )
})

test('main handles clean pass, warnings-only pass, violations+warnings failure, and thrown errors', async t => {
  const origExitCode = process.exitCode
  t.after(() => {
    process.exitCode = origExitCode
  })

  // 1. Clean pass
  {
    const repo = createTempRepo(t, 'vbd-main-pass-')
    redirectRepoRoot(t, repo)
    writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({
        dependencies: { 'ext-ok': '^1.0.0' },
        devDependencies: { 'bun-ok': '^1.0.0' },
      }),
    )
    mkdirSync(path.join(repo, 'dist'), { recursive: true })
    writeFileSync(
      path.join(repo, 'dist', 'index.js'),
      "require('ext-ok');\n// node_modules/bun-ok/index.js\n",
    )

    resetLogs()
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 0)
    assert.ok(
      mockState.logs.some(
        e =>
          e.level === 'success' &&
          String(e.args[0]).includes('Bundle dependencies validation passed'),
      ),
    )
    t.mock.restoreAll()
  }

  // 2. Warnings only -> exitCode 0
  {
    const repo = createTempRepo(t, 'vbd-main-warn-')
    redirectRepoRoot(t, repo)
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({}))
    mkdirSync(path.join(repo, 'dist'), { recursive: true })
    writeFileSync(
      path.join(repo, 'dist', 'index.js'),
      '// node_modules/undeclared-bun/index.js\n',
    )

    resetLogs()
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 0)
    assert.ok(
      mockState.logs.some(
        e => e.level === 'warn' && String(e.args[0]) === 'Warnings:',
      ),
    )
    assert.ok(
      mockState.logs.some(
        e => e.level === 'log' && String(e.args[0]).includes('undeclared-bun'),
      ),
    )
    t.mock.restoreAll()
  }

  // 3. Violations + warnings -> exitCode 1
  {
    const repo = createTempRepo(t, 'vbd-main-fail-')
    redirectRepoRoot(t, repo)
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({}))
    mkdirSync(path.join(repo, 'dist'), { recursive: true })
    writeFileSync(
      path.join(repo, 'dist', 'index.js'),
      "require('missing-ext');\n// node_modules/missing-bun/index.js\n",
    )

    resetLogs()
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        e =>
          e.level === 'fail' &&
          String(e.args[0]).includes('Bundle dependencies validation failed'),
      ),
    )
    assert.ok(
      mockState.logs.some(
        e => e.level === 'warn' && String(e.args[0]) === 'Warnings:',
      ),
    )
    t.mock.restoreAll()
  }

  // 4. Read/parse error -> caught, exitCode 1
  {
    const repo = createTempRepo(t, 'vbd-main-err-')
    redirectRepoRoot(t, repo)
    t.mock.method(fsPromises, 'readFile', async () => {
      throw new Error('EACCES: permission denied')
    })

    resetLogs()
    process.exitCode = undefined
    await main()
    assert.equal(process.exitCode, 1)
    assert.ok(
      mockState.logs.some(
        e =>
          e.level === 'error' &&
          e.args[0] === 'Validation failed:' &&
          String(e.args[1]).includes('EACCES'),
      ),
    )
    t.mock.restoreAll()
  }
})

test('CLI entrypoint responds to --describe and --help safely', () => {
  const describeRes = spawnSync(process.execPath, [SCRIPT_PATH, '--describe'], {
    encoding: 'utf8',
  })
  assert.equal(describeRes.status, 0, describeRes.stderr)
  assert.match(
    describeRes.stdout,
    /validates that bundled vs external dependencies/,
  )

  const helpRes = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    encoding: 'utf8',
  })
  assert.equal(helpRes.status, 0, helpRes.stderr)
  assert.match(helpRes.stdout, /validate-bundle-deps\.mts/)
})

test('CLI entrypoint executes main() via isMainModule with isolated temp repo', t => {
  const dir = createTempRepo(t, 'vbd-cli-main-')
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      dependencies: { 'cli-ext': '^1.0.0' },
      devDependencies: { 'cli-bun': '^1.0.0' },
    }),
    'utf8',
  )
  mkdirSync(path.join(dir, 'dist'), { recursive: true })
  writeFileSync(
    path.join(dir, 'dist', 'index.js'),
    "require('cli-ext');\n// node_modules/cli-bun/index.js\n",
    'utf8',
  )

  const hookPath = path.join(dir, 'cli-hooks.mjs')
  const pathsUrl = pathToFileURL(
    path.join(REPO_ROOT, '.vowen/scripts/paths.mts'),
  ).href
  const scriptOutputUrl = pathToFileURL(
    path.join(REPO_ROOT, '.vowen/scripts/process/script-output.mts'),
  ).href

  writeFileSync(
    hookPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:cli-paths') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`export const REPO_ROOT = ${JSON.stringify(dir)}\\n\`,
      }
    }
    if (url === 'mock:cli-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: \`
          export function getScriptLogger() {
            return {
              info: msg => process.stdout.write(msg + '\\\\n'),
              log: msg => process.stdout.write(msg + '\\\\n'),
              warn: msg => process.stderr.write(msg + '\\\\n'),
              error: (...args) => process.stderr.write(args.join(' ') + '\\\\n'),
              fail: msg => process.stderr.write(msg + '\\\\n'),
              success: msg => process.stdout.write(msg + '\\\\n'),
            }
          }
        \`,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context)
    if (resolved.url === ${JSON.stringify(pathsUrl)}) {
      return { shortCircuit: true, url: 'mock:cli-paths' }
    }
    if (resolved.url === ${JSON.stringify(scriptOutputUrl)}) {
      return { shortCircuit: true, url: 'mock:cli-script-output' }
    }
    return resolved
  },
})
`,
    'utf8',
  )

  const res = spawnSync(
    process.execPath,
    ['--import', pathToFileURL(hookPath).href, SCRIPT_PATH],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /Bundle dependencies validation passed/)
})
