import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  checkSkillsCatalog,
  parseSkillFrontmatter,
  runCheckSkillsCli,
} from '../../../../packages/check/code-is-law/check-skills.mts'

test('parseSkillFrontmatter parses quoted and unquoted YAML fields', () => {
  assert.equal(parseSkillFrontmatter('# No frontmatter'), null)
  const fm = parseSkillFrontmatter(
    '---\nname: \'demo\'\ndescription: "Demo skill"\nmetadata:\n  internal: \'false\'\n  mcp-expose: "true"\n---\nbody\n',
  )
  assert.deepEqual(fm, {
    name: 'demo',
    description: 'Demo skill',
    internal: 'false',
    mcpExpose: 'true',
  })
})

test('checkSkillsCatalog catches all skill violations and supports CLI execution', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vowen-skills-check-'))
  try {
    assert.equal(checkSkillsCatalog(root).checkedSkills, 0)

    // Clean skill + ignored _shared dir + plain file
    mkdirSync(path.join(root, 'skills/_shared'), { recursive: true })
    mkdirSync(path.join(root, 'skills/good/references'), { recursive: true })
    writeFileSync(path.join(root, 'skills/README.md'), '# Skills\n')
    writeFileSync(path.join(root, 'skills/good/references/ref.md'), '# Ref\n')
    writeFileSync(
      path.join(root, 'skills/good/SKILL.md'),
      '---\nname: good\ndescription: Good skill\nmetadata:\n  internal: "false"\n  mcp-expose: "true"\n---\nSee [ref](references/ref.md) and [web](https://example.com).\n',
    )
    assert.equal(checkSkillsCatalog(root).ok, true)
    assert.equal(runCheckSkillsCli([], root), 0)
    assert.equal(runCheckSkillsCli(['--json'], root), 0)

    // Missing SKILL.md
    mkdirSync(path.join(root, 'skills/no-md'), { recursive: true })

    // Missing frontmatter
    mkdirSync(path.join(root, 'skills/no-fm'), { recursive: true })
    writeFileSync(path.join(root, 'skills/no-fm/SKILL.md'), '# Plain\n')

    // Name mismatch + missing description + conflicting mcp-expose + broken link + symlink
    mkdirSync(path.join(root, 'skills/bad/sub'), { recursive: true })
    writeFileSync(path.join(root, 'outside.txt'), 'x')
    symlinkSync(
      path.join(root, 'outside.txt'),
      path.join(root, 'skills/bad/sub/link.txt'),
    )
    writeFileSync(
      path.join(root, 'skills/bad/SKILL.md'),
      '---\nname: wrong\nmetadata:\n  internal: true\n  mcp-expose: true\n---\nSee [missing](references/nope.md).\n',
    )

    const summary = checkSkillsCatalog(root, { roots: ['skills'] })
    assert.equal(summary.ok, false)
    assert.deepEqual(
      summary.violations.map(v => v.rule),
      [
        'skill-symlink',
        'name-mismatch',
        'missing-description',
        'conflicting-mcp-expose',
        'broken-skill-link',
        'missing-frontmatter',
        'missing-skill-md',
      ],
    )
    assert.equal(runCheckSkillsCli(['--roots', 'skills'], root), 1)

    // Non-kebab skill dir + empty skill body + missing name field in frontmatter
    mkdirSync(path.join(root, 'skills/BadSkill'), { recursive: true })
    writeFileSync(
      path.join(root, 'skills/BadSkill/SKILL.md'),
      '---\ndescription: Empty body without name\n---\n',
    )
    const extra = checkSkillsCatalog(root, { roots: ['skills'] })
    assert.ok(extra.violations.some(v => v.rule === 'non-kebab-skill-dir'))
    assert.ok(extra.violations.some(v => v.rule === 'empty-skill-body'))
    assert.ok(extra.violations.some(v => v.rule === 'name-mismatch'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('check-skills CLI executes via --describe', () => {
  const res = spawnSync(
    process.execPath,
    ['packages/check/code-is-law/check-skills.mts', '--describe'],
    { encoding: 'utf8' },
  )
  assert.equal(res.status, 0)
  assert.match(res.stdout, /SKILL\.md/)
})
