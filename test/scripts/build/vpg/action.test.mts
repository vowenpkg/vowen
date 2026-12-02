import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  assertBundleHasNoExternalPackages,
  buildPurlGuardAction,
  PURL_GUARD_ACTION_ENTRIES,
} from '../../../../scripts/build/vpg/action.mts'

test('PURL Guard Action bundles the native-binary setup source', () => {
  assert.deepEqual(PURL_GUARD_ACTION_ENTRIES, [
    {
      input: 'packages/vowen-purl-guard/action/setup.mts',
      output: 'setup-vpg.mjs',
    },
  ])
})

test('external import validation allows Node builtins and rejects packages', () => {
  assert.doesNotThrow(() =>
    assertBundleHasNoExternalPackages([
      { fileName: 'entry.mjs', imports: ['node:fs', 'path'] },
    ]),
  )
  assert.throws(
    () =>
      assertBundleHasNoExternalPackages([
        { fileName: 'entry.mjs', imports: ['@vowen/core-security-scanner'] },
      ]),
    /external imports: @vowen\/core-security-scanner/u,
  )
})

test('buildPurlGuardAction writes standalone action bundles and closes builds', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-action-'))
  const actionDirectory = path.join(root, 'action')
  t.after(() => rm(root, { recursive: true, force: true }))
  const calls: string[] = []
  const fakeBundle = async (options: { readonly input: string }) => {
    calls.push(options.input)
    return {
      close: async () => {},
      generate: async (output: { readonly entryFileNames: string }) => ({
        output: [
          {
            fileName: output.entryFileNames,
            imports: ['node:fs'],
            type: 'chunk' as const,
            code: `// bundled ${path.basename(options.input)}\n`,
          },
        ],
      }),
    }
  }

  const outputs = await buildPurlGuardAction({
    root,
    actionDirectory,
    bundle: fakeBundle as never,
  })
  assert.equal(outputs.length, 1)
  assert.deepEqual(
    calls,
    PURL_GUARD_ACTION_ENTRIES.map(entry => path.join(root, entry.input)),
  )
  assert.match(
    await readFile(outputs[0]!, 'utf8'),
    /bundled (?:action\/)?setup\.mts/u,
  )
})

test('buildPurlGuardAction defaults actionDirectory and rejects non-chunk assets', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-default-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const fakeBundle = async () => ({
    close: async () => {},
    generate: async (output: { readonly entryFileNames: string }) => ({
      output: [
        {
          fileName: output.entryFileNames,
          imports: [],
          type: 'chunk' as const,
          code: '// ok\n',
        },
      ],
    }),
  })
  const outputs = await buildPurlGuardAction({
    root,
    bundle: fakeBundle as never,
  })
  const expected = path.join(
    root,
    'template/base/universal/.github/actions/vowen/setup/setup-vpg.mjs',
  )
  assert.deepEqual(outputs, [expected])
  assert.equal(await readFile(expected, 'utf8'), '// ok\n')

  let closed = false
  const assetBundle = async () => ({
    close: async () => {
      closed = true
    },
    generate: async () => ({
      output: [{ fileName: 'extra.wasm', type: 'asset' as const, source: '' }],
    }),
  })
  await assert.rejects(
    () =>
      buildPurlGuardAction({
        root,
        actionDirectory: path.join(root, 'out'),
        bundle: assetBundle as never,
      }),
    /Unexpected non-code asset while bundling/u,
  )
  assert.equal(closed, true)
})

test('build-purl-guard-action CLI builds and logs output count', async t => {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'vowen-purl-cli-'))
  t.after(() => rm(tmpdir, { recursive: true, force: true }))
  const outDir = path.join(tmpdir, 'out')
  const rolldownMock = path.join(tmpdir, 'rolldown-mock.mjs')
  const fsMock = path.join(tmpdir, 'fs-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')

  await writeFile(
    rolldownMock,
    `export async function rolldown() {
  return {
    async generate(output) {
      return {
        output: [{ fileName: output.entryFileNames, imports: ['node:fs'], type: 'chunk', code: '// cli\\n' }],
      }
    },
    async close() {},
  }
}\n`,
  )
  await writeFile(
    fsMock,
    `import { mkdir as realMkdir, writeFile as realWriteFile } from 'node:fs/promises'
import path from 'node:path'
const redirect = target => path.join(${JSON.stringify(outDir)}, path.basename(target))
export async function mkdir(_target, options) {
  return realMkdir(${JSON.stringify(outDir)}, options)
}
export async function writeFile(target, data) {
  return realWriteFile(redirect(target), data)
}\n`,
  )
  await writeFile(
    preload,
    `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/build/vpg/action.mts')) {
      if (specifier === 'rolldown') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(rolldownMock).href)} }
      }
      if (specifier === 'node:fs/promises') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
  )

  const script = fileURLToPath(
    new URL('../../../../scripts/build/vpg/action.mts', import.meta.url),
  )
  const result = spawnSync(
    process.execPath,
    ['--import', preload, script, '--force'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Built 1 Vowen PURL Guard Action files\./u)
  assert.equal(
    await readFile(path.join(outDir, 'setup-vpg.mjs'), 'utf8'),
    '// cli\n',
  )
})
