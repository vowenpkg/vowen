import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const targetPath = fileURLToPath(
  new URL(
    '../../../../../../../../template/base/universal/.github/actions/vowen/expose-actions-runtime/index.cjs',
    import.meta.url,
  ),
)

const ENV_KEYS = [
  'ACTIONS_CACHE_MODE',
  'ACTIONS_RESULTS_URL',
  'ACTIONS_RUNTIME_TOKEN',
  'GITHUB_ENV',
] as const

function runExposeRuntime(
  envOverrides: Partial<Record<(typeof ENV_KEYS)[number], string>>,
): { stdout: string } {
  const prevEnv: Record<string, string | undefined> = {}
  for (const key of ENV_KEYS) {
    prevEnv[key] = process.env[key]
    const next = envOverrides[key]
    if (next === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = next
    }
  }

  let captured = ''
  const origWrite = process.stdout.write.bind(process.stdout)
  process.stdout.write = ((chunk: string | Uint8Array) => {
    captured +=
      typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString()
    return true
  }) as typeof process.stdout.write

  try {
    delete require.cache[targetPath]
    require(targetPath)
  } finally {
    process.stdout.write = origWrite
    for (const key of ENV_KEYS) {
      if (prevEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = prevEnv[key]
      }
    }
  }

  return { stdout: captured }
}

describe('expose-actions-runtime/index.cjs', () => {
  it('warns and returns early when required env variables are missing', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'expose-actions-runtime-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const envFile = path.join(dir, 'github-env.txt')
    writeFileSync(envFile, '')

    const expectedWarning =
      '::warning::expose-actions-runtime: runner did not inject ACTIONS_RESULTS_URL/ACTIONS_RUNTIME_TOKEN — cache steps will run cold\n'

    for (const envCase of [
      {},
      {
        ACTIONS_RESULTS_URL: 'https://results.example.test/',
        GITHUB_ENV: envFile,
      },
      {
        ACTIONS_RUNTIME_TOKEN: 'secret-token',
        GITHUB_ENV: envFile,
      },
      {
        ACTIONS_RESULTS_URL: 'https://results.example.test/',
        ACTIONS_RUNTIME_TOKEN: 'secret-token',
      },
    ]) {
      const { stdout } = runExposeRuntime(envCase)
      assert.equal(stdout, expectedWarning)
      assert.equal(readFileSync(envFile, 'utf8'), '')
    }
  })

  it('masks token and writes heredoc entries without ACTIONS_CACHE_MODE when unset', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'expose-actions-runtime-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const envFile = path.join(dir, 'github-env.txt')
    writeFileSync(envFile, '')

    const { stdout } = runExposeRuntime({
      ACTIONS_RESULTS_URL: 'https://results.example.test/twirp',
      ACTIONS_RUNTIME_TOKEN: 'tok-abc-123',
      GITHUB_ENV: envFile,
    })

    assert.equal(stdout, '::add-mask::tok-abc-123\n')
    const written = readFileSync(envFile, 'utf8')
    assert.match(
      written,
      /^ACTIONS_RESULTS_URL<<ghadelimiter_([0-9a-f-]+)\nhttps:\/\/results\.example\.test\/twirp\nghadelimiter_\1\nACTIONS_RUNTIME_TOKEN<<ghadelimiter_([0-9a-f-]+)\ntok-abc-123\nghadelimiter_\2\n$/,
    )
    assert.equal(written.includes('ACTIONS_CACHE_MODE'), false)
  })

  it('writes ACTIONS_CACHE_MODE heredoc when set', t => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'expose-actions-runtime-'))
    t.after(() => rmSync(dir, { force: true, recursive: true }))

    const envFile = path.join(dir, 'github-env.txt')
    writeFileSync(envFile, '')

    const { stdout } = runExposeRuntime({
      ACTIONS_CACHE_MODE: 'v2',
      ACTIONS_RESULTS_URL: 'https://results.example.test/twirp',
      ACTIONS_RUNTIME_TOKEN: 'tok-xyz-789',
      GITHUB_ENV: envFile,
    })

    assert.equal(stdout, '::add-mask::tok-xyz-789\n')
    const written = readFileSync(envFile, 'utf8')
    assert.match(
      written,
      /ACTIONS_CACHE_MODE<<ghadelimiter_([0-9a-f-]+)\nv2\nghadelimiter_\1\n$/,
    )
  })
})
