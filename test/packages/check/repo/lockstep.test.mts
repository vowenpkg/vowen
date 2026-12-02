import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { runTask } from '../../../../packages/check/repo/commands.mts'
import {
  runLockstepCheck,
  validateLockstepMatrices,
} from '../../../../packages/check/repo/lockstep.mts'

function makeMultiRepo(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'vowen-lockstep-'))
  mkdirSync(join(root, '.vowen/lockstep'), { recursive: true })
  for (const [name, data] of Object.entries(files)) {
    writeFileSync(
      join(root, '.vowen/lockstep', name),
      JSON.stringify(data, null, 2),
      'utf8',
    )
  }
  return root
}

function baseModules() {
  return {
    area: 'modules',
    rows: [
      {
        id: 'sample',
        name: 'Sample',
        description: 'Sample module.',
        category: 'core',
        matrix_files: ['sample.json'],
        ports: {
          rust: { status: 'implemented' },
          typescript: { status: 'implemented' },
          go: { status: 'implemented' },
          cpp: { status: 'implemented' },
        },
      },
    ],
  }
}

test('lockstep supports single-file .vowen/lockstep.json and rejects legacy conformance/matrix/', () => {
  const root = mkdtempSync(join(tmpdir(), 'vowen-lockstep-single-'))
  try {
    mkdirSync(join(root, '.vowen'), { recursive: true })
    writeFileSync(
      join(root, '.vowen/lockstep.json'),
      JSON.stringify({
        area: 'core',
        rows: [
          {
            id: 'basic-row',
            name: 'Basic row',
            description: 'Valid single-file lockstep row.',
            category: 'core',
            assertions: [],
            ports: {
              rust: { status: 'implemented' },
              typescript: { status: 'implemented' },
              go: { status: 'implemented' },
              cpp: { status: 'implemented' },
            },
          },
        ],
      }),
    )
    const ok = validateLockstepMatrices(root)
    assert.equal(ok.filesChecked, 1)
    assert.equal(ok.errors.length, 0)
    assert.equal(
      runTask('check:lockstep', [], root, {
        tasks: {},
        testPatterns: [],
        fuzzPatterns: [],
      }),
      0,
    )

    mkdirSync(join(root, 'conformance/matrix'), { recursive: true })
    const legacy = validateLockstepMatrices(root)
    assert.ok(legacy.errors.some(e => e.file === 'conformance/matrix'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('lockstep enforces rejected exit code 2, bans speculative ideas, and keeps .vowen/lockstep JSON-only', () => {
  const root = makeMultiRepo({
    'modules.json': baseModules(),
    'sample.json': {
      area: 'sample',
      rows: [
        {
          id: 'anti-pattern',
          name: 'Rejected pattern',
          description: 'Must stay opt-out.',
          category: 'rejected',
          assertions: [],
          ports: {
            rust: { status: 'opt-out', reason: 'Correctly clear.' },
            typescript: { status: 'opt-out', reason: 'Correctly clear.' },
            go: { status: 'implemented' },
            cpp: { status: 'opt-out', reason: 'Correctly clear.' },
          },
        },
        {
          id: 'unbuilt-idea',
          name: 'Speculative idea',
          description: 'Not implemented anywhere.',
          category: 'core',
          assertions: [],
          ports: {
            rust: { status: 'opt-out', reason: 'Not built.' },
            typescript: { status: 'opt-out', reason: 'Not built.' },
            go: { status: 'opt-out', reason: 'Not built.' },
            cpp: { status: 'opt-out', reason: 'Not built.' },
          },
        },
      ],
    },
  })
  try {
    writeFileSync(join(root, '.vowen/lockstep/README.md'), '# stray\n')
    const report = validateLockstepMatrices(root)
    assert.equal(report.rejectedViolations.length, 1)
    assert.ok(report.errors.some(e => e.rowId === 'unbuilt-idea'))
    assert.ok(report.errors.some(e => e.file === '.vowen/lockstep/README.md'))
    assert.equal(runLockstepCheck(root), 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
