import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  analyzeV8RuntimeProbeOutput,
  checkBundleStaticV8Proof,
  checkBundleV8Proof,
  runCheckBundleV8ProofCli,
} from '../../../../packages/check/codify/check-bundle-v8-proof.mts'
import {
  isLineInVendoredBundleSection,
  parseV8MapLog,
  parseV8TraceDeopt,
  parseV8TraceIc,
  runDeoptCheck,
} from '../../../../packages/check/repo/deopt.mts'

test('checkBundleStaticV8Proof detects __name() helpers and 2-byte non-Latin-1 scripts while ignoring string mentions', () => {
  const clean =
    'export const msg = "mentions __name( in a string";\nexport function run() { return 1 }\n'
  const cleanRes = checkBundleStaticV8Proof('dist/clean.mjs', clean)
  assert.equal(cleanRes.isLatin1, true)
  assert.equal(cleanRes.isAscii, true)
  assert.deepEqual(cleanRes.violations, [])

  const badKeepNames =
    'var __name = (fn, name) => Object.defineProperty(fn, "name", { value: name });\n'
  const keepRes = checkBundleStaticV8Proof('dist/bad-keep.mjs', badKeepNames)
  assert.equal(keepRes.violations.length, 1)
  assert.equal(keepRes.violations[0]!.rule, 'bundle-keep-names-helper')

  const badUtf16 = 'export const label = "arrow \u2192 two-byte";\n'
  const utf16Res = checkBundleStaticV8Proof('dist/bad-utf16.mjs', badUtf16)
  assert.equal(utf16Res.isLatin1, false)
  assert.equal(utf16Res.isAscii, false)
  assert.equal(utf16Res.violations[0]!.rule, 'bundle-non-latin1-script')
})

test('V8 runtime log parsers resolve code-creation addresses, filter node:internal, and catch authored regressions', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-v8-proof-test-'))
  try {
    mkdirSync(path.join(root, 'dist/bin'), { recursive: true })
    const bundleRel = 'dist/bin/app.mjs'
    writeFileSync(
      path.join(root, bundleRel),
      [
        '// node_modules/.pnpm/third-party@1.0.0/index.js',
        'function vendored(x) { return x.type }',
        '// src/authored.mts',
        'export function authored(x) { return x.value }',
      ].join('\n'),
    )

    const mapLog = [
      'code-creation,JS,0,100,0x1111,100,"bootstrap node:internal/modules/esm/loader:10:1"',
      `code-creation,JS,0,110,0x2222,100,"authored ${path.join(root, bundleRel)}:4:1"`,
      'map,Normalize,200,0xaaa,0xbbb,0x1111,10,1,Normalize_AttributesMismatchProtoMap,',
      'map,Normalize,210,0xaaa,0xccc,0x2230,4,5,Normalize_AttributesMismatchProtoMap,',
      'LoadIC,0x222a,220,2,10,P,N,0x0,type',
      'LoadIC,0x2240,230,4,10,P,N,0x0,value',
    ].join('\n')

    const traceOut = `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction authored <file://${path.join(root, bundleRel)}> (sfi = 0x2)>]`

    assert.equal(parseV8MapLog(mapLog, { rootDir: root }).length, 2)
    assert.equal(parseV8TraceDeopt(traceOut, { rootDir: root }).length, 1)
    assert.equal(parseV8TraceIc(mapLog, { rootDir: root }).length, 2)

    const analyzed = analyzeV8RuntimeProbeOutput(
      bundleRel,
      { status: 0, stdout: traceOut, stderr: '', mapLog },
      root,
    )
    // node:internal Normalize_AttributesMismatchProtoMap is filtered out; authored one is flagged
    assert.equal(analyzed.normalizeProtoMapCount, 1)
    // Line 2 is inside // node_modules/... -> counted as vendored; line 4 is authored -> flagged
    assert.equal(analyzed.vendoredMegamorphicIcCount, 1)
    assert.equal(analyzed.megamorphicIcCount, 1)
    assert.equal(analyzed.bundleDeoptCount, 1)
    assert.equal(analyzed.vendoredBundleDeoptCount, 0)
    assert.equal(analyzed.violations.length, 3)

    // Verbose --trace-deopt-verbose lines attribute exact file:line:column so
    // vendored deopts are separated from authored deopts and node: builtins.
    const absBundle = path.join(root, bundleRel)
    const verboseTrace = [
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction vendored <${absBundle}> (sfi = 0x2)>]`,
      `            ;;; deoptimize at <${absBundle}:2:30> inlined at <${absBundle}:4:10>`,
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x3 <JSFunction authored <${absBundle}> (sfi = 0x4)>]`,
      `            ;;; deoptimize at <${absBundle}:4:35>`,
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x5 <JSFunction builtinInlined <${absBundle}> (sfi = 0x6)>]`,
      `            ;;; deoptimize at <node:internal/streams/readable:12:3> inlined at <${absBundle}:4:10>`,
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x7 <JSFunction fallback <${absBundle}> (sfi = 0x8)>]`,
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x9 <JSFunction evalFallback <${absBundle}> (sfi = 0xa)>]`,
      '            ;;; deoptimize at <[eval]:2:3>',
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
    ].join('\n')

    const parsedVerbose = parseV8TraceDeopt(verboseTrace, { rootDir: root })
    assert.equal(parsedVerbose.length, 5)
    assert.deepEqual(
      parsedVerbose.map(f => [f.file, f.line, f.column]),
      [
        [bundleRel, 2, 30],
        [bundleRel, 4, 35],
        ['node:internal/streams/readable', 12, 3],
        [bundleRel, 1, 1],
        [bundleRel, 1, 1],
      ],
    )

    // Paths with spaces, percent-encoded file:// URLs, and Windows drive paths
    const edgeCases = [
      {
        rootDir: '/Users/my user/repo',
        trace: [
          '[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction </Users/my user/repo/dist/my bundle.cjs> (sfi = 0x2)>]',
          '            ;;; deoptimize at </Users/my user/repo/dist/my bundle.cjs:42:7>',
          '[bailout end]',
        ].join('\n'),
        expected: ['dist/my bundle.cjs', 42, 7],
      },
      {
        rootDir: '/Users/my user/repo',
        trace: [
          '[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction <file:///Users/my%20user/repo/dist/my%20bundle.mjs> (sfi = 0x2)>]',
          '            ;;; deoptimize at <file:///Users/my%20user/repo/dist/my%20bundle.mjs:18:9>',
          '[bailout end]',
        ].join('\n'),
        expected: ['dist/my bundle.mjs', 18, 9],
      },
      {
        rootDir: 'C:\\Users\\my user\\repo',
        trace: [
          '[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction <file:///C:/Users/my%20user/repo/dist/app.mjs> (sfi = 0x2)>]',
          '            ;;; deoptimize at <file:///C:/Users/my%20user/repo/dist/app.mjs:9:4>',
          '[bailout end]',
        ].join('\n'),
        expected: ['dist/app.mjs', 9, 4],
      },
    ]
    for (const c of edgeCases) {
      const parsed = parseV8TraceDeopt(c.trace, { rootDir: c.rootDir })
      assert.equal(parsed.length, 1)
      assert.deepEqual(
        [parsed[0]!.file, parsed[0]!.line, parsed[0]!.column],
        c.expected,
      )
    }

    // //#region / //#endregion / Windows path separator / segment boundary handling
    const regionRel = 'dist/bin/regions.mjs'
    writeFileSync(
      path.join(root, regionRel),
      [
        '//#region node_modules\\pkg\\index.js',
        'function vendoredRegion() {}',
        '//#endregion',
        'function authoredAfterEndRegion() {}',
        '// my_node_modules/fake/index.js',
        'function authoredFakeNodeModules() {}',
      ].join('\n'),
    )
    const sectionCache = new Map<string, readonly string[]>()
    assert.equal(
      isLineInVendoredBundleSection(root, regionRel, 1, sectionCache),
      false,
    )
    assert.equal(
      isLineInVendoredBundleSection(root, regionRel, 2, sectionCache),
      true,
    )
    assert.equal(
      isLineInVendoredBundleSection(root, regionRel, 4, sectionCache),
      false,
    )
    assert.equal(
      isLineInVendoredBundleSection(root, regionRel, 6, sectionCache),
      false,
    )

    const verboseAnalyzed = analyzeV8RuntimeProbeOutput(
      bundleRel,
      { status: 0, stdout: verboseTrace, stderr: '', mapLog: '' },
      root,
    )
    assert.equal(verboseAnalyzed.vendoredBundleDeoptCount, 1)
    assert.equal(verboseAnalyzed.vendoredMegamorphicIcCount, 0)
    // Line 4 (authored) + line 1 (unlocated fallback; deduplicated across the two line-1 entries)
    assert.equal(verboseAnalyzed.bundleDeoptCount, 2)
    assert.deepEqual(
      verboseAnalyzed.violations.map(v => [v.rule, v.file, v.line]),
      [
        ['v8-bundle-deopt', bundleRel, 4],
        ['v8-bundle-deopt', bundleRel, 1],
      ],
    )

    // Wire test through packages/check/repo/deopt.mts `v8-bundle-proof` mode
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/deopt.json'),
      JSON.stringify({
        targets: [
          {
            name: 'bundle-proof',
            lang: 'js',
            mode: 'v8-bundle-proof',
            command: [bundleRel],
          },
        ],
      }),
    )
    const exitStrictFail = runDeoptCheck(root, ['--strict'], {
      runProcess: () => ({ status: 0, stdout: traceOut, stderr: '' }),
    })
    assert.equal(exitStrictFail, 1)

    // Vendored verbose deopt inside // node_modules/... passes strict v8-bundle-proof
    const vendoredOnlyTrace = [
      `[bailout (kind: deopt-eager, reason: wrong map): begin. deoptimizing 0x1 <JSFunction vendored <${absBundle}> (sfi = 0x2)>]`,
      `            ;;; deoptimize at <${absBundle}:2:30>`,
      '[bailout end. code_invalidation: invalidated, took 0.1 ms]',
    ].join('\n')
    const exitStrictVendoredPass = runDeoptCheck(root, ['--strict'], {
      runProcess: () => ({ status: 0, stdout: vendoredOnlyTrace, stderr: '' }),
    })
    assert.equal(exitStrictVendoredPass, 0)

    const exitStrictPass = runDeoptCheck(root, ['--strict'], {
      runProcess: () => ({ status: 0, stdout: '', stderr: '' }),
    })
    assert.equal(exitStrictPass, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('checkBundleV8Proof passes on live Vowen built bundles (static + empirical V8 runtime)', () => {
  const summary = checkBundleV8Proof()
  assert.equal(summary.ok, true, JSON.stringify(summary.violations))
  assert.ok(summary.checkedBundles >= 4)
  assert.equal(summary.probedTargets, 4)
  assert.equal(summary.latin1Bundles, summary.checkedBundles)
  assert.equal(summary.keepNamesClean, true)
  assert.equal(summary.normalizeProtoMapCount, 0)
  assert.equal(summary.megamorphicIcCount, 0)
  assert.equal(summary.bundleDeoptCount, 0)
  assert.equal(runCheckBundleV8ProofCli(['--static-only', '--json']), 0)
})

test('checkBundleV8Proof catches real Node 26 V8 eager deopts, megamorphic ICs, and __name() keepNames regressions end-to-end', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-v8-live-neg-'))
  try {
    mkdirSync(path.join(root, 'dist'), { recursive: true })
    const rel = 'dist/regress.mjs'
    writeFileSync(
      path.join(root, rel),
      [
        'const __name = (target, value) => Object.defineProperty(target, "name", { value, configurable: true });',
        'function sampleFn() { return 1 }',
        '__name(sampleFn, "sampleFn");',
        'function getX(o) { return o.x }',
        'const shapes = [{ x: 1 }, { a: 1, x: 2 }, { b: 1, x: 3 }, { c: 1, x: 4 }, { d: 1, x: 5 }, { e: 1, x: 6 }, { f: 1, x: 7 }];',
        'let total = 0;',
        'for (let i = 0; i < 40000; i += 1) total += getX(shapes[i % shapes.length]);',
        'function addOne(n) { return n + 1 }',
        'for (let i = 0; i < 90000; i += 1) total += addOne(i);',
        'total += addOne("x").length;',
        'if (total < 0) console.log(total);',
      ].join('\n'),
    )
    const res = checkBundleV8Proof(root, {
      bundlePaths: [rel],
      probeTargets: [{ file: rel, args: [] }],
    })
    assert.equal(res.ok, false)
    assert.equal(res.keepNamesClean, false)
    assert.ok(
      res.megamorphicIcCount >= 1,
      `Expected live Node 26 megamorphic IC detection, got ${JSON.stringify(res)}`,
    )
    assert.ok(
      res.bundleDeoptCount >= 1,
      `Expected live Node 26 eager deopt detection, got ${JSON.stringify(res)}`,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
