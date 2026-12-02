import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  findUnoptimizedSvgPaths,
  main,
  optimizeSvgPaths,
  svgIgnorePathsFromConfig,
  svgPathsFromFileList,
} from '../../../../../scripts/quality/image/optim/svg.mts'

test('svgPathsFromFileList selects SVG files and excludes generated terminal snapshots', () => {
  assert.deepEqual(
    svgPathsFromFileList(
      [
        'assets/logo.svg',
        'assets/logo.png',
        'test/snapshots/termless/state.svg',
        'src/icon.SVG',
        'assets/ignored.svg',
      ],
      ['assets/ignored.svg'],
    ),
    ['assets/logo.svg', 'src/icon.SVG'],
  )
})

test('svgIgnorePathsFromConfig selects SVG ignores and rejects stale entries', () => {
  const config = JSON.stringify({
    ignores: [
      { path: 'assets/skip.svg', reason: 'SVGO changes the rendered edges.' },
      { path: 'assets/skip.png', reason: 'The image palette changes visibly.' },
    ],
  })
  assert.deepEqual(
    svgIgnorePathsFromConfig(
      config,
      ['assets/skip.svg', 'assets/skip.png'],
      () => true,
    ),
    ['assets/skip.svg'],
  )
  assert.throws(
    () => svgIgnorePathsFromConfig(config, ['assets/skip.svg'], () => true),
    /Stale image ignore: assets\/skip.png/u,
  )
})

test('findUnoptimizedSvgPaths checks every selected file', async () => {
  const checked: string[] = []
  const failures = await findUnoptimizedSvgPaths(
    ['ready.svg', 'needs-work.svg'],
    file => file,
    svg => {
      checked.push(svg)
      return svg === 'ready.svg'
    },
  )
  assert.deepEqual(checked, ['ready.svg', 'needs-work.svg'])
  assert.deepEqual(failures, ['needs-work.svg'])
})

test('findUnoptimizedSvgPaths treats appearance failures as ignored candidates', async () => {
  const failures = await findUnoptimizedSvgPaths(
    ['unsafe.svg'],
    file => file,
    () => {
      throw new Error('visual comparison failed')
    },
  )
  assert.deepEqual(failures, ['unsafe.svg'])
})

test('main stays silent when the tracked SVGs are optimized', async () => {
  const output: string[] = []
  const status = await main({
    root: '/repo',
    listFiles: () => ['logo.svg', 'test/snapshots/termless/state.svg'],
    readConfig: () => JSON.stringify({ ignores: [] }),
    readSvg: file => file,
    check: () => true,
    log: message => output.push(message),
  })
  assert.equal(status, 0)
  assert.deepEqual(output, [])
})

test('main reports the exact SVG files that need the SVGO pass', async () => {
  const output: string[] = []
  const status = await main({
    root: '/repo',
    listFiles: () => ['logo.svg', 'raw.svg'],
    readConfig: () => JSON.stringify({ ignores: [] }),
    readSvg: file => file,
    check: svg => svg.endsWith('logo.svg'),
    log: message => output.push(message),
  })
  assert.equal(status, 1)
  assert.match(output[0]!, /Optimize these SVG files/)
  assert.match(output[0]!, /raw\.svg/)
})

test('main honors a reasoned SVG ignore entry', async () => {
  const checked: string[] = []
  const status = await main({
    root: '/repo',
    listFiles: () => ['kept.svg'],
    readConfig: () =>
      JSON.stringify({
        ignores: [
          {
            path: 'kept.svg',
            reason: 'This file renders differently after SVGO.',
          },
        ],
      }),
    exists: () => true,
    check: svg => {
      checked.push(svg)
      return false
    },
  })
  assert.equal(status, 0)
  assert.deepEqual(checked, [])
})

test('optimizeSvgPaths writes only changed SVGs and returns their paths', async () => {
  const files = ['raw.svg', 'already.svg', 'newline.svg']
  const writes: Array<[string, string]> = []
  const changed = await optimizeSvgPaths(
    files,
    file =>
      file === 'raw.svg'
        ? ' <svg/> '
        : file === 'newline.svg'
          ? '<svg/>\n'
          : '<svg/>',
    (file, svg) => writes.push([file, svg]),
    svg => svg.trim(),
  )
  assert.deepEqual(changed, ['raw.svg'])
  assert.deepEqual(writes, [['raw.svg', '<svg/>']])
})

test('main --fix optimizes selected SVGs without running the check path', async () => {
  const writes: Array<[string, string]> = []
  const status = await main({
    root: '/repo',
    listFiles: () => ['raw.svg', 'test/snapshots/termless/generated.svg'],
    readConfig: () => JSON.stringify({ ignores: [] }),
    readSvg: () => ' <svg/> ',
    check: () => {
      throw new Error('fix mode should skip check')
    },
    writeSvg: (file, svg) => writes.push([file, svg]),
    optimize: svg => svg.trim(),
    fix: true,
  })
  assert.equal(status, 0)
  assert.deepEqual(writes, [['/repo/raw.svg', '<svg/>']])
})

test('main --fix leaves an unsafe SVG untouched and suggests a reasoned ignore', async () => {
  const writes: string[] = []
  const messages: string[] = []
  const status = await main({
    root: '/repo',
    listFiles: () => ['raw.svg'],
    readConfig: () => JSON.stringify({ ignores: [] }),
    readSvg: () => '<svg/>',
    writeSvg: file => writes.push(file),
    optimize: async () => {
      throw new Error('visual comparison changed')
    },
    fix: true,
    log: message => messages.push(message),
  })
  assert.equal(status, 1)
  assert.deepEqual(writes, [])
  assert.match(messages[0]!, /image-optimization\.json/)
  assert.match(messages[0]!, /raw\.svg/)
})

test('main uses default git listing, filesystem helpers, and handles config/git failures', async t => {
  const nonGitDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-svg-nongit-'))
  t.after(() => rmSync(nonGitDir, { recursive: true, force: true }))
  await assert.rejects(
    () => main({ root: nonGitDir }),
    /Could not list repository files for SVG lint\./u,
  )

  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-svg-git-'))
  t.after(() => rmSync(repoDir, { recursive: true, force: true }))
  const init = spawnSync('git', ['init'], { cwd: repoDir, encoding: 'utf8' })
  assert.equal(init.status, 0, init.stderr)

  mkdirSync(path.join(repoDir, '.config'), { recursive: true })
  writeFileSync(
    path.join(repoDir, 'kept.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>\n',
  )
  writeFileSync(
    path.join(repoDir, 'raw.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!-- comment --><rect width="1" height="1"/></svg>\n',
  )
  writeFileSync(
    path.join(repoDir, '.config/image-optimization.json'),
    JSON.stringify({
      ignores: [
        { path: 'kept.svg', reason: 'Preserve exact SVG markup.' },
        { path: 'missing.svg', reason: 'Missing ignore triggers lstat catch.' },
      ],
    }),
  )

  const staleLogs: string[] = []
  assert.equal(
    await main({ root: repoDir, log: message => staleLogs.push(message) }),
    1,
  )
  assert.match(staleLogs[0]!, /Stale image ignore: missing\.svg/u)

  writeFileSync(
    path.join(repoDir, '.config/image-optimization.json'),
    JSON.stringify({
      ignores: [{ path: 'kept.svg', reason: 'Preserve exact SVG markup.' }],
    }),
  )
  assert.equal(
    await main({
      root: repoDir,
      fix: true,
      optimize: svg => svg.replace('<!-- comment -->', ''),
    }),
    0,
  )
  assert.equal(
    readFileSync(path.join(repoDir, 'raw.svg'), 'utf8'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>\n',
  )

  const badConfigLogs: string[] = []
  assert.equal(
    await main({
      root: repoDir,
      listFiles: () => ['raw.svg'],
      readConfig: () => {
        throw 'invalid config'
      },
      log: message => badConfigLogs.push(message),
    }),
    1,
  )
  assert.equal(badConfigLogs[0], 'invalid config')

  await assert.rejects(
    () =>
      optimizeSvgPaths(
        ['raw.svg'],
        () => '<svg/>',
        () => {},
        () => {
          throw 'boom'
        },
      ),
    /Could not safely optimize SVG raw\.svg: boom/u,
  )
})

test('svg-optimization CLI entrypoint runs check and --fix modes', t => {
  const tmpdir = mkdtempSync(path.join(os.tmpdir(), 'vowen-svg-cli-'))
  t.after(() => rmSync(tmpdir, { recursive: true, force: true }))
  const cpMock = path.join(tmpdir, 'cp-mock.mjs')
  const fsMock = path.join(tmpdir, 'fs-mock.mjs')
  const preload = path.join(tmpdir, 'preload.mjs')

  writeFileSync(
    cpMock,
    `export function spawnSync() { return { status: 0, stdout: '' } }\n`,
  )
  writeFileSync(
    fsMock,
    `import { lstatSync, readFileSync as realRead, writeFileSync } from 'node:fs'
export { lstatSync, writeFileSync }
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
    if (ctx.parentURL?.endsWith('/scripts/quality/image/optim/svg.mts')) {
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
      '../../../../../scripts/quality/image/optim/svg.mts',
      import.meta.url,
    ),
  )
  const checkResult = spawnSync(
    process.execPath,
    ['--import', preload, script],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(checkResult.status, 0, checkResult.stderr)
  const fixResult = spawnSync(
    process.execPath,
    ['--import', preload, script, '--fix'],
    { encoding: 'utf8' },
  )
  assert.equal(fixResult.status, 0, fixResult.stderr)
})

test('main caches clean SVG digests under .cache/vowen/svg-opt.json and respects VOWEN_NO_CACHE', async t => {
  const repoDir = mkdtempSync(path.join(os.tmpdir(), 'vowen-svg-cache-'))
  const prevNoCache = process.env.VOWEN_NO_CACHE
  delete process.env.VOWEN_NO_CACHE
  t.after(() => {
    if (prevNoCache === undefined) {
      delete process.env.VOWEN_NO_CACHE
    } else {
      process.env.VOWEN_NO_CACHE = prevNoCache
    }
    rmSync(repoDir, { recursive: true, force: true })
  })
  assert.equal(
    spawnSync('git', ['init'], { cwd: repoDir, encoding: 'utf8' }).status,
    0,
  )
  mkdirSync(path.join(repoDir, '.config'), { recursive: true })
  writeFileSync(
    path.join(repoDir, '.config/image-optimization.json'),
    JSON.stringify({ ignores: [] }),
  )
  writeFileSync(
    path.join(repoDir, 'clean.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0h1v1H0z"/></svg>\n',
  )

  // First run populates the content-SHA256 cache; second run hits cache cleanly.
  assert.equal(await main({ root: repoDir }), 0)
  const cacheFile = path.join(repoDir, '.cache/vowen/svg-opt.json')
  const cached = JSON.parse(readFileSync(cacheFile, 'utf8'))
  assert.equal(cached.version, 1)
  assert.equal(cached.ok.length, 1)
  assert.equal(await main({ root: repoDir }), 0)

  // Modifying the SVG invalidates the digest and fails lint.
  writeFileSync(
    path.join(repoDir, 'clean.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!-- unoptimized --><path d="M0 0h1v1H0z"/></svg>\n',
  )
  const logs: string[] = []
  assert.equal(
    await main({ root: repoDir, log: message => logs.push(message) }),
    1,
  )
  assert.match(logs[0]!, /clean\.svg/)

  // VOWEN_NO_CACHE=1 bypasses the cache without failing.
  process.env.VOWEN_NO_CACHE = '1'
  assert.equal(await main({ root: repoDir, log: () => {} }), 1)
})
