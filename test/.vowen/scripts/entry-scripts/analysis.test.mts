import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { inspectEntryScriptSyntax } from '../../../../.vowen/scripts/entry-scripts/analysis.mts'

describe('entry-scripts/analysis', () => {
  it('returns unparseable result for invalid syntax', () => {
    assert.deepEqual(inspectEntryScriptSyntax('function ('), {
      hasEntryGuard: false,
      parseable: false,
      runsOnImport: false,
    })
  })

  it('detects top-level if entry guards, short-circuit guards, and runMain calls', () => {
    assert.deepEqual(
      inspectEntryScriptSyntax(
        'if (isMainModule(import.meta.url)) {\n  runMain(main, META)\n}\n',
      ),
      {
        hasEntryGuard: true,
        parseable: true,
        runsOnImport: false,
      },
    )

    assert.deepEqual(
      inspectEntryScriptSyntax('isMainModule(import.meta.url) && main()\n'),
      {
        hasEntryGuard: true,
        parseable: true,
        runsOnImport: false,
      },
    )

    assert.deepEqual(inspectEntryScriptSyntax('runMain(main, META)\n'), {
      hasEntryGuard: true,
      parseable: true,
      runsOnImport: false,
    })
  })

  it('traverses nested top-level container nodes and skips non-node array entries', () => {
    const source = [
      'try {',
      '  const list = [, 1]',
      '  if (false) {',
      '    void list',
      '  }',
      '  if (import.meta.main) {',
      '    main()',
      '  }',
      '} catch {}',
    ].join('\n')

    assert.deepEqual(inspectEntryScriptSyntax(source), {
      hasEntryGuard: true,
      parseable: true,
      runsOnImport: false,
    })
  })

  it('ignores entry guards nested inside functions and classes while detecting top-level pipeline runs', () => {
    const nestedSource = [
      'class Runner {',
      '  run() {',
      '    if (isMainModule(import.meta.url)) {}',
      '  }',
      '}',
      'const fn = () => {',
      '  runMain(main, META)',
      '}',
      'function helper() {',
      '  isMainModule(import.meta.url) && fn()',
      '}',
      'export { Runner, fn, helper }',
    ].join('\n')

    assert.deepEqual(inspectEntryScriptSyntax(nestedSource), {
      hasEntryGuard: false,
      parseable: true,
      runsOnImport: false,
    })

    const runsSource = 'function main() {}\nmain()\n'
    assert.deepEqual(inspectEntryScriptSyntax(runsSource), {
      hasEntryGuard: false,
      parseable: true,
      runsOnImport: true,
    })
  })
})
