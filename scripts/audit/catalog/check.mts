import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { catalogReportPath, handleReplacementLog } from './helpers.mts'
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
)
const runtime = process.env.VOWEN_ROLLDOWN_MODULE
if (!runtime)
  throw new Error(
    'Set VOWEN_ROLLDOWN_MODULE to an installed Rolldown dist/index.mjs',
  )
const { rolldown } = await import(pathToFileURL(runtime))
const { vowenReplacements } = await import(
  pathToFileURL(path.join(root, 'packages/pasta/rolldown/build.mts'))
)
const manifestFile = path.resolve(
  process.env.VOWEN_CATALOG_MANIFEST ||
    path.join(root, 'src/vowen/catalog/manifest.json'),
)
const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'))
const utilities = manifest.entries.filter(e => e.id.startsWith('utility/'))
function importCheck(file) {
  return new Promise(resolve => {
    const code = `import(${JSON.stringify(pathToFileURL(file).href)}).then(m=>console.log('VOWEN_RESULT:'+JSON.stringify(Object.keys(m)))).catch(e=>{console.error(e.stack);process.exitCode=1})`
    const child = spawn(
      process.execPath,
      [
        '--permission',
        `--allow-fs-read=${root}`,
        '--input-type=module',
        '-e',
        code,
      ],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: '/nonexistent-vowen-audit',
          NODE_NO_WARNINGS: '1',
        },
      },
    )
    let stdout = '',
      stderr = '',
      timedOut = false
    child.stdout.on('data', data => (stdout += data))
    child.stderr.on('data', data => (stderr += data))
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, 4000)
    child.on('close', (status, signal) => {
      clearTimeout(timer)
      const line = stdout.split('\n').find(s => s.startsWith('VOWEN_RESULT:'))
      resolve({
        status: status === 0 && line ? 'pass' : 'fail',
        exit: status,
        signal,
        timedOut,
        exports: line ? JSON.parse(line.slice('VOWEN_RESULT:'.length)) : [],
        error: stderr.slice(0, 1600),
      })
    })
  })
}
async function pool(items, fn, size = 4) {
  let cursor = 0
  const out = []
  await Promise.all(
    Array.from({ length: size }, async () => {
      while (cursor < items.length) {
        const index = cursor
        cursor += 1
        out[index] = await fn(items[index])
      }
    }),
  )
  return out
}
const imports = await pool(utilities, async entry => {
  const source = Object.keys(entry.files).find(f => /\.(mts|mjs|cjs)$/.test(f))
  return {
    id: entry.id,
    source,
    ...(await importCheck(path.join(root, source))),
  }
})
console.log(
  `Import checks: ${imports.filter(x => x.status === 'pass').length}/${imports.length}`,
)
const replacements = await pool(
  manifest.entries.filter(e => e.id.startsWith('module/')),
  async entry => {
    const name = entry.id.slice(7)
    let bundle
    try {
      bundle = await rolldown({
        experimental: { importAttributes: true },
        input: 'audit:entry',
        platform: 'node',
        onLog: handleReplacementLog,
        plugins: [
          {
            name: 'entry',
            resolveId: id => (id === 'audit:entry' ? id : null),
            load: id =>
              id === 'audit:entry'
                ? `import * as all from ${JSON.stringify(name)}; console.log(all);`
                : null,
          },
          vowenReplacements({ packages: [name], report: false }),
        ],
      })
      const output = await bundle.generate({ format: 'esm' })
      return {
        id: entry.id,
        status: 'pass',
        bytes: output.output
          .filter(x => x.type === 'chunk')
          .reduce((n, c) => n + Buffer.byteLength(c.code), 0),
      }
    } catch (error) {
      return {
        id: entry.id,
        status: 'fail',
        error: error.message.slice(0, 2000),
      }
    } finally {
      await bundle?.close()
    }
  },
  2,
)
writeFileSync(
  catalogReportPath(root),
  JSON.stringify(
    {
      runtime: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      permissions:
        'Imports: repository read only; no filesystem writes, network, addons, worker threads or child processes granted. Module functions are not invoked.',
      imports,
      replacements,
    },
    null,
    2,
  ) + '\n',
)
console.log(
  `Replacement bundle checks: ${replacements.filter(x => x.status === 'pass').length}/${replacements.length}`,
)
