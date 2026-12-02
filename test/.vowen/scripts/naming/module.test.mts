import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyModulePath } from '../../../../.vowen/scripts/naming/module.mts'

test('classifyModulePath skips non-TypeScript and declaration files', () => {
  assert.deepEqual(classifyModulePath('/repo/src/get-config.js'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/get-config.mjs'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/get-config.d.ts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/src/get-config.d.mts'), {
    ok: true,
  })
})

test('classifyModulePath skips generated, vendored, non-src, and test paths', () => {
  assert.deepEqual(classifyModulePath('/repo/src/get-config.generated.ts'), {
    ok: true,
  })
  assert.deepEqual(
    classifyModulePath('/repo/template/generated/src/get-config.mts'),
    { ok: true },
  )
  assert.deepEqual(
    classifyModulePath('/repo/node_modules/pkg/src/get-config.ts'),
    { ok: true },
  )
  assert.deepEqual(classifyModulePath('/repo/dist/src/get-config.ts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/build/src/get-config.ts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/lib/get-config.ts'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/test/get-config.ts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/src/__tests__/get-config.mts'), {
    ok: true,
  })
})

test('classifyModulePath allows exempt stems, single-word modules, and noun phrases', () => {
  for (const exempt of ['constants', 'index', 'primordials', 'types']) {
    assert.deepEqual(classifyModulePath(`/repo/src/${exempt}.mts`), {
      ok: true,
    })
  }
  assert.deepEqual(classifyModulePath('/repo/src/get-config.test.mts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/src/normalize.ts'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/validate.mts'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/is-object.mts'), { ok: true })
  assert.deepEqual(classifyModulePath('/repo/src/module-path.ts'), {
    ok: true,
  })
  assert.deepEqual(classifyModulePath('/repo/src/fix-lint.ts'), { ok: true })
})

test('classifyModulePath flags verb-phrase filenames under src including authored build trees', () => {
  assert.deepEqual(classifyModulePath('/repo/src/get-config.mts'), {
    ok: false,
    message:
      'get-config.mts is a verb-phrase (action "get"), not a domain noun',
    suggestion:
      'add the function to an existing noun module (e.g. `config.ts`), or name the file after its domain noun',
  })

  assert.deepEqual(classifyModulePath('C:\\repo\\src\\Validate-Input.ts'), {
    ok: false,
    message:
      'Validate-Input.ts is a verb-phrase (action "validate"), not a domain noun',
    suggestion:
      'add the function to an existing noun module (e.g. `Input.ts`), or name the file after its domain noun',
  })

  assert.deepEqual(
    classifyModulePath('/repo/scripts/build/src/write-manifest.mts'),
    {
      ok: false,
      message:
        'write-manifest.mts is a verb-phrase (action "write"), not a domain noun',
      suggestion:
        'add the function to an existing noun module (e.g. `manifest.ts`), or name the file after its domain noun',
    },
  )
})
