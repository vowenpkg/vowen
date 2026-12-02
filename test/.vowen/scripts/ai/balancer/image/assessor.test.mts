import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  assessImageViaOffload,
  cleanAssessorOutput,
  createBalancerImageAssessor,
  IMAGE_ASSESSOR_PROMPT,
  imageAssessorCommand,
  imageAssessorRoute,
  imageFileExtensionFor,
  pinAssessorModel,
  runAssessorCommand,
} from '../../../../../../.vowen/scripts/ai/balancer/image/assessor.mts'
import type { BalancerImageInput } from '../../../../../../.vowen/scripts/ai/balancer/image/inputs.mts'
import { IMAGE_ASSESSOR_MODEL } from '../../../../../../.vowen/scripts/ai/model/choices.mts'

const imageAssessorPath = fileURLToPath(
  new URL(
    '../../../../../../.vowen/scripts/ai/balancer/image/assessor.mts',
    import.meta.url,
  ),
)

const SAMPLE_IMAGE: BalancerImageInput = {
  blockIndex: 2,
  data: Buffer.from('fake-png-bytes').toString('base64'),
  mediaType: 'image/png',
  messageIndex: 1,
}

test('imageFileExtensionFor resolves known, safe-subtype, and invalid media types', () => {
  assert.equal(imageFileExtensionFor('image/gif'), '.gif')
  assert.equal(imageFileExtensionFor('image/jpeg'), '.jpg')
  assert.equal(imageFileExtensionFor('image/png'), '.png')
  assert.equal(imageFileExtensionFor('image/webp'), '.webp')

  assert.equal(imageFileExtensionFor('image/BMP'), '.bmp')
  assert.equal(imageFileExtensionFor('image/avif'), '.avif')

  assert.throws(() => imageFileExtensionFor('png'), /Cannot name a file/)
  assert.throws(() => imageFileExtensionFor('image/'), /Cannot name a file/)
  assert.throws(
    () => imageFileExtensionFor('image/svg+xml'),
    /Cannot name a file/,
  )
})

test('imageAssessorRoute enforces provider policy and builds opencode route', () => {
  assert.throws(
    () =>
      imageAssessorRoute(
        'fireworks-ai/accounts/fireworks/models/kimi-k2p7-code',
      ),
    /Provider blocked/,
  )

  const route = imageAssessorRoute(IMAGE_ASSESSOR_MODEL)
  assert.equal(route.agent, 'image-assessor')
  assert.equal(route.backend, 'opencode')
  assert.equal(route.model, IMAGE_ASSESSOR_MODEL)
  assert.equal(route.writes, false)
})

test('pinAssessorModel replaces -m value and rejects missing flag or blocked model', () => {
  assert.throws(
    () => pinAssessorModel(['run', '-m', 'old', 'prompt'], 'moonshot/model'),
    /Provider blocked/,
  )
  assert.throws(
    () => pinAssessorModel(['run', 'prompt'], IMAGE_ASSESSOR_MODEL),
    /carries no model flag/,
  )
  assert.throws(
    () => pinAssessorModel(['run', '-m'], IMAGE_ASSESSOR_MODEL),
    /carries no model flag/,
  )

  const original = ['run', '-m', 'other-model', 'describe this']
  const pinned = pinAssessorModel(original, IMAGE_ASSESSOR_MODEL)
  assert.deepEqual(pinned, ['run', '-m', IMAGE_ASSESSOR_MODEL, 'describe this'])
  assert.equal(original[2], 'other-model')
})

test('imageAssessorCommand validates vision capability and appends -f after prompt', () => {
  assert.throws(
    () =>
      imageAssessorCommand({
        imagePath: '/tmp/img.png',
        model: 'gpt-6-luna',
        prompt: 'read',
      }),
    /does not read images/,
  )

  const cmd = imageAssessorCommand({
    imagePath: '/tmp/img.png',
    model: IMAGE_ASSESSOR_MODEL,
    prompt: IMAGE_ASSESSOR_PROMPT,
  })
  assert.equal(cmd.bin, 'opencode')
  assert.deepEqual(cmd.args, [
    'run',
    '-m',
    IMAGE_ASSESSOR_MODEL,
    IMAGE_ASSESSOR_PROMPT,
    '-f',
    '/tmp/img.png',
  ])
})

test('imageAssessorCommand throws when offloadCommand returns a non-opencode backend', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-assessor-backend-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const offloadMockPath = path.join(tmp, 'agent-offload-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    offloadMockPath,
    `export function offloadCommand(_route, prompt) {
  return { args: ['exec', prompt], bin: 'codex' }
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/image/assessor.mts') &&
      specifier === '../../agent-offload.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(offloadMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { imageAssessorCommand } from ${JSON.stringify(pathToFileURL(imageAssessorPath).href)}
import { IMAGE_ASSESSOR_MODEL } from ${JSON.stringify(pathToFileURL(fileURLToPath(new URL('../../../../../../.vowen/scripts/ai/model/choices.mts', import.meta.url))).href)}
assert.throws(
  () => imageAssessorCommand({ imagePath: '/tmp/x.png', model: IMAGE_ASSESSOR_MODEL, prompt: 'p' }),
  /non-OpenCode backend/,
)
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
})

test('cleanAssessorOutput strips ANSI, leading blank lines, and opencode run banners', () => {
  assert.equal(cleanAssessorOutput(''), '')
  assert.equal(
    cleanAssessorOutput(
      '\n\n\u001b[32m> build · fw/qwen3p7-plus\u001b[0m\r\n\n  glm-5p2  \r\nline 2\n\n',
    ),
    'glm-5p2  \nline 2',
  )
  assert.equal(
    cleanAssessorOutput('> image-assessor · synthetic/hf:Qwen/Qwen3.6-27B\n\n'),
    '',
  )
})

test('runAssessorCommand captures zero and non-zero exits with real child processes', async () => {
  const ok = await runAssessorCommand({
    args: ['-e', 'process.stdout.write("hello"); process.stderr.write("warn")'],
    bin: process.execPath,
  })
  assert.deepEqual(ok, { exitCode: 0, stderr: 'warn', stdout: 'hello' })

  const fail = await runAssessorCommand({
    args: [
      '-e',
      'process.stdout.write("partial"); process.stderr.write("bad"); process.exit(3)',
    ],
    bin: process.execPath,
  })
  assert.deepEqual(fail, { exitCode: 3, stderr: 'bad', stdout: 'partial' })
})

test('runAssessorCommand handles null exit codes, missing fields, and non-code errors via hooks', t => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'vowen-assessor-spawn-'))
  t.after(() => rmSync(tmp, { recursive: true, force: true }))

  const childMockPath = path.join(tmp, 'child-process-mock.mjs')
  const preloadPath = path.join(tmp, 'preload.mjs')

  writeFileSync(
    childMockPath,
    `export async function spawn(bin) {
  if (bin === 'signal-null') {
    return { code: null, stderr: undefined, stdout: undefined }
  }
  if (bin === 'reject-null-code') {
    throw { code: null, stderr: undefined, stdout: undefined }
  }
  if (bin === 'reject-no-code') {
    throw new Error('spawn ENOENT')
  }
  throw 'non-object-error'
}
`,
  )
  writeFileSync(
    preloadPath,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (
      ctx.parentURL?.endsWith('/image/assessor.mts') &&
      specifier === '../../../process/child-process.mts'
    ) {
      return {
        shortCircuit: true,
        url: ${JSON.stringify(pathToFileURL(childMockPath).href)},
      }
    }
    return nextResolve(specifier, ctx)
  },
})
`,
  )

  const res = spawnSync(
    process.execPath,
    [
      '--import',
      preloadPath,
      '--input-type=module',
      '-e',
      `import assert from 'node:assert/strict'
import { runAssessorCommand } from ${JSON.stringify(pathToFileURL(imageAssessorPath).href)}
assert.deepEqual(await runAssessorCommand({ args: [], bin: 'signal-null' }), {
  exitCode: 1,
  stderr: '',
  stdout: '',
})
assert.deepEqual(await runAssessorCommand({ args: [], bin: 'reject-null-code' }), {
  exitCode: 1,
  stderr: '',
  stdout: '',
})
await assert.rejects(
  () => runAssessorCommand({ args: [], bin: 'reject-no-code' }),
  /spawn ENOENT/,
)
await assert.rejects(
  () => runAssessorCommand({ args: [], bin: 'reject-primitive' }),
  err => err === 'non-object-error',
)
`,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0, res.stderr)
})

test('assessImageViaOffload handles empty payloads, failures, empty output, success, and temp cleanup', async () => {
  const beforeEntries = new Set(
    readdirSync(os.tmpdir()).filter(name =>
      name.startsWith('vowen-image-assessment-'),
    ),
  )

  await assert.rejects(
    () =>
      assessImageViaOffload(
        { ...SAMPLE_IMAGE, data: '' },
        {
          model: IMAGE_ASSESSOR_MODEL,
          prompt: IMAGE_ASSESSOR_PROMPT,
          run: async () => ({ exitCode: 0, stderr: '', stdout: 'unused' }),
        },
      ),
    /no decodable bytes/,
  )

  await assert.rejects(
    () =>
      assessImageViaOffload(SAMPLE_IMAGE, {
        model: IMAGE_ASSESSOR_MODEL,
        prompt: IMAGE_ASSESSOR_PROMPT,
        run: async () => ({
          exitCode: 2,
          stderr: '\u001b[31m> build · model\nrate limited\u001b[0m',
          stdout: '',
        }),
      }),
    /exit 2: rate limited/,
  )

  await assert.rejects(
    () =>
      assessImageViaOffload(SAMPLE_IMAGE, {
        model: IMAGE_ASSESSOR_MODEL,
        prompt: IMAGE_ASSESSOR_PROMPT,
        run: async () => ({
          exitCode: 1,
          stderr: '',
          stdout: '',
        }),
      }),
    /exit 1: \(no output\)/,
  )

  await assert.rejects(
    () =>
      assessImageViaOffload(SAMPLE_IMAGE, {
        model: IMAGE_ASSESSOR_MODEL,
        prompt: IMAGE_ASSESSOR_PROMPT,
        run: async () => ({
          exitCode: 0,
          stderr: '',
          stdout: '> build · model\n\n',
        }),
      }),
    /returned nothing/,
  )

  const output = await assessImageViaOffload(SAMPLE_IMAGE, {
    model: IMAGE_ASSESSOR_MODEL,
    prompt: IMAGE_ASSESSOR_PROMPT,
    run: async command => {
      assert.equal(command.bin, 'opencode')
      assert.equal(command.args[0], 'run')
      return {
        exitCode: 0,
        stderr: '',
        stdout: '> build · fw/qwen\n\nglm-5p2\nTerminal table',
      }
    },
  })
  assert.equal(output, 'glm-5p2\nTerminal table')

  const afterEntries = readdirSync(os.tmpdir()).filter(name =>
    name.startsWith('vowen-image-assessment-'),
  )
  assert.deepEqual(
    afterEntries.filter(name => !beforeEntries.has(name)),
    [],
  )
})

test('createBalancerImageAssessor uses defaults and custom options', async () => {
  const defaultAssessor = createBalancerImageAssessor()
  await assert.rejects(
    () => defaultAssessor({ ...SAMPLE_IMAGE, data: '' }),
    /no decodable bytes/,
  )

  const customAssessor = createBalancerImageAssessor({
    model: IMAGE_ASSESSOR_MODEL,
    prompt: 'custom prompt',
    run: async command => {
      assert.ok(command.args.includes('custom prompt'))
      return { exitCode: 0, stderr: '', stdout: 'transcribed text' }
    },
  })
  assert.equal(await customAssessor(SAMPLE_IMAGE), 'transcribed text')
})
