import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  CLEAN_BLOB_CACHE_REL,
  CLEAN_BLOB_CACHE_VERSION,
  SCRIPT_CATALOG_CACHE_REL,
  SCRIPT_CATALOG_CACHE_VERSION,
  SKILLS_CACHE_REL,
  SKILLS_CACHE_VERSION,
  getOrLoadCleanBlobCache,
  hasWarmBlobCacheScope,
  isCleanTrackedBlob,
  loadCleanBlobCache,
  loadCleanBlobCacheAsync,
  loadScriptCatalogCache,
  loadScriptCatalogCacheAsync,
  loadSkillsCache,
  loadSkillsCacheAsync,
  markCleanTrackedBlob,
  openCleanBlobScope,
  saveCleanBlobCache,
  saveScriptCatalogCache,
  saveSkillsCache,
  selectHotFilesToPrewarm,
} from '../../../../packages/check/codify/blob-cache.mts'
import {
  CODE_IS_LAW_BUNDLE_REL,
  CODE_IS_LAW_BUNDLE_RELS,
  CODE_IS_LAW_ROLLDOWN_CONFIG_REL,
  CODE_IS_LAW_SCOPED_BUNDLE_REL,
  CODE_IS_LAW_SOURCE_DIR_REL,
  buildCodeIsLawBundle,
  isBundleStale,
  latestSourceMtime,
  resolveRolldownBin,
  runBuildBundleCli,
} from '../../../../packages/check/codify/build-bundle.mts'
import * as bundleEntry from '../../../../packages/check/codify/bundle-entry.mts'
import * as hookEntry from '../../../../packages/check/codify/hook-entry.mts'
import * as scopedEntry from '../../../../packages/check/codify/scoped-entry.mts'
import {
  buildScriptCatalog,
  buildScriptCatalogAsync,
} from '../../../../packages/check/codify/catalog.mts'
import { runCodeIsLawCliAsync } from '../../../../packages/check/codify/check.mts'
import { checkRolldownConfig } from '../../../../packages/check/codify/check-rolldown-config.mts'
import { evaluateShellCommand } from '../../../../packages/check/codify/check-shell-hook.mts'
import { discoverTargetFiles } from '../../../../packages/check/codify/rule-engine.mts'
import {
  RULE_PACK_CATEGORIES,
  RULE_PACK_CATEGORY_NAMES,
  checkDeclarativeRulePacks,
  runCheckRulePacksCli,
} from '../../../../packages/check/codify/rule-packs.mts'
import { isMainModule } from '../../../../packages/check/codify/runtime.mts'
import {
  buildRepoFileIndex,
  buildRepoFileIndexAsync,
  collectFiles,
  getActiveRepoFileIndex,
  getGitBlobOids,
  getGitDirtyFiles,
  getGitTrackedFiles,
  getGitUpstreamGitlinks,
  gitGrepFixedFiles,
  parseGitIndexBinary,
  parseGitStageOutput,
  prefetchGitDirtyFilesAsync,
  prefetchGitGrepAsync,
  prewarmTextCacheAsync,
  readTextCached,
  withRepoFileIndex,
  withRepoFileIndexAsync,
} from '../../../../packages/check/codify/shared.mts'
import { checkWorkspaceSoak } from '../../../../packages/check/codify/check-workspace-soak.mts'
import { checkFileSizeText } from '../../../../packages/check/codify/check-file-size.mts'
import { checkEmptyFiles } from '../../../../packages/check/codify/check-empty-files.mts'
import { runRepoSectionChecksAsync } from '../../../../packages/check/codify/check-runner.mts'
import { checkSecrets } from '../../../../packages/check/codify/check-secrets.mts'
import { checkSkillsCatalog } from '../../../../packages/check/codify/check-skills.mts'
import { checkSymlinks } from '../../../../packages/check/codify/check-symlinks.mts'
import { checkTemplateHygiene } from '../../../../packages/check/codify/check-template-hygiene.mts'
import { checkTestHygiene } from '../../../../packages/check/codify/check-test-hygiene.mts'

function writeFixture(root: string, rel: string, content: string): void {
  const full = path.join(root, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, 'utf8')
}

test('withRepoFileIndex accelerates collectFiles and discoverTargetFiles across exact, root-match, dir-match, and walk targets', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-file-index-'))
  const outside = mkdtempSync(path.join(os.tmpdir(), 'vowen-outside-'))
  try {
    writeFixture(root, 'root.conf', 'a=1\n')
    writeFixture(root, 'sub/a.conf', 'b=2\n')
    writeFixture(root, 'sub/nested/a.conf', 'c=3\n')
    writeFixture(root, 'dist/ignored.conf', 'd=4\n')
    writeFixture(root, 'docs/audit/huge.json', '{"ignored":true}\n')
    writeFixture(root, 'src/clean.mts', 'export const x = 1\n')
    writeFixture(root, 'template/clean.md', '# clean\n')
    writeFixture(outside, 'ext.conf', 'e=5\n')

    const missingIndex = buildRepoFileIndex(path.join(root, 'nonexistent'))
    assert.equal(missingIndex.files.length, 0)
    assert.equal(getActiveRepoFileIndex(root), undefined)

    withRepoFileIndex(root, outerIndex => {
      assert.equal(getActiveRepoFileIndex(root), outerIndex)
      assert.equal(outerIndex.fileSet.has('dist/ignored.conf'), false)

      // Re-entrant call reuses the active index.
      withRepoFileIndex(root, innerIndex => {
        assert.equal(innerIndex, outerIndex)
      })

      // Non-recursive collectFiles from root & subdir & missing dir.
      const rootOnly: string[] = []
      collectFiles(root, root, name => name.endsWith('.conf'), rootOnly, false)
      assert.deepEqual(rootOnly, ['root.conf'])

      const subOnly: string[] = []
      collectFiles(
        root,
        path.join(root, 'sub'),
        name => name.endsWith('.conf'),
        subOnly,
        false,
      )
      assert.deepEqual(subOnly, ['sub/a.conf'])

      const missingDir: string[] = []
      collectFiles(
        root,
        path.join(root, 'missing'),
        () => true,
        missingDir,
        false,
      )
      assert.deepEqual(missingDir, [])

      // Recursive collectFiles from root, subdir, and outside-root fallback.
      const allConf: string[] = []
      collectFiles(root, root, name => name.endsWith('.conf'), allConf, true)
      assert.deepEqual(allConf.toSorted(), [
        'root.conf',
        'sub/a.conf',
        'sub/nested/a.conf',
      ])

      const subRecursive: string[] = []
      collectFiles(
        root,
        path.join(root, 'sub'),
        name => name.endsWith('.conf'),
        subRecursive,
        true,
      )
      assert.deepEqual(subRecursive.toSorted(), [
        'sub/a.conf',
        'sub/nested/a.conf',
      ])

      const nestedRecursive: string[] = []
      collectFiles(
        root,
        path.join(root, 'sub/nested'),
        name => name.endsWith('.conf'),
        nestedRecursive,
        true,
      )
      assert.deepEqual(nestedRecursive, ['sub/nested/a.conf'])

      const absentTopDir: string[] = []
      collectFiles(root, path.join(root, 'no-such-dir'), () => true, absentTopDir, true)
      assert.deepEqual(absentTopDir, [])
      assert.equal(outerIndex.fileSet.has('docs/audit/huge.json'), false)

      // Exercise cached-text paths in checkSecrets, checkTestHygiene, checkTemplateHygiene, checkEmptyFiles.
      readTextCached(root, 'src/clean.mts')
      readTextCached(root, 'template/clean.md')
      assert.equal(checkSecrets(root, ['src']).ok, true)
      assert.equal(checkTestHygiene(root, ['src']).ok, true)
      assert.equal(checkTemplateHygiene(root, 'template').ok, true)
      assert.equal(checkEmptyFiles(root, ['src']).ok, true)

      const outsideFiles: string[] = []
      collectFiles(
        root,
        outside,
        name => name.endsWith('.conf'),
        outsideFiles,
        true,
      )
      assert.equal(outsideFiles.length, 1)

      // discoverTargetFiles under active index covers exact, root-match, dir-match.
      assert.deepEqual(
        discoverTargetFiles(root, {
          kind: 'exact',
          paths: ['root.conf', 'missing.conf'],
        }),
        ['root.conf'],
      )
      assert.deepEqual(
        discoverTargetFiles(root, {
          kind: 'root-match',
          pattern: /\.conf$/u,
        }),
        ['root.conf'],
      )
      assert.deepEqual(
        discoverTargetFiles(root, {
          kind: 'dir-match',
          dirs: ['sub', 'missing'],
          pattern: /\.conf$/u,
        }),
        ['sub/a.conf'],
      )
      assert.deepEqual(
        discoverTargetFiles(root, {
          kind: 'names',
          names: new Set(['a.conf', 'nonexistent.conf']),
        }),
        ['sub/a.conf', 'sub/nested/a.conf'],
      )

      // Cached text reads hit disk once and serve from cache thereafter.
      assert.equal(readTextCached(root, 'root.conf'), 'a=1\n')
      assert.equal(readTextCached(root, 'root.conf'), 'a=1\n')

      // Non-git repo caches null for getGitTrackedFiles.
      assert.equal(getGitTrackedFiles(root), undefined)
      assert.equal(getGitTrackedFiles(root), undefined)
    })

    // Unindexed fallbacks for names, readTextCached, and getGitTrackedFiles.
    assert.deepEqual(
      discoverTargetFiles(root, {
        kind: 'names',
        names: new Set(['a.conf']),
      }),
      ['sub/a.conf', 'sub/nested/a.conf'],
    )
    assert.equal(readTextCached(root, 'root.conf'), 'a=1\n')
    assert.equal(getGitTrackedFiles(root), undefined)

    // Real git repo caches tracked files and upstream gitlinks inside withRepoFileIndex.
    const parsedStage = parseGitStageOutput(
      '100644 deadbeef 0\tsrc/a.mts\n160000 cafebabe 0\tupstream/foo\n100644 deadbeef 0\t   \nmalformed\n',
    )
    assert.deepEqual(parsedStage.trackedFiles, ['src/a.mts', 'upstream/foo'])
    assert.deepEqual(parsedStage.upstreamGitlinks, ['upstream/foo'])

    withRepoFileIndex(process.cwd(), () => {
      const first = getGitTrackedFiles(process.cwd())
      const second = getGitTrackedFiles(process.cwd())
      assert.ok(first && first.length > 0)
      assert.equal(second, first)
      assert.deepEqual(getGitUpstreamGitlinks(process.cwd()), [])
      assert.equal(
        gitGrepFixedFiles(process.cwd(), ['debugger'], ['no-such-dir'])?.size,
        0,
      )
      assert.ok(
        gitGrepFixedFiles(process.cwd(), ['debugger'], ['packages/check']) !==
          undefined,
      )
      assert.equal(checkSkillsCatalog(process.cwd()).ok, true)
      assert.equal(checkTestHygiene(process.cwd(), ['packages/check']).ok, true)
      assert.equal(checkTemplateHygiene(process.cwd()).ok, true)
    })
    assert.equal(gitGrepFixedFiles(root, ['debugger'], ['src']), undefined)

    // Empty root hits empty root-match branch cleanly.
    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'vowen-empty-idx-'))
    try {
      withRepoFileIndex(emptyRoot, () => {
        assert.deepEqual(
          discoverTargetFiles(emptyRoot, {
            kind: 'root-match',
            pattern: /\.conf$/u,
          }),
          [],
        )
      })
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true })
    }

    assert.equal(getActiveRepoFileIndex(root), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  }
})

test('buildRepoFileIndexAsync and withRepoFileIndexAsync index directories and git snapshots in parallel', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-async-index-'))
  try {
    writeFixture(root, 'a.mts', 'export const a = 1\n')
    writeFixture(root, 'sub/b.mts', 'export const b = 2\n')
    writeFixture(root, 'dist/skip.mts', 'export const s = 0\n')
    writeFixture(root, 'docs/audit/skip.json', '{}\n')
    writeFixture(root, 'skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo\n---\nBody\n')
    symlinkSync(path.join(root, 'a.mts'), path.join(root, 'skills/demo/link.mts'))

    const missing = await buildRepoFileIndexAsync(path.join(root, 'nope'))
    assert.equal(missing.files.length, 0)

    // Exercise sync symlink indexing + indexed checkSymlinks/checkSkillsCatalog.
    withRepoFileIndex(root, syncIdx => {
      assert.deepEqual(syncIdx.symlinks, ['skills/demo/link.mts'])
      assert.equal(checkSymlinks(root, ['skills']).checkedSymlinks, 1)
      assert.equal(checkSkillsCatalog(root, { roots: ['skills'] }).ok, false)
    })

    await withRepoFileIndexAsync(root, async outer => {
      assert.equal(outer.fileSet.has('sub/b.mts'), true)
      assert.equal(outer.fileSet.has('docs/audit/skip.json'), false)
      assert.deepEqual(outer.symlinks, ['skills/demo/link.mts'])
      await prewarmTextCacheAsync(outer, [])
      await prewarmTextCacheAsync(outer, ['a.mts', 'missing.mts'])
      assert.equal(outer.textCache.get('a.mts'), 'export const a = 1\n')
      await withRepoFileIndexAsync(root, inner => {
        assert.equal(inner, outer)
      })
    })

    // Exercise prefetchGitGrepAsync (non-git, empty roots, hits, zero matches, error).
    const grepCache = new Map<string, ReadonlySet<string> | null>()
    await prefetchGitGrepAsync(root, ['debugger'], ['a.mts'], grepCache)
    assert.equal(grepCache.size, 0)
    await prefetchGitGrepAsync(process.cwd(), ['debugger'], ['no-such-dir'], grepCache)
    await prefetchGitGrepAsync(
      process.cwd(),
      ['__NONEXISTENT_NEEDLE_XYZ_999__'],
      ['packages/check/codify'],
      grepCache,
    )
    await prefetchGitGrepAsync(
      process.cwd(),
      ['debugger'],
      ['packages/check/codify'],
      grepCache,
    )
    await prefetchGitGrepAsync(process.cwd(), ['debugger'], ['..'], grepCache)
    assert.equal(grepCache.size, 4)

    // Exercise async git snapshot path on live repo and corrupt .git dir error fallback.
    await withRepoFileIndexAsync(process.cwd(), idx => {
      assert.ok((idx.gitSnapshot?.trackedFiles.length ?? 0) > 0)
      for (const [k, v] of grepCache) {
        idx.grepCache.set(k, v)
      }
      assert.ok(
        gitGrepFixedFiles(
          process.cwd(),
          ['debugger'],
          ['packages/check/codify'],
        ) !== undefined,
      )
    })
    // Exercise full parallel async runner on live repo (cold + warm blob cache).
    const prevNoCache = process.env.VOWEN_NO_CACHE
    process.env.VOWEN_NO_CACHE = '1'
    try {
      const coldAsyncSections = await runRepoSectionChecksAsync(
        process.cwd(),
        false,
      )
      assert.ok(Object.keys(coldAsyncSections.sections).length >= 150)
    } finally {
      if (prevNoCache === undefined) {
        delete process.env.VOWEN_NO_CACHE
      } else {
        process.env.VOWEN_NO_CACHE = prevNoCache
      }
    }
    const asyncSections = await runRepoSectionChecksAsync(process.cwd(), false)
    assert.ok(Object.keys(asyncSections.sections).length >= 150)
    const warmAsyncSections = await runRepoSectionChecksAsync(
      process.cwd(),
      false,
    )
    assert.ok(Object.keys(warmAsyncSections.sections).length >= 150)

    const badGit = mkdtempSync(path.join(os.tmpdir(), 'vowen-bad-git-'))
    try {
      writeFileSync(path.join(badGit, '.git'), 'not-a-valid-gitdir\n', 'utf8')
      const badIdx = await buildRepoFileIndexAsync(badGit)
      assert.equal(badIdx.gitSnapshot, null)
      assert.equal(getGitTrackedFiles(badGit), undefined)
      // Outside-repo path triggers git grep status 128 fallback.
      assert.equal(
        gitGrepFixedFiles(process.cwd(), ['debugger'], ['..']),
        undefined,
      )
    } finally {
      rmSync(badGit, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('RULE_PACK_CATEGORIES support category filtering, --list-categories, and invalid category errors', () => {
  assert.equal(RULE_PACK_CATEGORY_NAMES.length, 9)
  assert.equal(Object.keys(RULE_PACK_CATEGORIES).length, 9)
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-categories-'))
  try {
    writeFixture(root, 'infra/sshd_config', 'PermitRootLogin yes\n')
    const infraRes = checkDeclarativeRulePacks(root, {
      category: 'infra-core',
    })
    assert.equal(infraRes.ok, false)
    assert.equal(infraRes.category, 'infra-core')
    assert.equal(infraRes.checkedPacks, 10)
    assert.equal(infraRes.violations.length, 1)

    const cleanCat = checkDeclarativeRulePacks(root, { category: 'data-ml' })
    assert.equal(cleanCat.ok, true)
    assert.equal(cleanCat.checkedFiles, 0)

    assert.equal(runCheckRulePacksCli(['--list-categories'], root), 0)
    assert.equal(
      runCheckRulePacksCli(['--category', 'data-ml'], root),
      0,
    )
    assert.equal(
      runCheckRulePacksCli(['--category=infra-core'], root),
      1,
    )
    assert.equal(
      runCheckRulePacksCli(['--category', 'nonexistent-cat'], root),
      1,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('isMainModule suppresses bundled .generated.mjs modules unless allowBundled is set', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-main-bundle-'))
  try {
    const fakeBundle = path.join(root, 'code-is-law.generated.mjs')
    writeFileSync(fakeBundle, '// bundle\n', 'utf8')
    const url = pathToFileURL(fakeBundle).href
    assert.equal(isMainModule(url, fakeBundle), false)
    assert.equal(isMainModule(url, fakeBundle, true), true)
    assert.equal(typeof bundleEntry.checkDeclarativeRulePacks, 'function')
    assert.equal(typeof scopedEntry.runScopedChecks, 'function')
    assert.equal(typeof hookEntry.runHookCli, 'function')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('buildCodeIsLawBundle covers staleness detection, bin resolution, build error paths, and CLI modes', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-build-bundle-'))
  const prevEnv = process.env.VOWEN_ROLLDOWN_BIN
  delete process.env.VOWEN_ROLLDOWN_BIN
  try {
    assert.equal(latestSourceMtime(path.join(root, 'missing')), 0)
    assert.equal(
      isBundleStale({ bundleMtime: undefined, sourceMtime: 100 }),
      true,
    )
    assert.equal(isBundleStale({ bundleMtime: 200, sourceMtime: 100 }), false)
    assert.equal(isBundleStale({ bundleMtime: 50, sourceMtime: 100 }), true)

    writeFixture(root, `${CODE_IS_LAW_SOURCE_DIR_REL}/a.mts`, 'export const a = 1\n')
    writeFixture(root, `${CODE_IS_LAW_SOURCE_DIR_REL}/sub/b.mts`, 'export const b = 2\n')
    writeFixture(
      root,
      `${CODE_IS_LAW_SOURCE_DIR_REL}/dist/code-is-law.generated.mjs`,
      '// ignored in source mtime\n',
    )
    assert.ok(latestSourceMtime(path.join(root, CODE_IS_LAW_SOURCE_DIR_REL)) > 0)

    // Missing config -> build fails cleanly.
    const missingCfg = buildCodeIsLawBundle(root)
    assert.equal(missingCfg.ok, false)
    assert.match(missingCfg.reason ?? '', /config missing/i)

    // Create config, missing rolldown bin -> build fails cleanly.
    writeFixture(root, CODE_IS_LAW_ROLLDOWN_CONFIG_REL, 'export default {}\n')
    assert.equal(resolveRolldownBin(root), undefined)
    const missingBin = buildCodeIsLawBundle(root)
    assert.equal(missingBin.ok, false)
    assert.match(missingBin.reason ?? '', /binary not found/i)

    // Direct CLI resolution & primary .bin resolution & env override.
    writeFixture(root, 'node_modules/rolldown/bin/cli.mjs', '')
    assert.match(resolveRolldownBin(root) ?? '', /cli\.mjs$/)
    writeFixture(root, 'node_modules/.bin/rolldown', '')
    assert.match(resolveRolldownBin(root) ?? '', /\.bin\/rolldown$/)
    const envScript = path.join(root, 'custom-rolldown.mjs')
    writeFileSync(envScript, 'process.exit(0)\n', 'utf8')
    process.env.VOWEN_ROLLDOWN_BIN = envScript
    assert.equal(resolveRolldownBin(root), envScript)

    // Default runner path using real node script (status 0, missing output).
    rmSync(path.join(root, CODE_IS_LAW_BUNDLE_REL), { force: true })
    const missingOutDefault = buildCodeIsLawBundle(root)
    assert.equal(missingOutDefault.ok, false)
    assert.match(missingOutDefault.reason ?? '', /without emitting/i)

    // Non-.mjs executable failure branch via defaultRunner (non-existent command fails).
    const badBin = path.join(root, 'node_modules/.bin/rolldown')
    writeFileSync(badBin, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    delete process.env.VOWEN_ROLLDOWN_BIN
    const execFail = buildCodeIsLawBundle(root)
    assert.equal(execFail.ok, false)

    // Runner non-zero status with and without stderr.
    const failWithStderr = buildCodeIsLawBundle(root, {
      runner: () => ({ status: 1, stderr: 'rolldown boom' }),
    })
    assert.equal(failWithStderr.ok, false)
    assert.equal(failWithStderr.reason, 'rolldown boom')

    const failNoStderr = buildCodeIsLawBundle(root, {
      runner: () => ({ status: 2 }),
    })
    assert.equal(failNoStderr.ok, false)
    assert.match(failNoStderr.reason ?? '', /exited with status 2/)

    // Successful build via injected runner emits both bundles.
    const built = buildCodeIsLawBundle(root, {
      runner: () => {
        for (const rel of CODE_IS_LAW_BUNDLE_RELS) {
          writeFixture(root, rel, 'export const ok = true\n')
        }
        return { status: 0 }
      },
    })
    assert.equal(built.ok, true)

    // Make both bundles explicitly newer than sources -> --check passes (exit 0)
    // and non-forced build skips invoking Rolldown while --force still rebuilds.
    const future = new Date(Date.now() + 60_000)
    for (const rel of CODE_IS_LAW_BUNDLE_RELS) {
      utimesSync(path.join(root, rel), future, future)
    }
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, true)
    let runnerCalls = 0
    const skippedBuild = buildCodeIsLawBundle(root, {
      runner: () => {
        runnerCalls += 1
        return { status: 0 }
      },
    })
    assert.equal(skippedBuild.ok, true)
    assert.equal(skippedBuild.skipped, true)
    assert.equal(runnerCalls, 0)
    const forcedBuild = buildCodeIsLawBundle(root, {
      force: true,
      runner: () => {
        runnerCalls += 1
        return { status: 0 }
      },
    })
    assert.equal(forcedBuild.ok, true)
    assert.equal(forcedBuild.skipped, undefined)
    assert.equal(runnerCalls, 1)
    assert.equal(runBuildBundleCli([], root), 0)
    assert.equal(runBuildBundleCli(['--check'], root), 0)
    assert.equal(runBuildBundleCli(['--check', '--json'], root), 0)

    // Newer rolldown config invalidates bundle freshness.
    const newerConfig = new Date(Date.now() + 120_000)
    utimesSync(
      path.join(root, CODE_IS_LAW_ROLLDOWN_CONFIG_REL),
      newerConfig,
      newerConfig,
    )
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, false)
    const evenNewerBundle = new Date(Date.now() + 180_000)
    for (const rel of CODE_IS_LAW_BUNDLE_RELS) {
      utimesSync(path.join(root, rel), evenNewerBundle, evenNewerBundle)
    }
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, true)

    // Missing scoped bundle -> --check fails (exit 2).
    rmSync(path.join(root, CODE_IS_LAW_SCOPED_BUNDLE_REL), { force: true })
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, false)
    writeFixture(root, CODE_IS_LAW_SCOPED_BUNDLE_REL, 'export const ok = true\n')

    // Make bundle older than sources -> --check fails (exit 2).
    const past = new Date(Date.now() - 60_000)
    utimesSync(path.join(root, CODE_IS_LAW_BUNDLE_REL), past, past)
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, false)
    assert.equal(runBuildBundleCli(['--check'], root), 2)

    // CLI build success + failure -> exit 0 and exit 1.
    const emitScript = path.join(root, 'emit-bundle.mjs')
    writeFileSync(
      emitScript,
      `import { mkdirSync, writeFileSync } from 'node:fs'\nimport path from 'node:path'\nfor (const rel of ${JSON.stringify(CODE_IS_LAW_BUNDLE_RELS)}) {\n  const p = path.resolve(rel)\n  mkdirSync(path.dirname(p), { recursive: true })\n  writeFileSync(p, 'export const ok = true\\n')\n}\n`,
      'utf8',
    )
    process.env.VOWEN_ROLLDOWN_BIN = emitScript
    assert.equal(runBuildBundleCli([], root), 0)
    assert.equal(runBuildBundleCli(['--force'], root), 0)
    delete process.env.VOWEN_ROLLDOWN_BIN
    rmSync(path.join(root, CODE_IS_LAW_ROLLDOWN_CONFIG_REL), { force: true })
    assert.equal(runBuildBundleCli([], root), 1)
    assert.equal(buildCodeIsLawBundle(root, { checkOnly: true }).ok, true)

    // CLI --describe smoke test on build-bundle, bundle-entry, and scoped-entry.
    const desc = spawnSync(
      process.execPath,
      ['packages/check/codify/build-bundle.mts', '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(desc.status, 0)
    const entryDesc = spawnSync(
      process.execPath,
      ['packages/check/codify/bundle-entry.mts', '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(entryDesc.status, 0)
    const scopedDesc = spawnSync(
      process.execPath,
      ['packages/check/codify/scoped-entry.mts', '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(scopedDesc.status, 0)
    const hookDesc = spawnSync(
      process.execPath,
      ['packages/check/codify/hook-entry.mts', '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(hookDesc.status, 0)
  } finally {
    if (prevEnv === undefined) {
      delete process.env.VOWEN_ROLLDOWN_BIN
    } else {
      process.env.VOWEN_ROLLDOWN_BIN = prevEnv
    }
    rmSync(root, { recursive: true, force: true })
  }
})

function buildSyntheticGitIndex(
  version: number,
  entries: Array<{ mode: number; oidHex: string; flags: number; rel: string; extra?: number }>,
): Buffer {
  const parts: Buffer[] = []
  const header = Buffer.alloc(12)
  header.write('DIRC', 0, 'ascii')
  header.writeUInt32BE(version, 4)
  header.writeUInt32BE(entries.length, 8)
  parts.push(header)
  for (const e of entries) {
    const fixed = Buffer.alloc(62)
    fixed.writeUInt32BE(e.mode, 24)
    Buffer.from(e.oidHex, 'hex').copy(fixed, 40)
    fixed.writeUInt16BE(e.flags, 60)
    const extraBuf =
      version === 3 && (e.flags & 0x4000) !== 0
        ? Buffer.from([(e.extra ?? 0) >> 8, (e.extra ?? 0) & 0xff])
        : Buffer.alloc(0)
    const nameBuf = Buffer.concat([Buffer.from(e.rel, 'utf8'), Buffer.from([0])])
    const rawLen = fixed.length + extraBuf.length + nameBuf.length
    const pad = (8 - (rawLen % 8)) % 8
    parts.push(fixed, extraBuf, nameBuf, Buffer.alloc(pad))
  }
  return Buffer.concat(parts)
}

test('parseGitIndexBinary, gitfile fallback, and git dirty-file helpers cover binary DIRC v2/v3 and fallbacks', async () => {
  // Invalid headers & truncated buffers return undefined.
  assert.equal(parseGitIndexBinary(Buffer.from('NOPE')), undefined)
  const v4 = Buffer.alloc(12)
  v4.write('DIRC', 0, 'ascii')
  v4.writeUInt32BE(4, 4)
  assert.equal(parseGitIndexBinary(v4), undefined)

  const truncEntry = Buffer.alloc(20)
  truncEntry.write('DIRC', 0, 'ascii')
  truncEntry.writeUInt32BE(2, 4)
  truncEntry.writeUInt32BE(1, 8)
  assert.equal(parseGitIndexBinary(truncEntry), undefined)

  // Version 3 extended-flag truncation.
  const truncV3 = Buffer.alloc(12 + 62)
  truncV3.write('DIRC', 0, 'ascii')
  truncV3.writeUInt32BE(3, 4)
  truncV3.writeUInt32BE(1, 8)
  truncV3.writeUInt16BE(0x4000, 12 + 60)
  assert.equal(parseGitIndexBinary(truncV3), undefined)

  // Missing NUL terminator.
  const noNul = Buffer.concat([
    Buffer.alloc(12 + 62),
    Buffer.from('abc', 'utf8'),
  ])
  noNul.write('DIRC', 0, 'ascii')
  noNul.writeUInt32BE(2, 4)
  noNul.writeUInt32BE(1, 8)
  assert.equal(parseGitIndexBinary(noNul), undefined)

  // Valid DIRC v2 with regular file, duplicate path, and upstream gitlink.
  const oidA = '11'.repeat(20)
  const oidSub = '22'.repeat(20)
  const v2Buf = buildSyntheticGitIndex(2, [
    { mode: 0o100644, oidHex: oidA, flags: 9, rel: 'src/a.mts' },
    { mode: 0o100644, oidHex: oidA, flags: 9, rel: 'src/a.mts' },
    { mode: 0o160000, oidHex: oidSub, flags: 12, rel: 'upstream/sub' },
  ])
  const parsedV2 = parseGitIndexBinary(v2Buf)
  assert.ok(parsedV2)
  assert.deepEqual(parsedV2.trackedFiles, ['src/a.mts', 'upstream/sub'])
  assert.equal(parsedV2.blobOids?.get('src/a.mts'), oidA)
  assert.deepEqual(parsedV2.upstreamGitlinks, ['upstream/sub'])

  // Valid DIRC v3 with extended flags bit 0x4000.
  const v3Buf = buildSyntheticGitIndex(3, [
    { mode: 0o100644, oidHex: oidA, flags: 0x4000 | 5, rel: 'a.mts', extra: 0 },
  ])
  const parsedV3 = parseGitIndexBinary(v3Buf)
  assert.deepEqual(parsedV3?.trackedFiles, ['a.mts'])

  // Directory-as-index (read error) & missing index file & gitfile worktree fallback.
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-gitindex-'))
  try {
    // Non-git dir -> dirtyFiles null/undefined.
    assert.equal(await prefetchGitDirtyFilesAsync(root), null)
    assert.equal(getGitDirtyFiles(root), undefined)
    withRepoFileIndex(root, () => {
      assert.equal(getGitDirtyFiles(root), undefined)
      assert.equal(getGitDirtyFiles(root), undefined)
    })

    // .git dir without index file -> tryReadGitIndexBinary returns undefined.
    const noIdx = path.join(root, 'no-index')
    mkdirSync(path.join(noIdx, '.git'), { recursive: true })
    assert.equal(getGitTrackedFiles(noIdx), undefined)

    // .git/index as a directory triggers catch block in tryReadGitIndexBinary & loadGitSnapshotAsync.
    const dirIdx = path.join(root, 'dir-index')
    mkdirSync(path.join(dirIdx, '.git/index'), { recursive: true })
    assert.equal(getGitTrackedFiles(dirIdx), undefined)
    assert.equal((await buildRepoFileIndexAsync(dirIdx)).gitSnapshot, null)

    // Bad .git file triggers execFile/spawnSync error branches for dirty files & snapshot.
    const badGit = path.join(root, 'bad-git')
    mkdirSync(badGit, { recursive: true })
    writeFileSync(path.join(badGit, '.git'), 'not-a-gitdir\n', 'utf8')
    assert.equal(await prefetchGitDirtyFilesAsync(badGit), null)
    withRepoFileIndex(badGit, () => {
      assert.equal(getGitTrackedFiles(badGit), undefined)
      assert.equal(getGitDirtyFiles(badGit), undefined)
    })

    // Real git repo accessed via `.git` gitfile forces `git ls-files --stage` fallback (both sync and async).
    const realRepo = path.join(root, 'real-repo')
    mkdirSync(realRepo, { recursive: true })
    spawnSync('git', ['init', '-q'], { cwd: realRepo })
    writeFileSync(path.join(realRepo, 'hello.mts'), 'export const h = 1\n')
    spawnSync('git', ['add', 'hello.mts'], { cwd: realRepo })

    const worktreeDir = path.join(root, 'gitfile-proxy')
    mkdirSync(worktreeDir, { recursive: true })
    writeFileSync(
      path.join(worktreeDir, '.git'),
      `gitdir: ${path.join(realRepo, '.git')}\n`,
      'utf8',
    )
    const asyncIdx = await buildRepoFileIndexAsync(worktreeDir)
    assert.deepEqual(asyncIdx.gitSnapshot?.trackedFiles, ['hello.mts'])
    withRepoFileIndex(worktreeDir, () => {
      assert.deepEqual(getGitTrackedFiles(worktreeDir), ['hello.mts'])
      const dirty = getGitDirtyFiles(worktreeDir)
      assert.ok(dirty !== undefined)
      assert.equal(getGitDirtyFiles(worktreeDir), dirty)
    })
    assert.ok((await prefetchGitDirtyFilesAsync(realRepo)) !== null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('blob-cache loads, validates, persists, and respects VOWEN_NO_CACHE and dirty files', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-blob-cache-'))
  const prevNoCache = process.env.VOWEN_NO_CACHE
  delete process.env.VOWEN_NO_CACHE
  try {
    // Missing cache file.
    assert.equal(loadCleanBlobCache(root).scopes.size, 0)
    assert.equal(hasWarmBlobCacheScope(root, 'test-hygiene'), false)

    // Save with dirty=false is a no-op.
    saveCleanBlobCache(root, { scopes: new Map(), dirty: false })
    assert.equal(hasWarmBlobCacheScope(root, 'test-hygiene'), false)

    // Save with dirty=true persists and resets dirty flag.
    const state = {
      scopes: new Map([['test-hygiene', new Set(['bbb', 'aaa'])]]),
      dirty: true,
    }
    saveCleanBlobCache(root, state)
    assert.equal(state.dirty, false)
    assert.equal(hasWarmBlobCacheScope(root, 'test-hygiene'), true)

    // Load back valid cache.
    const reloaded = loadCleanBlobCache(root)
    assert.deepEqual([...(reloaded.scopes.get('test-hygiene') ?? [])], ['aaa', 'bbb'])

    // Wrong version / non-object scopes / non-array entry / corrupt JSON.
    const cacheAbs = path.join(root, CLEAN_BLOB_CACHE_REL)
    writeFileSync(
      cacheAbs,
      JSON.stringify({ version: CLEAN_BLOB_CACHE_VERSION + 1, scopes: {} }),
    )
    assert.equal(loadCleanBlobCache(root).scopes.size, 0)
    writeFileSync(
      cacheAbs,
      JSON.stringify({
        version: CLEAN_BLOB_CACHE_VERSION,
        scopes: { valid: ['oid1', 123], invalid: 'nope' },
      }),
    )
    const filtered = loadCleanBlobCache(root)
    assert.deepEqual([...(filtered.scopes.get('valid') ?? [])], ['oid1'])
    assert.equal(filtered.scopes.has('invalid'), false)

    writeFileSync(cacheAbs, '{corrupt json')
    assert.equal(loadCleanBlobCache(root).scopes.size, 0)

    // Index-based helpers: undefined index, missing OID, dirty file, clean file.
    assert.equal(getOrLoadCleanBlobCache(root, undefined), undefined)
    assert.equal(isCleanTrackedBlob(undefined, 's', 'a.mts'), false)
    markCleanTrackedBlob(undefined, 's', 'a.mts')

    withRepoFileIndex(root, idx => {
      const loaded = getOrLoadCleanBlobCache(root, idx)
      assert.ok(loaded)
      assert.equal(getOrLoadCleanBlobCache(root, idx), loaded)
      // Missing gitSnapshot / dirtyFiles -> false / no-op.
      assert.equal(isCleanTrackedBlob(idx, 's', 'a.mts'), false)
      markCleanTrackedBlob(idx, 's', 'a.mts')

      idx.gitSnapshot = {
        trackedFiles: ['a.mts', 'dirty.mts'],
        trackedSet: new Set(['a.mts', 'dirty.mts']),
        blobOids: new Map([
          ['a.mts', 'oid-a'],
          ['dirty.mts', 'oid-d'],
        ]),
        upstreamGitlinks: [],
      }
      idx.dirtyFiles = new Set(['dirty.mts'])

      // Dirty file is never marked or considered clean.
      markCleanTrackedBlob(idx, 's', 'dirty.mts')
      assert.equal(isCleanTrackedBlob(idx, 's', 'dirty.mts'), false)

      // Clean tracked file marks dirty=true once, idempotent second call.
      markCleanTrackedBlob(idx, 's', 'a.mts')
      assert.equal(idx.cleanBlobs?.dirty, true)
      assert.equal(isCleanTrackedBlob(idx, 's', 'a.mts'), true)
      idx.cleanBlobs!.dirty = false
      markCleanTrackedBlob(idx, 's', 'a.mts')
      assert.equal(idx.cleanBlobs?.dirty, false)
    })

    // VOWEN_NO_CACHE=1 disables load/save/check/mark/warm checks.
    process.env.VOWEN_NO_CACHE = '1'
    assert.equal(loadCleanBlobCache(root).scopes.size, 0)
    assert.equal((await loadCleanBlobCacheAsync(root)).scopes.size, 0)
    assert.equal((await loadSkillsCacheAsync(root)).entries.size, 0)
    assert.equal((await loadScriptCatalogCacheAsync(root)).entries.size, 0)
    assert.equal(hasWarmBlobCacheScope(root, 'valid'), false)
    saveCleanBlobCache(root, { scopes: new Map(), dirty: true })
    withRepoFileIndex(root, idx => {
      assert.equal(getOrLoadCleanBlobCache(root, idx), undefined)
      assert.equal(isCleanTrackedBlob(idx, 's', 'a.mts'), false)
      markCleanTrackedBlob(idx, 's', 'a.mts')
    })
  } finally {
    if (prevNoCache === undefined) {
      delete process.env.VOWEN_NO_CACHE
    } else {
      process.env.VOWEN_NO_CACHE = prevNoCache
    }
    rmSync(root, { recursive: true, force: true })
  }
})

test('lazy hook catalog loading, buildScriptCatalogAsync, and runCodeIsLawCliAsync cover fast paths', async () => {
  // Lazy loadCatalog is skipped on allowed commands and invoked only on violations.
  assert.equal(checkFileSizeText('empty.mts', ''), undefined)
  let loadCount = 0
  const allowEval = evaluateShellCommand('pnpm test', {
    loadCatalog: () => {
      loadCount += 1
      return { schemaVersion: 1, scriptCount: 0, cliCount: 0, tasks: [], scripts: [] }
    },
  })
  assert.equal(allowEval.decision, 'allow')
  assert.equal(loadCount, 0)

  const blockEval = evaluateShellCommand(
    "node -e \"fs.writeFileSync('a', 'b')\"",
    {
      loadCatalog: () => {
        loadCount += 1
        return {
          schemaVersion: 1,
          scriptCount: 1,
          cliCount: 1,
          tasks: [],
          scripts: [
            { path: 'scripts/write.mts', isCli: true, describe: 'writeFileSync helper', exports: [] },
          ],
        }
      },
    },
  )
  assert.equal(blockEval.decision, 'block')
  assert.equal(loadCount, 1)

  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-async-cli-'))
  try {
    writeFixture(
      root,
      'scripts/clean.mts',
      '\n  // Clean helper\nexport const ok = 1\n',
    )
    writeFixture(root, 'scripts/no-exports.mts', 'const internal = 1\n')
    writeFixture(root, 'skills/demo/SKILL.md', '---\nname: demo\ndescription: Demo\n---\nBody\n')

    const asyncCat = await buildScriptCatalogAsync(root)
    assert.equal(asyncCat.scriptCount, 2)

    await withRepoFileIndexAsync(root, async idx => {
      idx.textCache.set('scripts/clean.mts', '// Cached\nexport const ok = 1\n')
      const cachedCat = await buildScriptCatalogAsync(root)
      assert.equal(cachedCat.scriptCount, 2)
      assert.equal(checkSkillsCatalog(root, { roots: ['skills'] }).ok, true)
    })

    // Early dispatch (--list-checks) and full async CLI run.
    assert.equal(await runCodeIsLawCliAsync(['--list-checks'], root), 0)
    const exitCode = await runCodeIsLawCliAsync(['--skip-outputs', '--json'], root)
    assert.ok(exitCode === 0 || exitCode === 1)

    // Exercise OID-cached script catalog (sync + async) and script-catalog cache validation.
    assert.equal(loadScriptCatalogCache(root).entries.size, 0)
    saveScriptCatalogCache(root, { entries: new Map(), dirty: false })
    const catCacheAbs = path.join(root, SCRIPT_CATALOG_CACHE_REL)
    const catState = {
      entries: new Map([
        [
          'oid-1',
          {
            isCli: true,
            describe: 'Demo',
            help: 'Usage',
            heavyJob: 'test',
            exports: ['a'],
          },
        ],
      ]),
      dirty: true,
    }
    saveScriptCatalogCache(root, catState)
    assert.equal(catState.dirty, false)
    assert.equal(loadScriptCatalogCache(root).entries.size, 1)
    writeFileSync(
      catCacheAbs,
      JSON.stringify({ version: SCRIPT_CATALOG_CACHE_VERSION + 1, entries: {} }),
    )
    assert.equal(loadScriptCatalogCache(root).entries.size, 0)
    writeFileSync(
      catCacheAbs,
      JSON.stringify({
        version: SCRIPT_CATALOG_CACHE_VERSION,
        entries: { bad: 'not-obj', missingFields: { isCli: 'no' } },
      }),
    )
    assert.equal(loadScriptCatalogCache(root).entries.size, 0)
    writeFileSync(catCacheAbs, '{corrupt')
    assert.equal(loadScriptCatalogCache(root).entries.size, 0)

    // Exercise deferSave on saveCleanBlobCache + VOWEN_NO_CACHE=1 on script catalog cache.
    const deferredState = {
      scopes: new Map([['s', new Set(['o1'])]]),
      dirty: true,
      deferSave: true,
    }
    saveCleanBlobCache(root, deferredState)
    assert.equal(deferredState.dirty, true)
    saveCleanBlobCache(root, deferredState, true)
    assert.equal(deferredState.dirty, false)

    // Real git repo exercises cold + warm OID hits in both buildScriptCatalog and buildScriptCatalogAsync, plus check.mts dirtyFiles.
    spawnSync('git', ['init', '-q'], { cwd: root })
    spawnSync('git', ['add', 'scripts/clean.mts', 'scripts/no-exports.mts'], {
      cwd: root,
    })
    assert.ok((getGitBlobOids(root)?.size ?? 0) >= 2)
    rmSync(catCacheAbs, { force: true })
    assert.equal((await buildScriptCatalogAsync(root)).scriptCount, 2)
    assert.equal((await buildScriptCatalogAsync(root)).scriptCount, 2)
    rmSync(catCacheAbs, { force: true })
    assert.equal(buildScriptCatalog(root).scriptCount, 2)
    assert.equal(buildScriptCatalog(root).scriptCount, 2)
    await runCodeIsLawCliAsync(['--skip-outputs', '--json'], root)

    // Exercise checkWorkspaceSoak empty excludes + no-trailing-newline lockfile.
    writeFixture(root, 'pnpm-workspace.yaml', 'packages:\n  - packages/*\n')
    assert.equal(checkWorkspaceSoak(root).checkedEntries, 0)
    writeFixture(
      root,
      'pnpm-workspace.yaml',
      'minimumReleaseAgeExclude:\n  - foo@1.0.0\n',
    )
    writeFixture(root, 'pnpm-lock.yaml', 'packages:\n  foo@1.0.0: {}')
    assert.equal(checkWorkspaceSoak(root).ok, true)

    // Exercise skills cache (missing, valid, wrong-version, bad entries, corrupt, disabled) and openCleanBlobScope edge cases.
    assert.equal(loadSkillsCache(root).entries.size, 0)
    saveSkillsCache(root, { entries: new Map(), dirty: false })
    const skillsState = {
      entries: new Map([['oid-s1', { slug: 'demo', relLinks: ['ref.md'] }]]),
      dirty: true,
    }
    saveSkillsCache(root, skillsState)
    assert.equal(skillsState.dirty, false)
    assert.equal(loadSkillsCache(root).entries.size, 1)
    const skillsCacheAbs = path.join(root, SKILLS_CACHE_REL)
    writeFileSync(
      skillsCacheAbs,
      JSON.stringify({ version: SKILLS_CACHE_VERSION + 1, entries: {} }),
    )
    assert.equal(loadSkillsCache(root).entries.size, 0)
    writeFileSync(
      skillsCacheAbs,
      JSON.stringify({
        version: SKILLS_CACHE_VERSION,
        entries: { bad: null, invalid: { slug: 123 } },
      }),
    )
    assert.equal(loadSkillsCache(root).entries.size, 0)
    writeFileSync(skillsCacheAbs, '{corrupt')
    assert.equal(loadSkillsCache(root).entries.size, 0)

    // Exercise openCleanBlobScope undefined index / missing dirtyFiles / dirty file / untracked file / clean cycle.
    assert.equal(openCleanBlobScope(root, undefined, 'x'), undefined)
    withRepoFileIndex(root, idx => {
      assert.equal(openCleanBlobScope(root, idx, 'x'), undefined)
      idx.gitSnapshot = {
        trackedFiles: ['a.mts', 'dirty.mts'],
        trackedSet: new Set(['a.mts', 'dirty.mts']),
        blobOids: new Map([
          ['a.mts', 'oid-a'],
          ['dirty.mts', 'oid-d'],
        ]),
        upstreamGitlinks: [],
      }
      assert.equal(
        openCleanBlobScope(path.join(root, 'not-a-git-repo'), idx, 'x'),
        undefined,
      )
      idx.dirtyFiles = new Set(['dirty.mts'])
      const scope = openCleanBlobScope(root, idx, 'demo-scope')!
      assert.ok(scope)
      assert.equal(scope.isClean('a.mts'), false)
      scope.markClean('dirty.mts')
      scope.markClean('untracked.mts')
      scope.markClean('a.mts')
      assert.equal(scope.isClean('a.mts'), true)
      assert.equal(scope.isClean('dirty.mts'), false)
      scope.flush()
    })

    // Exercise nested dir + skipped dir in standalone walkCatalogDirAsync and empty runBoundedAsync.
    writeFixture(root, 'scripts/sub/nested.mts', 'export const n = 1\n')
    writeFixture(root, 'scripts/dist/skip.mts', 'export const s = 0\n')
    assert.equal((await buildScriptCatalogAsync(root)).scriptCount, 3)
    assert.equal(
      (await buildScriptCatalogAsync(root, ['no-such-scripts-dir'])).scriptCount,
      0,
    )

    // Exercise warm skills cache hit inside indexed git repo.
    writeFixture(root, 'skills/demo/ref.md', '# ref\n')
    writeFixture(
      root,
      'skills/demo/SKILL.md',
      '---\nname: demo\ndescription: Demo\n---\nSee [ref](ref.md).\n',
    )
    spawnSync('git', ['add', 'skills/demo/SKILL.md', 'skills/demo/ref.md'], {
      cwd: root,
    })
    rmSync(skillsCacheAbs, { force: true })
    await withRepoFileIndexAsync(root, async () => {
      assert.equal(checkSkillsCatalog(root, { roots: ['skills'] }).ok, true)
      assert.equal(checkSkillsCatalog(root, { roots: ['skills'] }).ok, true)
    })
    // Deleting the linked target still fails live link check even with warm SKILL.md OID cache!
    rmSync(path.join(root, 'skills/demo/ref.md'), { force: true })
    await withRepoFileIndexAsync(root, async () => {
      assert.equal(checkSkillsCatalog(root, { roots: ['skills'] }).ok, false)
    })

    // Exercise indexed root rolldown.config.mts, nested runRepoSectionChecksAsync, and warm agents/ prewarm skip.
    writeFixture(root, 'rolldown.config.mts', 'export default { output: { minify: false } }\n')
    writeFixture(root, 'agents/guide.md', '# Guide\n')
    spawnSync('git', ['add', 'rolldown.config.mts', 'agents/guide.md'], { cwd: root })
    await runCodeIsLawCliAsync(['--skip-outputs', '--json'], root)
    await withRepoFileIndexAsync(root, async idx => {
      assert.equal(checkRolldownConfig(root).checkedFiles, 1)
      idx.dirtyFiles = new Set()
      idx.cleanBlobs = loadCleanBlobCache(root)
      assert.ok(!selectHotFilesToPrewarm(idx).includes('agents/guide.md'))
      const nested = await runRepoSectionChecksAsync(root, false)
      assert.ok(typeof nested.ok === 'boolean')
    })

    const prevNoCache = process.env.VOWEN_NO_CACHE
    process.env.VOWEN_NO_CACHE = '1'
    try {
      assert.equal(loadScriptCatalogCache(root).entries.size, 0)
      saveScriptCatalogCache(root, { entries: new Map(), dirty: true })
      assert.equal(loadSkillsCache(root).entries.size, 0)
      saveSkillsCache(root, { entries: new Map(), dirty: true })
      assert.equal((await buildScriptCatalogAsync(root)).scriptCount, 3)
      await runCodeIsLawCliAsync(['--skip-outputs', '--json'], root)
    } finally {
      if (prevNoCache === undefined) {
        delete process.env.VOWEN_NO_CACHE
      } else {
        process.env.VOWEN_NO_CACHE = prevNoCache
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
