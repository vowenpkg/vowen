import assert from 'node:assert/strict'
import { spawnSync as nodeSpawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'

import { JEV_REVIEW_CHECKS } from '../../../../../../.vowen/scripts/ai/review/jev/catalog.mts'
import { reviewQuestionKey } from '../../../../../../.vowen/scripts/ai/review/jev/request.mts'
import type { EvaluateJudgment } from '../../../../../../.vowen/scripts/ai/typed-judgment/service.mts'

let mockVerifyShouldFail = false
let mockGitImpl: (args: readonly string[]) => {
  readonly error?: Error | undefined
  readonly status: number
  readonly stdout: string
} = () => ({ status: 0, stdout: '' })

const MOCK_MODULES = new Map<string, string>([
  [
    'vowen-mock://jev-run/typesafe-client.mts',
    `export async function verifyTypeSafeLocalModels() {
      return globalThis.__vowenJevRunVerify()
    }`,
  ],
  [
    'vowen-mock://jev-run/child-process.mts',
    `export function spawnSync(command, args) {
      return globalThis.__vowenJevRunSpawnSync(command, args)
    }
    export function spawn() {
      throw new Error('unexpected spawn')
    }`,
  ],
])

Object.assign(globalThis, {
  __vowenJevRunSpawnSync(_command: string, args: readonly string[]) {
    return mockGitImpl(args)
  },
  async __vowenJevRunVerify() {
    if (mockVerifyShouldFail) {
      throw new Error('provider offline')
    }
  },
})

registerHooks({
  load(url, context, nextLoad) {
    const source = MOCK_MODULES.get(url)
    if (source !== undefined) {
      return { format: 'module', shortCircuit: true, source }
    }
    return nextLoad(url, context)
  },
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/review/jev/run.mts')) {
      if (specifier === '../../balancer/typesafe/client.mts') {
        return {
          shortCircuit: true,
          url: 'vowen-mock://jev-run/typesafe-client.mts',
        }
      }
      if (specifier === '../../../process/child-process.mts') {
        return {
          shortCircuit: true,
          url: 'vowen-mock://jev-run/child-process.mts',
        }
      }
    }
    return nextResolve(specifier, context)
  },
})

const { SCRIPT_META, collectReviewFiles, reviewGateMain, validReviewRevision } =
  await import('../../../../../../.vowen/scripts/ai/review/jev/run.mts')

const RUN_PATH = path.resolve(
  process.cwd(),
  '.vowen/scripts/ai/review/jev/run.mts',
)

function cleanAnswers(): Record<string, unknown> {
  const answers: Record<string, unknown> = {}
  for (const check of JEV_REVIEW_CHECKS) {
    answers[reviewQuestionKey(check.key)] = {
      choice: 'no',
      confidence: 0.95,
      probabilities: {
        insufficient_context: 0.02,
        no: 0.95,
        yes: 0.03,
      },
      type: 'choice',
    }
  }
  return answers
}

describe('ai/review/jev/run', () => {
  it('validates review revisions and collects review files', () => {
    assert.equal(validReviewRevision('main'), true)
    assert.equal(validReviewRevision('feature/test_1.2-rc'), true)
    assert.equal(validReviewRevision('a'.repeat(128)), true)
    assert.equal(validReviewRevision('a'.repeat(129)), false)
    assert.equal(validReviewRevision('-bad'), false)
    assert.equal(validReviewRevision('main..HEAD'), false)
    assert.equal(validReviewRevision('main@{0}'), false)
    assert.equal(validReviewRevision('bad:ref'), false)

    const calls: Array<readonly string[]> = []
    const files = collectReviewFiles(
      {
        args: ['diff', 'HEAD', '--no-color', '--no-ext-diff'],
        label: 'modified',
      },
      args => {
        calls.push(args)
        if (args.includes('--name-only')) {
          return 'src/a.ts\r\nsrc/b.ts\n'
        }
        return `patch for ${args.at(-1)}`
      },
    )
    assert.equal(files.length, 2)
    assert.equal(Object.getPrototypeOf(files[0]), null)
    assert.deepEqual(
      files.map(file => ({ ...file })),
      [
        { patch: 'patch for src/a.ts', path: 'src/a.ts' },
        { patch: 'patch for src/b.ts', path: 'src/b.ts' },
      ],
    )
    assert.equal(calls.length, 3)
    assert.equal(SCRIPT_META.json, 'native')
  })

  it('handles doctor mode with custom and default provider verifiers and json formatting', async t => {
    const stdoutChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })

    await assert.rejects(
      () => reviewGateMain({ argv: ['doctor', '--extra'] }),
      /PR review doctor failed/,
    )

    const savedArgv = process.argv
    t.after(() => {
      process.argv = savedArgv
    })

    process.argv = ['node', RUN_PATH]
    mockVerifyShouldFail = false
    assert.equal(await reviewGateMain({ argv: ['doctor'] }), 0)
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), {
      providerReady: true,
      status: 'ready',
    })
    assert.ok(stdoutChunks.join('').includes('\n'))

    stdoutChunks.length = 0
    process.argv = ['node', RUN_PATH, 'doctor', '--json']
    mockVerifyShouldFail = true
    assert.equal(await reviewGateMain({ argv: ['doctor'] }), 0)
    const compact = stdoutChunks.join('').trim()
    assert.deepEqual(JSON.parse(compact), {
      providerReady: false,
      status: 'unavailable',
    })
    assert.equal(compact.includes('\n'), false)

    stdoutChunks.length = 0
    assert.equal(
      await reviewGateMain({
        argv: ['doctor'],
        verifyProvider: async () => {},
      }),
      0,
    )
    assert.deepEqual(JSON.parse(stdoutChunks.join('')), {
      providerReady: true,
      status: 'ready',
    })
  })

  it('validates CLI scope options and reports consent-required or evaluated output', async t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'vowen-jev-run-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const descriptionFile = path.join(dir, 'desc.txt')
    writeFileSync(descriptionFile, 'Add isolated unit tests')

    const stdoutChunks: string[] = []
    t.mock.method(process.stdout, 'write', (chunk: string | Uint8Array) => {
      stdoutChunks.push(String(chunk))
      return true
    })

    const savedArgv = process.argv
    t.after(() => {
      process.argv = savedArgv
    })

    await assert.rejects(
      () => reviewGateMain({ argv: ['--bogus'] }),
      /unsupported option "--bogus"/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--staged', '--staged'] }),
      /repeated option "--staged"/,
    )
    await assert.rejects(
      () =>
        reviewGateMain({
          argv: ['--description-file', 'a.txt', '--description-file', 'b.txt'],
        }),
      /repeated option "--description-file"/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--base'] }),
      /Where: --base\. Saw: a missing or repeated value/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--base', '--head'] }),
      /Where: --base\. Saw: a missing or repeated value/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--base', 'a', '--base', 'b'] }),
      /Where: --base\. Saw: a missing or repeated value/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--staged', '--base', 'main'] }),
      /staged and revision options together/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--base', 'main'] }),
      /one revision endpoint/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--head', 'feat'] }),
      /one revision endpoint/,
    )
    await assert.rejects(
      () =>
        reviewGateMain({ argv: ['--base', 'main..HEAD', '--head', 'feat'] }),
      /an unsafe revision/,
    )
    await assert.rejects(
      () => reviewGateMain({ argv: ['--base', 'main', '--head', 'feat@{0}'] }),
      /an unsafe revision/,
    )

    // Default argv from process.argv + default runGit + consent-required summary
    process.argv = ['node', RUN_PATH]
    mockGitImpl = args => {
      if (args.includes('--name-only')) {
        return { status: 0, stdout: 'src/example.ts\n' }
      }
      return { status: 0, stdout: '+export const ok = true' }
    }
    assert.equal(await reviewGateMain(), 0)
    assert.equal(
      stdoutChunks.join('').trim(),
      'PR review unavailable: not-opted-in.',
    )

    // Staged scope with --send and JSON output + default readFileSync
    stdoutChunks.length = 0
    process.argv = [
      'node',
      RUN_PATH,
      '--staged',
      '--description-file',
      descriptionFile,
      '--send',
      '--json',
    ]
    const evaluate: EvaluateJudgment = (async () => ({
      answers: cleanAnswers(),
      ok: true,
      receipt: {
        costStatus: 'unavailable',
        model: 'mock-model',
        usage: { inputTokens: 10, outputTokens: 4 },
        usageStatus: 'provider-reported',
      },
    })) as unknown as EvaluateJudgment
    assert.equal(await reviewGateMain({ evaluate }), 0)
    const parsedJson = JSON.parse(stdoutChunks.join('')) as {
      available: boolean
      decision?: { verdict: string }
    }
    assert.equal(parsedJson.available, true)
    assert.equal(parsedJson.decision?.verdict, 'merge')

    // Explicit --base / --head with summary output and custom readFile/git
    stdoutChunks.length = 0
    process.argv = ['node', RUN_PATH]
    assert.equal(
      await reviewGateMain({
        argv: [
          '--base',
          'main',
          '--head',
          'feat',
          '--description-file',
          descriptionFile,
          '--send',
        ],
        evaluate,
        git: args =>
          args.includes('--name-only') ? 'src/a.ts\n' : '+export const x = 1',
        readFile: () => 'Custom description',
      }),
      0,
    )
    assert.equal(stdoutChunks.join('').trim(), 'PR review report: merge.')
  })

  it('propagates spawn error and non-zero git exit status from default runGit', async () => {
    mockGitImpl = () => ({
      error: new Error('git ENOENT'),
      status: 1,
      stdout: '',
    })
    await assert.rejects(() => reviewGateMain({ argv: [] }), /git ENOENT/)

    mockGitImpl = () => ({
      status: 128,
      stdout: '',
    })
    await assert.rejects(
      () => reviewGateMain({ argv: [] }),
      /PR review failed\. Where: Git input\. Saw: exit 128\./,
    )
  })

  it('executes the CLI entrypoint in a child process for --describe and doctor', () => {
    const describeRes = nodeSpawnSync(
      process.execPath,
      [RUN_PATH, '--describe'],
      { encoding: 'utf8' },
    )
    assert.equal(describeRes.status, 0, describeRes.stderr)
    assert.match(describeRes.stdout, /canonical frozen-scope review workflow/)

    const doctorRes = nodeSpawnSync(
      process.execPath,
      [RUN_PATH, 'doctor', '--json'],
      { encoding: 'utf8' },
    )
    assert.equal(doctorRes.status, 0, doctorRes.stderr)
    const parsed = JSON.parse(doctorRes.stderr) as { backend: string }
    assert.equal(parsed.backend, 'current-agent')
  })
})
