import assert from 'node:assert/strict'
import test from 'node:test'

import { prepareFixStepWrites } from '../../../../.vowen/scripts/fix/prepare-writes.mts'
import type {
  FixContext,
  FixStep,
} from '../../../../.vowen/scripts/fix/plan.mts'

const CONTEXT: FixContext = {
  all: false,
  args: [],
  domain: 'fix',
  dryRun: false,
  files: [],
  jsOnly: false,
  noAi: false,
  repoOnly: false,
  root: '/repo',
  scope: 'modified',
}

test('prepareFixStepWrites returns step unchanged when prepareWrites is omitted', async () => {
  const step: FixStep = { id: 'lint:repair', phase: 'repair', run: () => 0 }
  assert.equal(await prepareFixStepWrites(CONTEXT, step), step)
})

test('prepareFixStepWrites normalizes, deduplicates, and sorts relative paths', async () => {
  const step: FixStep = {
    id: 'gen:docs',
    phase: 'generate',
    prepareWrites: async () => [
      'src/z.ts',
      './src/a.ts',
      'src/z.ts',
      'nested\\b.ts',
    ],
    run: () => 0,
  }
  const prepared = await prepareFixStepWrites(CONTEXT, step)
  assert.deepEqual(prepared.writes, ['nested/b.ts', 'src/a.ts', 'src/z.ts'])
  assert.equal(prepared.id, 'gen:docs')
})

test('prepareFixStepWrites rejects non-arrays and non-repo-relative paths', async () => {
  const nonArrayStep: FixStep = {
    id: 'bad:array',
    phase: 'generate',
    prepareWrites: () => 'src/a.ts' as unknown as string[],
    run: () => 0,
  }
  await assert.rejects(prepareFixStepWrites(CONTEXT, nonArrayStep), TypeError)

  for (const invalid of [
    123 as unknown as string,
    '',
    '/abs/path.ts',
    'C:\\win\\path.ts',
    '.',
    './',
    '../escape.ts',
    'a/../../escape.ts',
  ]) {
    const step: FixStep = {
      id: 'bad:path',
      phase: 'generate',
      prepareWrites: () => [invalid],
      run: () => 0,
    }
    await assert.rejects(prepareFixStepWrites(CONTEXT, step), TypeError)
  }
})
