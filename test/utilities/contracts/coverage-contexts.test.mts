import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import {
  COVERAGE_CONTEXT_PARAMETER,
  separateCoverageContexts,
} from '../../../scripts/quality/context-coverage-provider.mjs'

it('separates native records without changing source filenames, offsets or counts', () => {
  const functions = [
    {
      functionName: 'fixture',
      ranges: [{ startOffset: 0, endOffset: 10, count: 3 }],
      isBlockCoverage: true,
    },
  ]
  const parent = { url: 'file:///tmp/vowen-fixture.mjs?version=1', functions }
  const child = { url: parent.url, functions, isExtendedContext: true }
  const originalCounts = structuredClone(functions)
  const coverage = { result: [parent, child] }
  expect(separateCoverageContexts(coverage)).toBe(coverage)
  expect(parent.url).toBe('file:///tmp/vowen-fixture.mjs?version=1')
  expect(child.url).not.toBe(parent.url)
  expect(new URL(child.url).searchParams.get(COVERAGE_CONTEXT_PARAMETER)).toBe(
    'node',
  )
  expect(new URL(child.url).searchParams.get('version')).toBe('1')
  expect(fileURLToPath(child.url)).toBe(fileURLToPath(parent.url))
  expect(child.functions).toBe(functions)
  expect(child.functions).toEqual(originalCounts)
})

it('fails closed for unsupported context identities instead of merging ambiguous records', () => {
  expect(() =>
    separateCoverageContexts({
      result: [
        { url: 'https://example.test/source.mjs', isExtendedContext: true },
      ],
    }),
  ).toThrow('Unsupported coverage context URL')
  expect(() =>
    separateCoverageContexts({
      result: [
        {
          url: `file:///tmp/a.mjs?${COVERAGE_CONTEXT_PARAMETER}=existing`,
          isExtendedContext: true,
        },
      ],
    }),
  ).toThrow('Unsupported coverage context URL')
  expect(() => separateCoverageContexts({ result: undefined })).toThrow(
    TypeError,
  )
})

it('maps actual mixed parent and child export selections to separate counters', () => {
  const temporary = mkdtempSync(path.join(os.tmpdir(), 'vowen-provider-test-'))
  try {
    const output = path.join(temporary, 'probe.json')
    const script = fileURLToPath(
      new URL(
        '../../../scripts/quality/probe-coverage-contexts.mjs',
        import.meta.url,
      ),
    )
    const environment = { ...process.env }
    delete environment.NODE_V8_COVERAGE
    const result = spawnSync(process.execPath, [script, output], {
      encoding: 'utf8',
      env: environment,
      timeout: 30_000,
    })
    if (result.status !== 0) {
      throw new Error(
        `Coverage context probe failed (status ${result.status}, signal ${result.signal}): ${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`,
      )
    }
    const report = JSON.parse(readFileSync(output, 'utf8'))
    expect(report.nestedVitestLaunches).toBe(1)
    expect(
      report.cases.map(entry => entry.selectors.MapPrototypeGetOrInsert),
    ).toEqual([[1, 1]])
    expect(
      report.cases.map(
        entry => entry.selectors.MapPrototypeGetOrInsertComputed,
      ),
    ).toEqual([[1, 1]])
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}, 30_000)
