// Contract evidence for archived source, not SDK compatibility or promotion.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, plan } from '../../../src/vowen/plan.mts'

const cases = [
  [
    'cache keys, prompt payload, reply parsing, and cache read failures',
    'contracts',
    'mixed',
  ],
  [
    'disabled, missing-key, unknown-method, and cached paths avoid SDK loading',
    'short-circuits',
    'mixed',
  ],
  [
    'stream handling, query options, persistence, and cache reuse',
    'response',
    'mixed',
  ],
  ['Other response is declined and cached', 'response', 'other'],
  ['Unsure response is declined and cached', 'response', 'unsure'],
  ['unsupported response candidate is rejected', 'response', 'rejected'],
  ['missing verdict response is rejected', 'response', 'empty'],
  [
    'SDK import failure stays a static failure result',
    'load-failure',
    'import-error',
  ],
  [
    'SDK without query export stays a static failure result',
    'load-failure',
    'bad-export',
  ],
  ['synchronous query errors are reported', 'failure', 'sync-error'],
  ['primitive query errors are reported', 'failure', 'primitive-error'],
  ['stream errors are reported', 'failure', 'stream-error'],
  // This exercises an SDK-thrown error, not deadline enforcement: none exists.
  [
    'provider TimeoutError is reported as a provider failure',
    'failure',
    'provider-timeout',
  ],
  [
    'cache write errors surface without a persisted verdict',
    'write-failures',
    'mixed',
  ],
  [
    'drain output executes and unsupported edits are refused',
    'drain-transforms',
    'mixed',
  ],
  [
    'declined drain verdict leaves rewrite results empty',
    'drain-declines',
    'other',
  ],
]

for (const [description, scenario, mode] of cases) {
  test('archived AI reference: ' + description, t => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prim-reference-'))
    t.after(() => rmSync(root, { recursive: true, force: true }))
    apply(plan(root, ['cli/prim']))
    const tool = path.join(root, '.vowen/scripts/cli/prim')
    // The active recipe excludes these files; exact originals are copied only
    // into this temporary archived-reference fixture with its complete helpers.
    for (const file of [
      'disambiguate.mts',
      'ai-disambiguate-pass.mts',
      'runtime.mts',
      'ambiguous-methods.mts',
      'globals.mts',
      'source-text.mts',
    ]) {
      copyFileSync(
        fileURLToPath(
          new URL('../../../packages/prim/src/' + file, import.meta.url),
        ),
        path.join(tool, 'src', file),
      )
    }
    const sdk = path.join(tool, 'node_modules/@anthropic-ai/claude-agent-sdk')
    mkdirSync(sdk, { recursive: true })
    writeFileSync(
      path.join(sdk, 'package.json'),
      JSON.stringify({
        name: '@anthropic-ai/claude-agent-sdk',
        version: '0.0.0-reference-fixture',
        private: true,
        type: 'module',
        exports: './index.mjs',
      }),
    )
    copyFileSync(
      fileURLToPath(new URL('../helpers/prim-ai/sdk.mts', import.meta.url)),
      path.join(sdk, 'index.mjs'),
    )
    const effects = path.join(root, 'effects')
    mkdirSync(effects)
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
      if (key.startsWith('ANTHROPIC_')) {
        delete env[key]
      }
    }
    Object.assign(env, {
      ANTHROPIC_API_KEY: 'vowen-reference-fixture-not-a-credential',
      VOWEN_PRIM_REFERENCE_MODE: mode,
      VOWEN_PRIM_REFERENCE_IMPORT_LOG: path.join(effects, 'imports.log'),
      VOWEN_PRIM_REFERENCE_CALL_LOG: path.join(effects, 'calls.jsonl'),
    })
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL('../helpers/prim-ai/worker.mts', import.meta.url),
        ),
        tool,
        effects,
        scenario,
      ],
      { env, encoding: 'utf8', timeout: 30_000 },
    )
    assert.equal(result.status, 0, result.stderr + result.stdout)
    assert.deepEqual(JSON.parse(result.stdout), {
      scenario,
      referenceOnly: true,
    })
  })
}
