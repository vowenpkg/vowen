import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  runCheckProseRecipesCli,
  scanMarkdownText,
  scanProseRecipes,
} from '../../../../packages/check/code-is-law/check-prose-recipes.mts'

test('scanMarkdownText catches newline loops, shell -c, heredocs, and tilde/long fences', () => {
  const md = [
    '# Skill',
    '',
    '~~~sh',
    'bash -c "echo hi"',
    '~~~',
    '',
    '````bash',
    'cat <<EOF',
    '```',
    'EOF',
    'node <<SCRIPT',
    'console.log(1)',
    'SCRIPT',
    '````',
    '',
    '```zsh',
    'for f in *.txt',
    'do',
    '  echo "$f"',
    'done',
    '```',
    '',
    '```bash',
    'echo 1',
    'echo 2',
    'echo 3',
    'echo 4',
    'echo 5',
    'echo 6',
    'echo 7',
    '```',
    '',
    '<!-- code-is-law: allow-shell -->',
    '```sh',
    'sh -c "allowed"',
    '```',
    '',
    '```sh',
    'npx vitest run',
    '```',
  ].join('\n')

  const violations = scanMarkdownText('SKILL.md', md)
  assert.deepEqual(
    violations.map(v => v.rule),
    [
      'inline-eval-recipe',
      'inline-heredoc-recipe',
      'inline-shell-loop',
      'long-shell-recipe',
      'forbidden-prose-runner',
    ],
  )
})

test('scanProseRecipes scans configured markdown directories and ignores clean short commands', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-prose-recipes-'))
  try {
    mkdirSync(path.join(root, 'skills/demo'), { recursive: true })
    writeFileSync(
      path.join(root, 'skills/demo/SKILL.md'),
      '```sh\npnpm test\n```\n',
    )
    const summary = scanProseRecipes(root, { paths: ['skills'] })
    assert.equal(summary.ok, true)
    assert.equal(summary.scannedFiles, 1)
    assert.equal(summary.violations.length, 0)
    assert.equal(scanProseRecipes(root).scannedFiles, 1)

    // Direct .md path + CLI modes (pass, json, include-docs, fail)
    assert.equal(
      runCheckProseRecipesCli(['--paths', 'skills/demo/SKILL.md'], root),
      0,
    )
    assert.equal(
      runCheckProseRecipesCli(['--include-docs', '--json'], root),
      0,
    )
    writeFileSync(
      path.join(root, 'skills/demo/SKILL.md'),
      '```sh\nnpx vitest run\n```\n',
    )
    assert.equal(
      runCheckProseRecipesCli(['--max-lines', '4', '--paths', 'skills'], root),
      1,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }

  const desc = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-prose-recipes.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(desc.status, 0)
})
