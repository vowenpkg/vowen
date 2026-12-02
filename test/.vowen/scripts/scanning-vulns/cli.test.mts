import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT_PATH = fileURLToPath(
  new URL('../../../../.vowen/scripts/scanning-vulns/cli.mts', import.meta.url),
)

interface CliMockState {
  failLogs: string[]
  infoLogs: string[]
  stdoutChunks: string[]
}

const MOCK_KEY = Symbol.for('vowen.test.scanningVulnsCliMocks')
const mockState: CliMockState = {
  failLogs: [],
  infoLogs: [],
  stdoutChunks: [],
}
;(globalThis as Record<PropertyKey, unknown>)[MOCK_KEY] = mockState

const hooks = registerHooks({
  load(url, context, nextLoad) {
    if (url === 'mock:sv-script-output') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          const state = globalThis[Symbol.for('vowen.test.scanningVulnsCliMocks')]
          export function getScriptArgs() {
            return []
          }
          export function writeScriptStdout(chunk) {
            state.stdoutChunks.push(String(chunk))
            return true
          }
          export function getScriptLogger() {
            return {
              fail: message => state.failLogs.push(String(message)),
              info: message => state.infoLogs.push(String(message)),
            }
          }
        `,
      }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/.vowen/scripts/scanning-vulns/cli.mts')) {
      if (specifier === '../process/script-output.mts') {
        return { shortCircuit: true, url: 'mock:sv-script-output' }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { cmdCollate, cmdFinalize, main } =
  await import('../../../../.vowen/scripts/scanning-vulns/cli.mts')

test.after(() => {
  delete (globalThis as Record<PropertyKey, unknown>)[MOCK_KEY]
  hooks.deregister()
})

function resetMocks(): void {
  mockState.failLogs = []
  mockState.infoLogs = []
  mockState.stdoutChunks = []
}

test('cmdCollate deduplicates, assigns ids, and writes default or custom --out-json path', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sv-collate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const rawArrayPath = path.join(dir, 'raw-array.json')
  writeFileSync(
    rawArrayPath,
    JSON.stringify([
      {
        category: 'xss',
        confidence: 0.5,
        description: 'short',
        file: 'src/b.ts',
        line: 5,
        severity: 'LOW',
        title: 'Reflected XSS',
      },
      {
        category: 'XSS',
        confidence: 0.5,
        description: 'longer description',
        file: 'src/b.ts',
        line: 5,
        severity: 'LOW',
        title: 'Reflected XSS',
      },
      {
        category: 'sqli',
        confidence: 0.8,
        description: 'sql',
        file: 'src/a.ts',
        line: 2,
        severity: 'HIGH',
        title: 'SQLi',
      },
      {
        category: 'empty',
        confidence: 0.1,
        description: 'drop me',
        file: '',
        severity: 'LOW',
        title: 'Placeholder',
      },
    ]),
  )

  const targetDir = path.join(dir, 'target')
  resetMocks()
  assert.equal(
    main(['collate', '--from', rawArrayPath, '--target', targetDir]),
    0,
  )

  const defaultOut = path.join(targetDir, '.vuln-collated.json')
  const collated = JSON.parse(readFileSync(defaultOut, 'utf8')) as {
    findings: Array<{ id: string; title: string }>
  }
  assert.deepEqual(
    collated.findings.map(f => [f.id, f.title]),
    [
      ['F-001', 'SQLi'],
      ['F-002', 'Reflected XSS'],
    ],
  )
  assert.match(
    mockState.infoLogs[0] ?? '',
    /collated 2 finding\(s\) \(1 duplicate\(s\) merged\)/,
  )

  const rawEnvPath = path.join(dir, 'raw-env.json')
  writeFileSync(
    rawEnvPath,
    JSON.stringify({
      findings: [
        {
          category: 'auth',
          confidence: 0.6,
          description: 'desc',
          file: 'src/c.ts',
          severity: 'MEDIUM',
          title: 'Auth bypass',
        },
      ],
    }),
  )
  const customOut = path.join(dir, 'custom', 'collated.json')
  resetMocks()
  assert.equal(
    cmdCollate([
      '--from',
      rawEnvPath,
      '--target',
      targetDir,
      '--out-json',
      customOut,
    ]),
    0,
  )
  const customCollated = JSON.parse(readFileSync(customOut, 'utf8')) as {
    findings: Array<{ id: string; title: string }>
  }
  assert.deepEqual(
    customCollated.findings.map(f => f.id),
    ['F-001'],
  )
})

test('cmdFinalize scores, renders VULN-FINDINGS.json + .md, and handles --no-score-applied and bare array', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sv-finalize-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const scoredPath = path.join(dir, 'scored.json')
  writeFileSync(
    scoredPath,
    JSON.stringify({
      findings: [
        {
          category: 'auth',
          confidence: 0.5,
          description: 'Auth issue',
          file: 'src/a.ts',
          id: 'F-001',
          line: 10,
          severity: 'MEDIUM',
          title: 'Weak token',
        },
        {
          category: 'sqli',
          confidence: 0.5,
          description: 'SQL issue',
          file: 'src/b.ts',
          id: 'F-002',
          line: 20,
          severity: 'HIGH',
          title: 'SQLi',
        },
      ],
      focus_areas: ['auth', 'injection'],
      scores: [
        { confidence: 3, id: 'F-001', reason: 'hard to reach' },
        { confidence: 9, id: 'F-002', reason: 'direct query' },
      ],
      source_file_count: 15,
    }),
  )

  const targetScored = path.join(dir, 'out-scored')
  resetMocks()
  assert.equal(
    main([
      'finalize',
      '--from',
      scoredPath,
      '--target',
      targetScored,
      '--scanned-at',
      '2026-02-01T12:00:00Z',
    ]),
    0,
  )

  const jsonOut = JSON.parse(
    readFileSync(path.join(targetScored, 'VULN-FINDINGS.json'), 'utf8'),
  ) as {
    findings: Array<{ confidence: number; id: string; title: string }>
    focus_areas: string[]
    scanned_at: string
    summary: { low_confidence: number; total: number }
  }
  assert.equal(jsonOut.scanned_at, '2026-02-01T12:00:00Z')
  assert.deepEqual(jsonOut.focus_areas, ['auth', 'injection'])
  assert.equal(jsonOut.summary.total, 2)
  assert.equal(jsonOut.summary.low_confidence, 1)
  assert.deepEqual(
    jsonOut.findings.map(f => [f.id, f.confidence, f.title]),
    [
      ['F-001', 0.9, 'SQLi'],
      ['F-002', 0.3, 'Weak token'],
    ],
  )
  assert.match(
    readFileSync(path.join(targetScored, 'VULN-FINDINGS.md'), 'utf8'),
    /# Vulnerability findings — /,
  )
  assert.match(
    mockState.stdoutChunks.join(''),
    /2 finding\(s\) — 1 high \/ 1 medium \/ 0 low \(1 low-confidence\), across 2 focus area\(s\), from 15 source file\(s\)\./,
  )

  const targetNoScore = path.join(dir, 'out-noscore')
  resetMocks()
  assert.equal(
    cmdFinalize([
      '--from',
      scoredPath,
      '--target',
      targetNoScore,
      '--no-score-applied',
    ]),
    0,
  )
  const noScoreJson = JSON.parse(
    readFileSync(path.join(targetNoScore, 'VULN-FINDINGS.json'), 'utf8'),
  ) as {
    findings: Array<{ confidence: number; id: string; title: string }>
    scanned_at: string
  }
  assert.equal(noScoreJson.scanned_at, '(unknown)')
  assert.deepEqual(
    noScoreJson.findings.map(f => [f.id, f.confidence, f.title]),
    [
      ['F-001', 0.5, 'SQLi'],
      ['F-002', 0.5, 'Weak token'],
    ],
  )

  const bareArrayPath = path.join(dir, 'bare.json')
  writeFileSync(
    bareArrayPath,
    JSON.stringify([
      {
        category: 'misc',
        confidence: 0.8,
        description: 'desc',
        file: 'src/x.ts',
        severity: 'LOW',
        title: 'Misc',
      },
    ]),
  )
  const targetBare = path.join(dir, 'out-bare')
  resetMocks()
  assert.equal(
    cmdFinalize(['--from', bareArrayPath, '--target', targetBare]),
    0,
  )
  assert.match(
    mockState.stdoutChunks.join(''),
    /1 finding\(s\) — 0 high \/ 0 medium \/ 1 low \(0 low-confidence\), across 0 focus area\(s\), from 0 source file\(s\)\./,
  )
})

test('main and subcommands handle validation and error paths cleanly', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sv-err-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  resetMocks()
  assert.equal(main([]), 1)
  assert.match(mockState.failLogs[0] ?? '', /unknown subcommand \(none\)/)

  resetMocks()
  assert.equal(main(['bogus']), 1)
  assert.match(mockState.failLogs[0] ?? '', /unknown subcommand bogus/)

  resetMocks()
  assert.equal(main(['collate']), 1)
  assert.equal(mockState.failLogs[0], 'collate: --target <dir> is required')

  resetMocks()
  assert.equal(main(['finalize']), 1)
  assert.equal(mockState.failLogs[0], 'finalize: --target <dir> is required')

  resetMocks()
  assert.equal(main(['collate', '--target', dir]), 1)
  assert.match(
    mockState.failLogs[0] ?? '',
    /scanning-vulns engine failed: no --from <file> given/,
  )

  const badObjPath = path.join(dir, 'bad-obj.json')
  writeFileSync(badObjPath, JSON.stringify({ findings: 'not-an-array' }))
  resetMocks()
  assert.equal(main(['collate', '--target', dir, '--from', badObjPath]), 1)
  assert.match(
    mockState.failLogs[0] ?? '',
    /neither a findings\[\] array nor a \{ findings: \[\.\.\.\] \} envelope/,
  )

  const primitivePath = path.join(dir, 'primitive.json')
  writeFileSync(primitivePath, 'null')
  resetMocks()
  assert.equal(main(['collate', '--target', dir, '--from', primitivePath]), 1)
  assert.match(
    mockState.failLogs[0] ?? '',
    /neither a findings\[\] array nor a \{ findings: \[\.\.\.\] \} envelope/,
  )

  resetMocks()
  assert.equal(main(['finalize', '--target', dir]), 1)
  assert.match(mockState.failLogs[0] ?? '', /scanning-vulns engine failed:/)
})

test('CLI entrypoint runs --describe --json, --help, collate, and finalize in isolated subprocess', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-sv-subproc-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  const describeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, '--describe', '--json'],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(describeRun.status, 0, describeRun.stderr)
  const described = JSON.parse(describeRun.stdout) as {
    description: string
    name: string
  }
  assert.equal(described.name, 'cli.mts')
  assert.match(described.description, /scanning-vulns/)

  const helpRun = spawnSync(process.execPath, [SCRIPT_PATH, '--help'], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 15_000,
  })
  assert.equal(helpRun.status, 0, helpRun.stderr)
  assert.match(
    helpRun.stdout,
    /Usage: node \.vowen\/scripts\/scanning-vulns\/cli\.mts/,
  )

  const rawPath = path.join(dir, 'raw.json')
  writeFileSync(
    rawPath,
    JSON.stringify([
      {
        category: 'xss',
        confidence: 0.7,
        description: 'XSS issue',
        file: 'src/view.ts',
        line: 3,
        severity: 'MEDIUM',
        title: 'XSS',
      },
    ]),
  )
  const targetDir = path.join(dir, 'pkg')
  const collateRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, 'collate', '--from', rawPath, '--target', targetDir],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(collateRun.status, 0, collateRun.stderr)
  assert.match(collateRun.stdout, /collated 1 finding\(s\)/)

  const collatedPath = path.join(targetDir, '.vuln-collated.json')
  const finalizeRun = spawnSync(
    process.execPath,
    [SCRIPT_PATH, 'finalize', '--from', collatedPath, '--target', targetDir],
    { cwd: dir, encoding: 'utf8', timeout: 15_000 },
  )
  assert.equal(finalizeRun.status, 0, finalizeRun.stderr)
  assert.match(finalizeRun.stdout, /1 finding\(s\)/)
})
