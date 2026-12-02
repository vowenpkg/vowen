import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { logger } from '../../../../../.vowen/scripts/registry/shared.mts'
import {
  buildThreatPrompt,
  collectThreatFailures,
  DEFAULT_THREAT_POLICY,
  parseThreatVerdict,
  runLocalThreatScan,
  selectThreatFiles,
  threatScanRequested,
} from '../../../../../.vowen/scripts/registry/npm/threat-scan.mts'
import type {
  ThreatFinding,
  ThreatManifest,
} from '../../../../../.vowen/scripts/registry/npm/threat-scan.mts'
import type { LocalAgentProvider } from '../../../../../.vowen/scripts/registry/npm/vowen-helpers.mts'

test('selectThreatFiles prioritizes package.json, manifest entries, high-signal, and caps at 24', () => {
  const manifest: ThreatManifest = {
    main: 'dist/entry.js',
    bin: {
      cli: './bin/cli.mjs',
      empty: '',
      nonString: 42 as unknown as string,
    },
    scripts: {
      bad: 123 as unknown as string,
      build: 'echo ok && node ./scripts/build.cjs bare.js',
      postinstall: 'node hooks/postinstall.js',
    },
  }
  const entries = [
    './package/README.md',
    'package\\package.json',
    'package/dist/entry.js',
    'package/bin/cli.mjs',
    'package/scripts/build.cjs',
    'package/hooks/postinstall.js',
    'package/src/bootstrap.ts',
    'package/src/loader-x.jsx',
    'package/src/bundle.min.js',
    'package/src/a.js',
    'package/src/b.ts',
    'package/src/c.tsx',
  ]
  const selected = selectThreatFiles(entries, manifest)
  assert.deepEqual(selected.slice(0, 8), [
    'package.json',
    'dist/entry.js',
    'bin/cli.mjs',
    'scripts/build.cjs',
    'hooks/postinstall.js',
    'src/bootstrap.ts',
    'src/loader-x.jsx',
    'src/bundle.min.js',
  ])
  assert.equal(selected.includes('README.md'), false)
  assert.equal(selected.includes('src/c.tsx'), true)

  // String bin + empty bin + missing manifest refs + >24 file cap.
  const manyFiles = Array.from({ length: 30 }, (_, i) => `src/file-${i}.js`)
  const capped = selectThreatFiles(
    ['package.json', 'bin/one.js', ...manyFiles],
    {
      bin: 'bin/one.js',
      main: 'does-not-exist.js',
    },
  )
  assert.equal(capped.length, 24)
  assert.equal(capped[0], 'package.json')
  assert.equal(capped[1], 'bin/one.js')

  const emptyBin = selectThreatFiles(['src/only.js'], {
    bin: '',
    scripts: undefined,
  })
  assert.deepEqual(emptyBin, ['src/only.js'])

  const nullFields = selectThreatFiles(['src/only.js'], {
    bin: null as unknown as string,
    scripts: null as unknown as Record<string, string>,
  })
  assert.deepEqual(nullFields, ['src/only.js'])

  assert.deepEqual(selectThreatFiles(['src/only.js']), ['src/only.js'])
})

test('buildThreatPrompt includes file path and fenced contents', () => {
  const prompt = buildThreatPrompt('hooks/install.js', 'console.log("ok")')
  assert.match(prompt, /FILE: hooks\/install\.js/u)
  assert.match(prompt, /```\nconsole\.log\("ok"\)\n```/u)
})

test('parseThreatVerdict parses valid verdicts and fails closed on invalid output', () => {
  assert.deepEqual(
    parseThreatVerdict(
      'Sure:\n{"verdict":"clean","confidence":0.15,"reasons":["benign", 99]}\nThanks',
    ),
    { confidence: 0.15, reasons: ['benign'], verdict: 'clean' },
  )
  assert.deepEqual(
    parseThreatVerdict(
      '{"verdict":"malicious","confidence":1,"reasons":["exfil"]}',
    ),
    { confidence: 1, reasons: ['exfil'], verdict: 'malicious' },
  )
  assert.deepEqual(
    parseThreatVerdict(
      '{"verdict":"other","confidence":1.5,"reasons":"not-array"}',
    ),
    { confidence: 1, reasons: [], verdict: 'suspicious' },
  )
  assert.deepEqual(
    parseThreatVerdict('{"verdict":"suspicious","confidence":-0.1}'),
    { confidence: 1, reasons: [], verdict: 'suspicious' },
  )
  assert.deepEqual(parseThreatVerdict('{bad json}'), {
    confidence: 1,
    reasons: ['unparseable model reply; treated as suspicious'],
    verdict: 'suspicious',
  })
  assert.deepEqual(parseThreatVerdict('no json here'), {
    confidence: 1,
    reasons: ['unparseable model reply; treated as suspicious'],
    verdict: 'suspicious',
  })
})

test('collectThreatFailures enforces policy across verdicts and floors', () => {
  const findings: ThreatFinding[] = [
    { confidence: 0.1, file: 'a.js', reasons: [], verdict: 'clean' },
    { confidence: 0.59, file: 'b.js', reasons: [], verdict: 'suspicious' },
    { confidence: 0.6, file: 'c.js', reasons: ['odd'], verdict: 'suspicious' },
    { confidence: 0.2, file: 'd.js', reasons: ['bad'], verdict: 'malicious' },
    { confidence: 1, file: 'e.js', reasons: ['boom'], verdict: 'error' },
  ]
  assert.equal(DEFAULT_THREAT_POLICY.suspiciousConfidenceFloor, 0.6)
  assert.deepEqual(
    collectThreatFailures(findings).map(f => f.file),
    ['c.js', 'd.js', 'e.js'],
  )
  assert.deepEqual(
    collectThreatFailures(findings, { suspiciousConfidenceFloor: 0.9 }).map(
      f => f.file,
    ),
    ['d.js', 'e.js'],
  )
})

test('runLocalThreatScan handles unavailable, throwing, and default providers', async t => {
  const logs: string[] = []
  const warns: string[] = []
  t.mock.method(logger, 'log', (msg: unknown) => {
    logs.push(String(msg))
  })
  t.mock.method(logger, 'warn', (msg: unknown) => {
    warns.push(String(msg))
  })

  const emptyDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-threat-empty-'))
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }))

  // Default builtinLocalProvider() in stock Node reports unavailable.
  const defaultRes = await runLocalThreatScan(emptyDir)
  assert.deepEqual(defaultRes, { available: false, findings: [] })
  assert.ok(logs.some(line => line.includes('no on-device model ready')))

  // availability() throwing logs warning and fails soft.
  const throwingProvider: LocalAgentProvider = {
    async availability() {
      throw new Error('probe crashed')
    },
    async generate() {
      return ''
    },
  }
  const throwRes = await runLocalThreatScan(emptyDir, {
    provider: throwingProvider,
  })
  assert.deepEqual(throwRes, { available: false, findings: [] })
  assert.ok(warns.some(line => line.includes('probe crashed')))

  // availability() non-available status.
  const downloadingProvider: LocalAgentProvider = {
    async availability() {
      return 'downloading'
    },
    async generate() {
      return ''
    },
  }
  const dlRes = await runLocalThreatScan(emptyDir, {
    provider: downloadingProvider,
  })
  assert.deepEqual(dlRes, { available: false, findings: [] })
})

test('runLocalThreatScan walks directory, caps large files, and handles errors/dropouts', async t => {
  const pkgDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-threat-pkg-'))
  t.after(() => rmSync(pkgDir, { recursive: true, force: true }))

  mkdirSync(path.join(pkgDir, 'node_modules', 'dep'), { recursive: true })
  mkdirSync(path.join(pkgDir, 'lib'), { recursive: true })
  writeFileSync(path.join(pkgDir, 'node_modules', 'dep', 'evil.js'), 'x')
  writeFileSync(path.join(pkgDir, 'package.json'), '{"name":"demo"}')
  writeFileSync(path.join(pkgDir, 'lib', 'big.js'), 'A'.repeat(70 * 1024))

  const prompts: Array<{ model?: string | undefined; prompt: string }> = []
  const provider: LocalAgentProvider = {
    async availability() {
      return 'available'
    },
    async generate(opts) {
      prompts.push({ model: opts.model, prompt: opts.prompt })
      if (opts.prompt.includes('FILE: package.json')) {
        return '{"verdict":"clean","confidence":0.1,"reasons":[]}'
      }
      if (opts.prompt.includes('FILE: lib/big.js')) {
        return '{"verdict":"suspicious","confidence":0.8,"reasons":["huge"]}'
      }
      return '{"verdict":"clean","confidence":0,"reasons":[]}'
    },
  }

  const res = await runLocalThreatScan(pkgDir, {
    model: 'local-nano',
    provider,
  })
  assert.equal(res.available, true)
  assert.equal(res.findings.length, 2)
  assert.deepEqual(
    res.findings.map(f => f.file),
    ['package.json', 'lib/big.js'],
  )
  assert.equal(prompts[0]?.model, 'local-nano')
  // node_modules must be ignored.
  assert.equal(
    prompts.some(p => p.prompt.includes('evil.js')),
    false,
  )
  // lib/big.js content was capped at 64 KiB.
  const bigPrompt = prompts.find(p => p.prompt.includes('FILE: lib/big.js'))!
  assert.ok(bigPrompt.prompt.length < 66 * 1024)

  // Generation error (non-empty and empty error messages) + readFile failure.
  let genCount = 0
  const errProvider: LocalAgentProvider = {
    async availability() {
      return 'available'
    },
    async generate() {
      genCount += 1
      if (genCount === 1) {
        throw new Error('engine crash')
      }
      throw new Error('')
    },
  }
  const errRes = await runLocalThreatScan(pkgDir, {
    listFiles: async () => ['package.json', 'index.js'],
    provider: errProvider,
    readFile: async () => {
      throw new Error('unreadable')
    },
  })
  assert.equal(errRes.available, true)
  assert.deepEqual(errRes.findings, [
    {
      confidence: 1,
      file: 'package.json',
      reasons: ['engine crash'],
      verdict: 'error',
    },
    {
      confidence: 1,
      file: 'index.js',
      reasons: ['Unknown error'],
      verdict: 'error',
    },
  ])

  // Engine drops out mid-run (available on initial probe, unavailable on 2nd file).
  let probeCount = 0
  const dropoutProvider: LocalAgentProvider = {
    async availability() {
      probeCount += 1
      return probeCount <= 2 ? 'available' : 'unavailable'
    },
    async generate() {
      return '{"verdict":"clean","confidence":0,"reasons":[]}'
    },
  }
  const dropRes = await runLocalThreatScan(pkgDir, {
    listFiles: async () => ['package.json', 'index.js'],
    provider: dropoutProvider,
    readFile: async () => 'code',
  })
  assert.equal(dropRes.available, false)
  assert.equal(dropRes.findings.length, 1)
  assert.equal(dropRes.findings[0]?.file, 'package.json')
})

test('threatScanRequested reads argv and VOWEN_THREAT_SCAN', () => {
  assert.equal(threatScanRequested(['--threat-scan'], {}), true)
  assert.equal(threatScanRequested([], { VOWEN_THREAT_SCAN: '1' }), true)
  assert.equal(threatScanRequested(['--dry-run'], {}), false)
  assert.equal(threatScanRequested([], { VOWEN_THREAT_SCAN: '0' }), false)
  assert.equal(typeof threatScanRequested(), 'boolean')
})
