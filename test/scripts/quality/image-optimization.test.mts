import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  main,
  assertRegularImageAsset,
  optimizeImageAsset,
} from '../../../scripts/quality/image-optimization.mts'
import type { ImageSimilarity } from '../../../.vowen/scripts/gen/images/appearance.mts'

const pass: ImageSimilarity = { rgb: 1, alpha: 1, pixelDiffs: 0 }
const fail: ImageSimilarity = { rgb: 0.98, alpha: 1, pixelDiffs: 1 }

function withTempDirectory(
  run: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-image-lint-'))
  return run(directory).finally(() =>
    rmSync(directory, { recursive: true, force: true }),
  )
}

test('assertRegularImageAsset rejects unsupported extensions and symlinks', async () =>
  await withTempDirectory(async directory => {
    const image = path.join(directory, 'image.png')
    const link = path.join(directory, 'linked.png')
    writeFileSync(image, Buffer.from('image'))
    symlinkSync(image, link)
    assert.doesNotThrow(() => assertRegularImageAsset(image))
    assert.throws(
      () => assertRegularImageAsset(path.join(directory, 'image.svg')),
      /Unsupported/u,
    )
    assert.throws(() => assertRegularImageAsset(link), /regular image/u)
  }))

test('optimizeImageAsset steps upward until a smaller candidate passes appearance', async () =>
  withTempDirectory(async directory => {
    const source = path.join(directory, 'photo.jpg')
    writeFileSync(source, Buffer.alloc(100, 7))
    const tried: number[] = []
    const result = await optimizeImageAsset(source, {
      targets: [70, 75, 80],
      run: args => {
        const target = Number(args.at(-1))
        tried.push(target)
        writeFileSync(args[2]!, Buffer.alloc(target === 70 ? 30 : 50, target))
        return { status: 0, stdout: '', stderr: '' }
      },
      compare: async (_left, candidate) =>
        readFileSync(candidate)[0] === 70 ? fail : pass,
    })
    assert.deepEqual(tried, [70, 75])
    assert.deepEqual(result, {
      path: source,
      status: 'unchanged',
      beforeBytes: 100,
      afterBytes: 50,
      target: 75,
    })
    assert.equal(readFileSync(source).length, 100)
  }))

test('optimizeImageAsset leaves source unchanged when no smaller candidate passes', async () =>
  withTempDirectory(async directory => {
    const source = path.join(directory, 'photo.png')
    const original = Buffer.alloc(100, 3)
    writeFileSync(source, original)
    const result = await optimizeImageAsset(source, {
      targets: [70, 75],
      run: args => {
        writeFileSync(args[2]!, Buffer.alloc(20, 4))
        return { status: 0, stdout: '', stderr: '' }
      },
      compare: async () => fail,
    })
    assert.equal(result.status, 'unsafe')
    assert.equal(result.target, undefined)
    assert.deepEqual(readFileSync(source), original)
  }))

test('optimizeImageAsset replaces only a smaller candidate that passes appearance', async () =>
  withTempDirectory(async directory => {
    const source = path.join(directory, 'photo.png')
    writeFileSync(source, Buffer.alloc(100, 3))
    const result = await optimizeImageAsset(source, {
      fix: true,
      targets: [70],
      run: args => {
        writeFileSync(args[2]!, Buffer.alloc(40, 8))
        return { status: 0, stdout: '', stderr: '' }
      },
      compare: async () => pass,
    })
    assert.equal(result.status, 'optimized')
    assert.equal(readFileSync(source).length, 40)
  }))

test('optimizeImageAsset delegates JPEG XL safety and fix mode', async () => {
  let requestedFix: boolean | undefined
  const result = await optimizeImageAsset('image.jxl', {
    fix: true,
    optimizeJxl: async (_file, options) => {
      requestedFix = options.fix
      return { status: 'optimized', beforeBytes: 100, afterBytes: 80 }
    },
  })
  assert.equal(requestedFix, true)
  assert.equal(result.status, 'optimized')
})

test('main rejects stale ignore entries before running image work', async () =>
  withTempDirectory(async root => {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/image-optimization.json'),
      JSON.stringify({
        ignores: [
          {
            path: 'removed.png',
            reason: 'Preserve its exact transparent edges.',
          },
        ],
      }),
    )
    const messages: string[] = []
    const status = await main({
      root,
      listFiles: () => ['removed.png'],
      exists: () => false,
      optimize: async () => {
        throw new Error('stale ignore must stop image processing')
      },
      log: message => messages.push(message),
    })
    assert.equal(status, 1)
    assert.match(messages[0]!, /Stale image ignore/)
  }))

test('main skips justified ignores and reports unsafe smaller candidates', async () =>
  withTempDirectory(async root => {
    mkdirSync(path.join(root, '.config'), { recursive: true })
    writeFileSync(
      path.join(root, '.config/image-optimization.json'),
      JSON.stringify({
        ignores: [
          { path: 'kept.png', reason: 'Preserve its exact transparent edges.' },
        ],
      }),
    )
    const visited: string[] = []
    const messages: string[] = []
    const status = await main({
      root,
      listFiles: () => ['kept.png', 'photo.jpg'],
      exists: () => true,
      optimize: async file => {
        visited.push(path.basename(file))
        return {
          path: file,
          status: 'unsafe',
          beforeBytes: 100,
          afterBytes: 80,
        }
      },
      log: message => messages.push(message),
    })
    assert.equal(status, 1)
    assert.deepEqual(visited, ['photo.jpg'])
    assert.match(messages[0]!, /image-optimization\.json/)
  }))

test('optimizeImageAsset handles encoder failures, larger candidates, and default slimdeer runner', async () =>
  withTempDirectory(async directory => {
    const source = path.join(directory, 'photo.png')
    writeFileSync(source, Buffer.alloc(100, 3))

    await assert.rejects(
      () =>
        optimizeImageAsset(source, {
          targets: [70],
          run: () => ({ status: 1, stdout: '', stderr: 'encode failed' }),
        }),
      /Slimdeer could not encode .* at quality 70: encode failed/u,
    )

    await assert.rejects(
      () =>
        optimizeImageAsset(source, {
          targets: [70],
          run: () => ({
            status: 0,
            stdout: '',
            stderr: '',
            error: new Error('spawn failed'),
          }),
        }),
      /Slimdeer could not encode .* at quality 70: spawn failed/u,
    )

    const notSmaller = await optimizeImageAsset(source, {
      targets: [70],
      run: args => {
        writeFileSync(args[2]!, Buffer.alloc(120, 4))
        return { status: 0, stdout: '', stderr: '' }
      },
      compare: async () => {
        throw new Error('should not compare non-smaller candidate')
      },
    })
    assert.equal(notSmaller.status, 'unchanged')
    assert.equal(notSmaller.target, undefined)

    const binDir = path.join(
      directory,
      'node_modules/oxlint-plugin-slimdeer/bin',
    )
    mkdirSync(binDir, { recursive: true })
    writeFileSync(
      path.join(binDir, 'slimdeer.js'),
      `import { writeFileSync } from 'node:fs'
const outIndex = process.argv.indexOf('-o')
writeFileSync(process.argv[outIndex + 1], Buffer.alloc(40, 1))
`,
    )
    const viaDefaultRunner = await optimizeImageAsset(source, {
      cwd: directory,
      targets: [70],
      compare: async () => pass,
    })
    assert.equal(viaDefaultRunner.status, 'unchanged')
    assert.equal(viaDefaultRunner.target, 70)
    assert.equal(viaDefaultRunner.afterBytes, 40)
  }))

test('main covers git file listing, default exists, optimizable failures, optimize errors, and clean exit', async () => {
  await withTempDirectory(async nonGit => {
    const logs: string[] = []
    assert.equal(
      await main({ root: nonGit, log: message => logs.push(message) }),
      1,
    )
    assert.match(logs[0]!, /Could not list repository files for image lint\./u)

    const stringThrowLogs: string[] = []
    assert.equal(
      await main({
        root: nonGit,
        listFiles: () => [],
        readConfig: () => {
          throw 'config read failed'
        },
        log: message => stringThrowLogs.push(message),
      }),
      1,
    )
    assert.equal(stringThrowLogs[0], 'config read failed')
  })

  await withTempDirectory(async repo => {
    const init = spawnSync('git', ['init'], { cwd: repo, encoding: 'utf8' })
    assert.equal(init.status, 0, init.stderr)
    mkdirSync(path.join(repo, '.config'), { recursive: true })
    writeFileSync(path.join(repo, 'kept.png'), Buffer.alloc(50, 1))
    writeFileSync(path.join(repo, 'photo.png'), Buffer.alloc(50, 2))
    writeFileSync(path.join(repo, 'gone.png'), Buffer.alloc(50, 3))
    assert.equal(
      spawnSync('git', ['add', 'gone.png'], { cwd: repo, encoding: 'utf8' })
        .status,
      0,
    )
    unlinkSync(path.join(repo, 'gone.png'))
    writeFileSync(
      path.join(repo, '.config/image-optimization.json'),
      JSON.stringify({
        ignores: [
          { path: 'kept.png', reason: 'Preserve exact transparent edges.' },
          {
            path: 'gone.png',
            reason: 'Missing file tests default lstat catch.',
          },
        ],
      }),
    )

    const staleLogs: string[] = []
    assert.equal(
      await main({ root: repo, log: message => staleLogs.push(message) }),
      1,
    )
    assert.match(staleLogs[0]!, /Stale image ignore: gone\.png/u)

    writeFileSync(
      path.join(repo, '.config/image-optimization.json'),
      JSON.stringify({
        ignores: [
          { path: 'kept.png', reason: 'Preserve exact transparent edges.' },
        ],
      }),
    )

    const availableLogs: string[] = []
    assert.equal(
      await main({
        root: repo,
        optimize: async file => ({
          path: file,
          status: 'unchanged',
          beforeBytes: 50,
          afterBytes: 25,
          target: 70,
        }),
        log: message => availableLogs.push(message),
      }),
      1,
    )
    assert.match(
      availableLogs[0]!,
      /Safe image optimizations available for: photo\.png/u,
    )

    const errorLogs: string[] = []
    assert.equal(
      await main({
        root: repo,
        optimize: async () => {
          throw new Error('encoder crashed')
        },
        log: message => errorLogs.push(message),
      }),
      1,
    )
    assert.match(errorLogs[0]!, /photo\.png: encoder crashed/u)

    assert.equal(
      await main({
        root: repo,
        optimize: async () => {
          throw 'non-error crash'
        },
        log: message => errorLogs.push(message),
      }),
      1,
    )
    assert.match(errorLogs[1]!, /photo\.png: non-error crash/u)

    assert.equal(
      await main({
        root: repo,
        optimize: async file => ({
          path: file,
          status: 'unchanged',
          beforeBytes: 50,
          afterBytes: 50,
        }),
      }),
      0,
    )
  })
})

test('image-optimization CLI entrypoint runs check and --fix modes', async () =>
  withTempDirectory(async tmpdir => {
    const cpMock = path.join(tmpdir, 'cp-mock.mjs')
    const fsMock = path.join(tmpdir, 'fs-mock.mjs')
    const preload = path.join(tmpdir, 'preload.mjs')

    writeFileSync(
      cpMock,
      `export function spawnSync() { return { status: 0, stdout: '' } }\n`,
    )
    writeFileSync(
      fsMock,
      `import { lstatSync, mkdtempSync, readFileSync as realRead, renameSync, statSync } from 'node:fs'
export { lstatSync, mkdtempSync, renameSync, statSync }
export function readFileSync(file, encoding) {
  if (String(file).endsWith('image-optimization.json')) {
    return JSON.stringify({ ignores: [] })
  }
  return realRead(file, encoding)
}\n`,
    )
    writeFileSync(
      preload,
      `import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, ctx, nextResolve) {
    if (ctx.parentURL?.endsWith('/scripts/quality/image-optimization.mts')) {
      if (specifier.endsWith('/process/child-process.mts')) {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(cpMock).href)} }
      }
      if (specifier === 'node:fs') {
        return { shortCircuit: true, url: ${JSON.stringify(pathToFileURL(fsMock).href)} }
      }
    }
    return nextResolve(specifier, ctx)
  },
})\n`,
    )

    const script = fileURLToPath(
      new URL(
        '../../../scripts/quality/image-optimization.mts',
        import.meta.url,
      ),
    )
    const checkResult = spawnSync(
      process.execPath,
      ['--import', preload, script],
      { encoding: 'utf8' },
    )
    assert.equal(checkResult.status, 0, checkResult.stderr)
    const fixResult = spawnSync(
      process.execPath,
      ['--import', preload, script, '--fix'],
      { encoding: 'utf8' },
    )
    assert.equal(fixResult.status, 0, fixResult.stderr)
  }))
