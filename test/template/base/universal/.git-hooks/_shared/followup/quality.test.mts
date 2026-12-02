import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { git } from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/git.mts'
import {
  qualityFiles,
  runQuality,
} from '../../../../../../../template/base/universal/.git-hooks/_shared/followup/quality.mts'

test('only authored regular files are eligible for quality fixes', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-quality-'))
  try {
    git(root, ['init'])
    writeFileSync(
      path.join(root, '.gitattributes'),
      'generated.js linguist-generated=true\n',
    )
    for (const name of [
      'source.mts',
      'generated.js',
      'image.png',
      'guide.md',
    ]) {
      writeFileSync(path.join(root, name), '')
    }
    symlinkSync('source.mts', path.join(root, 'link.mts'))
    assert.deepEqual(
      qualityFiles(root, [
        'source.mts',
        'generated.js',
        'image.png',
        'guide.md',
        'link.mts',
        'deleted.js',
      ]),
      ['source.mts', 'guide.md'],
    )
    assert.deepEqual(await runQuality(root, ['image.png'], root), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('keeps dependencies available to commit hooks after quality checks', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-tools-'))
  const root = path.join(directory, 'checkout')
  const source = path.join(directory, 'source')
  try {
    mkdirSync(root)
    git(root, ['init'])
    for (const tool of ['oxlint', 'oxfmt']) {
      const bin = path.join(source, 'node_modules', tool, 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(path.join(bin, tool), '')
    }
    writeFileSync(path.join(root, 'source.js'), 'const value = 1\n')
    await runQuality(root, ['source.js'], source)
    assert.equal(
      existsSync(path.join(root, 'node_modules/oxlint/bin/oxlint')),
      true,
    )
    rmSync(root, { recursive: true })
    assert.equal(
      existsSync(path.join(source, 'node_modules/oxlint/bin/oxlint')),
      true,
    )
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('uses .vowen/scripts lint and format hooks when present', async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-vowen-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'checkout')
  const source = path.join(directory, 'source')
  mkdirSync(root)
  mkdirSync(path.join(source, 'node_modules'), { recursive: true })
  git(root, ['init'])

  const scriptsDir = path.join(root, '.vowen', 'scripts')
  mkdirSync(scriptsDir, { recursive: true })
  const logFile = path.join(directory, 'invocations.jsonl')
  writeFileSync(
    path.join(scriptsDir, 'lint.mts'),
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify(['lint', ...process.argv.slice(2)]) + '\\n')\n`,
  )
  writeFileSync(
    path.join(scriptsDir, 'format.mts'),
    `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(logFile)}, JSON.stringify(['format', ...process.argv.slice(2)]) + '\\n')\n`,
  )
  writeFileSync(path.join(root, 'source.js'), 'const x = 1\n')

  await runQuality(root, ['source.js'], source)
  const { readFileSync } = await import('node:fs')
  const lines = readFileSync(logFile, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line))
  assert.deepEqual(lines, [
    ['lint', '--fix', './source.js'],
    ['format', './source.js'],
  ])
})

test('skips oxlint when only non-script quality files are passed', async t => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'vowen-followup-md-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const root = path.join(directory, 'checkout')
  const source = path.join(directory, 'source')
  mkdirSync(root)
  git(root, ['init'])
  const oxfmtBin = path.join(source, 'node_modules', 'oxfmt', 'bin')
  mkdirSync(oxfmtBin, { recursive: true })
  const marker = path.join(directory, 'oxfmt.args')
  writeFileSync(
    path.join(oxfmtBin, 'oxfmt'),
    `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)))\n`,
  )
  writeFileSync(path.join(root, 'guide.md'), '# hello\n')

  await runQuality(root, ['guide.md'], source)
  const { readFileSync } = await import('node:fs')
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), [
    '--write',
    '--',
    './guide.md',
  ])
})
