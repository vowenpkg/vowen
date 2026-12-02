import assert from 'node:assert/strict'
import test, { describe } from 'node:test'

import {
  CACHE_WRITING_COMMANDS,
  DEFAULT_ISOLATION_CALLS,
  ISOLATED_ENV_VARS,
  PROBE_ARGS,
  PROBE_LEAKED_FILES,
  SCRUB_ORDER_LEAKED_FILES,
  SUITE_LEAKED_FILES,
  TEST_ISOLATION_LAW,
  TEST_ISOLATION_LAW_PROMPT,
  TOOLCHAIN_ROOT_VARS,
  testIsolationSmells,
} from '../../../../.vowen/scripts/prose/test-isolation-law.mts'

describe('test-isolation-law', () => {
  test('exports frozen constants, re-exports env data, and builds verbatim prompt', () => {
    assert.equal(PROBE_LEAKED_FILES, 907)
    assert.equal(SCRUB_ORDER_LEAKED_FILES, 165)
    assert.equal(SUITE_LEAKED_FILES, 3601)

    assert.ok(Object.isFrozen(CACHE_WRITING_COMMANDS))
    assert.ok(CACHE_WRITING_COMMANDS.includes('pnpm'))
    assert.ok(CACHE_WRITING_COMMANDS.includes('cargo'))

    assert.ok(Object.isFrozen(DEFAULT_ISOLATION_CALLS))
    assert.ok(DEFAULT_ISOLATION_CALLS.includes('isolate'))
    assert.ok(DEFAULT_ISOLATION_CALLS.includes('withIsolatedEnv'))

    assert.ok(Object.isFrozen(PROBE_ARGS))
    assert.deepEqual(PROBE_ARGS, ['--help', '--version'])

    assert.ok(Object.isFrozen(ISOLATED_ENV_VARS))
    assert.ok(ISOLATED_ENV_VARS.includes('YARN_CACHE_FOLDER'))
    assert.ok(Object.isFrozen(TOOLCHAIN_ROOT_VARS))
    assert.ok(TOOLCHAIN_ROOT_VARS.some(entry => entry.name === 'RBENV_ROOT'))

    assert.ok(Object.isFrozen(TEST_ISOLATION_LAW))
    assert.equal(TEST_ISOLATION_LAW.length, 3)
    assert.deepEqual(
      TEST_ISOLATION_LAW.map(entry => entry.id),
      [
        'probes-are-isolated',
        'scrub-before-override',
        'toolchain-survives-home-redirect',
      ],
    )
    for (const entry of TEST_ISOLATION_LAW) {
      assert.ok(Object.isFrozen(entry))
      assert.ok(TEST_ISOLATION_LAW_PROMPT.includes(`- ${entry.rule}`))
    }
    assert.ok(
      TEST_ISOLATION_LAW_PROMPT.startsWith(
        'Test-isolation law (verbatim, non-negotiable):',
      ),
    )
    assert.ok(
      TEST_ISOLATION_LAW_PROMPT.includes(
        `${SUITE_LEAKED_FILES} files written into the developer's home`,
      ),
    )
  })

  test('detects unisolated availability probes and cache-writing spawns', () => {
    const source = [
      'function noSpawn() {',
      '  const x = 1',
      '}',
      'function bareProbeDoubleQuotes() {',
      '  spawnSync("git", ["--version"])',
      '  spawnSync("git", ["--help"])',
      '}',
      'function bareProbeSingleQuotes() {',
      "  execFileSync('gh', ['--help'])",
      '}',
      'function bareCacheCommand() {',
      "  spawnSync('pnpm', ['install'])",
      '}',
      'function bareNonCacheNonProbe() {',
      "  spawnSync('echo', ['hello'])",
      '}',
    ].join('\n')

    const smells = testIsolationSmells(source)
    assert.deepEqual(smells, [
      {
        detail: `an availability probe is spawned bare — a probe is what downloads a corepack-shimmed package manager (${PROBE_LEAKED_FILES} files), and an unisolated probe answers for a different environment than the install will run in`,
        line: 5,
        rule: 'probes-are-isolated',
        where: 'bareProbeDoubleQuotes',
      },
      {
        detail: `an availability probe is spawned bare — a probe is what downloads a corepack-shimmed package manager (${PROBE_LEAKED_FILES} files), and an unisolated probe answers for a different environment than the install will run in`,
        line: 9,
        rule: 'probes-are-isolated',
        where: 'bareProbeSingleQuotes',
      },
      {
        detail:
          '`pnpm` is spawned with no isolation call in `bareCacheCommand` — it writes its cache into the home directory of whoever runs the suite',
        line: 12,
        rule: 'probes-are-isolated',
        where: 'bareCacheCommand',
      },
    ])
  })

  test('respects default and custom isolationCalls including qualified and regex-meta names', () => {
    const source = [
      'function withDefaultQualified() {',
      '  const cmd = cache_env::isolate(&mut raw)',
      '  spawnSync("pnpm", ["--version"])',
      '}',
      'function withCustomCall() {',
      '  env.custom.isolate+helper(cmd)',
      '  spawnSync("cargo", ["test"])',
      '}',
    ].join('\n')

    assert.deepEqual(
      testIsolationSmells(source, {
        isolationCalls: ['custom.isolate+helper'],
      }),
      [],
    )
  })

  test('detects scrub-before-override direct and helper-mediated smells only when spawning', () => {
    const source = [
      'function scrubHelper(cmd) {',
      '  cmd.env_remove("YARN_CACHE_FOLDER")',
      '  cmd.env_remove("UNRELATED_VAR")',
      '}',
      'function directSameKeySmell() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env("YARN_CACHE_FOLDER", "/tmp/y")',
      '  cmd.env_remove("YARN_CACHE_FOLDER")',
      '}',
      'function directDifferentIsolatedKeyIsAllowed() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env("GOMODCACHE", "/tmp/mod")',
      '  cmd.env_remove("GOPATH")',
      '}',
      'function scrubBeforeSetIsAllowed() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env_remove("YARN_CACHE_FOLDER")',
      '  cmd.env("YARN_CACHE_FOLDER", "/tmp/y")',
      '}',
      'function helperAfterOpaqueEnvSetSmell() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env(k, v)',
      '  scrubHelper(cmd)',
      '}',
      'function helperAfterSameKeySetSmell() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env("YARN_CACHE_FOLDER", "/tmp/y")',
      '  scrubHelper(cmd)',
      '}',
      'function noSpawnHelperIgnored() {',
      '  const env = {}',
      '  env.YARN_CACHE_FOLDER = "/tmp/y"',
      '  delete env.YARN_CACHE_FOLDER',
      '}',
      'function selfCallIgnored() {',
      '  const cmd = Command::new("echo")',
      '  cmd.env(k, v)',
      '  selfCallIgnored(cmd)',
      '  cmd.env_remove("FOO")',
      '}',
    ].join('\n')

    const smells = testIsolationSmells(source)
    assert.deepEqual(smells, [
      {
        detail:
          '`YARN_CACHE_FOLDER` is set earlier in `directSameKeySmell` and the removal runs after — the cache override is wiped before the spawn; scrub first, then set',
        key: 'YARN_CACHE_FOLDER',
        line: 8,
        rule: 'scrub-before-override',
        where: 'directSameKeySmell',
      },
      {
        detail: `\`YARN_CACHE_FOLDER\` is a cache-isolation variable and \`scrubHelper()\`, whose body removes it, runs after this function sets env — that is the shape that silently sent ${SCRUB_ORDER_LEAKED_FILES} files to a developer's global cache; scrub first, then set`,
        key: 'YARN_CACHE_FOLDER',
        line: 23,
        rule: 'scrub-before-override',
        where: 'helperAfterOpaqueEnvSetSmell',
      },
      {
        detail:
          '`YARN_CACHE_FOLDER` is set earlier in `helperAfterSameKeySetSmell` and `scrubHelper()`, whose body removes it, runs after — the cache override is wiped before the spawn; scrub first, then set',
        key: 'YARN_CACHE_FOLDER',
        line: 28,
        rule: 'scrub-before-override',
        where: 'helperAfterSameKeySetSmell',
      },
    ])
  })

  test('detects HOME/USERPROFILE redirect without toolchain root vars and sorts smells by line', () => {
    const bareRedirect = [
      'const env = { HOME: tmpDir }',
      'function run() {',
      '  spawnSync("npm", ["test"])',
      '}',
    ].join('\n')

    const smells = testIsolationSmells(bareRedirect)
    assert.deepEqual(smells, [
      {
        detail: `HOME is redirected but no version-manager root (${TOOLCHAIN_ROOT_VARS.map(v => v.name).join(', ')}) is carried over — a shim that cannot find its root fails to launch, and a suite that treats a missing tool as SKIP drops the coverage while staying green`,
        line: 1,
        rule: 'toolchain-survives-home-redirect',
        where: 'line 1',
      },
      {
        detail:
          '`npm` is spawned with no isolation call in `run` — it writes its cache into the home directory of whoever runs the suite',
        line: 3,
        rule: 'probes-are-isolated',
        where: 'run',
      },
    ])

    const withToolchainVar = [
      'cmd.env("USERPROFILE", tmpDir)',
      'cmd.env("RBENV_ROOT", realRbenv)',
    ].join('\n')
    assert.deepEqual(testIsolationSmells(withToolchainVar), [])

    const quotedArrowAndColon = [
      'const a = { "USERPROFILE": tmpDir }',
      'const b = { "HOME": tmpDir }',
    ].join('\n')
    assert.equal(testIsolationSmells(quotedArrowAndColon).length, 1)
    assert.equal(testIsolationSmells(quotedArrowAndColon)[0]?.line, 1)

    const keyNameListOnly =
      "const SAVED_ENV = ['FAKE_GH_API_EXIT', 'HOME', 'PATH']"
    assert.deepEqual(testIsolationSmells(keyNameListOnly), [])
  })
})
