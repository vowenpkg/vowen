import assert from 'node:assert/strict'
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { LaneCommandRunner } from '../../../../.vowen/scripts/cover/lane-contract.mts'
import { createLlvmCoverageManifest } from '../../../../.vowen/scripts/cover/llvm-manifest.mts'
import type { LlvmCoverageTools } from '../../../../.vowen/scripts/cover/llvm-toolchain.mts'

interface DefaultRunnerState {
  calls: Array<{ cmd: string; args: string[]; cwd: string }>
  handler: LaneCommandRunner
}

const DEFAULT_RUNNER_KEY = Symbol.for('vowen.test.llvmReportDefaultRunner')
const defaultRunnerState: DefaultRunnerState = {
  calls: [],
  handler: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
}
;(globalThis as Record<PropertyKey, unknown>)[DEFAULT_RUNNER_KEY] =
  defaultRunnerState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:llvm-report-native-lanes') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.llvmReportDefaultRunner')]
          export async function defaultLaneCommandRunner(cmd, args, config) {
            state.calls.push({ cmd, args, cwd: config.cwd })
            return state.handler(cmd, args, config)
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (
      context.parentURL?.endsWith('/.vowen/scripts/cover/llvm-report.mts') &&
      specifier === './native-lanes.mts'
    ) {
      return { shortCircuit: true, url: 'mock:llvm-report-native-lanes' }
    }
    return nextResolve(specifier, context)
  },
})

const { exportLlvmCoverage, partitionLlvmCoverage } =
  await import('../../../../.vowen/scripts/cover/llvm-report.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[DEFAULT_RUNNER_KEY]
  hooks.deregister()
})

function makeRepoFixture(t: test.TestContext) {
  const dir = realpathSync(
    mkdtempSync(path.join(os.tmpdir(), 'vowen-llvm-report-')),
  )
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  const rootA = path.join(dir, 'crates/alpha')
  const rootB = path.join(dir, 'crates/beta')
  const otherDir = path.join(dir, 'vendor')
  const profileDir = path.join(dir, 'profiles')
  mkdirSync(rootA, { recursive: true })
  mkdirSync(rootB, { recursive: true })
  mkdirSync(otherDir, { recursive: true })
  mkdirSync(profileDir, { recursive: true })

  const srcA = path.join(rootA, 'a.cc')
  const emptySrcA = path.join(rootA, 'header.hh')
  const srcB = path.join(rootB, 'b.cc')
  const vendorSrc = path.join(otherDir, 'v.cc')
  const objA = path.join(dir, 'a.o')
  const objB = path.join(dir, 'b.o')
  writeFileSync(srcA, 'int a() { return 1; }\n', 'utf8')
  writeFileSync(emptySrcA, '// empty header\n', 'utf8')
  writeFileSync(srcB, 'int b() { return 2; }\n', 'utf8')
  writeFileSync(vendorSrc, 'int v() { return 3; }\n', 'utf8')
  writeFileSync(objA, 'obj-a', 'utf8')
  writeFileSync(objB, 'obj-b', 'utf8')

  const tools: LlvmCoverageTools = {
    clang: '/tools/clang',
    clangxx: '/tools/clang++',
    llvmCov: '/tools/llvm-cov',
    llvmProfdata: '/tools/llvm-profdata',
    version: '19.1.7',
  }

  return {
    dir,
    rootA,
    rootB,
    otherDir,
    profileDir,
    srcA,
    emptySrcA,
    srcB,
    vendorSrc,
    objA,
    objB,
    tools,
  }
}

function lcovRecord(file: string, hit: number, total: number): string {
  return [
    'TN:',
    `SF:${file}`,
    `LF:${total}`,
    `LH:${hit}`,
    'end_of_record',
    '',
  ].join('\n')
}

test('partitionLlvmCoverage partitions LCOV across disjoint roots and filters outside files', t => {
  const { dir, srcA, emptySrcA, srcB, vendorSrc } = makeRepoFixture(t)
  const lcov = [
    lcovRecord('crates/alpha/a.cc', 2, 4),
    lcovRecord(emptySrcA, 0, 0),
    lcovRecord('crates/beta/b.cc', 3, 3),
    lcovRecord(vendorSrc, 1, 1),
  ].join('\n')

  const reports = partitionLlvmCoverage(lcov, dir, [
    { root: 'crates/alpha', requiredSources: ['crates/alpha/a.cc'] },
    { root: 'crates/beta', requiredSources: ['crates/beta/b.cc'] },
  ])

  assert.equal(reports.size, 2)
  assert.match(reports.get('crates/alpha') ?? '', /SF:crates\/alpha\/a\.cc/)
  assert.doesNotMatch(reports.get('crates/alpha') ?? '', /vendor/)
  assert.match(reports.get('crates/beta') ?? '', /SF:crates\/beta\/b\.cc/)
  assert.ok(srcA && srcB)
})

test('partitionLlvmCoverage rejects invalid roots, malformed records, and missing sources', t => {
  const { dir, srcA } = makeRepoFixture(t)
  const validLcov = lcovRecord(srcA, 1, 1)

  assert.throws(
    () => partitionLlvmCoverage(validLcov, dir, []),
    /roots are empty, duplicated, or overlapping/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage(validLcov, dir, [
        { root: 'crates', requiredSources: [] },
        { root: 'crates/alpha', requiredSources: [] },
      ]),
    /roots are empty, duplicated, or overlapping/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage('LF:1\nLH:1\nend_of_record\n', dir, [
        { root: 'crates/alpha', requiredSources: [] },
      ]),
    /record has no source path/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage(
        `${lcovRecord(srcA, 1, 1)}${lcovRecord('crates/alpha/a.cc', 1, 1)}`,
        dir,
        [{ root: 'crates/alpha', requiredSources: ['crates/alpha/a.cc'] }],
      ),
    /repeats a source file/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage(validLcov, dir, [
        { root: 'crates/alpha', requiredSources: ['crates/alpha'] },
      ]),
    /LLVM coverage input is not a file/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage(validLcov, dir, [
        { root: 'crates/beta', requiredSources: ['crates/alpha/a.cc'] },
      ]),
    /missing required source crates\/alpha\/a\.cc under crates\/beta/,
  )
  assert.throws(
    () =>
      partitionLlvmCoverage(lcovRecord(srcA, 5, 3), dir, [
        { root: 'crates/alpha', requiredSources: ['crates/alpha/a.cc'] },
      ]),
    /Invalid cumulative executable coverage counts/,
  )
})

test('exportLlvmCoverage validates profiles/objects, runs merge+export, and handles failures', async t => {
  const { dir, profileDir, srcA, srcB, objA, objB, tools } = makeRepoFixture(t)
  const manifest = createLlvmCoverageManifest({
    toolchainVersion: tools.version,
    profileDirectory: profileDir,
    objects: [objA, objB],
    sources: [srcA, srcB],
  })

  const prof1 = path.join(profileDir, '1.profraw')
  const emptyProf = path.join(profileDir, 'empty.profraw')
  writeFileSync(prof1, 'prof-data', 'utf8')
  writeFileSync(emptyProf, '', 'utf8')
  const mergedProfile = path.join(dir, 'merged.profdata')
  const roots = [
    { root: 'crates/alpha', requiredSources: ['crates/alpha/a.cc'] },
    { root: 'crates/beta', requiredSources: ['crates/beta/b.cc'] },
  ]

  await assert.rejects(
    () =>
      exportLlvmCoverage({
        tools,
        manifest,
        repoRoot: dir,
        profiles: [],
        objects: [objA, objB],
        mergedProfile,
        roots,
      }),
    /profile inventory is empty or duplicated/,
  )

  await assert.rejects(
    () =>
      exportLlvmCoverage({
        tools,
        manifest,
        repoRoot: dir,
        profiles: [emptyProf],
        objects: [objA, objB],
        mergedProfile,
        roots,
      }),
    /contains an empty execution profile/,
  )

  await assert.rejects(
    () =>
      exportLlvmCoverage({
        tools,
        manifest,
        repoRoot: dir,
        profiles: [prof1],
        objects: [objA, objB],
        mergedProfile,
        roots,
        runner: async () => ({ exitCode: 1, stdout: '', stderr: 'merge err' }),
      }),
    /LLVM profile merge failed/,
  )

  await assert.rejects(
    () =>
      exportLlvmCoverage({
        tools,
        manifest,
        repoRoot: dir,
        profiles: [prof1],
        objects: [objA, objB],
        mergedProfile,
        roots,
        runner: async cmd =>
          cmd === tools.llvmProfdata
            ? { exitCode: 0, stdout: '', stderr: '' }
            : { exitCode: 0, timedOut: true, stdout: '', stderr: '' },
      }),
    /LLVM coverage export failed/,
  )

  // Uses defaultLaneCommandRunner when runner is omitted, passing -object for extra objects.
  defaultRunnerState.calls.length = 0
  defaultRunnerState.handler = async cmd => {
    if (cmd === tools.llvmProfdata) {
      return { exitCode: 0, stdout: '', stderr: '' }
    }
    return {
      exitCode: 0,
      stdout: `${lcovRecord(srcA, 1, 1)}${lcovRecord(srcB, 2, 2)}`,
      stderr: '',
    }
  }

  const reports = await exportLlvmCoverage({
    tools,
    manifest,
    repoRoot: dir,
    profiles: [prof1],
    objects: [objA, objB],
    mergedProfile,
    roots,
  })

  assert.equal(defaultRunnerState.calls.length, 2)
  assert.deepEqual(defaultRunnerState.calls[0]?.args, [
    'merge',
    '-sparse',
    prof1,
    '-o',
    mergedProfile,
  ])
  assert.deepEqual(defaultRunnerState.calls[1]?.args, [
    'export',
    '-format=lcov',
    '-debuginfod=false',
    '-check-binary-ids',
    `-instr-profile=${mergedProfile}`,
    objA,
    '-object',
    objB,
  ])
  assert.equal(reports.size, 2)
  assert.match(reports.get('crates/alpha') ?? '', /SF:.*a\.cc/)
  assert.match(reports.get('crates/beta') ?? '', /SF:.*b\.cc/)
})
